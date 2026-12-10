import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { revenueCatPool } from "./lib/workpool";
import { getRevenueCatReconciliationBatchLimit } from "./model/subscriptions/config";
import {
    cleanupDeletedUserHandler,
    prepareUserAccountDeletionHandler,
    processPendingUserDeletionsHandler,
    queueDeletedUserDataCleanupHandler,
} from "./model/subscriptions/deletion";
import {
    processWebhookEventHandler,
    retryActivationHandler,
    syncUserSubscriptionFromRevenueCat,
} from "./model/subscriptions/sync";

export const syncSubscriptionAction = internalAction({
    args: {
        user_id: v.string(),
        clear_activating: v.optional(v.boolean()),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
        const result = await syncUserSubscriptionFromRevenueCat(ctx, {
            user_id: args.user_id,
            clear_activating: args.clear_activating,
            wrap_non_retryable: true,
        });
        if (result.status === "user_missing") {
            await ctx.runMutation(internal.subscriptions.deactivateOrphanedSubscription, {
                user_id: args.user_id,
            });
        }
        return null;
    },
});

export const retryActivation = internalAction({
    args: {
        user_id: v.string(),
        attempt: v.number(),
    },
    returns: v.null(),
    handler: retryActivationHandler,
});

export const processWebhookEvent = internalAction({
    args: {
        event_doc_id: v.id("webhook_events"),
    },
    returns: v.null(),
    handler: processWebhookEventHandler,
});

export const onWebhookProcessingComplete = revenueCatPool.defineOnComplete({
    context: v.object({ event_doc_id: v.id("webhook_events") }),
    handler: async (ctx, { context, result }) => {
        if (result.kind === "failed") {
            await ctx.runMutation(internal.subscriptions.updateWebhookEventStatus, {
                event_doc_id: context.event_doc_id,
                status: "dead_letter",
                last_error: result.error.slice(0, 500),
            });
            console.error(
                JSON.stringify({
                    event: "revenuecat_webhook_dead_letter",
                    event_doc_id: context.event_doc_id,
                    error: result.error,
                })
            );
        }
    },
});

export const reconcileExpiredSubscriptions = internalAction({
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
        const limit = getRevenueCatReconciliationBatchLimit();
        await ctx.runMutation(internal.subscriptions.claimAndEnqueueExpiredSubscriptions, {
            limit,
        });
        return null;
    },
});

export const prepareUserAccountDeletion = internalAction({
    args: {
        user_id: v.string(),
        attempt_id: v.string(),
    },
    returns: v.null(),
    handler: prepareUserAccountDeletionHandler,
});

export const queueDeletedUserDataCleanup = internalAction({
    args: {
        user_id: v.string(),
    },
    returns: v.null(),
    handler: queueDeletedUserDataCleanupHandler,
});

export const cleanupDeletedUser = internalAction({
    args: {
        user_id: v.string(),
    },
    returns: v.null(),
    handler: cleanupDeletedUserHandler,
});

export const onUserDeletionComplete = revenueCatPool.defineOnComplete({
    context: v.object({ user_id: v.string() }),
    handler: async (ctx, { context, result }) => {
        if (result.kind === "failed") {
            await ctx.runMutation(internal.subscriptions.markUserDeletionDeadLetter, {
                user_id: context.user_id,
                last_error: result.error,
            });
            console.error(
                JSON.stringify({
                    event: "user_deletion_dead_letter",
                    user_id: context.user_id,
                    error: result.error,
                })
            );
        }
    },
});

export const processPendingUserDeletions = internalAction({
    args: {},
    returns: v.null(),
    handler: processPendingUserDeletionsHandler,
});

export const purgeExpiredSubscriptionData = internalAction({
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
        for (let pass = 0; pass < 10; pass += 1) {
            const result = await ctx.runMutation(internal.subscriptions.purgeExpiredDataBatch, {});
            if (!result.has_more) {
                break;
            }
        }
        return null;
    },
});
