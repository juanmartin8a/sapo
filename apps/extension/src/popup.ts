import { SERVER_PRESETS, normalizeServerUrl } from "@sapo/browser-ai/config";
import { listServerModels } from "@sapo/browser-ai/server";
import { SUBSCRIPTION_REQUIRED_MESSAGE } from "@sapo/client-core/translation-stream";
import { errorMessage, type Account, type BrowserModelState, type Operation } from "./messages";
import {
    cloudConfigured,
    combinedRespellLanguages,
    getPreferences,
    getServerKey,
    outputLanguages,
    serverConnection,
    serverPermission,
    website,
    type Preferences,
} from "./settings";
import { element, options, savePreferences, send, setTheme } from "./ui";

const online = element<HTMLButtonElement>("online");
const local = element<HTMLButtonElement>("local");
const providerDescription = element("provider-description");
const translateDefaults = element<HTMLButtonElement>("translate-defaults");
const respellDefaults = element<HTMLButtonElement>("respell-defaults");
const target = element<HTMLSelectElement>("target");
const respell = element<HTMLSelectElement>("respell");
const combinedRespell = element<HTMLSelectElement>("combined-respell");
const respellTarget = element<HTMLSelectElement>("respell-target");
const translateFirst = element<HTMLInputElement>("translate-first");
const appearance = element("appearance").querySelectorAll<HTMLButtonElement>("[data-theme]");
const localSource = element<HTMLSelectElement>("local-source");
const serverForm = element<HTMLFormElement>("server-form");
const presets = element<HTMLSelectElement>("preset");
const endpoint = element<HTMLInputElement>("endpoint");
const key = element<HTMLInputElement>("api-key");
const model = element<HTMLInputElement>("model");
const models = element<HTMLDataListElement>("models");
const discover = element<HTMLButtonElement>("discover");
const accountButton = element<HTMLButtonElement>("account-button");
const settingsToggle = element<HTMLButtonElement>("settings-toggle");
const quickActions = element<HTMLInputElement>("quick-actions-toggle");
const status = element("status");
let preferences: Preferences;
let account: Account | null = null;

function message(text: string, isError = false) {
    status.textContent = text;
    status.dataset.error = String(isError);
}

function fail(error: unknown) {
    message(errorMessage(error, "SAPO is unavailable. Try again."), true);
}

async function updateQuickActions() {
    const enabled = quickActions.checked;
    message("");
    quickActions.disabled = true;
    quickActions.setAttribute("aria-busy", "true");
    const spinnerDelay = setTimeout(() => quickActions.setAttribute("data-loading", ""), 200);
    try {
        await send("tab:set-quick-actions", { enabled });
    } catch {
        quickActions.checked = !enabled;
        message("Couldn’t change the selection popup setting on this tab.", true);
    } finally {
        clearTimeout(spinnerDelay);
        quickActions.removeAttribute("data-loading");
        quickActions.removeAttribute("aria-busy");
        quickActions.disabled = false;
    }
}

async function loadAccount() {
    const label = element("account");
    try {
        if (!cloudConfigured) {
            label.textContent = "Online needs a Convex deployment.";
            return;
        }
        account = await send<Account | null>("account:get");
        if (account) {
            const identity = account.email || account.name || "SAPO account";
            accountButton.textContent = identity;
            accountButton.title = identity;
            accountButton.classList.add("account-identity");
        }
    } catch (error) {
        label.textContent = errorMessage(error, "Account unavailable");
    } finally {
        label.hidden = !label.textContent;
        element("account-loading").hidden = true;
        accountButton.hidden = false;
        accountButton.disabled = !cloudConfigured;
    }
}

async function refreshBrowserStatus() {
    const label = element("browser-status");
    try {
        const state = await send<BrowserModelState>("model:status");
        label.textContent =
            state.error ??
            (state.status === "ready" || state.status === "loading"
                ? state.label
                : "No GGUF model loaded.");
    } catch (error) {
        label.textContent = errorMessage(error, "Browser model unavailable.");
    }
}

function renderProvider() {
    const { enabled, source: modelSource, serverModel } = preferences.local;
    online.setAttribute("aria-pressed", String(!enabled));
    local.setAttribute("aria-pressed", String(enabled));
    providerDescription.textContent = enabled
        ? `${modelSource === "browser" ? "Browser model" : serverModel || "Local server"} · Translation and respelling`
        : SUBSCRIPTION_REQUIRED_MESSAGE;
    serverForm.hidden = modelSource !== "server";
    element("browser-model").hidden = modelSource !== "browser";
    if (modelSource === "browser") void refreshBrowserStatus();
}

function renderAppearance(theme: Preferences["theme"]) {
    setTheme(theme);
    for (const button of appearance) {
        button.setAttribute("aria-pressed", String(button.dataset.theme === theme));
    }
}

function selectDefaults(operation: Operation) {
    const translating = operation === "translate";
    translateDefaults.setAttribute("aria-pressed", String(translating));
    respellDefaults.setAttribute("aria-pressed", String(!translating));
    element("translate-fields").hidden = !translating;
    element("respell-fields").hidden = translating;
}

function renderRespellDefaults(translateThenRespell: boolean) {
    translateFirst.checked = translateThenRespell;
    element("respell-row").hidden = translateThenRespell;
    element("respell-target-row").hidden = !translateThenRespell;
    element("combined-respell-row").hidden = !translateThenRespell;
}

function apply(patch: Parameters<typeof savePreferences>[0]) {
    message("");
    return savePreferences(patch)
        .then((next) => {
            preferences = next;
            renderAppearance(next.theme);
            renderProvider();
            return next;
        })
        .catch((error: unknown) => {
            fail(error);
            throw error;
        });
}

