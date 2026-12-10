import { NonRetryableError } from "@convex-dev/workpool";
import { components, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { SUBSCRIPTION_ACTIVATION_RETRY_DELAYS_MS } from "../../constants/subscriptions";
import { revenueCatPool } from "../../lib/workpool";
import { formatErrorMessage } from "../valueParsing";
import { getRevenueCatOnDemandSyncAfterMs } from "./config";
import {
    fetchCustomerSubscriptionSnapshot,
    hasActivePolyglotAccess,
    RevenueCatApiError,
} from "./revenueCatApi";

const ACTIVE_WEBHOOK_TYPES = new Set([
    "INITIAL_PURCHASE",
    "RENEWAL",
    "PRODUCT_CHANGE",
    "SUBSCRIPTION_EXTENDED",
    "UNCANCELLATION",
]);

const CLEAR_ACTIVATING_WEBHOOK_TYPES = new Set([
    "EXPIRATION",
    "CANCELLATION",
    "BILLING_ISSUE",
    "SUBSCRIPTION_PAUSED",
]);

export async function userExistsInBetterAuth(ctx: ActionCtx, userId: string): Promise<boolean> {
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "_id", value: userId }],
    });
    return user !== null;
}

export async function syncUserSubscriptionFromRevenueCat(
    ctx: ActionCtx,
    args: {
        user_id: string;
        expects_active?: boolean;
        clear_activating?: boolean;
        allow_during_preparing?: boolean;
        skip_user_exists_check?: boolean;
        wrap_non_retryable?: boolean;
    }
) {
    if (!args.skip_user_exists_check && !(await userExistsInBetterAuth(ctx, args.user_id))) {
        return { status: "user_missing" as const, subscription: null };
    }

    const existing = await ctx.runQuery(internal.subscriptions.getSubscriptionByUserId, {
        user_id: args.user_id,
    });
    const revenueCatAppUserId = existing?.revenuecat_app_user_id ?? args.user_id;
    const syncedAtMs = Date.now();

    let snapshot;
    try {
        snapshot = await fetchCustomerSubscriptionSnapshot(revenueCatAppUserId, syncedAtMs);
    } catch (error) {
        if (args.wrap_non_retryable && error instanceof RevenueCatApiError && !error.retryable) {
            throw new NonRetryableError(error.message);
        }
        throw error;
    }

    const applied = await ctx.runMutation(internal.subscriptions.applySubscriptionSnapshot, {
        user_id: args.user_id,
        revenuecat_app_user_id: revenueCatAppUserId,
        synced_at_ms: syncedAtMs,
        snapshot,
        set_activating_if_inactive: args.expects_active === true,
        clear_activating: args.clear_activating === true,
        allow_during_preparing: args.allow_during_preparing === true,
    });

    if (
        applied.status === "applied" &&
        applied.started_activating &&
        !snapshot.has_active_subscription &&
        args.expects_active === true
    ) {
        const expectedActivatingUntilMs = applied.subscription?.activating_until_ms;
        await revenueCatPool.enqueueAction(
            ctx,
            internal.subscriptionsWorkers.retryActivation,
            {
                user_id: args.user_id,
                attempt: 0,
                ...(expectedActivatingUntilMs !== undefined
                    ? { expected_activating_until_ms: expectedActivatingUntilMs }
                    : {}),
            },
            {
                runAfter: SUBSCRIPTION_ACTIVATION_RETRY_DELAYS_MS[0],
                retry: false,
            }
        );
    }

    return {
        status: applied.status,
        subscription: applied.subscription,
    };
}

export async function retryActivationHandler(
    ctx: ActionCtx,
    args: { user_id: string; attempt: number; expected_activating_until_ms?: number }
): Promise<null> {
    const existing = await ctx.runQuery(internal.subscriptions.getSubscriptionByUserId, {
        user_id: args.user_id,
    });
    const nowMs = Date.now();

    if (
        !existing ||
        hasActivePolyglotAccess(existing, nowMs) ||
        typeof existing.activating_until_ms !== "number"
    ) {
        return null;
    }

    const expectedActivatingUntilMs =
        args.expected_activating_until_ms ?? existing.activating_until_ms;

    if (existing.activating_until_ms <= nowMs) {
        await ctx.runMutation(internal.subscriptions.clearActivatingState, {
            user_id: args.user_id,
            expected_activating_until_ms: expectedActivatingUntilMs,
        });
        return null;
    }

    try {
        const result = await syncUserSubscriptionFromRevenueCat(ctx, {
            user_id: args.user_id,
            expects_active: false,
            clear_activating: false,
        });

        if (result.status === "user_missing" || result.status === "deletion_in_progress") {
            return null;
        }

        if (result.subscription && hasActivePolyglotAccess(result.subscription, Date.now())) {
            return null;
        }
    } catch (error) {
        if (error instanceof RevenueCatApiError && !error.retryable) {
            await ctx.runMutation(internal.subscriptions.clearActivatingState, {
                user_id: args.user_id,
                expected_activating_until_ms: expectedActivatingUntilMs,
            });
            return null;
        }
        console.warn("Transient error during activation retry:", formatErrorMessage(error));
    }

    const nextAttempt = args.attempt + 1;
    if (nextAttempt < SUBSCRIPTION_ACTIVATION_RETRY_DELAYS_MS.length) {
        await revenueCatPool.enqueueAction(
            ctx,
            internal.subscriptionsWorkers.retryActivation,
            {
                user_id: args.user_id,
                attempt: nextAttempt,
                expected_activating_until_ms: expectedActivatingUntilMs,
            },
            {
                runAfter: SUBSCRIPTION_ACTIVATION_RETRY_DELAYS_MS[nextAttempt],
                retry: false,
            }
        );
    } else {
        await ctx.runMutation(internal.subscriptions.clearActivatingState, {
            user_id: args.user_id,
            expected_activating_until_ms: expectedActivatingUntilMs,
        });
    }

    return null;
}

