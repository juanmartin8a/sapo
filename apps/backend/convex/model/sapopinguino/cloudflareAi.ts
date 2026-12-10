import respellSchema from "../../prompts/respell.schema.json";
import { SUPPORTED_LANGUAGES } from "./input";
import { respellPrompt, translatePrompt } from "./prompts.generated";

const AI_TOTAL_TIMEOUT_MS = 120_000;
const AI_STREAM_IDLE_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_TOKENS = 16_384;

type AIStreamEvent = {
    type?: string;
    delta?: string;
    error?: unknown;
    choices?: {
        index?: number;
        delta?: { content?: string | null; refusal?: string | null };
        finish_reason?: string | null;
    }[];
};

type StreamCloudflareAIArgs = {
    input: string;
    operation: "respell" | "translate";
    pipelineTranslation?: boolean;
    detectSourceLanguage?: boolean;
    signal: AbortSignal;
};

function splitSSEBuffer(chunkBuffer: string): { events: string[]; remainder: string } {
    const normalized = chunkBuffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const events: string[] = [];

    let cursor = 0;
    let boundary = normalized.indexOf("\n\n", cursor);
    while (boundary !== -1) {
        events.push(normalized.slice(cursor, boundary));
        cursor = boundary + 2;
        boundary = normalized.indexOf("\n\n", cursor);
    }

    return { events, remainder: normalized.slice(cursor) };
}

function readSSEData(rawEvent: string): string | null {
    const dataLines: string[] = [];
    for (const line of rawEvent.split("\n")) {
        if (line.startsWith("data:")) {
            const payload = line.slice(5);
            dataLines.push(payload.startsWith(" ") ? payload.slice(1) : payload);
        }
    }

    return dataLines.length > 0 ? dataLines.join("\n") : null;
}

function buildRequestConfig(args: StreamCloudflareAIArgs): {
    useResponses: boolean;
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
} {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const gatewayId = process.env.CLOUDFLARE_AI_GATEWAY_ID?.trim();
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();

    const useResponses = args.operation === "respell" || args.pipelineTranslation === true;
    if (!accountId || !apiToken || (useResponses && !gatewayId)) {
        throw new Error(`Cloudflare AI configuration missing for ${args.operation}`);
    }

    const isRespell = args.operation === "respell";
    if (useResponses) {
        const instructions = isRespell
            ? respellPrompt
            : translatePrompt +
              (args.detectSourceLanguage
                  ? "\nOverride the plain-text output contract: return the required JSON object. First identify the dominant language of the ORIGINAL input as detectedSourceLanguage, then translate into translation. Use Unknown if ambiguous, unsupported, or no language can be identified. Never infer the source from the translated text."
                  : "");

        const textFormat = isRespell
            ? { text: { format: { type: "json_schema", ...respellSchema } } }
            : args.detectSourceLanguage
              ? {
                    text: {
                        format: {
                            type: "json_schema",
                            name: "translation_with_source",
                            strict: true,
                            schema: {
                                type: "object",
                                properties: {
                                    detectedSourceLanguage: {
                                        type: "string",
                                        enum: [...SUPPORTED_LANGUAGES, "Unknown"],
                                    },
                                    translation: { type: "string" },
                                },
                                required: ["detectedSourceLanguage", "translation"],
                                additionalProperties: false,
                            },
                        },
                    },
                }
              : {};

        return {
            useResponses: true as const,
            url: `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(accountId)}/${encodeURIComponent(gatewayId!)}/openai/responses`,
            headers: {
                "cf-aig-authorization": `Bearer ${apiToken}`,
                "cf-aig-collect-log-payload": "false",
                "Content-Type": "application/json",
                Accept: "text/event-stream",
            },
            body: {
                model: "gpt-6-luna",
                instructions,
                input: args.input,
                reasoning: { effort: "none" },
                ...textFormat,
                max_output_tokens: MAX_OUTPUT_TOKENS,
                store: false,
                stream: true,
            },
        };
    }

    return {
        useResponses: false as const,
        url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
        headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        },
        body: {
            model: "@cf/google/gemma-4-26b-a4b-it",
            messages: [
                { role: "system", content: translatePrompt },
                { role: "user", content: args.input },
            ],
            chat_template_kwargs: { enable_thinking: false },
            max_completion_tokens: MAX_OUTPUT_TOKENS,
            stream: true,
        },
    };
}

