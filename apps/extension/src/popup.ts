import { SERVER_PRESETS, normalizeServerUrl } from "@sapo/browser-ai/config";
import { listServerModels } from "@sapo/browser-ai/server";
import { SUBSCRIPTION_REQUIRED_MESSAGE } from "@sapo/client-core/translation-stream";
import {
    ACTIVATION_RECHECK_MS,
    errorMessage,
    type AccountAccess,
    type BrowserModelState,
    type Operation,
} from "./messages";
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
const localSetup = element<HTMLButtonElement>("local-setup");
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
const accountRetry = element<HTMLButtonElement>("account-retry");
const settingsToggle = element<HTMLButtonElement>("settings-toggle");
const quickActions = element<HTMLInputElement>("quick-actions-toggle");
const status = element("status");
let preferences: Preferences;
let access: AccountAccess | undefined;
let accessExpiry: ReturnType<typeof setTimeout> | undefined;
let accountRequest = 0;
let browserModel: BrowserModelState | undefined;
let browserStatusRequest = 0;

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

function canUseOnline() {
    return access?.status === "active" && access.expiresAtMs > Date.now();
}

function renderAccount() {
    const label = element("account");
    const loading = cloudConfigured && !access;
    const unavailable = cloudConfigured && access?.status === "unavailable";
    const account = access?.account;
    const identity = account && (account.email || account.name || "SAPO account");
    label.textContent = !cloudConfigured
        ? "Online needs a Convex deployment."
        : unavailable
          ? "Couldn’t check access"
          : canUseOnline()
            ? "Polyglot"
            : access?.status === "free"
              ? "Free"
              : access?.status === "activating"
                ? "Activating Polyglot…"
                : "";
    label.hidden = !label.textContent;
    element("account-loading").hidden = !loading;
    accountRetry.hidden = !unavailable;
    accountButton.hidden = !cloudConfigured || loading || (unavailable && !identity);
    accountButton.disabled = accountButton.hidden;
    accountButton.textContent = identity || "Sign in";
    accountButton.title = identity || "";
    accountButton.classList.toggle("account-identity", Boolean(identity));
    if (preferences) renderProvider();
}

async function loadAccount() {
    const request = ++accountRequest;
    clearTimeout(accessExpiry);
    if (access?.status !== "activating") access = undefined;
    renderAccount();
    if (!cloudConfigured) return;
    let next: AccountAccess;
    try {
        next = await send<AccountAccess>("account:get");
    } catch {
        next = { status: "unavailable", account: null };
    }
    if (request !== accountRequest) return;
    access = next;
    const recheckAfter = access.status === "active"
        ? Math.min(Math.max(0, access.expiresAtMs - Date.now()), 2_147_483_647)
        : access.status === "activating" ? ACTIVATION_RECHECK_MS : undefined;
    if (recheckAfter !== undefined)
        accessExpiry = setTimeout(() => void loadAccount(), recheckAfter);
    renderAccount();
}

async function refreshBrowserStatus() {
    const request = ++browserStatusRequest;
    let state: BrowserModelState;
    try {
        state = await send<BrowserModelState>("model:status");
    } catch (error) {
        state = { status: "error", label: "", error: errorMessage(error, "Browser model unavailable.") };
    }
    if (request !== browserStatusRequest) return;
    browserModel = state;
    element("browser-status").textContent =
        state.error ??
        (state.status === "ready" || state.status === "loading" ? state.label : "No GGUF model loaded.");
    renderProvider();
}

function needsLocalSetup() {
    return preferences.local.source === "server"
        ? !preferences.local.serverModel
        : browserModel?.status === "empty" || browserModel?.status === "error";
}

function renderProvider() {
    const { enabled, source: modelSource, serverModel } = preferences.local;
    const canUseCloud = canUseOnline();
    const usingLocal = enabled || !canUseCloud;
    const modelName = modelSource === "server"
        ? serverModel
        : browserModel?.status === "ready" ? browserModel.label : "";
    const setupNeeded = needsLocalSetup();
    const offerLocal = access?.status === "unavailable" && !enabled;
    element("provider-switch").hidden = !canUseCloud;
    online.setAttribute("aria-pressed", String(!usingLocal));
    local.setAttribute("aria-pressed", String(usingLocal));
    const localDescription = modelName
        ? (canUseCloud ? `${modelName} · Translation and respelling` : `Local · ${modelName}`)
        : setupNeeded ? "" : "Browser model";
    providerDescription.textContent = usingLocal ? localDescription : SUBSCRIPTION_REQUIRED_MESSAGE;
    providerDescription.hidden = !providerDescription.textContent;
    localSetup.hidden = !usingLocal || (!setupNeeded && !offerLocal);
    localSetup.textContent = setupNeeded ? "Set up Local AI" : "Use Local";
    serverForm.hidden = modelSource !== "server";
    element("browser-model").hidden = modelSource !== "browser";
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
            const sourceChanged = preferences.local.source !== next.local.source;
            preferences = next;
            if (sourceChanged) {
                browserModel = undefined;
                ++browserStatusRequest;
            }
            renderAppearance(next.theme);
            renderProvider();
            if (sourceChanged && next.local.source === "browser") void refreshBrowserStatus();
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
        void send("account:open", { signedIn: Boolean(access?.account) }).catch(fail);
    });
    accountRetry.addEventListener("click", () => void loadAccount());
    chrome.runtime.onMessage.addListener((message, sender) => {
        if (
            message?.type === "account:recheck" &&
            sender.id === chrome.runtime.id &&
            sender.url === chrome.runtime.getURL("background.js")
        ) void loadAccount();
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
    if (preferences.local.source === "browser") void refreshBrowserStatus();

    online.addEventListener("click", () => {
        if (canUseOnline()) change({ local: { enabled: false } });
    });
    local.addEventListener("click", () => {
        if (!canUseOnline()) return;
        change({ local: { enabled: true } });
        if (needsLocalSetup()) selectSettings(true);
    });
    localSetup.addEventListener("click", () => {
        if (access?.status === "unavailable" && !preferences.local.enabled)
            change({ local: { enabled: true } });
        if (needsLocalSetup()) selectSettings(true);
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
