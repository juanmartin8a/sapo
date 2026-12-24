import { generateOnServer } from "@sapo/browser-ai/server";
import { AUTO_DETECT_LANGUAGE_LABEL } from "@sapo/client-core/constants/languages";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { EMPTY_MODEL, SELECTION_ACTIONS } from "@/constants/extension";
import {
    checkAccountAccess,
    LOCAL_ONLY_ACCESS_KEY,
    requiresLocal,
    resolveTransformRoute,
} from "@/lib/access";
import { transformOnline } from "@/lib/cloud";
import { exceedsMaxInput } from "@/lib/input";
import { transformLocal } from "@/lib/local";
import { errorMessage } from "@/lib/runtime";
import {
    getPreferences,
    getSettingsSnapshot,
    localIdentity,
    readLanguages,
    readSelectionDefaults,
    saveStoredSettings,
    serverConnection,
    shouldAbortTransform,
    website,
    type Preferences,
} from "@/lib/settings";
import type {
    BrowserModelState,
    ContentMessage,
    SelectionContext,
    TransformMessage,
    TransformProgress,
    TransformReply,
    TransformResult,
} from "@/types/messages";

const selectionMenuId = "sapo-selection";
const offscreenPath = "offscreen.html";
type ActiveTransform = { local: Preferences["local"]; usingLocal?: boolean };
const activeTransforms = new Map<AbortController, ActiveTransform>();
const browserProgress = new Map<string, (progress: TransformProgress) => void>();
let creating: Promise<void> | undefined;
let settingsQueue = Promise.resolve();

function enforceStorageAccess() {
    if (SAPO_FIREFOX) return;
    void chrome.storage.local
        .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
        .catch(() => undefined);
}

enforceStorageAccess();

function queueSettings<T>(operation: () => Promise<T>) {
    const task = settingsQueue.then(operation);
    settingsQueue = task.then(
        () => undefined,
        () => undefined,
    );
    return task;
}

async function hasModelRuntime() {
    if (SAPO_FIREFOX) return Boolean(document.getElementById("model-runtime"));
    const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [chrome.runtime.getURL(offscreenPath)],
    });
    return contexts.length > 0;
}

async function browserModelStatus(): Promise<BrowserModelState> {
    if (!(await hasModelRuntime())) return EMPTY_MODEL;
    try {
        return (await chrome.runtime.sendMessage({ type: "engine:status" })) ?? EMPTY_MODEL;
    } catch (error) {
        if (!(await hasModelRuntime())) return EMPTY_MODEL;
        throw error;
    }
}

function abortAffectedTransforms(previous: Preferences["local"], next: Preferences["local"]) {
    for (const [controller, request] of activeTransforms) {
        if (shouldAbortTransform(request, previous, next)) {
            controller.abort(new Error("The model or provider changed. Try again."));
        }
    }
}

async function localProvider(local: Preferences["local"], model?: BrowserModelState) {
    const instanceId = model?.status === "ready" ? model.instanceId : undefined;
    const identity = JSON.stringify([localIdentity(local), instanceId]);
    // Share an identifier for repeat matching without exposing local server settings.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
    );
}

async function useLocalByDefault() {
    const inMemory = requiresLocal();
    if (inMemory !== undefined) return inMemory;
    const hint = await chrome.storage.session
        .get<{ [LOCAL_ONLY_ACCESS_KEY]?: number }>(LOCAL_ONLY_ACCESS_KEY)
        .catch(() => undefined);
    const expiresAt = hint?.[LOCAL_ONLY_ACCESS_KEY];
    return requiresLocal() ?? (typeof expiresAt === "number" && expiresAt > Date.now());
}

async function selectionContext(): Promise<SelectionContext> {
    const { theme, local } = await queueSettings(getPreferences);
    if (!local.enabled && !(await useLocalByDefault())) return { theme, provider: "online" };
    const model =
        local.source === "browser"
            ? await browserModelStatus().catch(() => EMPTY_MODEL)
            : undefined;
    return { theme, provider: await localProvider(local, model) };
}

async function openModelRuntime() {
    if (creating) return creating;
    creating = (async () => {
        if (await hasModelRuntime()) return;
        if (SAPO_FIREFOX) {
            // Keep the existing messaging and file channel in a separate extension frame.
            await new Promise<void>((resolve) => {
                const frame = document.createElement("iframe");
                frame.id = "model-runtime";
                frame.src = chrome.runtime.getURL(offscreenPath);
                frame.onload = () => resolve();
                document.body.append(frame);
            });
            return;
        }
        await chrome.offscreen.createDocument({
            url: offscreenPath,
            reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.BLOBS],
            justification:
                "Keep the optional on-device GGUF model and its inference worker in memory after the toolbar popup closes.",
        });
    })().finally(() => {
        creating = undefined;
    });
    return creating;
}