function parseUpstreamEvent(
    dataPayload: string,
    useResponses: boolean
): { kind: "delta"; text: string; completed?: boolean } | { kind: "completed" } | { kind: "ignore" } {
    if (dataPayload === "[DONE]") {
        throw new Error("Upstream AI stream ended without terminal completion event");
    }

    let parsed: AIStreamEvent;
    try {
        parsed = JSON.parse(dataPayload) as AIStreamEvent;
    } catch {
        throw new Error("Invalid JSON in upstream AI SSE stream");
    }

    if (!parsed || typeof parsed !== "object") {
        throw new Error("Unexpected event payload in upstream AI SSE stream");
    }

    if (
        parsed.error != null ||
        parsed.type === "response.refusal.delta" ||
        parsed.type === "error" ||
        parsed.type?.endsWith(".error") ||
        parsed.type === "response.failed" ||
        parsed.type?.endsWith(".failed") ||
        parsed.type === "response.incomplete"
    ) {
        throw new Error(`Upstream AI stream reported error event: ${parsed.type ?? "unknown"}`);
    }

    if (!useResponses) {
        const choice =
            parsed.choices?.find((item) => item.index === 0) ?? parsed.choices?.[0];
        if (!choice) {
            return { kind: "ignore" };
        }
        if (choice.delta?.refusal || (choice.finish_reason && choice.finish_reason !== "stop")) {
            throw new Error(
                `Workers AI refused or truncated response: ${choice.finish_reason ?? "refusal"}`
            );
        }

        const content = choice.delta?.content;
        const isStop = choice.finish_reason === "stop";
        if (typeof content === "string" && content.length > 0) {
            return { kind: "delta", text: content, completed: isStop };
        }
        if (isStop) {
            return { kind: "completed" };
        }
        return { kind: "ignore" };
    }

    if (parsed.type === "response.completed") {
        return { kind: "completed" };
    }
    if (parsed.type === "response.output_text.delta" && typeof parsed.delta === "string") {
        return { kind: "delta", text: parsed.delta };
    }
    return { kind: "ignore" };
}

/**
 * Streams public text deltas from Cloudflare AI Gateway (OpenAI Responses) or Workers AI.
 * Throws on timeout, upstream refusal/truncation, or missing terminal completion event.
 */
export async function* streamCloudflareAI(args: StreamCloudflareAIArgs): AsyncGenerator<string> {
    const config = buildRequestConfig(args);
    const streamController = new AbortController();
    let totalTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let abortReason: "external" | "total_timeout" | "idle_timeout" | null = null;

    const abortWith = (reason: "external" | "total_timeout" | "idle_timeout") => {
        if (streamController.signal.aborted) {
            return;
        }
        abortReason = reason;
        streamController.abort();
    };

    const resetIdleTimer = () => {
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
        }
        if (!streamController.signal.aborted) {
            idleTimer = setTimeout(() => abortWith("idle_timeout"), AI_STREAM_IDLE_TIMEOUT_MS);
        }
    };

    const onExternalAbort = () => abortWith("external");
    if (args.signal.aborted) {
        onExternalAbort();
    } else {
        args.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    totalTimer = setTimeout(() => abortWith("total_timeout"), AI_TOTAL_TIMEOUT_MS);
    resetIdleTimer();

    try {
        const response = await fetch(config.url, {
            method: "POST",
            headers: config.headers,
            body: JSON.stringify(config.body),
            signal: streamController.signal,
        });

        if (!response.ok || !response.body) {
            await response.body?.cancel().catch(() => null);
            throw new Error(`Cloudflare AI request failed (${response.status})`);
        }

        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let completed = false;

        while (!completed) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }

            resetIdleTimer();
            buffer += decoder.decode(value, { stream: true });
            const { events, remainder } = splitSSEBuffer(buffer);
            buffer = remainder;

            for (const rawEvent of events) {
                const data = readSSEData(rawEvent);
                if (data === null) {
                    continue;
                }

                const step = parseUpstreamEvent(data, config.useResponses);
                if (step.kind === "delta") {
                    yield step.text;
                    if (step.completed) {
                        completed = true;
                        break;
                    }
                } else if (step.kind === "completed") {
                    completed = true;
                    break;
                }
            }
        }

        if (!completed) {
            buffer += decoder.decode();
            const trailing = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
            if (trailing.length > 0) {
                const data = readSSEData(trailing);
                if (data !== null) {
                    const step = parseUpstreamEvent(data, config.useResponses);
                    if (step.kind === "delta") {
                        yield step.text;
                        if (step.completed) {
                            completed = true;
                        }
                    } else if (step.kind === "completed") {
                        completed = true;
                    }
                }
            }
        }

        if (!completed) {
            throw new Error("Upstream AI stream closed before completion");
        }
    } catch (error) {
        if (abortReason === "total_timeout") {
            throw new Error("Cloudflare AI request timed out");
        }
        if (abortReason === "idle_timeout") {
            throw new Error("Cloudflare AI stream stalled");
        }
        throw error;
    } finally {
        if (!streamController.signal.aborted) {
            streamController.abort();
        }
        if (reader) {
            await reader.cancel().catch(() => null);
        }
        args.signal.removeEventListener("abort", onExternalAbort);
        if (totalTimer !== null) {
            clearTimeout(totalTimer);
        }
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
        }
    }
}
