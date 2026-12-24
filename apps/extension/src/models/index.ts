import { EMPTY_MODEL, MODEL_CHANNEL } from "@/constants/extension";
import { element, setTheme } from "@/lib/dom";
import { errorMessage, getSettings, savePreferences, send } from "@/lib/runtime";
import { parsePreferences, website } from "@/lib/settings";
import type { BrowserModelChannelMessage, BrowserModelState } from "@/types/messages";

const form = element<HTMLFormElement>("browser-form");
const files = element<HTMLInputElement>("files");
const acceleration = element<HTMLSelectElement>("acceleration");
const load = element<HTMLButtonElement>("load");
const unload = element<HTMLButtonElement>("unload");
const use = element<HTMLButtonElement>("use");
const status = element("status");
const channel = new BroadcastChannel(MODEL_CHANNEL);

let state: BrowserModelState = EMPTY_MODEL;
let accelerationDirty = false;
let receivedBroadcast = false;

function message(text: string, isError = false) {
    status.textContent = text;
    status.dataset.error = String(isError);
}

function fail(error: unknown) {
    message(errorMessage(error, "Couldn’t use the browser model."), true);
}

function render(next: BrowserModelState, notice?: string) {
    state = next;
    const loading = state.status === "loading";
    const ready = state.status === "ready";
    load.disabled = loading;
    unload.disabled = !ready && !loading;
    use.disabled = !ready;
    if (state.status === "ready" && !accelerationDirty) acceleration.value = state.acceleration;
    const errorText = notice ?? (state.status === "error" ? state.error : undefined);
    message(
        errorText ??
            (ready
                ? `${state.label} is ready.`
                : loading
                  ? `Loading ${state.label}…`
                  : "No GGUF model loaded."),
        Boolean(errorText),
    );
}

element<HTMLAnchorElement>("website").href = website;

acceleration.addEventListener("change", () => {
    accelerationDirty = true;
});

channel.addEventListener("message", (event: MessageEvent<BrowserModelChannelMessage>) => {
    if (event.data?.type === "state") {
        receivedBroadcast = true;
        render(event.data.state, event.data.notice);
    }
});

window.addEventListener("pagehide", () => channel.close());

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.preferences) return;
    setTheme(parsePreferences(changes.preferences.newValue).theme);
});

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const selected = Array.from(files.files ?? []);
    if (!selected.length) return;
    load.disabled = true;
    message("Checking model files…");
    try {
        await send("model:open");
        channel.postMessage({
            type: "load",
            files: selected,
            acceleration: acceleration.value === "cpu" ? "cpu" : "auto",
        } satisfies BrowserModelChannelMessage);
    } catch (error) {
        load.disabled = state.status === "loading";
        fail(error);
    }
});

unload.addEventListener("click", () => {
    channel.postMessage({ type: "unload" } satisfies BrowserModelChannelMessage);
});

use.addEventListener("click", () => {
    if (state.status !== "ready") return;
    void savePreferences({
        local: {
            enabled: true,
            source: "browser",
            acceleration: state.acceleration,
        },
    })
        .then(() => message("Browser model selected."))
        .catch(fail);
});

async function initialize() {
    const [{ preferences }, current] = await Promise.all([
        getSettings(),
        send<BrowserModelState>("model:status"),
    ]);
    setTheme(preferences.theme);
    if (!accelerationDirty && state.status !== "ready") {
        acceleration.value = preferences.local.acceleration;
    }
    if (!receivedBroadcast) render(current);
}

void initialize().catch((error: unknown) => {
    // A failed concurrent startup must not leave the Load button disabled.
    if (!receivedBroadcast) render(EMPTY_MODEL);
    fail(error);
});