export async function processWebhookEventHandler(
    ctx: ActionCtx,
    args: { event_doc_id: Id<"webhook_events"> }
): Promise<null> {
    const event = await ctx.runQuery(internal.subscriptions.getWebhookEventById, {
        event_doc_id: args.event_doc_id,
    });

    if (!event || event.status !== "pending") {
        return null;
    }

    if (event.target_user_ids.length === 0) {
        await ctx.runMutation(internal.subscriptions.updateWebhookEventStatus, {
            event_doc_id: event._id,
            status: "ignored",
        });
        return null;
    }

    const processedSet = new Set(event.processed_user_ids);
    const expectsActive = ACTIVE_WEBHOOK_TYPES.has(event.event_type);
    const clearActivating = CLEAR_ACTIVATING_WEBHOOK_TYPES.has(event.event_type);

    for (const userId of event.target_user_ids) {
        if (processedSet.has(userId)) {
            continue;
        }

        try {
            await syncUserSubscriptionFromRevenueCat(ctx, {
                user_id: userId,
                expects_active: expectsActive,
                clear_activating: clearActivating,
                wrap_non_retryable: true,
            });
        } catch (error) {
            await ctx.runMutation(internal.subscriptions.updateWebhookEventStatus, {
                event_doc_id: event._id,
                status: "pending",
                processed_user_ids: Array.from(processedSet),
                last_error: formatErrorMessage(error),
            });
            throw error;
        }

        processedSet.add(userId);
    }

    await ctx.runMutation(internal.subscriptions.updateWebhookEventStatus, {
        event_doc_id: event._id,
        status: "processed",
        processed_user_ids: Array.from(processedSet),
    });

    return null;
}

export async function reconcileSubscriptionForUsage(
    ctx: ActionCtx,
    userId: string
): Promise<
    | { ok: true }
    | { ok: false; reason: "deletion_in_progress" | "subscription_required" | "sync_failed" }
> {
    const nowMs = Date.now();
    const { deletion_in_progress, subscription } = await ctx.runQuery(
        internal.subscriptions.getUserAccessSnapshot,
        { user_id: userId, now_ms: nowMs }
    );

    if (deletion_in_progress) {
        return { ok: false, reason: "deletion_in_progress" };
    }

    const freshnessWindowMs = getRevenueCatOnDemandSyncAfterMs();

    if (subscription && hasActivePolyglotAccess(subscription, nowMs)) {
        if (nowMs - subscription.last_synced_at_ms >= freshnessWindowMs) {
            await ctx
                .runMutation(internal.subscriptions.claimAndEnqueueSwrSubscriptionSync, {
                    user_id: userId,
                    freshness_window_ms: freshnessWindowMs,
                })
                .catch((error) => {
                    console.warn("Failed to enqueue background SWR subscription sync:", error);
                });
        }
        return { ok: true };
    }

    if (
        subscription &&
        !subscription.has_active_subscription &&
        nowMs - subscription.last_synced_at_ms < freshnessWindowMs
    ) {
        return { ok: false, reason: "subscription_required" };
    }

    try {
        const synced = await syncUserSubscriptionFromRevenueCat(ctx, {
            user_id: userId,
            clear_activating: false,
            skip_user_exists_check: true,
        });

        if (synced.status === "deletion_in_progress") {
            return { ok: false, reason: "deletion_in_progress" };
        }

        if (synced.subscription && hasActivePolyglotAccess(synced.subscription, Date.now())) {
            return { ok: true };
        }

        return { ok: false, reason: "subscription_required" };
    } catch (error) {
        console.warn("On-demand RevenueCat sync failed during usage check:", error);
        return { ok: false, reason: "sync_failed" };
    }
}
