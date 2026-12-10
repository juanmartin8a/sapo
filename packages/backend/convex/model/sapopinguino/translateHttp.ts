import type { ActionCtx } from "../../_generated/server";
import {
    KEEP_ALIVE_CONNECTION,
    POST_OPTIONS_METHODS,
    SAPOPINGUINO_STREAM_CACHE_CONTROL,
} from "../../constants/http";
import {
    SAPOPINGUINO_SSE_EVENTS,
    STREAM_END_MARKER,
    STREAM_ERROR_MARKER,
} from "../../constants/sapopinguino";
import { SUBSCRIPTION_USAGE_OPERATIONS } from "../../constants/subscriptions";
import type { AuthenticatedHttpContext } from "../../lib/httpAuth";
import { buildCorsResponseHeaders } from "../http/cors";
import { handleCorsOptionsRequest } from "../http/responses";
import { streamCloudflareAI } from "./cloudflareAi";
import { createQuotaReadableStream, prepareAndReserveSapopinguinoQuota } from "./quota";

type SapopinguinoSSEEvent =
    (typeof SAPOPINGUINO_SSE_EVENTS)[keyof typeof SAPOPINGUINO_SSE_EVENTS];

export function translateResponseHeaders(request: Request): Headers {
    return buildCorsResponseHeaders(request, {
        contentType: "text/event-stream; charset=utf-8",
        cacheControl: SAPOPINGUINO_STREAM_CACHE_CONTROL,
        allowedMethods: POST_OPTIONS_METHODS,
        extraHeaders: {
            Connection: KEEP_ALIVE_CONNECTION,
            "X-Accel-Buffering": "no",
        },
    });
}

export function formatSSEEvent(event: SapopinguinoSSEEvent, data: string): string {
    const lines = data.split(/\r\n|\r|\n/);
    return [`event: ${event}`, ...lines.map((line) => `data: ${line}`), "", ""].join("\n");
}

export async function handleSapopinguinoTranslateOptions(
    _ctx: ActionCtx,
    request: Request
): Promise<Response> {
    return handleCorsOptionsRequest(request, translateResponseHeaders);
}

export async function handleSapopinguinoTranslate(
    ctx: ActionCtx,
    request: Request,
    auth: AuthenticatedHttpContext
): Promise<Response> {
    const prepared = await prepareAndReserveSapopinguinoQuota(ctx, request, auth, {
        operation: SUBSCRIPTION_USAGE_OPERATIONS.TRANSLATE,
        allowPipelineOptions: false,
        getResponseHeaders: translateResponseHeaders,
    });
    if (!prepared.ok) {
        return prepared.response;
    }

    const stream = createQuotaReadableStream(ctx, request, {
        reservationId: prepared.reservationId,
        onUnexpectedError: (enqueueText) => {
            enqueueText(formatSSEEvent(SAPOPINGUINO_SSE_EVENTS.ERROR, STREAM_ERROR_MARKER));
        },
        run: async ({ signal, abort, ensureQuotaCharged, hasChargedQuota, enqueueText }) => {
            for await (const delta of streamCloudflareAI({
                input: prepared.parsed.payload,
                operation: "translate",
                signal,
            })) {
                if (delta.length === 0) {
                    continue;
                }

                if (!(await ensureQuotaCharged())) {
                    enqueueText(formatSSEEvent(SAPOPINGUINO_SSE_EVENTS.ERROR, STREAM_ERROR_MARKER));
                    return;
                }

                if (!enqueueText(formatSSEEvent(SAPOPINGUINO_SSE_EVENTS.TOKEN, delta))) {
                    abort();
                    return;
                }
            }

            if (hasChargedQuota()) {
                enqueueText(formatSSEEvent(SAPOPINGUINO_SSE_EVENTS.DONE, STREAM_END_MARKER));
            } else {
                enqueueText(formatSSEEvent(SAPOPINGUINO_SSE_EVENTS.ERROR, STREAM_ERROR_MARKER));
            }
        },
    });

    return new Response(stream, {
        status: 200,
        headers: translateResponseHeaders(request),
    });
}
