import { useEffect, useRef } from "react";
import { useQuery } from "convex/react";
import { AppState } from "react-native";
import Purchases, { type CustomerInfo } from "react-native-purchases";

import { api } from "@sapo/backend/api";
import {
    getDesiredRevenueCatAppUserId,
    getRevenueCatCustomerInfo,
    getRevenueCatSubscriptionState,
    hasRevenueCatConfig,
    isReceiptAlreadyInUseRevenueCatError,
    isRevenueCatSupportedPlatform,
    logOutRevenueCatIdentity,
    runRevenueCatActionForUser,
    setDesiredRevenueCatAppUserId,
} from "@/lib/revenuecat";
import { reconcileObservedSubscriptionState } from "@/lib/subscription-reconciliation";
import { useAuthState } from "@/providers/AuthStateProvider";
import useRevenueCatOfferingStore from "@/stores/revenueCatOfferingStore";
import useSubscriptionStatusStore from "@/stores/subscriptionStatusStore";

const IDENTITY_SYNC_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;
const MAXIMUM_EXPIRATION_TIMER_DELAY_MS = 2_000_000_000;

function useConvexSubscriptionSync() {
    const { status: authStatus, userId, sessionUserId } = useAuthState();
    const lastHydratedUserIdRef = useRef<string | null>(null);
    const serverSubscription = useQuery(
        api.subscription.getCurrentSubscriptionStatus,
        authStatus === "authenticated" && userId ? { expected_user_id: userId } : "skip",
    );

    useEffect(() => {
        const store = useSubscriptionStatusStore.getState();

        if (authStatus === "checking") {
            if (sessionUserId) {
                store.setCurrentUser(sessionUserId);
                if (lastHydratedUserIdRef.current !== sessionUserId) {
                    lastHydratedUserIdRef.current = sessionUserId;
                    void store.hydrateForUser(sessionUserId);
                }
            }
            return;
        }

        store.setCurrentUser(userId);
        if (userId) {
            if (lastHydratedUserIdRef.current !== userId) {
                lastHydratedUserIdRef.current = userId;
                void store.hydrateForUser(userId);
            }
        } else {
            lastHydratedUserIdRef.current = null;
            store.clearPersistedStatus();
        }
    }, [authStatus, sessionUserId, userId]);

    useEffect(() => {
        if (!userId || serverSubscription == null || serverSubscription.user_id !== userId) {
            return;
        }

        useSubscriptionStatusStore.getState().applyConvexStatus(userId, {
            status: serverSubscription.status,
            accessExpiresAtMs:
                typeof serverSubscription.access_expires_at_ms === "number"
                    ? serverSubscription.access_expires_at_ms
                    : null,
        });
    }, [serverSubscription, userId]);
}

function useSubscriptionExpirationTimer() {
    const subscriptionUserId = useSubscriptionStatusStore((state) => state.userId);
    const subscriptionAccessExpiresAtMs = useSubscriptionStatusStore(
        (state) => state.accessExpiresAtMs,
    );

    useEffect(() => {
        if (!subscriptionUserId || typeof subscriptionAccessExpiresAtMs !== "number") {
            return;
        }

        let expirationTimeout: ReturnType<typeof setTimeout> | null = null;
        const expireAtMs = subscriptionAccessExpiresAtMs;

        const scheduleExpiration = () => {
            const remainingMs = expireAtMs - Date.now();

            if (remainingMs <= 0) {
                useSubscriptionStatusStore.getState().expireForUser(subscriptionUserId);
                return;
            }

            expirationTimeout = setTimeout(
                scheduleExpiration,
                Math.min(remainingMs, MAXIMUM_EXPIRATION_TIMER_DELAY_MS),
            );
        };

        scheduleExpiration();

        return () => {
            if (expirationTimeout !== null) {
                clearTimeout(expirationTimeout);
            }
        };
    }, [subscriptionAccessExpiresAtMs, subscriptionUserId]);
}