function sendSelectionMessage(tabId: number, message: ContentMessage) {
    return chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
}

async function trySelectionMessage(tabId: number, message: ContentMessage) {
    // Firefox logs a missing receiver even when we catch the rejected message.
    if (SAPO_FIREFOX) {
        const [frame] = await chrome.scripting.executeScript({
            target: { tabId },
            func: () =>
                Boolean((globalThis as { sapoSelectionActive?: boolean }).sapoSelectionActive),
        });
        if (!frame?.result) return false;
    }
    return sendSelectionMessage(tabId, message);
}

async function useSelection(tabId: number, message: ContentMessage) {
    try {
        if (await trySelectionMessage(tabId, message)) return;
    } catch {
        // The first invocation on a page needs to inject the selection controls.
    }
    const target = { tabId };
    await chrome.scripting.insertCSS({ target, files: ["content.css"], origin: "USER" });
    await chrome.scripting.executeScript({ target, files: ["content.js"] });
    await sendSelectionMessage(tabId, message);
}

chrome.runtime.onStartup.addListener(() => {
    enforceStorageAccess();
});

async function registerMenus() {
    await chrome.contextMenus.removeAll();
    const selectionOnly: chrome.contextMenus.CreateProperties = {
        contexts: ["selection"],
        documentUrlPatterns: ["https://*/*", "http://*/*"],
    };
    chrome.contextMenus.create({ ...selectionOnly, id: selectionMenuId, title: "S A P O" });
    for (const [action, title] of SELECTION_ACTIONS) {
        chrome.contextMenus.create({
            ...selectionOnly,
            id: `${selectionMenuId}-${action}`,
            parentId: selectionMenuId,
            title,
        });
    }
}

if (SAPO_FIREFOX) void registerMenus();
else
    chrome.runtime.onInstalled.addListener(() => {
        enforceStorageAccess();
        void registerMenus();
    });

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id === undefined || info.editable || info.frameId) return;
    const item = SELECTION_ACTIONS.find(
        ([action]) => info.menuItemId === `${selectionMenuId}-${action}`,
    );
    if (!item) return;
    void useSelection(tab.id, { type: "selection:apply", action: item[0] }).catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    const type = message?.type;
    if (type === "engine:progress") {
        const progress = message.progress;
        if (
            sender.id === chrome.runtime.id &&
            sender.url === chrome.runtime.getURL(offscreenPath) &&
            (progress?.type === "preview" || progress?.type === "output") &&
            typeof progress.value === "string"
        ) {
            browserProgress.get(message.id)?.(progress);
            respond();
        }
        return;
    }
    const allowedSender =
        type === "selection:defaults" || type === "selection:context"
            ? sender.tab?.id !== undefined && sender.frameId === 0
            : sender.url?.startsWith(chrome.runtime.getURL(""));
    if (sender.id !== chrome.runtime.id || !allowedSender) return;
    // Ignore the service worker's messages forwarded to the private model document.
    let task: Promise<unknown>;
    switch (type) {
        case "selection:defaults":
            task = queueSettings(getPreferences).then(readSelectionDefaults);
            break;
        case "selection:context":
            task = selectionContext();
            break;
        case "account:get":
            task = checkAccountAccess(true).then(({ access }) => access);
            break;
        case "account:open":
            task = chrome.tabs.create({
                url: new URL(message.signedIn ? "/settings/" : "/auth/", website).href,
            });
            break;
        case "settings:get":
            task = queueSettings(getSettingsSnapshot);
            break;
        case "settings:save": {
            const patch = message.patch;
            const serverKey = typeof message.serverKey === "string" ? message.serverKey : undefined;
            task = queueSettings(async () => {
                const { previous, next } = await saveStoredSettings(patch, serverKey);
                abortAffectedTransforms(previous.local, next.local);
                return next;
            });
            break;
        }
        case "tab:status":
        case "tab:set-quick-actions":
            task = (async () => {
                const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
                const tabId = tab?.id;
                if (type === "tab:status") {
                    if (tabId === undefined) return false;
                    const enabled = await trySelectionMessage(tabId, {
                        type: "selection:status",
                    }).catch(() => false);
                    return enabled === true;
                }
                if (tabId === undefined) throw new Error("Open a webpage to use SAPO.");
                await useSelection(tabId, {
                    type: "selection:set-quick-actions",
                    enabled: message.enabled === true,
                });
            })();
            break;
        case "model:open":
            task = openModelRuntime();
            break;
        case "model:status":
            task = browserModelStatus();
            break;
        default:
            return;
    }
    void task.then(
        (value) => respond({ ok: true, value }),
        (error: unknown) =>
            respond({ ok: false, error: errorMessage(error, "SAPO is unavailable.") }),
    );
    return true;
});

