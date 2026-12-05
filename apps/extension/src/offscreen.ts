import { createBrowserModel } from "@sapo/browser-ai/browser";
import { validateModelFiles } from "@sapo/browser-ai/files";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { EMPTY_MODEL, MODEL_CHANNEL, errorMessage, type BrowserModelState } from "./messages";

const channel = new BroadcastChannel(MODEL_CHANNEL);
const model = createBrowserModel(chrome.runtime.getURL("wllama.wasm"));
const requests = new Map<string, AbortController>();
let state = EMPTY_MODEL;
let loading: AbortController | undefined;

function update(next: BrowserModelState) {
    state = next;
    channel.postMessage({ type: "state", state });
}

function cancel() {
    loading?.abort();
    for (const request of requests.values()) request.abort();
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
        await model.load(files, acceleration, controller.signal);
        controller.signal.throwIfAborted();
        update({ status: "ready", label });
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

async function translate(id: string, request: TranslationRequest) {
    if (state.status !== "ready")
        throw new Error("Load a GGUF model from SAPO → Settings → Local AI.");
    const current = state;
    const controller = new AbortController();
    requests.set(id, controller);
    try {
        let output = "";
        await model.translate(request, controller.signal, (value) => {
            output += value;
        });
        controller.signal.throwIfAborted();
        return { type: "complete", output };
    } finally {
        requests.delete(id);
        if (state === current && !model.isLoaded()) {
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
    if (message?.type === "state:get") channel.postMessage({ type: "state", state });
    if (message?.type === "unload") {
        cancel();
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
        case "engine:translate":
            void translate(message.id, message.request).then(respond, (error: unknown) => {
                respond({
                    type: "error",
                    message: errorMessage(error, "Local translation failed."),
                });
            });
            return true;
    }
});
