import {
    DEFAULT_SUBSCRIPTION_PLAN_LIMITS,
    type SubscriptionUsageOperation,
} from "@sapo/backend/constants/subscriptions";

export { SUBSCRIPTION_QUOTA_ERROR_CODES } from "@sapo/backend/constants/subscriptions";

export const SUBSCRIPTION_LINKED_ELSEWHERE_ALERT_TITLE = "Subscription linked elsewhere";
export const SUBSCRIPTION_SESSION_CHANGED_ALERT_TITLE = "Session changed";
export const SUBSCRIPTION_DELETION_IN_PROGRESS_ALERT_TITLE = "Account deletion in progress";
export const SUBSCRIPTION_DELETION_IN_PROGRESS_MESSAGE =
    "This account is currently being deleted.";

export const SUBSCRIPTION_PLAN_LIMITS = DEFAULT_SUBSCRIPTION_PLAN_LIMITS;

export type TransformationOperation = SubscriptionUsageOperation;

export type OnlineAction = TransformationOperation | "translate-and-respell";

export const ONLINE_ACTION_LABELS: Record<OnlineAction, string> = {
    translate: "online translation",
    respell: "online respelling",
    "translate-and-respell": "online translate & respell",
};

export function getOnlineAction(
    operation: TransformationOperation,
    translateThenRespell: boolean
): OnlineAction {
    return operation === "respell" && translateThenRespell ? "translate-and-respell" : operation;
}

export const SUBSCRIPTION_PLAN_DISPLAY_NAMES = {
    POLYGLOT: "Polyglot",
} as const;

export function getStoreAccountLabel(platform: string): string {
    if (platform === "android") {
        return "Google";
    }

    return platform === "ios" ? "Apple" : "store";
}

export function getSubscriptionLinkedElsewhereMessage(storeAccountLabel: string): string {
    return `This ${storeAccountLabel} account already has a S A P O subscription linked to another S A P O account. Please sign in to that account, or contact us for support at support@sapo.surf.`;
}