export default function RevenueCatIdentitySync() {
    const { status: authStatus, userId } = useAuthState();
    const identitySyncRequestId = useRevenueCatOfferingStore(
        (state) => state.identitySyncRequestId,
    );
    const receiptConflictUserIdRef = useRef<string | null>(null);
    const syncedRevenueCatUserIdRef = useRef<string | null>(null);
    const lastObservedRevenueCatFingerprintRef = useRef<string | null>(null);
    const lastReconciledRevenueCatFingerprintRef = useRef<string | null>(null);
    const revenueCatObservationVersionRef = useRef(0);
    const revenueCatLogoutPromiseRef = useRef<Promise<unknown> | null>(null);

    useConvexSubscriptionSync();
    useSubscriptionExpirationTimer();

    useEffect(() => {
        if (authStatus === "checking") {
            return;
        }

        setDesiredRevenueCatAppUserId(userId);
        const offeringStore = useRevenueCatOfferingStore.getState();

        if (!isRevenueCatSupportedPlatform || !hasRevenueCatConfig()) {
            offeringStore.clear();
            return;
        }

        if (!userId) {
            offeringStore.clear();
            const previousRevenueCatUserId = syncedRevenueCatUserIdRef.current;

            receiptConflictUserIdRef.current = null;
            syncedRevenueCatUserIdRef.current = null;
            lastObservedRevenueCatFingerprintRef.current = null;
            lastReconciledRevenueCatFingerprintRef.current = null;
            revenueCatObservationVersionRef.current += 1;

            const previousLogoutPromise = revenueCatLogoutPromiseRef.current;
            const logoutPromise = (previousLogoutPromise ?? Promise.resolve())
                .then(() => logOutRevenueCatIdentity(previousRevenueCatUserId))
                .then(() => {
                    if (getDesiredRevenueCatAppUserId() === null) {
                        return useRevenueCatOfferingStore.getState().loadForUser(null);
                    }
                    return undefined;
                })
                .catch((error) => {
                    if (__DEV__) {
                        console.warn("RevenueCat identity logout failed", error);
                    }
                })
                .finally(() => {
                    if (revenueCatLogoutPromiseRef.current === logoutPromise) {
                        revenueCatLogoutPromiseRef.current = null;
                    }
                });
            revenueCatLogoutPromiseRef.current = logoutPromise;

            return;
        }

        let isCancelled = false;
        let isCustomerInfoListenerAttached = false;
        let expirationRefreshTimeout: ReturnType<typeof setTimeout> | null = null;
        let cancelRetryDelay: (() => void) | null = null;
        let removeAppStateListener: (() => void) | null = null;

        const waitForRetry = (delayMs: number) =>
            new Promise<void>((resolve) => {
                const timeout = setTimeout(() => {
                    cancelRetryDelay = null;
                    resolve();
                }, delayMs);

                cancelRetryDelay = () => {
                    clearTimeout(timeout);
                    cancelRetryDelay = null;
                    resolve();
                };
            });

        const clearExpirationRefresh = () => {
            if (expirationRefreshTimeout !== null) {
                clearTimeout(expirationRefreshTimeout);
                expirationRefreshTimeout = null;
            }
        };

        const scheduleExpirationRefresh = (
            customerInfo: CustomerInfo,
            expirationAtMs: number | null,
        ) => {
            clearExpirationRefresh();
            if (expirationAtMs === null) {
                return;
            }

            const refreshAtMs = expirationAtMs + 250;

            const scheduleNextCheck = () => {
                const remainingMs = Math.max(refreshAtMs - Date.now(), 0);
                const delayMs = Math.min(remainingMs, MAXIMUM_EXPIRATION_TIMER_DELAY_MS);
                const isFinalTick = remainingMs <= MAXIMUM_EXPIRATION_TIMER_DELAY_MS;

                expirationRefreshTimeout = setTimeout(() => {
                    expirationRefreshTimeout = null;
                    if (isCancelled) {
                        return;
                    }

                    if (!isFinalTick) {
                        scheduleNextCheck();
                        return;
                    }

                    void refreshCustomerInfo(customerInfo).catch((error) => {
                        if (__DEV__) {
                            console.warn("RevenueCat expiration refresh failed", error);
                        }
                    });
                }, delayMs);
            };

            scheduleNextCheck();
        };

        const reconcileCustomerInfo = async (customerInfo: CustomerInfo, force = false) => {
            if (isCancelled || receiptConflictUserIdRef.current === userId) {
                return;
            }

            const currentAppUserId = await Purchases.getAppUserID();
            if (isCancelled || currentAppUserId !== userId) {
                return;
            }

            const {
                isActive: observedActive,
                expirationAtMs,
                fingerprint,
            } = getRevenueCatSubscriptionState(customerInfo);
            const isNewObservation = lastObservedRevenueCatFingerprintRef.current !== fingerprint;

            if (isNewObservation) {
                lastObservedRevenueCatFingerprintRef.current = fingerprint;
                revenueCatObservationVersionRef.current += 1;
            }

            const observationVersion = revenueCatObservationVersionRef.current;
            scheduleExpirationRefresh(customerInfo, expirationAtMs);

            if (
                !force &&
                !isNewObservation &&
                lastReconciledRevenueCatFingerprintRef.current === fingerprint
            ) {
                return;
            }

            const storeState = useSubscriptionStatusStore.getState();
            const shouldForceRefresh =
                !observedActive &&
                storeState.userId === userId &&
                storeState.hasActiveSubscription === true;

            await reconcileObservedSubscriptionState({
                userId,
                observedActive,
                refresh: shouldForceRefresh,
                observationKey: fingerprint,
            });

            if (!isCancelled && revenueCatObservationVersionRef.current === observationVersion) {
                lastReconciledRevenueCatFingerprintRef.current = fingerprint;
            }
        };

        const refreshCustomerInfo = async (fallbackCustomerInfo?: CustomerInfo) => {
            let customerInfo: CustomerInfo | null;

            try {
                customerInfo = await runRevenueCatActionForUser(
                    userId,
                    async () => {
                        await Purchases.invalidateCustomerInfoCache();
                        return Purchases.getCustomerInfo();
                    },
                    () => !isCancelled,
                );
            } catch (error) {
                if (fallbackCustomerInfo && !isCancelled) {
                    await reconcileCustomerInfo(fallbackCustomerInfo, true);
                    return;
                }

                throw error;
            }

            if (customerInfo) {
                await reconcileCustomerInfo(customerInfo);
            }
        };

        const handleCustomerInfoUpdate = (customerInfo: CustomerInfo) => {
            void reconcileCustomerInfo(customerInfo).catch((error) => {
                if (__DEV__) {
                    console.warn("RevenueCat subscription reconciliation failed", error);
                }
            });
        };

        const syncRevenueCatIdentity = async () => {
            await revenueCatLogoutPromiseRef.current;

            for (let attempt = 0; !isCancelled; attempt += 1) {
                try {
                    const customerInfo = await getRevenueCatCustomerInfo(
                        userId,
                        () => !isCancelled,
                    );

                    if (!customerInfo || isCancelled) {
                        return;
                    }

                    receiptConflictUserIdRef.current = null;
                    useRevenueCatOfferingStore.getState().setLinkedElsewhereUser(null);
                    syncedRevenueCatUserIdRef.current = userId;
                    lastObservedRevenueCatFingerprintRef.current = null;
                    lastReconciledRevenueCatFingerprintRef.current = null;
                    revenueCatObservationVersionRef.current += 1;

                    void useRevenueCatOfferingStore.getState().loadForUser(userId);

                    Purchases.addCustomerInfoUpdateListener(handleCustomerInfoUpdate);
                    isCustomerInfoListenerAttached = true;

                    const appStateSubscription = AppState.addEventListener(
                        "change",
                        (nextState) => {
                            if (nextState === "active") {
                                void refreshCustomerInfo().catch((error) => {
                                    if (__DEV__) {
                                        console.warn("RevenueCat foreground refresh failed", error);
                                    }
                                });
                            }
                        },
                    );
                    removeAppStateListener = () => appStateSubscription.remove();

                    void reconcileCustomerInfo(customerInfo, true).catch((error) => {
                        if (__DEV__) {
                            console.warn("RevenueCat subscription reconciliation failed", error);
                        }
                    });
                    return;
                } catch (error) {
                    if (isCancelled) return;

                    if (isReceiptAlreadyInUseRevenueCatError(error)) {
                        receiptConflictUserIdRef.current = userId;
                        const store = useRevenueCatOfferingStore.getState();
                        store.setLinkedElsewhereUser(userId);
                        void store.loadForUser(userId);
                        return;
                    }

                    const retryDelayMs = IDENTITY_SYNC_RETRY_DELAYS_MS[attempt];
                    if (typeof retryDelayMs !== "number") {
                        if (__DEV__) {
                            console.warn("RevenueCat identity sync failed after retries", error);
                        }
                        return;
                    }

                    await waitForRetry(retryDelayMs);
                }
            }
        };

        void syncRevenueCatIdentity();

        return () => {
            isCancelled = true;
            cancelRetryDelay?.();
            clearExpirationRefresh();
            removeAppStateListener?.();

            if (isCustomerInfoListenerAttached) {
                Purchases.removeCustomerInfoUpdateListener(handleCustomerInfoUpdate);
            }
        };
    }, [authStatus, identitySyncRequestId, userId]);

    return null;
}
