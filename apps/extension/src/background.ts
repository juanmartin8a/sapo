import { translateOnServer } from "@sapo/browser-ai/server";
import { AUTO_DETECT_LANGUAGE_LABEL } from "@sapo/client-core/constants/languages";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { getAccount, transformOnline } from "./cloud";
import {
    getPreferences,
    readLanguages,
    readSelectionDefaults,
    serverConnection,
    website,
} from "./settings";
import {
    EMPTY_MODEL,
    MAX_INPUT_CHARACTERS,
    SELECTION_ACTIONS,
    errorMessage,
    type BrowserModelState,
    type ContentMessage,
    type SelectionContext,
    type TransformMessage,
    type TransformReply,
    type TransformResult,
} from "./messages";

const selectionMenuId = "sapo-selection";
const offscreenPath = "offscreen.html";
let creating: Promise<void> | undefined;
let saving = Promise.resolve();

function existingModelRuntime() {
    return chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [chrome.runtime.getURL(offscreenPath)],
    });
}

async function selectionContext(): Promise<SelectionContext> {
    const { theme, local } = await getPreferences();
    if (!local.enabled) return { theme, provider: "online" };
    const model: BrowserModelState | undefined =
        local.source === "browser" && (await existingModelRuntime()).length
            ? await chrome.runtime.sendMessage({ type: "engine:status" }).catch(() => undefined)
            : undefined;
    const identity = JSON.stringify(
        local.source === "server"
            ? [local.source, local.baseUrl, local.serverModel]
            : [local.source, local.acceleration, model?.status, model?.label],
    );
    // Share an identifier for repeat matching without exposing local server settings.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
    const provider = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("");
    return { theme, provider };
}

async function openModelRuntime() {
    if (creating) return creating;
    creating = (async () => {
        if ((await existingModelRuntime()).length) return;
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

async function useSelection(tabId: number, message: ContentMessage) {
    try {
        if (await sendSelectionMessage(tabId, message)) return;
    } catch {
        // The first invocation on a page needs to inject the selection controls.
    }
    const target = { tabId };
    await chrome.scripting.insertCSS({ target, files: ["content.css"], origin: "USER" });
    await chrome.scripting.executeScript({ target, files: ["content.js"] });
    await sendSelectionMessage(tabId, message);
}

chrome.runtime.onInstalled.addListener(() => {
    void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    chrome.contextMenus.removeAll(() => {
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
    });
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
    const allowedSender =
        type === "selection:defaults" || type === "selection:context"
            ? sender.tab?.id !== undefined && sender.frameId === 0
            : sender.url?.startsWith(chrome.runtime.getURL(""));
    if (sender.id !== chrome.runtime.id || !allowedSender) return;
    // Ignore the service worker's messages forwarded to the private model document.
    let task: Promise<unknown>;
    switch (type) {
        case "selection:defaults":
            task = getPreferences().then(readSelectionDefaults);
            break;
        case "selection:context":
            task = selectionContext();
            break;
        case "account:get":
            task = getAccount();
            break;
        case "account:open":
            task = chrome.tabs.create({
                url: new URL(message.signedIn ? "/settings/" : "/auth/", website).href,
            });
            break;
        case "settings:save": {
            const patch = message.patch;
            task = saving.then(async () => {
                const current = await getPreferences();
                await chrome.storage.local.set({
                    preferences: {
                        ...current,
                        ...patch,
                        local: { ...current.local, ...patch?.local },
                    },
                });
                return getPreferences();
            });
            saving = task.then(
                () => undefined,
                () => undefined,
            );
            break;
        }
        case "tab:status":
        case "tab:set-quick-actions":
            task = (async () => {
                const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
                const tabId = tab?.id;
                if (type === "tab:status") {
                    if (tabId === undefined) return false;
                    const enabled = await sendSelectionMessage(tabId, {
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
            task = existingModelRuntime().then((contexts) =>
                contexts.length
                    ? chrome.runtime.sendMessage({ type: "engine:status" })
                    : EMPTY_MODEL,
            );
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
    onCanStop: () => void,
): Promise<TransformResult> {
    if (
        (message.operation !== "translate" && message.operation !== "respell") ||
        typeof message.input !== "string" ||
        !message.input.trim() ||
        Array.from(message.input).length > MAX_INPUT_CHARACTERS
    ) {
        throw new Error("Select readable text up to 10,000 characters.");
    }
    const settings = await getPreferences();
    const languages = readLanguages(message.languages, settings);
    const translateThenRespell =
        message.operation === "respell" && message.translateThenRespell === true;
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
    const signal = controller.signal;
    signal.throwIfAborted();
    let output = "";
    if (settings.local.enabled && message.operation === "respell") {
        throw new Error("Respelling uses Online. Switch to Online in the SAPO popup.");
    }
    if (!settings.local.enabled) {
        if (translateThenRespell) onCanStop();
        output = await transformOnline(request, controller, onCanStop);
    } else if (settings.local.source === "server") {
        const connection = await serverConnection(settings.local.baseUrl);
        signal.throwIfAborted();
        onCanStop();
        await translateOnServer(
            connection,
            settings.local.serverModel,
            request,
            signal,
            (value) => {
                output += value;
            },
        );
    } else {
        if (!(await existingModelRuntime()).length) {
            throw new Error("Load a GGUF model from SAPO → Settings → Local AI.");
        }
        const id = crypto.randomUUID();
        const cancel = () => {
            void chrome.runtime.sendMessage({ type: "engine:cancel", id }).catch(() => undefined);
        };
        signal.throwIfAborted();
        signal.addEventListener("abort", cancel, { once: true });
        try {
            onCanStop();
            const response = await chrome.runtime.sendMessage({
                type: "engine:translate",
                request,
                id,
            });
            if (response?.type !== "complete")
                throw new Error(response?.message ?? "The browser model is unavailable.");
            output = response.output;
        } finally {
            signal.removeEventListener("abort", cancel);
        }
    }
    signal.throwIfAborted();
    return { type: "complete", output };
}

chrome.runtime.onConnect.addListener((port) => {
    if (
        port.name !== "sapo:transform" ||
        port.sender?.id !== chrome.runtime.id ||
        port.sender.tab?.id === undefined
    )
        return;
    const controller = new AbortController();
    let started = false;
    let stoppable = false;
    const post = (reply: TransformReply) => {
        if (!controller.signal.aborted) port.postMessage(reply);
    };
    port.onDisconnect.addListener(() => controller.abort());
    port.onMessage.addListener((message: TransformMessage) => {
        if (started || message?.type !== "start") return;
        started = true;
        void transform(message, controller, () => {
            if (stoppable) return;
            stoppable = true;
            post({ type: "stoppable" });
        })
            .catch((error: unknown): TransformResult => ({
                type: "error",
                message: errorMessage(error, "SAPO couldn’t finish the request."),
            }))
            .then(post)
            .catch(() => undefined);
    });
});
