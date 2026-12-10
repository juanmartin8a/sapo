import { NonRetryableError, type WorkId } from "@convex-dev/workpool";
import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { revenueCatPool } from "../../lib/workpool";
import { deleteRevenueCatCustomer, RevenueCatApiError } from "./revenueCatApi";
import { syncUserSubscriptionFromRevenueCat, userExistsInBetterAuth } from "./sync";

const MAX_DELETE_BATCHES_PER_RUN = 25;

export async function prepareUserAccountDeletionHandler(
    ctx: ActionCtx,
    args: { user_id: string; attempt_id: string }
): Promise<null> {
    await ctx.runMutation(internal.subscriptions.beginPreparingUserDeletion, {
        user_id: args.user_id,
        attempt_id: args.attempt_id,
    });

    // Best-effort refresh so active billing-period usage is up to date before freezing.
    // Never let a transient RevenueCat outage trap a user from deleting their account.
    try {
        await syncUserSubscriptionFromRevenueCat(ctx, {
            user_id: args.user_id,
            clear_activating: true,
            allow_during_preparing: true,
            skip_user_exists_check: true,
        });
    } catch (error) {
        console.warn(
            JSON.stringify({
                event: "user_deletion_pre_sync_warning",
                user_id: args.user_id,
                error: error instanceof Error ? error.message : String(error),
            })
        );
    }

    return null;
}

export async function queueDeletedUserDataCleanupHandler(
    ctx: ActionCtx,
    args: { user_id: string }
): Promise<null> {
    await ctx.runMutation(internal.subscriptions.queueUserDeletionCleanup, {
        user_id: args.user_id,
    });
    return null;
}

export async function cleanupDeletedUserHandler(
    ctx: ActionCtx,
    args: { user_id: string }
): Promise<null> {
    const deletion = await ctx.runQuery(internal.subscriptions.getUserDeletionByUserId, {
        user_id: args.user_id,
    });
    if (!deletion || deletion.status !== "pending_cleanup") {
        return null;
    }

    if (await userExistsInBetterAuth(ctx, args.user_id)) {
        throw new NonRetryableError("Refusing cleanup while Better Auth user still exists");
    }

    let done = false;
    for (let batch = 0; batch < MAX_DELETE_BATCHES_PER_RUN; batch += 1) {
        const result = await ctx.runMutation(
            internal.subscriptions.deleteUserSubscriptionDataBatch,
            {
                user_id: deletion.user_id,
                revenuecat_app_user_id: deletion.revenuecat_app_user_id,
            }
        );
        if (result.done) {
            done = true;
            break;
        }
    }

    if (!done) {
        await ctx.runMutation(internal.subscriptions.queueUserDeletionCleanup, {
            user_id: deletion.user_id,
        });
        return null;
    }

    try {
        await deleteRevenueCatCustomer(deletion.revenuecat_app_user_id);
    } catch (error) {
        if (error instanceof RevenueCatApiError && !error.retryable) {
            throw new NonRetryableError(error.message);
        }
        throw error;
    }

    await ctx.runMutation(internal.subscriptions.completeUserDeletion, {
        user_id: deletion.user_id,
    });

    return null;
}

export async function processPendingUserDeletionsHandler(ctx: ActionCtx): Promise<null> {
    const actionable = await ctx.runQuery(internal.subscriptions.listActionableUserDeletions, {
        limit: 25,
        now_ms: Date.now(),
    });

    for (const stale of actionable.expired_preparing) {
        const stillExists = await userExistsInBetterAuth(ctx, stale.user_id);
        if (stillExists) {
            await ctx.runMutation(internal.subscriptions.abortPreparingUserDeletion, {
                user_id: stale.user_id,
                attempt_id: stale.attempt_id,
            });
        } else {
            await ctx.runMutation(internal.subscriptions.queueUserDeletionCleanup, {
                user_id: stale.user_id,
            });
        }
    }

    for (const pending of actionable.pending_cleanup) {
        if (pending.cleanup_work_id) {
            const workStatus = await revenueCatPool.status(
                ctx,
                pending.cleanup_work_id as WorkId
            );
            if (workStatus.state !== "finished") {
                continue;
            }
        }

        await ctx.runMutation(internal.subscriptions.queueUserDeletionCleanup, {
            user_id: pending.user_id,
        });
    }

    return null;
}