async function transform(
    message: Extract<TransformMessage, { type: "start" }>,
    controller: AbortController,
    post: (reply: TransformReply) => void,
): Promise<TransformResult> {
    if (
        (message.operation !== "translate" && message.operation !== "respell") ||
        typeof message.input !== "string" ||
        !message.input.trim() ||
        exceedsMaxInput(message.input)
    ) {
        throw new Error("Select readable text up to 10,000 characters.");
    }
    const signal = controller.signal;
    const { settings, active } = await queueSettings(async () => {
        const preferences = await getPreferences();
        signal.throwIfAborted();
        const active: ActiveTransform = { local: preferences.local };
        activeTransforms.set(controller, active);
        return { settings: preferences, active };
    });
    const translateThenRespell =
        message.operation === "respell" && message.translateThenRespell === true;
    const languages = readLanguages(message.languages, settings, translateThenRespell);
    const request: TranslationRequest = {
        ...languages,
        input: message.input,
        inputLanguage: AUTO_DETECT_LANGUAGE_LABEL,
        operation: message.operation,
        targetLanguage:
            message.operation === "respell" && !translateThenRespell
                ? languages.respellLanguage
                : languages.targetLanguage,
        translateThenRespell,
    };
    signal.throwIfAborted();
    const local = settings.local;
    const onProgress = (progress: TransformProgress) => {
        if (!signal.aborted) post(progress);
    };
    const route = await resolveTransformRoute(local.enabled, signal, () =>
        post({ type: "checking-access" }),
    );
    signal.throwIfAborted();
    if (route.provider === "online") {
        active.usingLocal = false;
        post({ type: "running", provider: "online" });
        const result = await transformOnline(request, controller, route.auth, onProgress);
        signal.throwIfAborted();
        return { type: "complete", ...result };
    }

    active.usingLocal = true;
    if (local.source === "server") {
        const { baseUrl, serverModel } = local;
        if (!serverModel) throw new Error("Select a local model in SAPO → Settings → Local AI.");
        const connection = await queueSettings(() => serverConnection(baseUrl));
        const provider = await localProvider(local);
        signal.throwIfAborted();
        post({ type: "running", provider });
        const result = await transformLocal(
            request,
            (prompt, stageSignal, onText) =>
                generateOnServer(connection, serverModel, prompt, stageSignal, onText),
            signal,
            onProgress,
        );
        signal.throwIfAborted();
        return { type: "complete", ...result };
    }

    const model = await browserModelStatus();
    if (model.status !== "ready") {
        throw new Error("Load a GGUF model from SAPO → Settings → Local AI.");
    }
    const provider = await localProvider(local, model);
    signal.throwIfAborted();
    post({ type: "running", provider });
    const id = crypto.randomUUID();
    const cancel = () => {
        void chrome.runtime.sendMessage({ type: "engine:cancel", id }).catch(() => undefined);
    };
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    browserProgress.set(id, onProgress);
    try {
        const response: TransformResult | undefined = await chrome.runtime.sendMessage({
            type: "engine:transform",
            request,
            id,
            expectedInstanceId: model.instanceId,
        });
        signal.throwIfAborted();
        if (response?.type !== "complete") {
            throw new Error(response?.message ?? "The browser model is unavailable.");
        }
        return response;
    } finally {
        browserProgress.delete(id);
        signal.removeEventListener("abort", cancel);
    }
}

chrome.runtime.onConnect.addListener((port) => {
    if (
        port.name !== "sapo:transform" ||
        port.sender?.id !== chrome.runtime.id ||
        port.sender.tab?.id === undefined ||
        port.sender.frameId !== 0
    )
        return;
    const controller = new AbortController();
    let disconnected = false;
    let started = false;
    const post = (reply: TransformReply) => {
        if (disconnected) return;
        try {
            port.postMessage(reply);
        } catch {
            disconnected = true;
            controller.abort();
        }
    };
    port.onDisconnect.addListener(() => {
        disconnected = true;
        controller.abort();
    });
    port.onMessage.addListener((message: TransformMessage) => {
        if (started || message?.type !== "start") return;
        started = true;
        void transform(message, controller, post)
            .catch((error: unknown): TransformResult => ({
                type: "error",
                message: errorMessage(error, "SAPO couldn’t finish the request."),
            }))
            .then(post)
            .finally(() => activeTransforms.delete(controller))
            .catch(() => undefined);
    });
});
