import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
    internalMutation,
    internalQuery,
    type MutationCtx,
    type QueryCtx,
} from "./_generated/server";
import {
    DEFAULT_SUBSCRIPTION_PLAN_LIMITS,
    FROZEN_QUOTA_PERIOD_RETENTION_MS,
    MAX_CONCURRENT_USAGE_REQUESTS,
    PENDING_ACTIVE_SIGNAL_TTL_MS,
    SUBSCRIPTION_PLAN_KEYS,
    SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS,
    SUBSCRIPTION_USAGE_OPERATIONS,
    USAGE_RESERVATION_RETENTION_MS,
    USAGE_RESERVATION_TTL_MS,
    USER_DELETION_PREPARING_TTL_MS,
    WEBHOOK_EVENT_RETENTION_MS,
} from "./constants/subscriptions";
import { rateLimiter } from "./lib/rateLimiter";
import { revenueCatPool } from "./lib/workpool";
import { buildQuotaPeriodKey, hasActivePolyglotAccess } from "./model/subscriptions/revenueCatApi";
import { formatErrorMessage } from "./model/valueParsing";

const EXPIRATION_CLAIM_BACKOFF_MS = 30 * 60 * 1000;
const SWR_SYNC_CLAIM_COOLDOWN_MS = 5 * 60 * 1000;

const planKeyValidator = v.literal(SUBSCRIPTION_PLAN_KEYS.POLYGLOT);
const environmentValidator = v.union(v.literal("PRODUCTION"), v.literal("SANDBOX"));
const operationValidator = v.union(
    v.literal(SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE),
    v.literal(SUBSCRIPTION_USAGE_OPERATIONS.RESPELL)
);

const subscriptionSummaryValidator = v.object({
    user_id: v.string(),
    plan_key: v.union(planKeyValidator, v.null()),
    has_active_subscription: v.boolean(),
    revenuecat_app_user_id: v.string(),
    access_expires_at_ms: v.optional(v.number()),
    activating_until_ms: v.optional(v.number()),
    last_synced_at_ms: v.number(),
});

const snapshotValidator = v.union(
    v.object({
        has_active_subscription: v.literal(true),
        plan_key: planKeyValidator,
        store: v.string(),
        store_subscription_id: v.string(),
        environment: environmentValidator,
        period_start_at_ms: v.number(),
        period_end_at_ms: v.number(),
        access_expires_at_ms: v.number(),
    }),
    v.object({
        has_active_subscription: v.literal(false),
        plan_key: v.null(),
    })
);

function toSubscriptionSummary(doc: {
    user_id: string;
    plan_key: "polyglot" | null;
    has_active_subscription: boolean;
    revenuecat_app_user_id: string;
    access_expires_at_ms?: number;
    activating_until_ms?: number;
    last_synced_at_ms: number;
}) {
    return {
        user_id: doc.user_id,
        plan_key: doc.plan_key,
        has_active_subscription: doc.has_active_subscription,
        revenuecat_app_user_id: doc.revenuecat_app_user_id,
        ...(doc.access_expires_at_ms !== undefined
            ? { access_expires_at_ms: doc.access_expires_at_ms }
            : {}),
        ...(doc.activating_until_ms !== undefined
            ? { activating_until_ms: doc.activating_until_ms }
            : {}),
        last_synced_at_ms: doc.last_synced_at_ms,
    };
}

async function isDeletionBlockingUser(
    ctx: Pick<QueryCtx | MutationCtx, "db">,
    userId: string,
    nowMs: number
): Promise<boolean> {
    const deletion = await ctx.db
        .query("user_deletions")
        .withIndex("by_user_id", (q) => q.eq("user_id", userId))
        .first();

    if (!deletion) {
        return false;
    }

    if (deletion.status === "preparing") {
        return (
            typeof deletion.preparing_expires_at_ms === "number" &&
            deletion.preparing_expires_at_ms > nowMs
        );
    }

    return true;
}

export const getSubscriptionByUserId = internalQuery({
    args: { user_id: v.string() },
    returns: v.union(v.null(), subscriptionSummaryValidator),
    handler: async (ctx, args) => {
        const doc = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();
        return doc ? toSubscriptionSummary(doc) : null;
    },
});

export const getUserAccessSnapshot = internalQuery({
    args: { user_id: v.string(), now_ms: v.number() },
    returns: v.object({
        deletion_in_progress: v.boolean(),
        subscription: v.union(v.null(), subscriptionSummaryValidator),
    }),
    handler: async (ctx, args) => {
        const [deletionInProgress, subscription] = await Promise.all([
            isDeletionBlockingUser(ctx, args.user_id, args.now_ms),
            ctx.db
                .query("subscriptions")
                .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
                .first(),
        ]);

        return {
            deletion_in_progress: deletionInProgress,
            subscription: subscription ? toSubscriptionSummary(subscription) : null,
        };
    },
});

