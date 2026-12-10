import type { ActionCtx } from "../../_generated/server";
import {
    KEEP_ALIVE_CONNECTION,
    POST_OPTIONS_METHODS,
    SAPOPINGUINO_STREAM_CACHE_CONTROL,
} from "../../constants/http";
import { STREAM_END_MARKER, STREAM_ERROR_MARKER } from "../../constants/sapopinguino";
import { SUBSCRIPTION_USAGE_OPERATIONS } from "../../constants/subscriptions";
import type { AuthenticatedHttpContext } from "../../lib/httpAuth";
import { buildCorsResponseHeaders } from "../http/cors";
import { handleCorsOptionsRequest } from "../http/responses";
import { isRecord } from "../valueParsing";
import { streamCloudflareAI } from "./cloudflareAi";
import { AUTO_DETECT_LANGUAGE, isSupportedLanguage, type SupportedLanguage } from "./input";
import { TokenParser, TranslationPreviewParser } from "./parsers";
import { createQuotaReadableStream, prepareAndReserveSapopinguinoQuota } from "./quota";

const MAX_PIPELINE_TRANSLATION_CHARS = 65_536;
const MAX_PIPELINE_RAW_JSON_CHARS = MAX_PIPELINE_TRANSLATION_CHARS * 6 + 1024;
const PIPELINE_KEEP_ALIVE_INTERVAL_MS = 10_000;

export function respellResponseHeaders(request: Request): Headers {
    return buildCorsResponseHeaders(request, {
        contentType: "text/plain; charset=utf-8",
        cacheControl: SAPOPINGUINO_STREAM_CACHE_CONTROL,
        allowedMethods: POST_OPTIONS_METHODS,
        extraHeaders: {
            Connection: KEEP_ALIVE_CONNECTION,
        },
    });
}

export async function handleSapopinguinoRespellOptions(
    _ctx: ActionCtx,
    request: Request
): Promise<Response> {
    return handleCorsOptionsRequest(request, respellResponseHeaders);
}

async function runTranslateStage(args: {
    payload: string;
    detectSourceLanguage: boolean;
    signal: AbortSignal;
    onPreviewDelta: (delta: string) => Promise<boolean>;
}): Promise<
    | { ok: true; translation: string; detectedSourceLanguage?: SupportedLanguage }
    | { ok: false; reason: "source_undetermined" | "aborted" }
> {
    const previewParser = args.detectSourceLanguage ? new TranslationPreviewParser() : null;
    let rawOutput = "";
    let translation = "";

    for await (const delta of streamCloudflareAI({
        input: args.payload,
        operation: "translate",
        pipelineTranslation: true,
        detectSourceLanguage: args.detectSourceLanguage,
        signal: args.signal,
    })) {
        if (previewParser) {
            rawOutput += delta;
            if (rawOutput.length > MAX_PIPELINE_RAW_JSON_CHARS) {
                throw new Error("Pipeline translation JSON exceeded maximum length");
            }

            const previewDelta = previewParser.consume(delta);
            if (previewDelta.length > 0) {
                translation += previewDelta;
                if (translation.length > MAX_PIPELINE_TRANSLATION_CHARS) {
                    throw new Error("Pipeline translation exceeded maximum length");
                }
                if (!(await args.onPreviewDelta(previewDelta))) {
                    return { ok: false, reason: "aborted" };
                }
            }
        } else {
            translation += delta;
            if (translation.length > MAX_PIPELINE_TRANSLATION_CHARS) {
                throw new Error("Pipeline translation exceeded maximum length");
            }
            if (delta.length > 0 && !(await args.onPreviewDelta(delta))) {
                return { ok: false, reason: "aborted" };
            }
        }
    }

    if (previewParser) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(rawOutput);
        } catch {
            throw new Error("Pipeline translation stage returned invalid JSON");
        }

        if (
            !isRecord(parsed) ||
            typeof parsed.detectedSourceLanguage !== "string" ||
            typeof parsed.translation !== "string"
        ) {
            throw new Error("Pipeline translation stage returned unexpected shape");
        }

        if (!isSupportedLanguage(parsed.detectedSourceLanguage)) {
            return { ok: false, reason: "source_undetermined" };
        }

        if (parsed.translation.trim().length === 0) {
            throw new Error("Pipeline translation stage returned empty output");
        }

        if (!previewParser.isSourceUnsupported() && parsed.translation !== translation) {
            throw new Error("Pipeline translation preview mismatch");
        }

        return {
            ok: true,
            translation: parsed.translation,
            detectedSourceLanguage: parsed.detectedSourceLanguage,
        };
    }

    if (translation.trim().length === 0) {
        throw new Error("Pipeline translation stage returned empty output");
    }

    return { ok: true, translation };
}

