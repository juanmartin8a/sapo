import { HTTP_ROUTES } from "@sapo/backend/constants/http";
import { ABORT_ERROR_NAME } from "./constants/errors";
import {
    SAPOPINGUINO_SSE_EVENTS,
    STREAM_END_MARKER,
    STREAM_ERROR_MARKER,
} from "@sapo/backend/constants/sapopinguino";
import { SUBSCRIPTION_QUOTA_ERROR_CODES, SUBSCRIPTION_REQUIRED_MESSAGE } from "@sapo/backend/constants/subscriptions";
import type { SubscriptionUsageOperation as TransformationOperation } from "@sapo/backend/constants/subscriptions";

const STREAM_RESPONSE_TIMEOUT_MS = 15_000;
const STREAM_IDLE_TIMEOUT_MS = 25_000;
const STREAM_TOTAL_TIMEOUT_MS = 135_000;
const RESPELL_PIPELINE_TOTAL_TIMEOUT_MS = 255_000;

export type TranslationStreamToken = {
    type: string;
    input?: string;
    output?: string;
    value?: string;
};

export type TranslationStreamArguments = {
    operation: TransformationOperation;
    translateThenRespell?: boolean;
    respellLanguage?: string;
    convexSiteUrl: string;
    inputLanguage: string;
    targetLanguage: string;
    input: string;
    streamId: string;
    abortController: AbortController;
};

export type TranslationStreamCallbacks = {
    isActive: () => boolean;
    onToken: (token: TranslationStreamToken) => "continue" | "stop";
    onDone: () => void;
    onStreamError: (message: string, source: "event" | "marker") => void;
};

type TranslationStreamTimeoutReason = "response" | "idle" | "total";

type TranslationStreamResult =
    | { type: "stopped" }
    | { type: "inactive" }
    | { type: "cancelled" }
    | { type: "timeout"; reason: TranslationStreamTimeoutReason }
    | { type: "auth-error" }
    | { type: "http-error"; status: number; message: string; errorCode: string | null }
    | { type: "protocol-error"; error: unknown }
    | { type: "transport-error"; error: unknown };

type ParsedSSEEvent = {
    event: string | null;
    data: string | null;
};

type PayloadResult =
    | { type: "continue" }
    | { type: "stop" }
    | { type: "protocol-error"; error: unknown };

export function getTranslationStreamEndpointPath(
    operation: TransformationOperation,
) {
    return operation === "translate"
        ? HTTP_ROUTES.SAPOPINGUINO_TRANSLATE
        : HTTP_ROUTES.SAPOPINGUINO_RESPELL;
}

function splitSSEEventsFromChunkBuffer(chunkBuffer: string): {
    events: string[];
    remainder: string;
} {
    const normalized = chunkBuffer.replace(/\r\n/g, "\n");
    const events: string[] = [];

    let cursor = 0;
    let boundary = normalized.indexOf("\n\n", cursor);

    while (boundary !== -1) {
        events.push(normalized.slice(cursor, boundary));
        cursor = boundary + 2;
        boundary = normalized.indexOf("\n\n", cursor);
    }

    return {
        events,
        remainder: normalized.slice(cursor),
    };
}

function splitLinesFromChunkBuffer(chunkBuffer: string): {
    lines: string[];
    remainder: string;
} {
    const normalized = chunkBuffer.replace(/\r\n/g, "\n");
    const lines: string[] = [];

    let cursor = 0;
    let boundary = normalized.indexOf("\n", cursor);

    while (boundary !== -1) {
        lines.push(normalized.slice(cursor, boundary));
        cursor = boundary + 1;
        boundary = normalized.indexOf("\n", cursor);
    }

    return {
        lines,
        remainder: normalized.slice(cursor),
    };
}

