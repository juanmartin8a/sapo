import { components } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import type { Id } from "../../subscriptions/_generated/dataModel";
import {
    SUBSCRIPTION_QUOTA_ERROR_CODES,
    type SubscriptionUsageOperation,
} from "../../constants/subscriptions";

export type SapopinguinoQuotaOperation = SubscriptionUsageOperation;
export type SapopinguinoQuotaOutcome = "completed" | "failed";

type UntypedMutationRunner = {
    runMutation: (mutation: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

const subscriptionsWebhook = components.subscriptions.webhook as Record<string, unknown>;

type ReserveSapopinguinoQuotaResult =
    | {
          status: "reserved";
          usageEventId: Id<"usage_events">;
      }
    | {
          status: "blocked";
          httpStatus: 403 | 409 | 429;
          reason: string;
      }
    | {
          status: "error";
      };

function logUnexpectedQuotaTransition(event: string, result: unknown) {
    console.error(
        JSON.stringify({
            event,
            result,
        })
    );
}

export function buildSapopinguinoQuotaRequestId(
    operation: SapopinguinoQuotaOperation,
    streamId: string
) {
    return `${operation}:${streamId}`;
}

export function resolveSapopinguinoInputCharacterCount(input: string) {
    // Request preparation already extracted the user text from the transport payload.
    return Array.from(input).length;
}

export async function reserveSapopinguinoQuota(
    ctx: ActionCtx,
    args: {
        userId: string;
        operation: SapopinguinoQuotaOperation;
        input: string;
        streamId: string;
    }
): Promise<ReserveSapopinguinoQuotaResult> {
    const inputCharCount = resolveSapopinguinoInputCharacterCount(args.input);
    const nowMs = Date.now();
    const mutationRunner = ctx as ActionCtx & UntypedMutationRunner;

    let reservationResult:
        | {
              allowed: true;
              usage_event_id: Id<"usage_events">;
          }
        | {
              allowed: false;
              reason: string;
          };

    try {
        reservationResult = (await mutationRunner.runMutation(
            subscriptionsWebhook.reserveSubscriptionQuotaUsage,
            {
                req_id: buildSapopinguinoQuotaRequestId(args.operation, args.streamId),
                user_id: args.userId,
                operation: args.operation,
                input_char_count: inputCharCount,
                now_ms: nowMs,
            }
        )) as typeof reservationResult;
    } catch (error) {
        console.error("Failed to reserve sapopinguino quota:", error);

        return {
            status: "error",
        };
    }

    if (!reservationResult.allowed) {
        const httpStatus =
            reservationResult.reason === SUBSCRIPTION_QUOTA_ERROR_CODES.SUBSCRIPTION_REQUIRED
                ? 403
                : reservationResult.reason === "duplicate_req_id" ||
                    reservationResult.reason === SUBSCRIPTION_QUOTA_ERROR_CODES.USER_DELETION_IN_PROGRESS
                  ? 409
                  : 429;

        return {
            status: "blocked",
            httpStatus,
            reason: reservationResult.reason,
        };
    }

    return {
        status: "reserved",
        usageEventId: reservationResult.usage_event_id,
    };
}

export async function chargeSapopinguinoQuota(
    ctx: ActionCtx,
    usageEventId: Id<"usage_events">
) {
    const mutationRunner = ctx as ActionCtx & UntypedMutationRunner;
    const result = (await mutationRunner.runMutation(subscriptionsWebhook.chargeSubscriptionQuotaUsage, {
        usage_event_id: usageEventId,
        now_ms: Date.now(),
    })) as { status: string };

    if (result.status === "charged" || result.status === "already_charged") {
        return true;
    }

    logUnexpectedQuotaTransition("sapopinguino_quota_charge_unexpected_state", result);
    return false;
}

export async function finalizeSapopinguinoQuota(
    ctx: ActionCtx,
    args: {
        usageEventId: Id<"usage_events">;
        outcome: SapopinguinoQuotaOutcome;
        logContext: string;
    }
) {
    const mutationRunner = ctx as ActionCtx & UntypedMutationRunner;

    try {
        const result = (await mutationRunner.runMutation(
            args.outcome === "completed"
                ? subscriptionsWebhook.completeSubscriptionQuotaUsage
                : subscriptionsWebhook.markSubscriptionQuotaUsageFailed,
            {
                usage_event_id: args.usageEventId,
                now_ms: Date.now(),
            }
        )) as { status: string };

        if (result.status === args.outcome) {
            return true;
        }

        logUnexpectedQuotaTransition("sapopinguino_quota_finalize_unexpected_state", result);
    } catch (error) {
        console.error(`Failed to finalize ${args.logContext} quota:`, error);
    }

    return false;
}
