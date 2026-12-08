import type { AuthStatus } from "@/utils/auth";
import type { SubscriptionStatus } from "@/stores/subscriptionStatusStore";

export type OnlineAccessBlockReason =
    | "checking"
    | "activating"
    | "sign-in"
    | "subscription-required";

export function getOnlineAccessBlockReason(
    authStatus: AuthStatus,
    hasActiveSubscription: boolean | null,
    isActivating: boolean
): OnlineAccessBlockReason | null {
    if (authStatus === "checking") return "checking";
    if (authStatus === "signed_out") return "sign-in";
    if (hasActiveSubscription === true) return null;
    if (isActivating) return "activating";
    return hasActiveSubscription === null ? "checking" : "subscription-required";
}

export function getEffectiveSubscriptionStatus(args: {
    authStatus: AuthStatus;
    userId: string | null;
    subscriptionUserId: string | null;
    hasActiveSubscription: boolean | null;
}) {
    if (args.authStatus === "checking") {
        return args.userId !== null && args.subscriptionUserId === args.userId
            ? args.hasActiveSubscription
            : null;
    }

    if (args.authStatus !== "authenticated") {
        return false;
    }

    return args.subscriptionUserId === args.userId
        ? args.hasActiveSubscription
        : null;
}

export function isSubscriptionConfirmedInactive(args: {
    authStatus: AuthStatus;
    userId: string | null;
    subscriptionUserId: string | null;
    subscriptionStatus: SubscriptionStatus;
}) {
    return args.authStatus === "authenticated" &&
        args.userId !== null &&
        args.subscriptionUserId === args.userId &&
        args.subscriptionStatus === "inactive";
}
