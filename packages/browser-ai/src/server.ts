import { normalizeServerUrl, LOCAL_OUTPUT_TOKENS } from "./config";
import type { LocalPrompt } from "./prompt";

interface ServerConnection {
    baseUrl: string;
    apiKey: string;
}
const CONNECTION_ERROR =
    "Couldn’t reach the local server. Check its URL, start the server, allow this website in its CORS settings, and grant local network access if your browser asks.";

async function serverFetch(
    connection: ServerConnection,
    path: string,
    signal: AbortSignal,
    body?: unknown,
) {
    const url = `${normalizeServerUrl(connection.baseUrl)}/${path}`;
    let response: Response;
    try {
        response = await fetch(url, {
            method: body === undefined ? "GET" : "POST",
            credentials: "omit",
            cache: "no-store",
            redirect: "error",
            signal,
            headers: {
                ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                ...(connection.apiKey.trim()
                    ? { Authorization: `Bearer ${connection.apiKey.trim()}` }
                    : {}),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw new Error(CONNECTION_ERROR, { cause: error });
    }
    if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 401 || response.status === 403)
            throw new Error(
                "The local server rejected access. Check its API key and allowed origins in Settings.",
            );
        if (path === "responses" && (response.status === 404 || response.status === 405))
            throw new Error(
                "This server does not expose the Responses API at this URL. Update the server and check that the API URL ends in /v1.",
            );
        throw new Error(
            `The local server returned HTTP ${response.status}. Check its model and server logs.`,
        );
    }
    return response;
}

const INVALID_MODEL_LIST_ERROR =
    "The server returned an invalid model list. You can enter a model ID manually in Settings.";

export async function listServerModels(
    connection: ServerConnection,
    signal: AbortSignal,
): Promise<string[]> {
    const deadline = AbortSignal.timeout(15_000);
    const combined = AbortSignal.any([signal, deadline]);
    let json: unknown;
    try {
        const response = await serverFetch(connection, "models", combined);
        try {
            json = await response.json();
        } catch (error) {
            if (signal.aborted || deadline.aborted) throw error;
            throw new Error(INVALID_MODEL_LIST_ERROR, { cause: error });
        }
    } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (deadline.aborted)
            throw new Error(
                "Connecting to the local server timed out. Check that the server is running and try again.",
                { cause: error },
            );
        throw error;
    }
    if (
        !json ||
        typeof json !== "object" ||
        !("data" in json) ||
        !Array.isArray((json as { data?: unknown }).data)
    )
        throw new Error(INVALID_MODEL_LIST_ERROR);
    return [
        ...new Set<string>(
            (json as { data: unknown[] }).data.flatMap((model: unknown) =>
                model &&
                typeof model === "object" &&
                "id" in model &&
                typeof model.id === "string" &&
                model.id.length <= 512 &&
                model.id.trim()
                    ? [model.id.trim()]
                    : [],
            ),
        ),
    ].sort();
}

type EventObject = Record<string, unknown>;
function object(value: unknown): EventObject {
    return value && typeof value === "object" ? (value as EventObject) : {};
}

const MAX_SSE_EVENT_SIZE = 1_048_576;