export const applySubscriptionSnapshot = internalMutation({
    args: {
        user_id: v.string(),
        revenuecat_app_user_id: v.string(),
        synced_at_ms: v.number(),
        snapshot: snapshotValidator,
        set_activating_if_inactive: v.optional(v.boolean()),
        clear_activating: v.optional(v.boolean()),
        allow_during_preparing: v.optional(v.boolean()),
    },
    returns: v.object({
        status: v.union(
            v.literal("applied"),
            v.literal("stale"),
            v.literal("deletion_in_progress")
        ),
        started_activating: v.boolean(),
        subscription: v.union(v.null(), subscriptionSummaryValidator),
    }),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const deletion = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (deletion) {
            const isPreparingAllowed =
                args.allow_during_preparing === true && deletion.status === "preparing";
            const isExpiredPreparing =
                deletion.status === "preparing" &&
                (deletion.preparing_expires_at_ms ?? 0) <= nowMs;
            if (!isPreparingAllowed && !isExpiredPreparing) {
                return {
                    status: "deletion_in_progress" as const,
                    started_activating: false,
                    subscription: null,
                };
            }
        }

        const existing = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (existing && args.synced_at_ms < existing.last_synced_at_ms) {
            return {
                status: "stale" as const,
                started_activating: false,
                subscription: toSubscriptionSummary(existing),
            };
        }

        const nextSyncedAtMs = Math.max(args.synced_at_ms, existing?.last_synced_at_ms ?? 0);

        if (args.snapshot.has_active_subscription) {
            const snap = args.snapshot;
            const nextDoc = {
                user_id: args.user_id,
                plan_key: SUBSCRIPTION_PLAN_KEYS.POLYGLOT,
                has_active_subscription: true,
                revenuecat_app_user_id: args.revenuecat_app_user_id,
                store: snap.store,
                store_subscription_id: snap.store_subscription_id,
                environment: snap.environment,
                period_start_at_ms: snap.period_start_at_ms,
                period_end_at_ms: snap.period_end_at_ms,
                access_expires_at_ms: snap.access_expires_at_ms,
                expiration_check_at_ms:
                    snap.access_expires_at_ms + SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS,
                last_synced_at_ms: nextSyncedAtMs,
                updated_at_ms: nowMs,
            };

            if (existing) {
                await ctx.db.replace("subscriptions", existing._id, nextDoc);
            } else {
                await ctx.db.insert("subscriptions", nextDoc);
            }

            // Ensure or reclaim quota period by period_key (anti-abuse preservation).
            const effectivePeriodEndAtMs = Math.max(snap.period_end_at_ms, snap.access_expires_at_ms);
            const periodKey = buildQuotaPeriodKey({
                environment: snap.environment,
                store: snap.store,
                store_subscription_id: snap.store_subscription_id,
                period_start_at_ms: snap.period_start_at_ms,
            });
            const existingPeriod = await ctx.db
                .query("quota_periods")
                .withIndex("by_period_key", (q) => q.eq("period_key", periodKey))
                .first();

            if (existingPeriod) {
                await ctx.db.patch("quota_periods", existingPeriod._id, {
                    user_id: args.user_id,
                    period_end_at_ms: Math.max(
                        existingPeriod.period_end_at_ms,
                        effectivePeriodEndAtMs
                    ),
                    frozen_at_ms: undefined,
                    updated_at_ms: nowMs,
                });
            } else {
                await ctx.db.insert("quota_periods", {
                    period_key: periodKey,
                    user_id: args.user_id,
                    period_end_at_ms: effectivePeriodEndAtMs,
                    translate_used_chars: 0,
                    respell_used_chars: 0,
                    updated_at_ms: nowMs,
                });
            }

            return {
                status: "applied" as const,
                started_activating: false,
                subscription: toSubscriptionSummary(nextDoc),
            };
        }

        const existingActivating =
            typeof existing?.activating_until_ms === "number" &&
            existing.activating_until_ms > nowMs
                ? existing.activating_until_ms
                : undefined;

        const nextActivatingUntilMs = args.set_activating_if_inactive
            ? (existingActivating ?? nowMs + PENDING_ACTIVE_SIGNAL_TTL_MS)
            : args.clear_activating
              ? undefined
              : existingActivating;

        const nextInactiveDoc = {
            user_id: args.user_id,
            plan_key: null,
            has_active_subscription: false,
            revenuecat_app_user_id: args.revenuecat_app_user_id,
            ...(nextActivatingUntilMs !== undefined
                ? { activating_until_ms: nextActivatingUntilMs }
                : {}),
            last_synced_at_ms: nextSyncedAtMs,
            updated_at_ms: nowMs,
        };

        if (existing) {
            await ctx.db.replace("subscriptions", existing._id, nextInactiveDoc);
        } else {
            await ctx.db.insert("subscriptions", nextInactiveDoc);
        }

        return {
            status: "applied" as const,
            started_activating:
                nextActivatingUntilMs !== undefined && existingActivating === undefined,
            subscription: toSubscriptionSummary(nextInactiveDoc),
        };
    },
});