function parseSSEEvent(rawEvent: string): ParsedSSEEvent {
    const lines = rawEvent.split("\n");
    const dataLines: string[] = [];
    let event: string | null = null;

    for (const line of lines) {
        if (line.startsWith("event:")) {
            const eventValue = line.slice(6);
            event = (
                eventValue.startsWith(" ") ? eventValue.slice(1) : eventValue
            ).trim();
            continue;
        }

        if (line.startsWith("data:")) {
            const dataValue = line.slice(5);
            dataLines.push(
                dataValue.startsWith(" ") ? dataValue.slice(1) : dataValue,
            );
        }
    }

    if (dataLines.length === 0) {
        return { event, data: null };
    }

    return {
        event,
        data: dataLines.join("\n"),
    };
}

function getStreamErrorMessageFromCode(
    errorCode: string | null,
    status: number,
) {
    if (errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.REQUEST_RATE_LIMITED) {
        return "Too many requests. Please wait a moment and try again.";
    }

    if (errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.SUBSCRIPTION_REQUIRED) {
        return SUBSCRIPTION_REQUIRED_MESSAGE;
    }

    if (errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.INPUT_LIMIT_EXCEEDED) {
        return "Input limit reached.";
    }

    if (
        errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.USER_DELETION_IN_PROGRESS
    ) {
        return "Account deletion is in progress.";
    }

    if (errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.MONTHLY_LIMIT_EXCEEDED || status === 429) {
        return "Quota limit reached.";
    }

    if (errorCode === "service_unavailable" || status === 503) {
        return "Please try again in a moment.";
    }

    return "An error occurred";
}

function parseStreamErrorCode(responseText: string): string | null {
    try {
        const parsedResponse: unknown = JSON.parse(responseText);
        if (typeof parsedResponse === "object" && parsedResponse !== null) {
            const { error } = parsedResponse as { error?: unknown };
            return typeof error === "string" ? error : null;
        }
    } catch {
        return null;
    }

    return null;
}

async function readStreamErrorCode(response: Response): Promise<string | null> {
    try {
        return parseStreamErrorCode(await response.text());
    } catch {
        return null;
    }
}

function parseToken(
    payload: string,
    operation: TransformationOperation,
): TranslationStreamToken {
    if (operation === "translate") {
        return {
            type: "translate",
            value: payload,
        };
    }

    const parsed = JSON.parse(payload) as TranslationStreamToken;
    if (
        typeof parsed !== "object" ||
        parsed === null ||
        typeof parsed.type !== "string"
    ) {
        throw new Error("Invalid respell token payload");
    }

    return parsed;
}

function processTokenPayload(
    payload: string,
    operation: TransformationOperation,
    callbacks: TranslationStreamCallbacks,
): PayloadResult {
    if (!callbacks.isActive()) {
        return { type: "stop" };
    }

    if (payload === STREAM_END_MARKER) {
        callbacks.onDone();
        return { type: "stop" };
    }

    if (payload === STREAM_ERROR_MARKER) {
        callbacks.onStreamError("An error occurred", "marker");
        return { type: "stop" };
    }

    try {
        const token = parseToken(payload, operation);
        if (token.type === "source_undetermined") {
            callbacks.onStreamError(
                "Couldn’t determine the source language. Choose a Source or Respell language.",
                "event",
            );
            return { type: "stop" };
        }
        if (
            token.type === "translation_preview" &&
            typeof token.value !== "string"
        ) {
            throw new Error("Invalid translation preview");
        }
        return { type: callbacks.onToken(token) };
    } catch (error) {
        return { type: "protocol-error", error };
    }
}

function processSSEEvent(
    rawEvent: string,
    operation: TransformationOperation,
    callbacks: TranslationStreamCallbacks,
): PayloadResult {
    const { event, data } = parseSSEEvent(rawEvent);
    if (!callbacks.isActive()) {
        return { type: "stop" };
    }

    if (data === null) {
        return { type: "continue" };
    }

    if (event === SAPOPINGUINO_SSE_EVENTS.ERROR) {
        callbacks.onStreamError(
            data === STREAM_ERROR_MARKER
                ? "An error occurred"
                : getStreamErrorMessageFromCode(parseStreamErrorCode(data), 500),
            "event",
        );
        return { type: "stop" };
    }

    if (event === SAPOPINGUINO_SSE_EVENTS.DONE) {
        callbacks.onDone();
        return { type: "stop" };
    }

    if (event === SAPOPINGUINO_SSE_EVENTS.TOKEN && operation === "translate") {
        return { type: callbacks.onToken({ type: "translate", value: data }) };
    }

    return processTokenPayload(data, operation, callbacks);
}