export async function readResponseStream(
    body: ReadableStream<Uint8Array>,
    onText: ((text: string) => void) | undefined,
    signal: AbortSignal,
) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let scanFrom = 0;
    let skipLf = false;
    let data: string[] = [];
    let eventSize = 0;
    let eventName = "";
    let completed = false;
    let output = "";
    const cancel = () => {
        void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const appendText = (text: string) => {
        if (!text) return;
        output += text;
        onText?.(text);
        signal.throwIfAborted();
    };
    const emit = () => {
        if (!data.length) {
            eventName = "";
            return;
        }
        const payload = data.join("\n");
        data = [];
        eventSize = 0;
        if (payload === "[DONE]") {
            eventName = "";
            return;
        }
        let event: EventObject;
        try {
            event = object(JSON.parse(payload));
        } catch {
            throw new Error("The local server sent an invalid Responses stream.");
        }
        const type = event.type ?? eventName;
        eventName = "";
        if (type === "response.output_text.delta" && typeof event.delta === "string") {
            appendText(event.delta);
        } else if (type === "response.refusal.delta" || type === "response.refusal.done") {
            throw new Error("The model declined this request.");
        } else if (type === "error" || type === "response.failed") {
            throw new Error(
                "The local model could not complete the request. Check the server logs or try another model.",
            );
        } else if (type === "response.incomplete") {
            throw new Error(
                "The local output was cut short. Try a shorter input or a model with a larger context.",
            );
        } else if (type === "response.completed") {
            const response = object(event.response);
            if (response.status && response.status !== "completed")
                throw new Error("The local model did not finish the request.");
            // Some compatible servers return output only in the terminal event.
            if (!output && Array.isArray(response.output)) {
                for (const item of response.output) {
                    const message = object(item);
                    if (message.type !== "message" || !Array.isArray(message.content)) continue;
                    for (const part of message.content) {
                        const content = object(part);
                        if (content.type === "output_text" && typeof content.text === "string")
                            appendText(content.text);
                    }
                }
            }
            completed = true;
        }
    };
    const line = (value: string) => {
        if (!value) emit();
        else if (value.startsWith("data:")) {
            eventSize += value.length;
            if (eventSize > MAX_SSE_EVENT_SIZE)
                throw new Error("The local server sent an oversized stream event.");
            data.push(value.slice(5).replace(/^ /, ""));
        } else if (value.startsWith("event:")) eventName = value.slice(6).trim();
    };
    try {
        while (!completed) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            buffer += decoder.decode(value, { stream: !done });
            let cursor = 0;
            if (skipLf && buffer.length > 0) {
                if (buffer[0] === "\n") cursor = 1;
                skipLf = false;
            }
            const initialSearch = Math.max(cursor, scanFrom);
            let nextLf = buffer.indexOf("\n", initialSearch);
            let nextCr = buffer.indexOf("\r", initialSearch);
            while (!completed) {
                if (nextLf >= 0 && nextLf < cursor) nextLf = buffer.indexOf("\n", cursor);
                if (nextCr >= 0 && nextCr < cursor) nextCr = buffer.indexOf("\r", cursor);
                const end = nextLf < 0 ? nextCr : nextCr < 0 ? nextLf : Math.min(nextLf, nextCr);
                if (end < 0) break;
                if (end - cursor > MAX_SSE_EVENT_SIZE)
                    throw new Error("The local server sent an oversized stream event.");
                const cr = buffer[end] === "\r";
                line(buffer.slice(cursor, end));
                cursor = end + 1;
                if (cr) {
                    if (cursor < buffer.length) {
                        if (buffer[cursor] === "\n") cursor++;
                    } else {
                        skipLf = true;
                    }
                }
            }
            buffer = cursor > 0 ? buffer.slice(cursor) : buffer;
            scanFrom = buffer.length;
            if (!completed && buffer.length > MAX_SSE_EVENT_SIZE)
                throw new Error("The local server sent an oversized stream event.");
            if (done) {
                if (buffer) line(buffer);
                emit();
                break;
            }
        }
        signal.throwIfAborted();
        if (!completed)
            throw new Error(
                "The local server disconnected before finishing the request. Please try again.",
            );
        if (!output.trim())
            throw new Error("The local model returned no output. Try another model.");
        return output;
    } finally {
        signal.removeEventListener("abort", cancel);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

function isEventStreamContentType(header: string | null) {
    if (!header) return false;
    const semicolon = header.indexOf(";");
    const mediaType = (semicolon === -1 ? header : header.slice(0, semicolon)).trim();
    return mediaType.toLowerCase() === "text/event-stream";
}

export async function generateOnServer(
    connection: ServerConnection,
    model: string,
    { instructions, input, temperature }: LocalPrompt,
    signal: AbortSignal,
    onText?: (text: string) => void,
) {
    const modelId = model.trim();
    if (!modelId) throw new Error("Select a local model or enter its model ID in Settings.");
    const deadline = AbortSignal.timeout(10 * 60_000);
    const combined = AbortSignal.any([signal, deadline]);
    try {
        const response = await serverFetch(connection, "responses", combined, {
            model: modelId,
            instructions,
            input,
            temperature,
            reasoning: { effort: "none" },
            stream: true,
            store: false,
            max_output_tokens: LOCAL_OUTPUT_TOKENS,
        });
        if (!response.body || !isEventStreamContentType(response.headers.get("content-type"))) {
            void response.body?.cancel().catch(() => undefined);
            throw new Error(
                "This server did not return a streaming Responses API result. Update the server or choose another one.",
            );
        }
        return await readResponseStream(response.body, onText, combined);
    } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (deadline.aborted)
            throw new Error("The local model timed out. Try a smaller model or shorter text.", {
                cause: error,
            });
        throw error;
    }
}
