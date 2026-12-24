import { SERVER_PRESETS, normalizeServerUrl } from "@sapo/browser-ai/config";
import { listServerModels } from "@sapo/browser-ai/server";
import {
    ACTIVATION_RECHECK_MS,
    MODEL_CHANNEL,
    combinedRespellLanguages,
    outputLanguages,
} from "@/constants/extension";
import { element, options, setTheme } from "@/lib/dom";
import { errorMessage, getSettings, savePreferences, send } from "@/lib/runtime";
import {
    cloudConfigured,
    parsePreferences,
    serverOrigin,
    serverPermission,
    website,
    type Preferences,
} from "@/lib/settings";
import type {
    AccountAccess,
    BrowserModelChannelMessage,
    BrowserModelState,
    Operation,
} from "@/types/messages";

const homeSection = element("home");
const settingsSection = element("settings");
const providerSwitch = element("provider-switch");
const online = element<HTMLButtonElement>("online");
const local = element<HTMLButtonElement>("local");
const providerDescription = element("provider-description");
const localSetup = element<HTMLButtonElement>("local-setup");
const translateDefaults = element<HTMLButtonElement>("translate-defaults");
const respellDefaults = element<HTMLButtonElement>("respell-defaults");
const translateFields = element("translate-fields");
const respellFields = element("respell-fields");
const respellRow = element("respell-row");
const respellTargetRow = element("respell-target-row");
const combinedRespellRow = element("combined-respell-row");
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
const browserModelSection = element("browser-model");
const browserStatus = element("browser-status");
const accountLabel = element("account");
const accountLoading = element("account-loading");
const accountButton = element<HTMLButtonElement>("account-button");
const accountRetry = element<HTMLButtonElement>("account-retry");
const settingsToggle = element<HTMLButtonElement>("settings-toggle");
const quickActions = element<HTMLInputElement>("quick-actions-toggle");
const status = element("status");
const modelChannel = new BroadcastChannel(MODEL_CHANNEL);

let preferences: Preferences;
let access: AccountAccess | undefined;
let accessExpiry: ReturnType<typeof setTimeout> | undefined;
let accountRequest = 0;
let browserModel: BrowserModelState | undefined;
let browserStatusRequest = 0;
let endpointOrigin: string | null = null;
let discoveryController: AbortController | undefined;
let savingServer = false;

function message(text: string, isError = false) {
    status.textContent = text;
    status.dataset.error = String(isError);
}

function fail(error: unknown) {
    message(errorMessage(error, "SAPO is unavailable. Try again."), true);
}

function cancelDiscovery() {
    discoveryController?.abort();
    discoveryController = undefined;
}

function clearServerCredentialsIfOriginChanged(nextUrl: string) {
    const nextOrigin = serverOrigin(nextUrl);
    if (nextOrigin === endpointOrigin) return;
    endpointOrigin = nextOrigin;
    key.value = "";
    model.value = "";
    models.replaceChildren();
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
    const loading = cloudConfigured && !access;
    const unavailable = cloudConfigured && access?.status === "unavailable";
    const account = access?.account;
    const identity = account && (account.email || account.name || "SAPO account");
    accountLabel.textContent = !cloudConfigured
        ? "Online needs a Convex deployment."
        : unavailable
          ? "Couldn’t check access"
          : canUseOnline()
            ? "Polyglot"
            : access?.status === "inactive"
              ? "No active subscription"
              : access?.status === "activating"
                ? "Activating Polyglot…"
                : "";
    accountLabel.hidden = !accountLabel.textContent;
    accountLoading.hidden = !loading;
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
    const recheckAfter =
        access.status === "active"
            ? Math.min(Math.max(0, access.expiresAtMs - Date.now()), 2_147_483_647)
            : access.status === "activating"
              ? ACTIVATION_RECHECK_MS
              : undefined;
    if (recheckAfter !== undefined) {
        accessExpiry = setTimeout(() => void loadAccount(), recheckAfter);
    }
    renderAccount();
}

