import { v } from "convex/values";
import { query } from "./_generated/server";
import { SUBSCRIPTION_PLAN_KEYS } from "./constants/subscriptions";
import { getCurrentSubscriptionStatus as getCurrentSubscriptionStatusHandler } from "./model/subscriptions/status";

export const getCurrentSubscriptionStatus = query({
    args: {
        expected_user_id: v.string(),
    },
    returns: v.union(
        v.null(),
        v.object({
            user_id: v.string(),
            status: v.union(v.literal("active"), v.literal("activating"), v.literal("inactive")),
            has_active_subscription: v.boolean(),
            plan_key: v.union(v.literal(SUBSCRIPTION_PLAN_KEYS.POLYGLOT), v.null()),
            access_expires_at_ms: v.optional(v.number()),
        })
    ),
    handler: getCurrentSubscriptionStatusHandler,
});