export const clearActivatingState = internalMutation({
    args: {
        user_id: v.string(),
        expected_activating_until_ms: v.optional(v.number()),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const existing = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (!existing || existing.has_active_subscription || existing.activating_until_ms === undefined) {
            return null;
        }

        if (
            args.expected_activating_until_ms !== undefined &&
            existing.activating_until_ms > nowMs &&
            existing.activating_until_ms > args.expected_activating_until_ms
        ) {
            return null;
        }

        await ctx.db.patch("subscriptions", existing._id, {
            activating_until_ms: undefined,
            updated_at_ms: nowMs,
        });
        return null;
    },
});

export const claimAndEnqueueSwrSubscriptionSync = internalMutation({
    args: {
        user_id: v.string(),
        freshness_window_ms: v.number(),
    },
    returns: v.boolean(),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const existing = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (
            !existing ||
            !existing.has_active_subscription ||
            nowMs - existing.last_synced_at_ms < args.freshness_window_ms
        ) {
            return false;
        }

        if (
            typeof existing.swr_sync_claimed_until_ms === "number" &&
            existing.swr_sync_claimed_until_ms > nowMs
        ) {
            return false;
        }

        await ctx.db.patch("subscriptions", existing._id, {
            swr_sync_claimed_until_ms: nowMs + SWR_SYNC_CLAIM_COOLDOWN_MS,
            updated_at_ms: nowMs,
        });

        await revenueCatPool.enqueueAction(
            ctx,
            internal.subscriptionsWorkers.syncSubscriptionAction,
            { user_id: args.user_id }
        );

        return true;
    },
});

export const deactivateOrphanedSubscription = internalMutation({
    args: { user_id: v.string() },
    returns: v.null(),
    handler: async (ctx, args) => {
        const existing = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (!existing || !existing.has_active_subscription) {
            return null;
        }

        await ctx.db.patch("subscriptions", existing._id, {
            plan_key: null,
            has_active_subscription: false,
            expiration_check_at_ms: undefined,
            activating_until_ms: undefined,
            updated_at_ms: Date.now(),
        });
        return null;
    },
});

export const claimAndEnqueueExpiredSubscriptions = internalMutation({
    args: { limit: v.number() },
    returns: v.number(),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const safeLimit = Math.max(1, Math.min(100, Math.floor(args.limit)));
        const dueDocs = await ctx.db
            .query("subscriptions")
            .withIndex("by_active_expiration_check", (q) =>
                q
                    .eq("has_active_subscription", true)
                    .gt("expiration_check_at_ms", 0)
                    .lte("expiration_check_at_ms", nowMs)
            )
            .take(safeLimit);

        if (dueDocs.length === 0) {
            return 0;
        }

        const nextCheckAtMs = nowMs + EXPIRATION_CLAIM_BACKOFF_MS;
        for (const doc of dueDocs) {
            await ctx.db.patch("subscriptions", doc._id, {
                expiration_check_at_ms: nextCheckAtMs,
                updated_at_ms: nowMs,
            });
        }

        await revenueCatPool.enqueueActionBatch(
            ctx,
            internal.subscriptionsWorkers.syncSubscriptionAction,
            dueDocs.map((doc) => ({ user_id: doc.user_id, clear_activating: true }))
        );

        return dueDocs.length;
    },
});

