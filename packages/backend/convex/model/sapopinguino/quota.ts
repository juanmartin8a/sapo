import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import {
    SUBSCRIPTION_QUOTA_ERROR_CODES,
    SUBSCRIPTION_REQUIRED_MESSAGE,
    type SubscriptionUsageOperation,
} from "../../constants/subscriptions";
import type { AuthenticatedHttpContext } from "../../lib/httpAuth";
import { jsonResponse } from "../http/responses";
import { reconcileSubscriptionForUsage } from "../subscriptions/sync";
import { parseSapopinguinoRequest, type ParsedSapopinguinoRequest } from "./input";

type ResponseHeadersFactory = (request: Request) => Headers;

type QuotaStreamControls = {
    signal: AbortSignal;
    abort: () => void;
    ensureQuotaCharged: () => Promise<boolean>;
    hasChargedQuota: () => boolean;
    enqueueText: (text: string) => boolean;
};

function quotaJsonErrorHeaders(
    request: Request,
    getResponseHeaders: ResponseHeadersFactory
): Headers {
    const headers = getResponseHeaders(request);
    headers.set("Content-Type", "application/json; charset=utf-8");
    headers.set("Cache-Control", "no-store");
    headers.delete("Connection");
    headers.delete("X-Accel-Buffering");
    return headers;
}

function buildQuotaErrorResponse(
    request: Request,
    reason: string,
    getResponseHeaders: ResponseHeadersFactory,
    retryAfterMs?: number
): Response {
    const headersFactory = (req: Request) => quotaJsonErrorHeaders(req, getResponseHeaders);

    switch (reason) {
        case "subscription_required":
            return jsonResponse(
                request,
                403,
                {
                    error: SUBSCRIPTION_QUOTA_ERROR_CODES.SUBSCRIPTION_REQUIRED,
                    message: SUBSCRIPTION_REQUIRED_MESSAGE,
                },
                headersFactory
            );
        case "deletion_in_progress":
            return jsonResponse(
                request,
                409,
                {
                    error: SUBSCRIPTION_QUOTA_ERROR_CODES.USER_DELETION_IN_PROGRESS,
                    message: "Account deletion is in progress.",
                },
                headersFactory
            );
        case "input_limit_exceeded":
            return jsonResponse(
                request,
                429,
                {
                    error: SUBSCRIPTION_QUOTA_ERROR_CODES.INPUT_LIMIT_EXCEEDED,
                    message: "Input limit reached.",
                },
                headersFactory
            );
        case "monthly_limit_exceeded":
            return jsonResponse(
                request,
                429,
                {
                    error: SUBSCRIPTION_QUOTA_ERROR_CODES.MONTHLY_LIMIT_EXCEEDED,
                    message: "Quota limit reached.",
                },
                headersFactory
            );
        case "request_rate_limited": {
            const extraHeaders: Record<string, string> = {};
            if (typeof retryAfterMs === "number" && retryAfterMs > 0) {
                extraHeaders["Retry-After"] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
            }
            return jsonResponse(
                request,
                429,
                {
                    error: SUBSCRIPTION_QUOTA_ERROR_CODES.REQUEST_RATE_LIMITED,
                    message: "Too many requests. Please wait a moment and try again.",
                },
                headersFactory,
                extraHeaders
            );
        }
        case "duplicate_req_id":
            return jsonResponse(request, 409, { error: "duplicate_req_id" }, headersFactory);
        case "invalid_input":
            return jsonResponse(request, 400, { error: "invalid_input" }, headersFactory);
        default:
            return jsonResponse(
                request,
                503,
                { error: "service_unavailable", message: "Please try again in a moment." },
                headersFactory
            );
    }
}

export async function prepareAndReserveSapopinguinoQuota(
    ctx: ActionCtx,
    request: Request,
    auth: AuthenticatedHttpContext,
    options: {
        operation: SubscriptionUsageOperation;
        allowPipelineOptions: boolean;
        getResponseHeaders: ResponseHeadersFactory;
    }
): Promise<
    | {
          ok: true;
          parsed: ParsedSapopinguinoRequest;
          reservationId: Id<"usage_reservations">;
      }
    | { ok: false; response: Response }
