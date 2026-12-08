import { createBrowserModel } from "@sapo/browser-ai/browser";
import { validateModelFiles } from "@sapo/browser-ai/files";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { transformLocal } from "./local";
import {
    EMPTY_MODEL,
    MODEL_CHANNEL,
    errorMessage,
    type BrowserModelState,
    type TransformResult,
} from "./messages";

const channel = new BroadcastChannel(MODEL_CHANNEL);
const model = createBrowserModel(chrome.runtime.getURL("wllama.wasm"));
const requests = new Map<string, AbortController>();
let state = EMPTY_MODEL;
let loading: AbortController | undefined;

function update(next: BrowserModelState) {
    state = next;
    channel.postMessage({ type: "state", state });
}

function cancelRequests() {
    for (const request of requests.values())
        request.abort(new Error("The browser model changed. Try again."));
}

async function load(input: File[], acceleration: "auto" | "cpu") {
    if (loading) return;
    const controller = new AbortController();
    loading = controller;
    const previous = state;
    const label = input[0]?.name.replace(/-00001-of-\d{5}/, "") ?? "";
    update({ status: "loading", label });
    try {
        const files = await validateModelFiles(input);
        controller.signal.throwIfAborted();
        cancelRequests();
        await model.load(files, acceleration, controller.signal);
        controller.signal.throwIfAborted();
        update({ status: "ready", label, instanceId: crypto.randomUUID(), acceleration });
    } catch (error) {
        if (!controller.signal.aborted) {
            const message = errorMessage(error, "Couldn’t load the browser model.");
            update(
                model.isLoaded()
                    ? { ...previous, error: message }
                    : { status: "error", label, error: message },
            );
        }
    } finally {
        if (loading === controller) loading = undefined;
    }
}

async function transform(id: string, request: TranslationRequest): Promise<TransformResult> {
    if (state.status !== "ready")
        throw new Error("Load a GGUF model from SAPO → Settings → Local AI.");
    const current = state;
    const controller = new AbortController();
    requests.set(id, controller);
    try {
        let sending = Promise.resolve();
        const result = await transformLocal(request, model.generate, controller.signal, (progress) => {
            sending = sending.then(async () => {
                if (controller.signal.aborted) return;
                await chrome.runtime
                    .sendMessage({ type: "engine:progress", id, progress })
                    .catch(() => undefined);
            });
        });
        await sending;
        controller.signal.throwIfAborted();
        return { type: "complete", ...result };
    } finally {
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

channel.addEventListener("message", (event) => {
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
            return;
        case "engine:transform":
            void transform(message.id, message.request).then(respond, (error: unknown) => {
                respond({
                    type: "error",
                    message: errorMessage(error, "Couldn’t finish the local request."),
                });
            });
            return true;
    }
});
