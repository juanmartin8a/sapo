import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { SUBSCRIPTION_PLAN_KEYS, SUBSCRIPTION_USAGE_OPERATIONS } from "./constants/subscriptions";

const planKeyValidator = v.literal(SUBSCRIPTION_PLAN_KEYS.POLYGLOT);
const environmentValidator = v.union(v.literal("PRODUCTION"), v.literal("SANDBOX"));
const operationValidator = v.union(
    v.literal(SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE),
    v.literal(SUBSCRIPTION_USAGE_OPERATIONS.RESPELL)
);

export default defineSchema({
    subscriptions: defineTable({
        user_id: v.string(),
        plan_key: v.union(planKeyValidator, v.null()),
        has_active_subscription: v.boolean(),
        revenuecat_app_user_id: v.string(),
        store: v.optional(v.string()),
        store_subscription_id: v.optional(v.string()),
        environment: v.optional(environmentValidator),
        period_start_at_ms: v.optional(v.number()),
        period_end_at_ms: v.optional(v.number()),
        access_expires_at_ms: v.optional(v.number()),
        expiration_check_at_ms: v.optional(v.number()),
        activating_until_ms: v.optional(v.number()),
        swr_sync_claimed_until_ms: v.optional(v.number()),
        last_synced_at_ms: v.number(),
        updated_at_ms: v.number(),
    })
        .index("by_user_id", ["user_id"])
        .index("by_active_expiration_check", ["has_active_subscription", "expiration_check_at_ms"]),

    quota_periods: defineTable({
        period_key: v.string(),
        user_id: v.union(v.string(), v.null()),
        period_end_at_ms: v.number(),
        translate_used_chars: v.number(),
        respell_used_chars: v.number(),
        frozen_at_ms: v.optional(v.number()),
        updated_at_ms: v.number(),
    })
        .index("by_period_key", ["period_key"])
        .index("by_user_id", ["user_id"])
        .index("by_period_end_at_ms", ["period_end_at_ms"]),

    usage_reservations: defineTable({
        user_id: v.string(),
        req_id: v.string(),
        period_key: v.string(),
        operation: operationValidator,
        chars: v.number(),
        status: v.union(v.literal("reserved"), v.literal("charged"), v.literal("released")),
        created_at_ms: v.number(),
        updated_at_ms: v.number(),
    })
        .index("by_user_id_and_req_id", ["user_id", "req_id"])
        .index("by_user_id_and_status_and_created_at_ms", ["user_id", "status", "created_at_ms"])
        .index("by_period_key_and_status_and_created_at_ms", [
            "period_key",
            "status",
            "created_at_ms",
        ])
        .index("by_created_at_ms", ["created_at_ms"]),

    webhook_events: defineTable({
        event_id: v.string(),
        event_type: v.string(),
        environment: environmentValidator,
        target_user_ids: v.array(v.string()),
        processed_user_ids: v.array(v.string()),
        status: v.union(
            v.literal("pending"),
            v.literal("processed"),
            v.literal("ignored"),
            v.literal("dead_letter")
        ),
        last_error: v.optional(v.string()),
        updated_at_ms: v.number(),
    })
        .index("by_event_id", ["event_id"])
        .index("by_status_and_updated_at_ms", ["status", "updated_at_ms"]),

    webhook_event_users: defineTable({
        event_doc_id: v.id("webhook_events"),
        user_id: v.string(),
    })
        .index("by_user_id", ["user_id"])
        .index("by_event_doc_id", ["event_doc_id"]),

    user_deletions: defineTable({
        user_id: v.string(),
        revenuecat_app_user_id: v.string(),
        attempt_id: v.string(),
        status: v.union(
            v.literal("preparing"),
            v.literal("pending_cleanup"),
            v.literal("dead_letter")
        ),
        cleanup_work_id: v.optional(v.string()),
        preparing_expires_at_ms: v.optional(v.number()),
        last_error: v.optional(v.string()),
        updated_at_ms: v.number(),
    })
        .index("by_user_id", ["user_id"])
        .index("by_status_and_updated_at_ms", ["status", "updated_at_ms"]),
});
