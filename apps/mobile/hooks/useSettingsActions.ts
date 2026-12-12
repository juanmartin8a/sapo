import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import { Alert, Platform } from "react-native";
import Purchases from "react-native-purchases";

import { APP_ROUTES } from "@/constants/routes";
import {
    getStoreAccountLabel,
    getSubscriptionLinkedElsewhereMessage,
    SUBSCRIPTION_LINKED_ELSEWHERE_ALERT_TITLE,
} from "@/constants/subscription";
import { signOutCurrentSession } from "@/lib/auth-client";
import {
    triggerErrorHaptic,
    triggerLightImpactHaptic,
    triggerStrongImpactHaptic,
    triggerWarningHaptic,
} from "@/lib/haptics";
import {
    hasRevenueCatConfig,
    isReceiptAlreadyInUseRevenueCatError,
    isRevenueCatSupportedPlatform,
    openRevenueCatManagementUrl,
    runRevenueCatActionForUser,
} from "@/lib/revenuecat";
import { reconcileRevenueCatCustomerInfo } from "@/lib/subscription-operation";
import { isPendingSubscriptionReconciliation } from "@/lib/subscription-reconciliation";
import { useAuthState } from "@/providers/AuthStateProvider";
import useRevenueCatOfferingStore from "@/stores/revenueCatOfferingStore";
import useSubscriptionStatusStore from "@/stores/subscriptionStatusStore";
import { resetSessionTranslationState } from "@/stores/translationStore";

const RESTORE_PURCHASES_ERROR_MESSAGE = "Unable to restore purchases. Please try again.";
const MANAGE_SUBSCRIPTION_ERROR_MESSAGE = "Unable to open subscription settings. Please try again.";
const RESTORE_SESSION_CHANGED_MESSAGE =
    "Your account changed while syncing purchases. Please sign in again and retry.";

const CAN_USE_REVENUE_CAT = hasRevenueCatConfig();
const STORE_ACCOUNT_LABEL = getStoreAccountLabel(Platform.OS);