> {
    const parsedResult = await parseSapopinguinoRequest(request, {
        allowPipelineOptions: options.allowPipelineOptions,
    });
    if (!parsedResult.ok) {
        return {
            ok: false,
            response: jsonResponse(
                request,
                parsedResult.status,
                { error: parsedResult.status === 413 ? "payload_too_large" : "invalid_body" },
                (req) => quotaJsonErrorHeaders(req, options.getResponseHeaders)
            ),
        };
    }

    try {
        const access = await reconcileSubscriptionForUsage(ctx, auth.userId);
        if (!access.ok) {
            return {
                ok: false,
                response: buildQuotaErrorResponse(
                    request,
                    access.reason,
                    options.getResponseHeaders
                ),
            };
        }

        const charCount = Array.from(parsedResult.data.userInput).length;
        const reservation = await ctx.runMutation(internal.subscriptions.reserveQuotaUsage, {
            user_id: auth.userId,
            req_id: parsedResult.data.streamId,
            operation: options.operation,
            input_char_count: charCount,
        });

        if (!reservation.ok) {
            return {
                ok: false,
                response: buildQuotaErrorResponse(
                    request,
                    reservation.reason,
                    options.getResponseHeaders,
                    "retry_after_ms" in reservation ? reservation.retry_after_ms : undefined
                ),
            };
        }

        return {
            ok: true,
            parsed: parsedResult.data,
            reservationId: reservation.reservation_id,
        };
    } catch (error) {
        console.error("Failed to prepare Sapopinguino request:", error);
        return {
            ok: false,
            response: buildQuotaErrorResponse(
                request,
                "service_unavailable",
                options.getResponseHeaders
            ),
        };
    }
}

export function createQuotaReadableStream(
    ctx: ActionCtx,
    request: Request,
    args: {
        reservationId: Id<"usage_reservations">;
        onUnexpectedError: (enqueueText: (text: string) => boolean) => void;
        run: (controls: QuotaStreamControls) => Promise<void>;
    }
): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const upstream = new AbortController();
    let hasChargedQuota = false;
    let released = false;
    let runPromise: Promise<void> | null = null;

    const releaseIfUncharged = async () => {
        if (hasChargedQuota || released) {
            return;
        }
        released = true;
        await ctx
            .runMutation(internal.subscriptions.releaseQuotaUsage, {
                reservation_id: args.reservationId,
            })
            .catch((error) => {
                console.error("Failed to release quota reservation:", error);
            });
    };

    const ensureQuotaCharged = async (): Promise<boolean> => {
        if (upstream.signal.aborted) {
            return false;
        }
        if (hasChargedQuota) {
            return true;
        }

        try {
            const result = await ctx.runMutation(internal.subscriptions.chargeQuotaUsage, {
                reservation_id: args.reservationId,
            });
            if (result.charged) {
                hasChargedQuota = true;
                return true;
            }
            return false;
        } catch (error) {
            console.error("Failed to charge quota reservation:", error);
            return false;
        }
    };

    const onRequestAbort = () => upstream.abort();

    return new ReadableStream<Uint8Array>({
        start(controller) {
            if (request.signal.aborted) {
                upstream.abort();
            } else {
                request.signal.addEventListener("abort", onRequestAbort, { once: true });
            }

            const enqueueText = (text: string): boolean => {
                if (upstream.signal.aborted) {
                    return false;
                }
                try {
                    controller.enqueue(encoder.encode(text));
                    return true;
                } catch {
                    return false;
                }
            };

            runPromise = (async () => {
                try {
                    await args.run({
                        signal: upstream.signal,
                        abort: () => upstream.abort(),
                        ensureQuotaCharged,
                        hasChargedQuota: () => hasChargedQuota,
                        enqueueText,
                    });
                } catch (error) {
                    if (!upstream.signal.aborted) {
                        console.error("Sapopinguino stream error:", error);
                        args.onUnexpectedError(enqueueText);
                    }
                } finally {
                    await releaseIfUncharged();
                    request.signal.removeEventListener("abort", onRequestAbort);
                    upstream.abort();
                    try {
                        controller.close();
                    } catch {
                        // Stream may already be closed or errored by client disconnect.
                    }
                }
            })();
        },
        async cancel() {
            upstream.abort();
            if (runPromise) {
                await runPromise.catch(() => null);
            } else {
                await releaseIfUncharged();
            }
        },
    });
}
