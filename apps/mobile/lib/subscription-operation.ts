import { Alert } from "react-native";
import type { CustomerInfo } from "react-native-purchases";

import {
    SUBSCRIPTION_DELETION_IN_PROGRESS_ALERT_TITLE,
    SUBSCRIPTION_DELETION_IN_PROGRESS_MESSAGE,
    SUBSCRIPTION_SESSION_CHANGED_ALERT_TITLE,
} from "@/constants/subscription";
import { triggerWarningHaptic } from "@/lib/haptics";
import { getRevenueCatSubscriptionState } from "@/lib/revenuecat";
import {
    isSubscriptionReconciliationAuthMismatch,
    isSubscriptionReconciliationDeletionInProgress,
    reconcileObservedSubscriptionState,
    type SubscriptionReconciliationStatus,
} from "@/lib/subscription-reconciliation";
import useSubscriptionStatusStore from "@/stores/subscriptionStatusStore";

type ReconciledCustomerInfoOutcome =
    | { type: "stale" }
    | { type: "handled-error" }
    | {
          type: "completed";
          observedActive: boolean;
          status: SubscriptionReconciliationStatus | null;
          error: unknown;
      };

export async function reconcileRevenueCatCustomerInfo(options: {
    userId: string;
    customerInfo: CustomerInfo;
    isCurrent: () => boolean;
    forceRefreshWhenInactive?: boolean;
    sessionChangedMessage: string;
    devErrorContext: string;
    onHandledError?: () => void;
}): Promise<ReconciledCustomerInfoOutcome> {
    const { isActive: observedActive, fingerprint } = getRevenueCatSubscriptionState(
        options.customerInfo,
    );

    let status: SubscriptionReconciliationStatus | null = null;
    let error: unknown = null;

    try {
        const storeState = useSubscriptionStatusStore.getState();
        const shouldForceRefresh =
            Boolean(options.forceRefreshWhenInactive) &&
            !observedActive &&
            storeState.userId === options.userId &&
            storeState.hasActiveSubscription === true;

        const result = await reconcileObservedSubscriptionState({
            userId: options.userId,
            observedActive,
            refresh: shouldForceRefresh,
            observationKey: fingerprint,
        });

        if (!options.isCurrent()) {
            return { type: "stale" };
        }

        status = result.status;
    } catch (caughtError) {
        if (!options.isCurrent()) {
            return { type: "stale" };
        }

        error = caughtError;

        if (__DEV__) {
            console.warn(options.devErrorContext, caughtError);
        }
    }

    if (isSubscriptionReconciliationDeletionInProgress(error)) {
        options.onHandledError?.();
        triggerWarningHaptic();
        Alert.alert(
            SUBSCRIPTION_DELETION_IN_PROGRESS_ALERT_TITLE,
            SUBSCRIPTION_DELETION_IN_PROGRESS_MESSAGE,
        );
        return { type: "handled-error" };
    }

    if (isSubscriptionReconciliationAuthMismatch(error)) {
        options.onHandledError?.();
        triggerWarningHaptic();
        Alert.alert(SUBSCRIPTION_SESSION_CHANGED_ALERT_TITLE, options.sessionChangedMessage);
        return { type: "handled-error" };
    }

    return {
        type: "completed",
        observedActive,
        status,
        error,
    };
}