export default function useSettingsActions() {
    const router = useRouter();
    const { status: authStatus, userId } = useAuthState();
    const [isSigningOut, setIsSigningOut] = useState(false);
    const [restoringUserId, setRestoringUserId] = useState<string | null>(null);
    const [isManagingSubscription, setIsManagingSubscription] = useState(false);
    const activeRestoreRef = useRef<symbol | null>(null);
    const activeManageRef = useRef<symbol | null>(null);
    const isSigningOutRef = useRef(false);
    const mountedRef = useRef(true);
    const currentUserIdRef = useRef(userId);
    const isRestoringPurchases = Boolean(userId && restoringUserId === userId);
    const isPending = authStatus === "checking";
    const isAuthenticatedUser = authStatus === "authenticated";
    const shouldShowAuthenticatedActions = isAuthenticatedUser || isSigningOut;

    useEffect(() => {
        currentUserIdRef.current = userId;
    }, [userId]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            activeRestoreRef.current = null;
            activeManageRef.current = null;
        };
    }, []);

    const isRestorePurchasesDisabled =
        isPending ||
        isSigningOut ||
        isRestoringPurchases ||
        !userId ||
        !isRevenueCatSupportedPlatform ||
        !CAN_USE_REVENUE_CAT;
    const isManageSubscriptionDisabled =
        isPending ||
        isSigningOut ||
        isManagingSubscription ||
        !userId ||
        !isRevenueCatSupportedPlatform ||
        !CAN_USE_REVENUE_CAT;

    const handleOpenSubscription = useCallback(() => {
        router.push(APP_ROUTES.SUBSCRIPTION);
    }, [router]);

    const handleOpenDataControls = useCallback(() => {
        router.push(APP_ROUTES.DATA_CONTROLS);
    }, [router]);

    const handleOpenLocalModels = useCallback(() => {
        router.push(APP_ROUTES.LOCAL_MODELS);
    }, [router]);

    const handleSignIn = useCallback(() => {
        router.replace(APP_ROUTES.AUTH);
    }, [router]);

    const handleRestorePurchases = useCallback(async () => {
        if (isRestorePurchasesDisabled || activeRestoreRef.current !== null || !userId) {
            return;
        }

        triggerLightImpactHaptic();
        const restoreOperation = Symbol("restore-purchases");
        activeRestoreRef.current = restoreOperation;
        const isCurrentRestore = () =>
            mountedRef.current &&
            activeRestoreRef.current === restoreOperation &&
            currentUserIdRef.current === userId &&
            useSubscriptionStatusStore.getState().userId === userId;

        try {
            setRestoringUserId(userId);
            const customerInfo = await runRevenueCatActionForUser(
                userId,
                () => Purchases.restorePurchases(),
                isCurrentRestore,
            );
            if (!customerInfo || !isCurrentRestore()) {
                return;
            }

            const offeringStore = useRevenueCatOfferingStore.getState();
            offeringStore.setLinkedElsewhereUser(null);
            offeringStore.requestIdentitySync();

            const reconciliation = await reconcileRevenueCatCustomerInfo({
                userId,
                customerInfo,
                isCurrent: isCurrentRestore,
                forceRefreshWhenInactive: true,
                sessionChangedMessage: RESTORE_SESSION_CHANGED_MESSAGE,
                devErrorContext: "Failed to reconcile subscription state after restore",
            });

            if (reconciliation.type !== "completed") {
                return;
            }

            if (reconciliation.error) {
                triggerWarningHaptic();
                Alert.alert(
                    reconciliation.observedActive ? "Purchases restored" : "Restore completed",
                    reconciliation.observedActive
                        ? "Your subscription was found, but SAPO could not verify it yet. Please try restoring again shortly."
                        : "Purchases were restored, but SAPO could not verify your subscription status. Please try again shortly.",
                );
                return;
            }

            if (reconciliation.status === "active") {
                triggerStrongImpactHaptic();
                Alert.alert("Purchases restored", "Your subscription is active on this account.");
                return;
            }

            if (isPendingSubscriptionReconciliation(reconciliation.status)) {
                triggerWarningHaptic();
                Alert.alert(
                    "Purchases restored",
                    "Your subscription was found and is still syncing to SAPO. Please check again shortly.",
                );
                return;
            }

            triggerWarningHaptic();
            Alert.alert(
                "No purchases found",
                "No active subscriptions were found for this account.",
            );
        } catch (error) {
            if (!isCurrentRestore()) {
                return;
            }

            if (isReceiptAlreadyInUseRevenueCatError(error)) {
                useRevenueCatOfferingStore.getState().setLinkedElsewhereUser(userId);
                triggerWarningHaptic();
                Alert.alert(
                    SUBSCRIPTION_LINKED_ELSEWHERE_ALERT_TITLE,
                    getSubscriptionLinkedElsewhereMessage(STORE_ACCOUNT_LABEL),
                );
                return;
            }

            if (__DEV__) {
                console.warn("Restore purchases failed", error);
            }

            triggerErrorHaptic();
            Alert.alert("Restore failed", RESTORE_PURCHASES_ERROR_MESSAGE);
        } finally {
            if (activeRestoreRef.current === restoreOperation) {
                activeRestoreRef.current = null;
                if (mountedRef.current) {
                    setRestoringUserId(null);
                }
            }
        }
    }, [isRestorePurchasesDisabled, userId]);

    const handleManageSubscription = useCallback(async () => {
        if (isManageSubscriptionDisabled || activeManageRef.current !== null || !userId) {
            return;
        }

        const manageOperation = Symbol("manage-subscription");
        activeManageRef.current = manageOperation;
        const isCurrentManagement = () =>
            mountedRef.current &&
            activeManageRef.current === manageOperation &&
            currentUserIdRef.current === userId;

        try {
            setIsManagingSubscription(true);
            const didOpenManagement = await openRevenueCatManagementUrl(
                userId,
                isCurrentManagement,
            );

            if (!isCurrentManagement()) {
                return;
            }

            if (!didOpenManagement) {
                Alert.alert(
                    "No active subscription",
                    `We could not find an active ${STORE_ACCOUNT_LABEL} subscription to manage for this account.`,
                );
            }
        } catch (error) {
            if (!isCurrentManagement()) {
                return;
            }

            if (__DEV__) {
                console.warn("Unable to open subscription settings", error);
            }

            Alert.alert("Unable to open subscription settings", MANAGE_SUBSCRIPTION_ERROR_MESSAGE);
        } finally {
            if (activeManageRef.current === manageOperation) {
                activeManageRef.current = null;
                if (mountedRef.current) {
                    setIsManagingSubscription(false);
                }
            }
        }
    }, [isManageSubscriptionDisabled, userId]);

    const handleSignOut = useCallback(async () => {
        if (isPending || isSigningOutRef.current || activeManageRef.current !== null) {
            return;
        }

        if (activeRestoreRef.current !== null) {
            activeRestoreRef.current = null;
            setRestoringUserId(null);
        }

        isSigningOutRef.current = true;
        triggerLightImpactHaptic();

        try {
            setIsSigningOut(true);
            await signOutCurrentSession();
            resetSessionTranslationState();
            if (mountedRef.current) {
                router.dismissTo(APP_ROUTES.HOME);
            }
        } catch {
            isSigningOutRef.current = false;
            if (mountedRef.current) {
                Alert.alert("Something went wrong", "Unable to sign out. Please try again.");
                setIsSigningOut(false);
            }
        }
    }, [isPending, router]);

    return {
        handleManageSubscription,
        handleOpenDataControls,
        handleOpenLocalModels,
        handleOpenSubscription,
        handleRestorePurchases,
        handleSignIn,
        handleSignOut,
        isManageSubscriptionDisabled,
        isManagingSubscription,
        isPending,
        isRestorePurchasesDisabled,
        isRestoringPurchases,
        isSigningOut,
        shouldShowAuthenticatedActions,
    };
}