function toStreamResult(result: PayloadResult): TranslationStreamResult | null {
    if (result.type === "continue") {
        return null;
    }

    if (result.type === "stop") {
        return { type: "stopped" };
    }

    return result;
}

export async function runTranslationStream(
    args: TranslationStreamArguments,
    callbacks: TranslationStreamCallbacks,
    dependencies: {
        fetch: typeof globalThis.fetch;
        getAuthContext: () => Promise<{ token: string; userId: string } | null>;
    },
): Promise<TranslationStreamResult> {
    const translateThenRespell =
        args.operation === "respell" && args.translateThenRespell === true;
    const endpointPath = getTranslationStreamEndpointPath(args.operation);
    const streamUrl = `${args.convexSiteUrl.replace(/\/$/, "")}${endpointPath}`;
    const requestInput = JSON.stringify({
        input_language: args.inputLanguage,
        target_language: args.targetLanguage,
        input: args.input,
    });
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let streamTimeoutReason: TranslationStreamTimeoutReason | null = null;
    let responseTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let totalTimeoutId: ReturnType<typeof setTimeout> | null = null;

    const clearResponseTimeout = () => {
        if (responseTimeoutId !== null) {
            clearTimeout(responseTimeoutId);
            responseTimeoutId = null;
        }
    };

    const clearIdleTimeout = () => {
        if (idleTimeoutId !== null) {
            clearTimeout(idleTimeoutId);
            idleTimeoutId = null;
        }
    };

    const clearTotalTimeout = () => {
        if (totalTimeoutId !== null) {
            clearTimeout(totalTimeoutId);
            totalTimeoutId = null;
        }
    };

    const abortStreamForTimeout = (reason: TranslationStreamTimeoutReason) => {
        if (args.abortController.signal.aborted) {
            return;
        }

        streamTimeoutReason = reason;
        args.abortController.abort();
    };

    const refreshIdleTimeout = () => {
        clearIdleTimeout();
        idleTimeoutId = setTimeout(
            () => abortStreamForTimeout("idle"),
            STREAM_IDLE_TIMEOUT_MS,
        );
    };

    try {
        totalTimeoutId = setTimeout(
            () => abortStreamForTimeout("total"),
            translateThenRespell
                ? RESPELL_PIPELINE_TOTAL_TIMEOUT_MS
                : STREAM_TOTAL_TIMEOUT_MS,
        );

        const authContext = await dependencies.getAuthContext();
        const convexToken = authContext?.token ?? null;

        if (!convexToken || !authContext?.userId || !callbacks.isActive()) {
            return callbacks.isActive()
                ? { type: "auth-error" }
                : { type: "inactive" };
        }

        responseTimeoutId = setTimeout(
            () => abortStreamForTimeout("response"),
            STREAM_RESPONSE_TIMEOUT_MS,
        );

        const response = await dependencies.fetch(streamUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "text/event-stream",
                Authorization: `Bearer ${convexToken}`,
            },
            body: JSON.stringify({
                input: requestInput,
                streamId: args.streamId,
                ...(translateThenRespell
                    ? {
                          translateThenRespell: true,
                          respellLanguage: args.respellLanguage ?? "Source",
                      }
                    : {}),
            }),
            signal: args.abortController.signal,
        });

        if (!response.ok) {
            if (!callbacks.isActive()) {
                return { type: "inactive" };
            }

            const errorCode = await readStreamErrorCode(response);
            if (streamTimeoutReason !== null) {
                return { type: "timeout", reason: streamTimeoutReason };
            }
            if (!callbacks.isActive()) {
                return { type: "inactive" };
            }
            if (args.abortController.signal.aborted) {
                return { type: "cancelled" };
            }
            return {
                type: "http-error",
                status: response.status,
                message: getStreamErrorMessageFromCode(errorCode, response.status),
                errorCode,
            };
        }

        clearResponseTimeout();
        const contentType = response.headers.get("content-type") ?? "";
        const responseBody = response.body;

        if (!responseBody || typeof responseBody.getReader !== "function") {
            const fullText = await response.text();

            if (!callbacks.isActive()) {
                return { type: "inactive" };
            }

            if (contentType.includes("text/event-stream")) {
                const { events, remainder } =
                    splitSSEEventsFromChunkBuffer(fullText);

                for (const rawEvent of events) {
                    const result = toStreamResult(
                        processSSEEvent(rawEvent, args.operation, callbacks),
                    );
                    if (result) {
                        return result;
                    }
                }

                if (remainder.trim().length > 0) {
                    const result = toStreamResult(
                        processSSEEvent(remainder, args.operation, callbacks),
                    );
                    if (result) {
                        return result;
                    }
                }
            } else {
                const normalized = fullText.replace(/\r\n/g, "\n");
                const lines = normalized.split("\n");

                for (const line of lines) {
                    if (line.length === 0) {
                        continue;
                    }

                    const result = toStreamResult(
                        processTokenPayload(line, args.operation, callbacks),
                    );
                    if (result) {
                        return result;
                    }
                }
            }

            return {
                type: "protocol-error",
                error: new Error("Stream ended before its completion marker"),
            };
        }

        reader = responseBody.getReader();
        const decoder = new TextDecoder();

        if (contentType.includes("text/event-stream")) {
            let eventBuffer = "";
            refreshIdleTimeout();

            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }

                refreshIdleTimeout();

                if (!callbacks.isActive()) {
                    return { type: "inactive" };
                }

                eventBuffer += decoder.decode(value, { stream: true });
                const { events, remainder } =
                    splitSSEEventsFromChunkBuffer(eventBuffer);
                eventBuffer = remainder;

                for (const rawEvent of events) {
                    const result = toStreamResult(
                        processSSEEvent(rawEvent, args.operation, callbacks),
                    );
                    if (result) {
                        return result;
                    }
                }
            }

            eventBuffer += decoder.decode();

            if (eventBuffer.trim().length > 0) {
                const result = toStreamResult(
                    processSSEEvent(eventBuffer, args.operation, callbacks),
                );
                if (result) {
                    return result;
                }
            }
        } else {
            let lineBuffer = "";
            refreshIdleTimeout();

            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }

                refreshIdleTimeout();

                if (!callbacks.isActive()) {
                    return { type: "inactive" };
                }

                lineBuffer += decoder.decode(value, { stream: true });
                const { lines, remainder } =
                    splitLinesFromChunkBuffer(lineBuffer);
                lineBuffer = remainder;

                for (const line of lines) {
                    if (line.length === 0) {
                        continue;
                    }

                    const result = toStreamResult(
                        processTokenPayload(line, args.operation, callbacks),
                    );
                    if (result) {
                        return result;
                    }
                }
            }

            lineBuffer += decoder.decode();

            if (lineBuffer.length > 0) {
                const result = toStreamResult(
                    processTokenPayload(lineBuffer, args.operation, callbacks),
                );
                if (result) {
                    return result;
                }
            }
        }

        return {
            type: "protocol-error",
            error: new Error("Stream ended before its completion marker"),
        };
    } catch (error) {
        if (
            typeof error === "object" &&
            error !== null &&
            "name" in error &&
            (error as { name?: unknown }).name === ABORT_ERROR_NAME
        ) {
            return streamTimeoutReason === null
                ? { type: "cancelled" }
                : { type: "timeout", reason: streamTimeoutReason };
        }

        return { type: "transport-error", error };
    } finally {
        clearResponseTimeout();
        clearIdleTimeout();
        clearTotalTimeout();
        if (reader) {
            try {
                await reader.cancel();
            } catch {
                // Cancellation may race with an already aborted response.
            } finally {
                reader.releaseLock();
            }
        }
    }
}