export const reserveQuotaUsage = internalMutation({
    args: {
        user_id: v.string(),
        req_id: v.string(),
        operation: operationValidator,
        input_char_count: v.number(),
    },
    returns: v.union(
        v.object({
            ok: v.literal(true),
            reservation_id: v.id("usage_reservations"),
        }),
        v.object({
            ok: v.literal(false),
            reason: v.union(
                v.literal("invalid_input"),
                v.literal("deletion_in_progress"),
                v.literal("subscription_required"),
                v.literal("input_limit_exceeded"),
                v.literal("duplicate_req_id"),
                v.literal("request_rate_limited"),
                v.literal("monthly_limit_exceeded")
            ),
            retry_after_ms: v.optional(v.number()),
        })
    ),
    handler: async (ctx, args) => {
        const chars = args.input_char_count;
        if (!Number.isFinite(chars) || !Number.isSafeInteger(chars) || chars <= 0) {
            return { ok: false as const, reason: "invalid_input" as const };
        }

        const nowMs = Date.now();
        if (await isDeletionBlockingUser(ctx, args.user_id, nowMs)) {
            return { ok: false as const, reason: "deletion_in_progress" as const };
        }

        const subscription = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (
            !subscription ||
            subscription.plan_key !== SUBSCRIPTION_PLAN_KEYS.POLYGLOT ||
            !hasActivePolyglotAccess(subscription, nowMs) ||
            !subscription.store ||
            !subscription.store_subscription_id ||
            !subscription.environment ||
            typeof subscription.period_start_at_ms !== "number" ||
            typeof subscription.period_end_at_ms !== "number"
        ) {
            return { ok: false as const, reason: "subscription_required" as const };
        }

        const limits = DEFAULT_SUBSCRIPTION_PLAN_LIMITS[subscription.plan_key];
        const inputLimit =
            args.operation === SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE
                ? limits.translate_input_char_limit
                : limits.respell_input_char_limit;
        if (chars > inputLimit) {
            return { ok: false as const, reason: "input_limit_exceeded" as const };
        }

        const duplicate = await ctx.db
            .query("usage_reservations")
            .withIndex("by_user_id_and_req_id", (q) =>
                q.eq("user_id", args.user_id).eq("req_id", args.req_id)
            )
            .first();
        if (duplicate) {
            return { ok: false as const, reason: "duplicate_req_id" as const };
        }

        const rateLimit = await rateLimiter.limit(ctx, "aiUsage", { key: args.user_id });
        if (!rateLimit.ok) {
            return {
                ok: false as const,
                reason: "request_rate_limited" as const,
                ...(typeof rateLimit.retryAfter === "number"
                    ? { retry_after_ms: rateLimit.retryAfter }
                    : {}),
            };
        }

        const liveCutoffMs = nowMs - USAGE_RESERVATION_TTL_MS;
        const activeInFlight = await ctx.db
            .query("usage_reservations")
            .withIndex("by_user_id_and_status_and_created_at_ms", (q) =>
                q
                    .eq("user_id", args.user_id)
                    .eq("status", "reserved")
                    .gte("created_at_ms", liveCutoffMs)
            )
            .take(MAX_CONCURRENT_USAGE_REQUESTS);

        if (activeInFlight.length >= MAX_CONCURRENT_USAGE_REQUESTS) {
            return { ok: false as const, reason: "request_rate_limited" as const };
        }

        const periodKey = buildQuotaPeriodKey({
            environment: subscription.environment,
            store: subscription.store,
            store_subscription_id: subscription.store_subscription_id,
            period_start_at_ms: subscription.period_start_at_ms,
        });

        const existingPeriod = await ctx.db
            .query("quota_periods")
            .withIndex("by_period_key", (q) => q.eq("period_key", periodKey))
            .first();

        let translateUsedChars = 0;
        let respellUsedChars = 0;
        if (existingPeriod) {
            translateUsedChars = existingPeriod.translate_used_chars;
            respellUsedChars = existingPeriod.respell_used_chars;
        } else {
            await ctx.db.insert("quota_periods", {
                period_key: periodKey,
                user_id: args.user_id,
                period_end_at_ms: subscription.period_end_at_ms,
                translate_used_chars: 0,
                respell_used_chars: 0,
                updated_at_ms: nowMs,
            });
        }

        const livePeriodReservations = await ctx.db
            .query("usage_reservations")
            .withIndex("by_period_key_and_status_and_created_at_ms", (q) =>
                q
                    .eq("period_key", periodKey)
                    .eq("status", "reserved")
                    .gte("created_at_ms", liveCutoffMs)
            )
            .take(100);

        const reservedChars = livePeriodReservations
            .filter((row) => row.operation === args.operation)
            .reduce((sum, row) => sum + row.chars, 0);

        const usedChars =
            args.operation === SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE
                ? translateUsedChars
                : respellUsedChars;
        const monthlyLimit =
            args.operation === SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE
                ? limits.translate_monthly_char_limit
                : limits.respell_monthly_char_limit;

        if (usedChars + reservedChars + chars > monthlyLimit) {
            return { ok: false as const, reason: "monthly_limit_exceeded" as const };
        }

        const reservationId = await ctx.db.insert("usage_reservations", {
            user_id: args.user_id,
            req_id: args.req_id,
            period_key: periodKey,
            operation: args.operation,
            chars,
            status: "reserved",
            created_at_ms: nowMs,
            updated_at_ms: nowMs,
        });

        return { ok: true as const, reservation_id: reservationId };
    },
});