export async function handleSapopinguinoRespell(
    ctx: ActionCtx,
    request: Request,
    auth: AuthenticatedHttpContext
): Promise<Response> {
    const prepared = await prepareAndReserveSapopinguinoQuota(ctx, request, auth, {
        operation: SUBSCRIPTION_USAGE_OPERATIONS.RESPELL,
        allowPipelineOptions: true,
        getResponseHeaders: respellResponseHeaders,
    });
    if (!prepared.ok) {
        return prepared.response;
    }

    const { parsed, reservationId } = prepared;

    const stream = createQuotaReadableStream(ctx, request, {
        reservationId,
        onUnexpectedError: (enqueueText) => {
            enqueueText(`${STREAM_ERROR_MARKER}\n`);
        },
        run: async ({ signal, abort, ensureQuotaCharged, enqueueText }) => {
            const enqueueLine = (line: string) => enqueueText(`${line}\n`);
            const keepAlive = parsed.translateThenRespell
                ? setInterval(() => {
                      if (!enqueueText("\n")) {
                          abort();
                      }
                  }, PIPELINE_KEEP_ALIVE_INTERVAL_MS)
                : null;

            try {
                let respellInputPayload = parsed.payload;

                if (parsed.translateThenRespell) {
                    const needsDetection =
                        parsed.respellLanguage === "Source" &&
                        parsed.inputLanguage === AUTO_DETECT_LANGUAGE;

                    const stage1 = await runTranslateStage({
                        payload: parsed.payload,
                        detectSourceLanguage: needsDetection,
                        signal,
                        onPreviewDelta: async (value) => {
                            // Charge quota as soon as paid GPT-6 Luna output begins streaming.
                            if (!(await ensureQuotaCharged())) {
                                enqueueLine(STREAM_ERROR_MARKER);
                                return false;
                            }
                            if (
                                !enqueueLine(
                                    JSON.stringify({ type: "translation_preview", value })
                                )
                            ) {
                                abort();
                                return false;
                            }
                            return true;
                        },
                    });

                    if (!stage1.ok) {
                        if (stage1.reason === "source_undetermined") {
                            enqueueLine(JSON.stringify({ type: "source_undetermined" }));
                            enqueueLine(STREAM_ERROR_MARKER);
                        }
                        return;
                    }

                    const resolvedRespellTarget =
                        parsed.respellLanguage === "Source"
                            ? (stage1.detectedSourceLanguage ??
                              (parsed.inputLanguage === AUTO_DETECT_LANGUAGE
                                  ? null
                                  : parsed.inputLanguage))
                            : parsed.respellLanguage;

                    if (!resolvedRespellTarget) {
                        enqueueLine(JSON.stringify({ type: "source_undetermined" }));
                        enqueueLine(STREAM_ERROR_MARKER);
                        return;
                    }

                    if (!enqueueLine(JSON.stringify({ type: "respell_start" }))) {
                        abort();
                        return;
                    }

                    respellInputPayload = JSON.stringify({
                        input_language: parsed.targetLanguage,
                        target_language: resolvedRespellTarget,
                        input: stage1.translation,
                    });
                }

                const tokenParser = new TokenParser();
                for await (const delta of streamCloudflareAI({
                    input: respellInputPayload,
                    operation: "respell",
                    signal,
                })) {
                    const tokens = tokenParser.consume(delta);
                    if (tokens.length === 0) {
                        continue;
                    }

                    if (!(await ensureQuotaCharged())) {
                        enqueueLine(STREAM_ERROR_MARKER);
                        return;
                    }

                    for (const token of tokens) {
                        if (!enqueueLine(JSON.stringify(token))) {
                            abort();
                            return;
                        }
                    }
                }

                tokenParser.assertComplete();
                if (!(await ensureQuotaCharged())) {
                    enqueueLine(STREAM_ERROR_MARKER);
                    return;
                }

                enqueueLine(STREAM_END_MARKER);
            } finally {
                if (keepAlive !== null) {
                    clearInterval(keepAlive);
                }
            }
        },
    });

    return new Response(stream, {
        status: 200,
        headers: respellResponseHeaders(request),
    });
}
