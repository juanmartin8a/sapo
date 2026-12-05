import { getPreferences, website } from "./settings";
import { EMPTY_MODEL, MODEL_CHANNEL, errorMessage, type BrowserModelState } from "./messages";
import { element, savePreferences, send, setTheme } from "./ui";

const form = element<HTMLFormElement>("browser-form");
const files = element<HTMLInputElement>("files");
const acceleration = element<HTMLSelectElement>("acceleration");
const load = element<HTMLButtonElement>("load");
const unload = element<HTMLButtonElement>("unload");
const use = element<HTMLButtonElement>("use");
const status = element("status");
const channel = new BroadcastChannel(MODEL_CHANNEL);
let state = EMPTY_MODEL;

function message(text: string, isError = false) {
    status.textContent = text;
    status.dataset.error = String(isError);
}
function fail(error: unknown) {
    message(errorMessage(error, "Couldn’t use the browser model."), true);
}
function render(next: BrowserModelState) {
    state = next;
    const loading = state.status === "loading";
    const ready = state.status === "ready";
    load.disabled = loading;
    unload.disabled = !ready && !loading;
    use.disabled = !ready;
    message(
        state.error ??
            (ready
                ? `${state.label} is ready.`
                : loading
                  ? `Loading ${state.label}…`
                  : "No GGUF model loaded."),
        Boolean(state.error),
    );
}

channel.addEventListener("message", (event) => {
    if (event.data?.type === "state") render(event.data.state);
    if (event.data?.type === "file:error") {
        render(state.status === "loading" ? EMPTY_MODEL : state);
        fail(new Error(event.data.message));
    }
});

async function initialize() {
    element<HTMLAnchorElement>("website").href = website;
    const preferences = await getPreferences();
    setTheme(preferences.theme);
    acceleration.value = preferences.local.acceleration;
    await send("model:open");
    render(await send<BrowserModelState>("model:status"));
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        const selected = Array.from(files.files ?? []);
        if (!selected.length) return;
        load.disabled = true;
        message("Checking model files…");
        channel.postMessage({ type: "load", files: selected, acceleration: acceleration.value });
    });
    unload.addEventListener("click", () => channel.postMessage({ type: "unload" }));
    use.addEventListener("click", () => {
        void savePreferences({
            local: {
                enabled: true,
                source: "browser",
                acceleration: acceleration.value === "cpu" ? "cpu" : "auto",
            },
        })
            .then(() => message("Browser model selected for translation."))
            .catch(fail);
    });
}

void initialize().catch(fail);