export const chargeQuotaUsage = internalMutation({
    args: {
        reservation_id: v.id("usage_reservations"),
    },
    returns: v.object({ charged: v.boolean() }),
    handler: async (ctx, args) => {
        const reservation = await ctx.db.get("usage_reservations", args.reservation_id);
        if (!reservation) {
            return { charged: false };
        }
        if (reservation.status === "charged") {
            return { charged: true };
        }
        if (reservation.status !== "reserved") {
            return { charged: false };
        }

        const period = await ctx.db
            .query("quota_periods")
            .withIndex("by_period_key", (q) => q.eq("period_key", reservation.period_key))
            .first();
        if (!period) {
            return { charged: false };
        }

        const nowMs = Date.now();
        if (reservation.operation === SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE) {
            await ctx.db.patch("quota_periods", period._id, {
                translate_used_chars: period.translate_used_chars + reservation.chars,
                updated_at_ms: nowMs,
            });
        } else {
            await ctx.db.patch("quota_periods", period._id, {
                respell_used_chars: period.respell_used_chars + reservation.chars,
                updated_at_ms: nowMs,
            });
        }

        await ctx.db.patch("usage_reservations", reservation._id, {
            status: "charged",
            updated_at_ms: nowMs,
        });

        return { charged: true };
    },
});

export const releaseQuotaUsage = internalMutation({
    args: {
        reservation_id: v.id("usage_reservations"),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const reservation = await ctx.db.get("usage_reservations", args.reservation_id);
        if (!reservation || reservation.status !== "reserved") {
            return null;
        }

        await ctx.db.patch("usage_reservations", reservation._id, {
            status: "released",
            updated_at_ms: Date.now(),
        });
        return null;
    },
});

export const ingestAndEnqueueWebhookEvent = internalMutation({
    args: {
        event_id: v.string(),
        event_type: v.string(),
        environment: environmentValidator,
        target_user_ids: v.array(v.string()),
    },
    returns: v.object({
        status: v.union(v.literal("duplicate"), v.literal("ignored"), v.literal("inserted")),
    }),
    handler: async (ctx, args) => {
        const existing = await ctx.db
            .query("webhook_events")
            .withIndex("by_event_id", (q) => q.eq("event_id", args.event_id))
            .first();

        if (existing) {
            return { status: "duplicate" as const };
        }

        const nowMs = Date.now();
        const eligibleUserIds: string[] = [];
        for (const userId of args.target_user_ids) {
            if (!(await isDeletionBlockingUser(ctx, userId, nowMs))) {
                eligibleUserIds.push(userId);
            }
        }

        if (eligibleUserIds.length === 0) {
            return { status: "ignored" as const };
        }

        const eventDocId = await ctx.db.insert("webhook_events", {
            event_id: args.event_id,
            event_type: args.event_type,
            environment: args.environment,
            target_user_ids: eligibleUserIds,
            processed_user_ids: [],
            status: "pending",
            updated_at_ms: nowMs,
        });

        for (const userId of eligibleUserIds) {
            await ctx.db.insert("webhook_event_users", {
                event_doc_id: eventDocId,
                user_id: userId,
            });
        }

        // Enqueue atomically in the same transaction so webhook events can never be orphaned in "pending".
        await revenueCatPool.enqueueAction(
            ctx,
            internal.subscriptionsWorkers.processWebhookEvent,
            { event_doc_id: eventDocId },
            {
                retry: { maxAttempts: 8, initialBackoffMs: 10_000, base: 3 },
                context: { event_doc_id: eventDocId },
                onComplete: internal.subscriptionsWorkers.onWebhookProcessingComplete,
            }
        );

        return { status: "inserted" as const };
    },
});

export const getWebhookEventById = internalQuery({
    args: { event_doc_id: v.id("webhook_events") },
    returns: v.union(
        v.null(),
        v.object({
            _id: v.id("webhook_events"),
            event_type: v.string(),
            target_user_ids: v.array(v.string()),
            processed_user_ids: v.array(v.string()),
            status: v.union(
                v.literal("pending"),
                v.literal("processed"),
                v.literal("ignored"),
                v.literal("dead_letter")
            ),
        })
    ),
    handler: async (ctx, args) => {
        const doc = await ctx.db.get("webhook_events", args.event_doc_id);
        if (!doc) {
            return null;
        }
        return {
            _id: doc._id,
            event_type: doc.event_type,
            target_user_ids: doc.target_user_ids,
            processed_user_ids: doc.processed_user_ids,
            status: doc.status,
        };
    },
});