function renderBrowserStatus(state: BrowserModelState, notice?: string) {
    browserModel = state;
    browserStatus.textContent =
        notice ??
        (state.status === "error"
            ? state.error
            : state.status === "ready" || state.status === "loading"
              ? state.label
              : "No GGUF model loaded.");
    if (preferences) renderProvider();
}

async function refreshBrowserStatus() {
    const request = ++browserStatusRequest;
    let state: BrowserModelState;
    try {
        state = await send<BrowserModelState>("model:status");
    } catch (error) {
        state = {
            status: "error",
            label: "",
            error: errorMessage(error, "Browser model unavailable."),
        };
    }
    if (request !== browserStatusRequest) return;
    renderBrowserStatus(state);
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
    const modelName =
        modelSource === "server"
            ? serverModel
            : browserModel?.status === "ready"
              ? browserModel.label
              : "";
    const setupNeeded = needsLocalSetup();
    const offerLocal = access?.status === "unavailable" && !enabled;
    providerSwitch.hidden = !canUseCloud;
    online.setAttribute("aria-pressed", String(!usingLocal));
    local.setAttribute("aria-pressed", String(usingLocal));
    const localDescription = modelName
        ? canUseCloud
            ? `${modelName} · Translation and respelling`
            : `Local · ${modelName}`
        : setupNeeded
          ? ""
          : "Browser model";
    providerDescription.textContent = usingLocal
        ? localDescription
        : "Polyglot · Translation and respelling";
    providerDescription.hidden = !providerDescription.textContent;
    localSetup.hidden = !usingLocal || (!setupNeeded && !offerLocal);
    localSetup.textContent = setupNeeded ? "Set up Local AI" : "Use Local";
    serverForm.hidden = modelSource !== "server";
    browserModelSection.hidden = modelSource !== "browser";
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
    translateFields.hidden = !translating;
    respellFields.hidden = translating;
}

function renderRespellDefaults(translateThenRespell: boolean) {
    translateFirst.checked = translateThenRespell;
    respellRow.hidden = translateThenRespell;
    respellTargetRow.hidden = !translateThenRespell;
    combinedRespellRow.hidden = !translateThenRespell;
}

function syncPreferences(next: Preferences, updateServerInputs = false) {
    const sourceChanged = !preferences || preferences.local.source !== next.local.source;
    preferences = next;
    target.value = next.targetLanguage;
    respell.value = next.respellLanguage;
    combinedRespell.value = next.combinedRespellLanguage;
    respellTarget.value = next.respellTargetLanguage;
    renderRespellDefaults(next.translateThenRespell);
    localSource.value = next.local.source;
    if (updateServerInputs) {
        const nextOrigin = serverOrigin(next.local.baseUrl);
        if (nextOrigin !== endpointOrigin) {
            key.value = "";
            models.replaceChildren();
        }
        presets.value = next.local.preset;
        endpoint.value = next.local.baseUrl;
        endpointOrigin = nextOrigin;
        model.value = next.local.serverModel;
    }
    if (sourceChanged) {
        browserModel = undefined;
        ++browserStatusRequest;
    }
    renderAppearance(next.theme);
    renderProvider();
    if (sourceChanged && next.local.source === "browser") void refreshBrowserStatus();
}