function change(patch: Parameters<typeof savePreferences>[0]) {
    void apply(patch).catch(() => undefined);
}

function selectSettings(open: boolean) {
    settingsToggle.setAttribute("aria-expanded", String(open));
    settingsToggle.textContent = open ? "Done" : "Settings";
    element("settings").hidden = !open;
    element("home").hidden = open;
    message("");
}

async function configureServer(discovery: boolean) {
    const url = normalizeServerUrl(endpoint.value);
    // Chrome requires the permission prompt to originate in the click handler.
    if (!(await chrome.permissions.request({ origins: [serverPermission(url)] }))) {
        throw new Error("Allow access to this server to use its models.");
    }
    const previous = preferences.local.baseUrl;
    const apiKey = key.value.trim();
    await chrome.storage.session.set({ serverKey: { baseUrl: url, apiKey } });
    if (previous !== url) models.replaceChildren();
    const next = await apply({
        local: { preset: presets.value, baseUrl: url, serverModel: model.value.trim() },
    });
    endpoint.value = next.local.baseUrl;
    if (!discovery) {
        message("Server settings saved.");
        return;
    }
    const connection = await serverConnection(url);
    const choices = await listServerModels(connection, new AbortController().signal);
    models.replaceChildren(...choices.map((id) => new Option(id, id)));
    if (!model.value.trim() && choices[0]) {
        model.value = choices[0];
        await apply({ local: { serverModel: choices[0] } });
    }
    message(
        choices.length
            ? `${choices.length} ${choices.length === 1 ? "model" : "models"} available.`
            : "No models advertised. You can enter a model ID.",
    );
}

async function runServerSettings(discovery: boolean) {
    if (!serverForm.reportValidity()) return;
    const controls = [
        ...serverForm.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
            "input, select, button",
        ),
    ];
    for (const control of controls) control.disabled = true;
    try {
        message(discovery ? "Checking server…" : "");
        await configureServer(discovery);
    } catch (error) {
        fail(error);
    } finally {
        for (const control of controls) control.disabled = false;
    }
}

async function initialize() {
    element<HTMLAnchorElement>("website").href = website;
    accountButton.addEventListener("click", () => {
        void send("account:open", { signedIn: Boolean(account) }).catch(fail);
    });
    void loadAccount();
    preferences = await getPreferences();
    renderAppearance(preferences.theme);
    options(target, outputLanguages);
    options(respell, outputLanguages);
    options(combinedRespell, combinedRespellLanguages);
    options(respellTarget, outputLanguages);
    presets.replaceChildren(...SERVER_PRESETS.map((preset) => new Option(preset.name, preset.id)));
    target.value = preferences.targetLanguage;
    respell.value = preferences.respellLanguage;
    combinedRespell.value = preferences.combinedRespellLanguage;
    respellTarget.value = preferences.respellTargetLanguage;
    renderRespellDefaults(preferences.translateThenRespell);
    localSource.value = preferences.local.source;
    presets.value = preferences.local.preset;
    endpoint.value = preferences.local.baseUrl;
    model.value = preferences.local.serverModel;
    key.value = await getServerKey(endpoint.value);
    renderProvider();

    online.addEventListener("click", () => change({ local: { enabled: false } }));
    local.addEventListener("click", () => {
        change({ local: { enabled: true } });
        if (preferences.local.source === "server" && !preferences.local.serverModel)
            selectSettings(true);
    });
    translateDefaults.addEventListener("click", () => selectDefaults("translate"));
    respellDefaults.addEventListener("click", () => selectDefaults("respell"));
    target.addEventListener("change", () => change({ targetLanguage: target.value }));
    respell.addEventListener("change", () => change({ respellLanguage: respell.value }));
    combinedRespell.addEventListener("change", () =>
        change({ combinedRespellLanguage: combinedRespell.value }),
    );
    respellTarget.addEventListener("change", () =>
        change({ respellTargetLanguage: respellTarget.value }),
    );
    translateFirst.addEventListener("change", () => {
        const translateThenRespell = translateFirst.checked;
        renderRespellDefaults(translateThenRespell);
        void apply({ translateThenRespell }).catch(() =>
            renderRespellDefaults(preferences.translateThenRespell),
        );
    });
    for (const button of appearance) {
        button.addEventListener("click", () =>
            change({ theme: button.dataset.theme as Preferences["theme"] }),
        );
    }
    localSource.addEventListener("change", () =>
        change({ local: { source: localSource.value as Preferences["local"]["source"] } }),
    );
    settingsToggle.addEventListener("click", () =>
        selectSettings(element("settings").hidden !== false),
    );
    presets.addEventListener("change", () => {
        const preset = SERVER_PRESETS.find((item) => item.id === presets.value);
        if (preset?.url && preset.url !== endpoint.value) {
            endpoint.value = preset.url;
            key.value = "";
            model.value = "";
            models.replaceChildren();
        }
    });
    endpoint.addEventListener("input", () => {
        if (endpoint.value !== preferences.local.baseUrl) {
            key.value = "";
            model.value = "";
            models.replaceChildren();
        }
    });
    serverForm.addEventListener("submit", (event) => {
        event.preventDefault();
        void runServerSettings(false);
    });
    discover.addEventListener("click", () => {
        void runServerSettings(true);
    });
    element("manage-models").addEventListener("click", () => {
        void chrome.runtime.openOptionsPage().catch(fail);
    });
    quickActions.addEventListener("change", () => void updateQuickActions());
    void send<boolean>("tab:status")
        .catch(() => false)
        .then((enabled) => {
            quickActions.checked = enabled;
            quickActions.disabled = false;
        });
}

void initialize().catch(fail);
