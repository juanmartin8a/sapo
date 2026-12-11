import { useCallback, useEffect, useRef, useState } from "react";
import {
    ActivityIndicator,
    Alert,
    Linking,
    Platform,
    Pressable,
    StyleSheet,
    Text,
} from "react-native";
import { useRouter } from "expo-router";
import Purchases from "react-native-purchases";

import { PRIVACY_POLICY_URL, TERMS_OF_USE_URL } from "@sapo/client-core/constants/legal";
import SubscriptionPlanCard from "@/components/settings/subscription/SubscriptionPlanCard";
import {
    formatDisplayPrice,
    getPackageBillingPeriodLabel,
    isPurchaseCancelledError,
} from "@/components/settings/subscription/subscriptionDisplay";
import SettingsScrollView from "@/components/settings/ui/SettingsScrollView";
import { APP_ROUTES } from "@/constants/routes";
import {
    SETTINGS_SCREEN_BOTTOM_PADDING,
    SETTINGS_SCREEN_HORIZONTAL_PADDING,
} from "@/constants/settings";
import {
    getStoreAccountLabel,
    getSubscriptionLinkedElsewhereMessage,
    SUBSCRIPTION_LINKED_ELSEWHERE_ALERT_TITLE,
    SUBSCRIPTION_PLAN_DISPLAY_NAMES,
} from "@/constants/subscription";
import type { AppTheme } from "@/constants/theme";
import useSubscriptionAccess from "@/hooks/useSubscriptionAccess";
import useThemeStyles from "@/hooks/useThemeStyles";
import { triggerErrorHaptic, triggerLightImpactHaptic, triggerWarningHaptic } from "@/lib/haptics";
import {
    getRevenueCatCustomerInfo,
    hasRevenueCatConfig,
    isReceiptAlreadyInUseRevenueCatError,
    isRevenueCatSupportedPlatform,
    runRevenueCatActionForUser,
} from "@/lib/revenuecat";
import { reconcileRevenueCatCustomerInfo } from "@/lib/subscription-operation";
import { isPendingSubscriptionReconciliation } from "@/lib/subscription-reconciliation";
import { useAuthState } from "@/providers/AuthStateProvider";
import useRevenueCatOfferingStore from "@/stores/revenueCatOfferingStore";
import useSubscriptionStatusStore from "@/stores/subscriptionStatusStore";

const PURCHASE_ERROR_MESSAGE = "Unable to complete the purchase. Please try again.";
const SUBSCRIPTION_SYNC_PENDING_MESSAGE =
    "Your purchase was completed and is still syncing to SAPO. Please check again shortly.";
const SUBSCRIPTION_SESSION_CHANGED_MESSAGE =
    "Your account changed while syncing the subscription. Please sign in again and retry.";

const STORE_ACCOUNT_LABEL = getStoreAccountLabel(Platform.OS);

function openExternalUrl(url: string) {
    void Linking.openURL(url).catch((error) => {
        if (__DEV__) {
            console.warn("Unable to open URL", url, error);
        }
    });
}

