import { createBrowserModel } from "@sapo/browser-ai/browser";
import { validateModelFiles } from "@sapo/browser-ai/files";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { EMPTY_MODEL, MODEL_CHANNEL } from "@/constants/extension";
import { transformLocal } from "@/lib/local";
import { errorMessage } from "@/lib/runtime";
import type {
    BrowserModelChannelMessage,
    BrowserModelState,
    TransformProgress,
    TransformResult,
} from "@/types/messages";

const PROGRESS_BATCH_MS = 16;

const channel = new BroadcastChannel(MODEL_CHANNEL);
const model = createBrowserModel(chrome.runtime.getURL("wllama.wasm"));
const requests = new Map<string, AbortController>();
let state: BrowserModelState = EMPTY_MODEL;
let loading: AbortController | undefined;

function modelLabel(name: string | undefined) {
    return name?.replace(/-\d{5}-of-\d{5}/, "") ?? "";
}

function update(next: BrowserModelState, notice?: string) {
    state = next;
    const message: BrowserModelChannelMessage = notice
        ? { type: "state", state, notice }
        : { type: "state", state };
    channel.postMessage(message);
}

function cancelRequests() {
    for (const request of requests.values()) {
        request.abort(new Error("The browser model changed. Try again."));
    }
}

async function load(input: File[], acceleration: "auto" | "cpu") {
    if (loading) return;
    const controller = new AbortController();
    loading = controller;
    const previous = state;
    let label = modelLabel(input[0]?.name);
    update({ status: "loading", label });
    try {
        const files = await validateModelFiles(input);
        controller.signal.throwIfAborted();
        const canonicalLabel = files[0].name.replace(/-00001-of-\d{5}/, "");
        if (canonicalLabel !== label) {
            label = canonicalLabel;
            update({ status: "loading", label });
        }
        cancelRequests();
        await model.load(files, acceleration, controller.signal);
        controller.signal.throwIfAborted();
        update({ status: "ready", label, instanceId: crypto.randomUUID(), acceleration });
    } catch (error) {
        if (!controller.signal.aborted) {
            const message = errorMessage(error, "Couldn’t load the browser model.");
            if (model.isLoaded() && previous.status === "ready") {
                update(previous, message);
            } else {
                update({ status: "error", label, error: message });
            }
        }
    } finally {
        if (loading === controller) loading = undefined;
    }
}

async function transform(
    id: string,
    request: TranslationRequest,
    expectedInstanceId: unknown,
): Promise<TransformResult> {
    if (state.status !== "ready") {
        throw new Error("Load a GGUF model from SAPO → Settings → Local AI.");
    }
    if (typeof expectedInstanceId !== "string" || state.instanceId !== expectedInstanceId) {
        throw new Error("The browser model changed. Try again.");
    }
    const current = state;
    const controller = new AbortController();
    requests.set(id, controller);
    let pendingProgress: TransformProgress | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let sending = Promise.resolve();
    let sentFirst = false;

    const flush = () => {
        if (flushTimer !== undefined) {
            clearTimeout(flushTimer);
            flushTimer = undefined;
        }
        const batch = pendingProgress;
        pendingProgress = undefined;
        if (!batch || controller.signal.aborted) return;
        sending = sending.then(async () => {
            if (controller.signal.aborted) return;
            await chrome.runtime
                .sendMessage({ type: "engine:progress", id, progress: batch })
                .catch(() => undefined);
        });
    };

    try {
        const result = await transformLocal(
            request,
            model.generate,
            controller.signal,
            (progress) => {
                if (pendingProgress && pendingProgress.type === progress.type) {
                    pendingProgress.value += progress.value;
                } else {
                    if (pendingProgress) flush();
                    pendingProgress = { ...progress };
                }
                if (!sentFirst) {
                    sentFirst = true;
                    flush();
                } else if (flushTimer === undefined) {
                    flushTimer = setTimeout(flush, PROGRESS_BATCH_MS);
                }
            },
        );
        flush();
        await sending;
        controller.signal.throwIfAborted();
        return { type: "complete", ...result };
    } finally {
        if (flushTimer !== undefined) clearTimeout(flushTimer);
        requests.delete(id);
        if (
            state.status === "ready" &&
            state.instanceId === current.instanceId &&
            !model.isLoaded()
        ) {
            update({
                status: "error",
                label: current.label,
                error: "The model stopped. Load it again to continue.",
            });
        }
    }
}

channel.addEventListener("message", (event: MessageEvent<BrowserModelChannelMessage>) => {
    const message = event.data;
    if (message?.type === "unload") {
        loading?.abort();
        loading = undefined;
        cancelRequests();
        update(EMPTY_MODEL);
        void model.unload().catch(() => undefined);
    }
    if (message?.type === "load" && Array.isArray(message.files)) {
        void load(message.files, message.acceleration === "cpu" ? "cpu" : "auto");
    }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    switch (message?.type) {
        case "engine:status":
            respond(state);
            return;
        case "engine:cancel":
            requests.get(message.id)?.abort();
            respond();
            return;
        case "engine:transform":
            void transform(message.id, message.request, message.expectedInstanceId).then(
                respond,
                (error: unknown) => {
                    respond({
                        type: "error",
                        message: errorMessage(error, "Couldn’t finish the local request."),
                    });
                },
            );
            return true;
    }
});
