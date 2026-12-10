import type { QueryCtx } from "../../_generated/server";
import { SUBSCRIPTION_PLAN_KEYS } from "../../constants/subscriptions";
import { resolveCurrentUser } from "../auth/auth";
import {
    getEffectiveAccessExpiresAtMs,
    hasActivePolyglotAccess,
    type SubscriptionAccessState,
} from "./revenueCatApi";

export function resolveCurrentSubscriptionStatus(
    state: SubscriptionAccessState | null | undefined,
    nowMs: number
) {
    const hasActiveSubscription = hasActivePolyglotAccess(state, nowMs);
    const isActivating =
        !hasActiveSubscription &&
        typeof state?.activating_until_ms === "number" &&
        state.activating_until_ms > nowMs;

    return {
        status: hasActiveSubscription
            ? ("active" as const)
            : isActivating
              ? ("activating" as const)
              : ("inactive" as const),
        has_active_subscription: hasActiveSubscription,
        plan_key: hasActiveSubscription ? SUBSCRIPTION_PLAN_KEYS.POLYGLOT : null,
    };
}

export async function getCurrentSubscriptionStatus(
    ctx: QueryCtx,
    args: { expected_user_id: string }
) {
    const auth = await resolveCurrentUser(ctx);
    if (!auth || auth.userId !== args.expected_user_id) {
        return null;
    }

    const subscription = await ctx.db
        .query("subscriptions")
        .withIndex("by_user_id", (q) => q.eq("user_id", auth.userId))
        .first();

    const status = resolveCurrentSubscriptionStatus(subscription, Date.now());
    const accessExpiresAtMs = status.has_active_subscription
        ? getEffectiveAccessExpiresAtMs(subscription)
        : null;

    return {
        user_id: auth.userId,
        ...status,
        ...(accessExpiresAtMs !== null ? { access_expires_at_ms: accessExpiresAtMs } : {}),
    };
}