export const updateWebhookEventStatus = internalMutation({
    args: {
        event_doc_id: v.id("webhook_events"),
        status: v.union(
            v.literal("pending"),
            v.literal("processed"),
            v.literal("ignored"),
            v.literal("dead_letter")
        ),
        processed_user_ids: v.optional(v.array(v.string())),
        last_error: v.optional(v.string()),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const doc = await ctx.db.get("webhook_events", args.event_doc_id);
        if (!doc) {
            return null;
        }

        await ctx.db.patch("webhook_events", doc._id, {
            status: args.status,
            ...(args.processed_user_ids !== undefined
                ? { processed_user_ids: args.processed_user_ids }
                : {}),
            last_error: args.last_error,
            updated_at_ms: Date.now(),
        });
        return null;
    },
});

export const beginPreparingUserDeletion = internalMutation({
    args: {
        user_id: v.string(),
        attempt_id: v.string(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const existing = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (existing) {
            if (existing.status === "pending_cleanup" || existing.status === "dead_letter") {
                throw new Error("Account deletion cleanup is already queued");
            }
            if (
                existing.status === "preparing" &&
                typeof existing.preparing_expires_at_ms === "number" &&
                existing.preparing_expires_at_ms > nowMs &&
                existing.attempt_id !== args.attempt_id
            ) {
                throw new Error("Account deletion is already in progress");
            }
        }

        const subscription = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();
        const revenueCatAppUserId = subscription?.revenuecat_app_user_id ?? args.user_id;

        const nextRecord = {
            user_id: args.user_id,
            revenuecat_app_user_id: revenueCatAppUserId,
            attempt_id: args.attempt_id,
            status: "preparing" as const,
            preparing_expires_at_ms: nowMs + USER_DELETION_PREPARING_TTL_MS,
            updated_at_ms: nowMs,
        };

        if (existing) {
            await ctx.db.replace("user_deletions", existing._id, nextRecord);
        } else {
            await ctx.db.insert("user_deletions", nextRecord);
        }

        return null;
    },
});

export const abortPreparingUserDeletion = internalMutation({
    args: {
        user_id: v.string(),
        attempt_id: v.string(),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const existing = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        if (
            existing &&
            existing.status === "preparing" &&
            existing.attempt_id === args.attempt_id
        ) {
            await ctx.db.delete("user_deletions", existing._id);
        }

        return null;
    },
});

export const queueUserDeletionCleanup = internalMutation({
    args: { user_id: v.string() },
    returns: v.null(),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const existing = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        const workId = await revenueCatPool.enqueueAction(
            ctx,
            internal.subscriptionsWorkers.cleanupDeletedUser,
            { user_id: args.user_id },
            {
                retry: { maxAttempts: 8, initialBackoffMs: 10_000, base: 3 },
                context: { user_id: args.user_id },
                onComplete: internal.subscriptionsWorkers.onUserDeletionComplete,
            }
        );

        if (existing) {
            await ctx.db.patch("user_deletions", existing._id, {
                status: "pending_cleanup",
                cleanup_work_id: workId,
                preparing_expires_at_ms: undefined,
                last_error: undefined,
                updated_at_ms: nowMs,
            });
            return null;
        }

        const subscription = await ctx.db
            .query("subscriptions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();

        await ctx.db.insert("user_deletions", {
            user_id: args.user_id,
            revenuecat_app_user_id: subscription?.revenuecat_app_user_id ?? args.user_id,
            attempt_id: "after_delete",
            status: "pending_cleanup",
            cleanup_work_id: workId,
            updated_at_ms: nowMs,
        });

        return null;
    },
});

export const getUserDeletionByUserId = internalQuery({
    args: { user_id: v.string() },
    returns: v.union(
        v.null(),
        v.object({
            user_id: v.string(),
            revenuecat_app_user_id: v.string(),
            status: v.union(
                v.literal("preparing"),
                v.literal("pending_cleanup"),
                v.literal("dead_letter")
            ),
        })
    ),
    handler: async (ctx, args) => {
        const doc = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();
        if (!doc) {
            return null;
        }
        return {
            user_id: doc.user_id,
            revenuecat_app_user_id: doc.revenuecat_app_user_id,
            status: doc.status,
        };
    },
});

export const listActionableUserDeletions = internalQuery({
    args: { limit: v.number(), now_ms: v.number() },
    returns: v.object({
        pending_cleanup: v.array(
            v.object({
                user_id: v.string(),
                cleanup_work_id: v.optional(v.string()),
            })
        ),
        expired_preparing: v.array(
            v.object({ user_id: v.string(), attempt_id: v.string() })
        ),
    }),
    handler: async (ctx, args) => {
        const safeLimit = Math.max(1, Math.min(50, Math.floor(args.limit)));

        const pending = await ctx.db
            .query("user_deletions")
            .withIndex("by_status_and_updated_at_ms", (q) => q.eq("status", "pending_cleanup"))
            .take(safeLimit);

        const preparing = await ctx.db
            .query("user_deletions")
            .withIndex("by_status_and_updated_at_ms", (q) => q.eq("status", "preparing"))
            .take(safeLimit);

        const expiredPreparing = preparing
            .filter((row) => (row.preparing_expires_at_ms ?? 0) <= args.now_ms)
            .map((row) => ({ user_id: row.user_id, attempt_id: row.attempt_id }));

        return {
            pending_cleanup: pending.map((row) => ({
                user_id: row.user_id,
                ...(row.cleanup_work_id ? { cleanup_work_id: row.cleanup_work_id } : {}),
            })),
            expired_preparing: expiredPreparing,
        };
    },
});

export const deleteUserSubscriptionDataBatch = internalMutation({
    args: {
        user_id: v.string(),
        revenuecat_app_user_id: v.string(),
    },
    returns: v.object({ done: v.boolean() }),
    handler: async (ctx, args) => {
        const nowMs = Date.now();
        const BATCH_SIZE = 100;
        let hasMore = false;

        // 1. Delete usage_reservations
        const reservations = await ctx.db
            .query("usage_reservations")
            .withIndex("by_user_id_and_status_and_created_at_ms", (q) =>
                q.eq("user_id", args.user_id)
            )
            .take(BATCH_SIZE);
        for (const row of reservations) {
            await ctx.db.delete("usage_reservations", row._id);
        }
        if (reservations.length === BATCH_SIZE) {
            hasMore = true;
        }

        // 2. Prune/delete webhook_events matching BOTH user_id and revenuecat_app_user_id
        const idsToRemove = new Set([args.user_id, args.revenuecat_app_user_id]);
        const userLinksByEvent = new Map<Id<"webhook_events">, Id<"webhook_event_users">[]>();
        for (const lookupId of idsToRemove) {
            const links = await ctx.db
                .query("webhook_event_users")
                .withIndex("by_user_id", (q) => q.eq("user_id", lookupId))
                .take(BATCH_SIZE);
            for (const link of links) {
                const existingLinks = userLinksByEvent.get(link.event_doc_id);
                if (existingLinks) {
                    existingLinks.push(link._id);
                } else {
                    userLinksByEvent.set(link.event_doc_id, [link._id]);
                }
            }
            if (links.length === BATCH_SIZE) {
                hasMore = true;
            }
        }

        for (const [eventDocId, userLinkIds] of userLinksByEvent) {
            const eventDoc = await ctx.db.get("webhook_events", eventDocId);
            if (!eventDoc) {
                for (const linkId of userLinkIds) {
                    await ctx.db.delete("webhook_event_users", linkId);
                }
                continue;
            }

            const remainingTargets = eventDoc.target_user_ids.filter((id) => !idsToRemove.has(id));
            if (remainingTargets.length === 0) {
                const allLinks = await ctx.db
                    .query("webhook_event_users")
                    .withIndex("by_event_doc_id", (q) => q.eq("event_doc_id", eventDocId))
                    .take(BATCH_SIZE);
                if (allLinks.length === BATCH_SIZE) {
                    // Retain one user link as a pointer so the next batch rediscovers this event.
                    const keepLinkId = userLinkIds[0];
                    for (const link of allLinks) {
                        if (link._id !== keepLinkId) {
                            await ctx.db.delete("webhook_event_users", link._id);
                        }
                    }
                    hasMore = true;
                } else {
                    for (const link of allLinks) {
                        await ctx.db.delete("webhook_event_users", link._id);
                    }
                    await ctx.db.delete("webhook_events", eventDocId);
                }
            } else {
                for (const linkId of userLinkIds) {
                    await ctx.db.delete("webhook_event_users", linkId);
                }
                const remainingProcessed = eventDoc.processed_user_ids.filter(
                    (id) => !idsToRemove.has(id)
                );
                await ctx.db.patch("webhook_events", eventDocId, {
                    target_user_ids: remainingTargets,
                    processed_user_ids: remainingProcessed,
                    last_error: undefined,
                    updated_at_ms: nowMs,
                });
            }
        }

        // 3. Freeze active quota_periods (anti-abuse preservation) and delete expired ones
        const quotaPeriods = await ctx.db
            .query("quota_periods")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .take(BATCH_SIZE);
        for (const period of quotaPeriods) {
            if (period.period_end_at_ms > nowMs) {
                await ctx.db.patch("quota_periods", period._id, {
                    user_id: null,
                    frozen_at_ms: nowMs,
                    updated_at_ms: nowMs,
                });
            } else {
                await ctx.db.delete("quota_periods", period._id);
            }
        }
        if (quotaPeriods.length === BATCH_SIZE) {
            hasMore = true;
        }

        // 4. Once all child rows are cleared, delete subscription state
        if (!hasMore) {
            const subscription = await ctx.db
                .query("subscriptions")
                .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
                .first();
            if (subscription) {
                await ctx.db.delete("subscriptions", subscription._id);
            }
        }

        return { done: !hasMore };
    },
});

export const completeUserDeletion = internalMutation({
    args: { user_id: v.string() },
    returns: v.null(),
    handler: async (ctx, args) => {
        const doc = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();
        if (doc) {
            await ctx.db.delete("user_deletions", doc._id);
        }
        return null;
    },
});

export const markUserDeletionDeadLetter = internalMutation({
    args: {
        user_id: v.string(),
        work_id: v.optional(v.string()),
        last_error: v.string(),
    },
    returns: v.boolean(),
    handler: async (ctx, args) => {
        const doc = await ctx.db
            .query("user_deletions")
            .withIndex("by_user_id", (q) => q.eq("user_id", args.user_id))
            .first();
        if (!doc) {
            return false;
        }
        if (args.work_id !== undefined && doc.cleanup_work_id !== args.work_id) {
            return false;
        }
        await ctx.db.patch("user_deletions", doc._id, {
            status: "dead_letter",
            last_error: formatErrorMessage(args.last_error),
            updated_at_ms: Date.now(),
        });
        return true;
    },
});

export const purgeExpiredDataBatch = internalMutation({
    args: {},
    returns: v.object({ has_more: v.boolean() }),
    handler: async (ctx) => {
        const nowMs = Date.now();
        const RESERVATION_BATCH_SIZE = 150;
        const QUOTA_PERIOD_BATCH_SIZE = 100;
        const WEBHOOK_EVENT_BATCH_SIZE = 25;
        const WEBHOOK_LINK_BATCH_SIZE = 50;
        let hasMore = false;

        // 1. Usage reservations older than 24 hours
        const expiredReservations = await ctx.db
            .query("usage_reservations")
            .withIndex("by_created_at_ms", (q) =>
                q.lte("created_at_ms", nowMs - USAGE_RESERVATION_RETENTION_MS)
            )
            .take(RESERVATION_BATCH_SIZE);
        for (const row of expiredReservations) {
            await ctx.db.delete("usage_reservations", row._id);
        }
        if (expiredReservations.length === RESERVATION_BATCH_SIZE) {
            hasMore = true;
        }

        // 2. Quota periods (frozen or closed) ended more than 60 days ago
        const expiredQuotaPeriods = await ctx.db
            .query("quota_periods")
            .withIndex("by_period_end_at_ms", (q) =>
                q.lte("period_end_at_ms", nowMs - FROZEN_QUOTA_PERIOD_RETENTION_MS)
            )
            .take(QUOTA_PERIOD_BATCH_SIZE);
        for (const row of expiredQuotaPeriods) {
            await ctx.db.delete("quota_periods", row._id);
        }
        if (expiredQuotaPeriods.length === QUOTA_PERIOD_BATCH_SIZE) {
            hasMore = true;
        }

        // 3. Terminal webhook events older than 90 days
        const webhookCutoffMs = nowMs - WEBHOOK_EVENT_RETENTION_MS;
        for (const status of ["processed", "ignored", "dead_letter"] as const) {
            const events = await ctx.db
                .query("webhook_events")
                .withIndex("by_status_and_updated_at_ms", (q) =>
                    q.eq("status", status).lte("updated_at_ms", webhookCutoffMs)
                )
                .take(WEBHOOK_EVENT_BATCH_SIZE);
            for (const eventDoc of events) {
                const links = await ctx.db
                    .query("webhook_event_users")
                    .withIndex("by_event_doc_id", (q) => q.eq("event_doc_id", eventDoc._id))
                    .take(WEBHOOK_LINK_BATCH_SIZE);
                for (const link of links) {
                    await ctx.db.delete("webhook_event_users", link._id);
                }
                if (links.length === WEBHOOK_LINK_BATCH_SIZE) {
                    hasMore = true;
                } else {
                    await ctx.db.delete("webhook_events", eventDoc._id);
                }
            }
            if (events.length === WEBHOOK_EVENT_BATCH_SIZE) {
                hasMore = true;
            }
        }

        return { has_more: hasMore };
    },
});