export default function SubscriptionScreen() {
    const { styles, settingsColors } = useThemeStyles(createStyles);
    const router = useRouter();
    const { status: authStatus, userId } = useAuthState();
    const {
        hasActiveSubscription: effectiveSubscriptionStatus,
        isActivating: isActivatingSubscription,
        isPending: isSubscriptionUnresolved,
    } = useSubscriptionAccess();
    const [purchasingUserId, setPurchasingUserId] = useState<string | null>(null);
    const activePurchaseRef = useRef<symbol | null>(null);
    const mountedRef = useRef(true);
    const currentUserIdRef = useRef(userId);
    const offeringUserId = useRevenueCatOfferingStore((state) => state.userId);
    const providerLinkedElsewhereUserId = useRevenueCatOfferingStore(
        (state) => state.linkedElsewhereUserId,
    );
    const offeringStatus = useRevenueCatOfferingStore((state) => state.status);
    const storedSubscriptionPackage = useRevenueCatOfferingStore(
        (state) => state.subscriptionPackage,
    );
    const storedSubscriptionProduct = useRevenueCatOfferingStore(
        (state) => state.subscriptionProduct,
    );
    const subscriptionPackage = offeringUserId === userId ? storedSubscriptionPackage : null;
    const subscriptionProduct = offeringUserId === userId ? storedSubscriptionProduct : null;
    const hasActiveSubscription = effectiveSubscriptionStatus === true;
    const isPurchasing = Boolean(userId && purchasingUserId === userId);
    const isSubscriptionLinkedElsewhere = Boolean(
        userId && providerLinkedElsewhereUserId === userId,
    );
    const isOfferingForCurrentUser = offeringUserId === userId;
    const hasLoadedPlan = Boolean(subscriptionPackage || subscriptionProduct);
    const canUseRevenueCat = hasRevenueCatConfig();
    const isWaitingForPlan =
        isRevenueCatSupportedPlatform &&
        canUseRevenueCat &&
        Boolean(userId) &&
        !hasLoadedPlan &&
        !isSubscriptionLinkedElsewhere &&
        (!isOfferingForCurrentUser || (offeringStatus !== "ready" && offeringStatus !== "error"));
    const hasPlanLoadError =
        Boolean(userId) &&
        !isSubscriptionLinkedElsewhere &&
        isOfferingForCurrentUser &&
        !hasLoadedPlan &&
        offeringStatus === "error";

    useEffect(() => {
        currentUserIdRef.current = userId;
    }, [userId]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            activePurchaseRef.current = null;
        };
    }, []);

    const displayPrice = formatDisplayPrice(
        subscriptionPackage?.product.priceString ?? subscriptionProduct?.priceString,
    );
    const billingPeriodLabel = getPackageBillingPeriodLabel(
        subscriptionPackage,
        subscriptionProduct,
    );
    const renewalPeriodLabel = billingPeriodLabel.replace("/ ", "every ");

    const buttonLabel = !isRevenueCatSupportedPlatform
        ? "Available on iOS and Android"
        : !canUseRevenueCat
          ? "Subscription unavailable"
          : authStatus === "signed_out"
            ? "Sign in to subscribe"
            : isSubscriptionLinkedElsewhere
              ? "Sign in to original account"
              : isSubscriptionUnresolved
                ? "Checking subscription..."
                : hasActiveSubscription
                  ? "Subscribed"
                  : !userId
                    ? "Checking subscription..."
                    : isActivatingSubscription
                      ? "Activating subscription..."
                      : !hasLoadedPlan
                        ? "No plans available"
                        : `Get ${SUBSCRIPTION_PLAN_DISPLAY_NAMES.POLYGLOT}`;

    const canSignInToSubscribe =
        authStatus === "signed_out" && isRevenueCatSupportedPlatform && canUseRevenueCat;
    const isPurchaseBlocked =
        !isRevenueCatSupportedPlatform ||
        !canUseRevenueCat ||
        !userId ||
        !hasLoadedPlan ||
        isPurchasing ||
        isSubscriptionLinkedElsewhere ||
        isSubscriptionUnresolved ||
        isActivatingSubscription ||
        hasActiveSubscription;
    const isSubscribeDisabled = !canSignInToSubscribe && isPurchaseBlocked;

    const handleSubscribe = useCallback(async () => {
        if (isPurchaseBlocked || activePurchaseRef.current !== null || !userId) {
            return;
        }

        triggerLightImpactHaptic();
        const purchaseOperation = Symbol("purchase-subscription");
        activePurchaseRef.current = purchaseOperation;
        const isCurrentPurchase = () =>
            mountedRef.current &&
            activePurchaseRef.current === purchaseOperation &&
            currentUserIdRef.current === userId &&
            useSubscriptionStatusStore.getState().userId === userId;
        const clearLinkedElsewhere = () => {
            useRevenueCatOfferingStore.getState().setLinkedElsewhereUser(null);
        };

        try {
            setPurchasingUserId(userId);

            const currentCustomerInfo = await getRevenueCatCustomerInfo(userId, isCurrentPurchase);
            if (!currentCustomerInfo || !isCurrentPurchase()) {
                return;
            }

            const prePurchase = await reconcileRevenueCatCustomerInfo({
                userId,
                customerInfo: currentCustomerInfo,
                isCurrent: isCurrentPurchase,
                sessionChangedMessage: SUBSCRIPTION_SESSION_CHANGED_MESSAGE,
                devErrorContext: "Failed to reconcile subscription before purchase",
                onHandledError: clearLinkedElsewhere,
            });
            if (prePurchase.type !== "completed") {
                return;
            }

            clearLinkedElsewhere();

            if (prePurchase.status === "active") {
                Alert.alert(
                    "Subscription active",
                    "Your SAPO subscription is already active on this account.",
                );
                return;
            }

            if (
                isPendingSubscriptionReconciliation(prePurchase.status) ||
                prePurchase.observedActive
            ) {
                Alert.alert("Subscription pending", SUBSCRIPTION_SYNC_PENDING_MESSAGE);
                return;
            }

            const customerInfo = await runRevenueCatActionForUser(
                userId,
                async () => {
                    if (subscriptionPackage) {
                        return (await Purchases.purchasePackage(subscriptionPackage)).customerInfo;
                    }

                    if (subscriptionProduct) {
                        return (await Purchases.purchaseStoreProduct(subscriptionProduct))
                            .customerInfo;
                    }

                    return null;
                },
                isCurrentPurchase,
            );
            if (!customerInfo || !isCurrentPurchase()) {
                return;
            }

            const postPurchase = await reconcileRevenueCatCustomerInfo({
                userId,
                customerInfo,
                isCurrent: isCurrentPurchase,
                sessionChangedMessage: SUBSCRIPTION_SESSION_CHANGED_MESSAGE,
                devErrorContext: "Failed to reconcile subscription state after purchase",
                onHandledError: clearLinkedElsewhere,
            });
            if (postPurchase.type !== "completed") {
                return;
            }

            const offeringStore = useRevenueCatOfferingStore.getState();
            offeringStore.setLinkedElsewhereUser(null);
            offeringStore.requestIdentitySync();

            if (postPurchase.status === "active") {
                Alert.alert("Subscription active", "Your SAPO subscription is now active.");
                return;
            }

            if (postPurchase.error || isPendingSubscriptionReconciliation(postPurchase.status)) {
                Alert.alert("Purchase pending", SUBSCRIPTION_SYNC_PENDING_MESSAGE);
                return;
            }

            Alert.alert(
                "Purchase pending",
                "The purchase was completed but your subscription could not be verified yet. Please restore purchases from Settings.",
            );
        } catch (error) {
            if (!isCurrentPurchase()) {
                return;
            }

            if (isPurchaseCancelledError(error)) {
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
                console.warn("Purchase failed", error);
            }

            triggerErrorHaptic();
            Alert.alert("Purchase failed", PURCHASE_ERROR_MESSAGE);
        } finally {
            if (activePurchaseRef.current === purchaseOperation) {
                activePurchaseRef.current = null;
                if (mountedRef.current) {
                    setPurchasingUserId(null);
                }
            }
        }
    }, [isPurchaseBlocked, subscriptionPackage, subscriptionProduct, userId]);

    const handleSubscribePress = useCallback(() => {
        if (canSignInToSubscribe) {
            router.push(APP_ROUTES.AUTH);
        } else {
            void handleSubscribe();
        }
    }, [canSignInToSubscribe, handleSubscribe, router]);

    const handleOpenTermsOfUse = useCallback(() => {
        openExternalUrl(TERMS_OF_USE_URL);
    }, []);

    const handleOpenPrivacyPolicy = useCallback(() => {
        openExternalUrl(PRIVACY_POLICY_URL);
    }, []);

    const handleRetryPlanLoad = useCallback(() => {
        void useRevenueCatOfferingStore.getState().loadForUser(userId);
    }, [userId]);

    if (isWaitingForPlan) {
        return (
            <SettingsScrollView
                style={styles.container}
                contentContainerStyle={[styles.contentContainer, styles.loadStateContent]}
            >
                <ActivityIndicator color={settingsColors.primaryText} size="small" />
            </SettingsScrollView>
        );
    }

    if (hasPlanLoadError) {
        return (
            <SettingsScrollView
                style={styles.container}
                contentContainerStyle={[styles.contentContainer, styles.loadStateContent]}
            >
                <Text style={styles.loadErrorText}>Unable to load subscription options.</Text>
                <Pressable
                    accessibilityRole="button"
                    onPress={handleRetryPlanLoad}
                    style={({ pressed }) => [
                        styles.retryButton,
                        pressed && styles.retryButtonPressed,
                    ]}
                >
                    <Text style={styles.retryButtonText}>Try again</Text>
                </Pressable>
            </SettingsScrollView>
        );
    }

    return (
        <SettingsScrollView
            style={styles.container}
            contentContainerStyle={styles.contentContainer}
        >
            <SubscriptionPlanCard
                displayPrice={displayPrice}
                billingPeriodLabel={billingPeriodLabel}
                renewalPeriodLabel={renewalPeriodLabel}
                storeAccountLabel={STORE_ACCOUNT_LABEL}
                buttonLabel={buttonLabel}
                isPurchasing={isPurchasing}
                isSubscribeDisabled={isSubscribeDisabled}
                onSubscribe={handleSubscribePress}
                onOpenTermsOfUse={handleOpenTermsOfUse}
                onOpenPrivacyPolicy={handleOpenPrivacyPolicy}
            />
        </SettingsScrollView>
    );
}

const createStyles = ({ settingsColors }: AppTheme) =>
    StyleSheet.create({
        container: {
            flex: 1,
            backgroundColor: settingsColors.screenBackground,
        },
        contentContainer: {
            paddingHorizontal: SETTINGS_SCREEN_HORIZONTAL_PADDING,
            paddingBottom: SETTINGS_SCREEN_BOTTOM_PADDING,
        },
        loadStateContent: {
            alignItems: "center",
            gap: 14,
        },
        loadErrorText: {
            color: settingsColors.mutedText,
            fontSize: 14,
            lineHeight: 20,
            textAlign: "center",
        },
        retryButton: {
            minHeight: 40,
            justifyContent: "center",
            borderRadius: 10,
            paddingHorizontal: 18,
            backgroundColor: settingsColors.primaryText,
        },
        retryButtonPressed: {
            opacity: 0.78,
        },
        retryButtonText: {
            color: settingsColors.surface,
            fontSize: 14,
            lineHeight: 20,
            fontWeight: "600",
        },
    });