function apply(patch: Parameters<typeof savePreferences>[0], serverKey?: string) {
    message("");
    return savePreferences(patch, serverKey)
        .then((next) => {
            syncPreferences(next);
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
    settingsSection.hidden = !open;
    homeSection.hidden = open;
    message("");
}

async function configureServer(discovery: boolean) {
    cancelDiscovery();
    const url = normalizeServerUrl(endpoint.value);
    const origin = serverPermission(url);
    // Firefox MV2 already grants required hosts. Request optional hosts synchronously
    // from the click handler so the browser still recognizes the user gesture.
    const required =
        SAPO_FIREFOX &&
        chrome.runtime.getManifest().permissions?.some((permission) => permission === origin);
    if (!required && !(await chrome.permissions.request({ origins: [origin] }))) {
        throw new Error("Allow access to this server to use its models.");
    }
    const previousUrl = preferences.local.baseUrl;
    const apiKey = key.value.trim();
    if (previousUrl !== url) models.replaceChildren();
    const next = await apply(
        { local: { preset: presets.value, baseUrl: url, serverModel: model.value.trim() } },
        apiKey,
    );
    endpoint.value = next.local.baseUrl;
    endpointOrigin = serverOrigin(next.local.baseUrl);
    if (!discovery) {
        message("Server settings saved.");
        return;
    }
    const controller = new AbortController();
    discoveryController = controller;
    let choices: string[];
    try {
        choices = await listServerModels({ baseUrl: url, apiKey }, controller.signal);
    } finally {
        if (discoveryController === controller) discoveryController = undefined;
    }
    if (controller.signal.aborted) return;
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
    if (savingServer || !serverForm.reportValidity()) return;
    savingServer = true;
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
        if (!(error instanceof DOMException && error.name === "AbortError")) fail(error);
    } finally {
        savingServer = false;
        for (const control of controls) control.disabled = false;
    }
}

async function initialize() {
    element<HTMLAnchorElement>("website").href = website;
    accountButton.addEventListener("click", () => {
        void send("account:open", { signedIn: Boolean(access?.account) }).catch(fail);
    });
    accountRetry.addEventListener("click", () => void loadAccount());
    const backgroundUrl = chrome.runtime.getURL(
        SAPO_FIREFOX ? "_generated_background_page.html" : "background.js",
    );
    chrome.runtime.onMessage.addListener((incoming, sender) => {
        if (
            incoming?.type === "account:recheck" &&
            sender.id === chrome.runtime.id &&
            sender.url === backgroundUrl
        ) {
            void loadAccount();
        }
    });
    modelChannel.addEventListener("message", (event: MessageEvent<BrowserModelChannelMessage>) => {
        if (event.data?.type !== "state") return;
        ++browserStatusRequest;
        renderBrowserStatus(event.data.state, event.data.notice);
    });
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local" || !changes.preferences || savingServer) return;
        syncPreferences(
            parsePreferences(changes.preferences.newValue),
            Boolean(settingsSection.hidden),
        );
    });
    window.addEventListener("pagehide", () => {
        cancelDiscovery();
        clearTimeout(accessExpiry);
        modelChannel.close();
    });

    void loadAccount();
    options(target, outputLanguages);
    options(respell, outputLanguages);
    options(combinedRespell, combinedRespellLanguages);
    options(respellTarget, outputLanguages);
    presets.replaceChildren(...SERVER_PRESETS.map((preset) => new Option(preset.name, preset.id)));

    const snapshot = await getSettings();
    syncPreferences(snapshot.preferences, true);
    key.value = snapshot.serverKey;

    online.addEventListener("click", () => {
        if (canUseOnline()) change({ local: { enabled: false } });
    });
    local.addEventListener("click", () => {
        if (!canUseOnline()) return;
        change({ local: { enabled: true } });
        if (needsLocalSetup()) selectSettings(true);
    });
    localSetup.addEventListener("click", () => {
        if (access?.status === "unavailable" && !preferences.local.enabled) {
            change({ local: { enabled: true } });
        }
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
    settingsToggle.addEventListener("click", () => selectSettings(Boolean(settingsSection.hidden)));
    presets.addEventListener("change", () => {
        cancelDiscovery();
        const preset = SERVER_PRESETS.find((item) => item.id === presets.value);
        if (preset?.url && preset.url !== endpoint.value) {
            endpoint.value = preset.url;
            clearServerCredentialsIfOriginChanged(preset.url);
        }
    });
    endpoint.addEventListener("input", () => {
        cancelDiscovery();
        clearServerCredentialsIfOriginChanged(endpoint.value);
    });
    key.addEventListener("input", () => {
        cancelDiscovery();
        models.replaceChildren();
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
