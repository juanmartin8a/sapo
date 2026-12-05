import { translateOnServer } from "@sapo/browser-ai/server";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { getAccount, transformOnline } from "./cloud";
import { getPreferences, serverConnection, website } from "./settings";
import {
    EMPTY_MODEL,
    errorMessage,
    type ContentMessage,
    type Operation,
    type TransformMessage,
    type TransformReply,
} from "./messages";

const MAX_INPUT_CHARACTERS = 10_000;
const menuIds: Record<Operation, string> = { translate: "sapo-translate", respell: "sapo-respell" };
const offscreenPath = "offscreen.html";
let creating: Promise<void> | undefined;
let saving = Promise.resolve();

function existingModelRuntime() {
    return chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [chrome.runtime.getURL(offscreenPath)],
    });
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

async function useSelection(tabId: number, message: ContentMessage) {
    const send = () => chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
    try {
        if (await send()) return;
    } catch {
        // The first invocation on a page needs to inject the selection controls.
    }
    const target = { tabId };
    await chrome.scripting.insertCSS({ target, files: ["content.css"], origin: "USER" });
    await chrome.scripting.executeScript({ target, files: ["content.js"] });
    await send();
}

chrome.runtime.onInstalled.addListener(() => {
    void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    chrome.contextMenus.removeAll(() => {
        for (const [operation, id] of Object.entries(menuIds)) {
            chrome.contextMenus.create({
                id,
                title: operation === "translate" ? "Translate with SAPO" : "Respell with SAPO",
                contexts: ["selection"],
                documentUrlPatterns: ["https://*/*", "http://*/*"],
            });
        }
    });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
    const operation =
        info.menuItemId === menuIds.translate
            ? "translate"
            : info.menuItemId === menuIds.respell
              ? "respell"
              : null;
    if (operation && tab?.id && !info.editable && !info.frameId) {
        void useSelection(tab.id, { type: "selection:operate", operation }).catch(() => undefined);
    }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("")))
        return;
    // Ignore the service worker's messages forwarded to the private model document.
    let task: Promise<unknown>;
    switch (message?.type) {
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
        case "tab:enable":
            task = (async () => {
                const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
                if (tab?.id === undefined) throw new Error("Open a webpage to use SAPO.");
                await useSelection(tab.id, { type: "selection:show" });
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
): Promise<TransformReply> {
    if (
        (message.operation !== "translate" && message.operation !== "respell") ||
        typeof message.input !== "string" ||
        !message.input.trim() ||
        Array.from(message.input).length > MAX_INPUT_CHARACTERS
    ) {
        throw new Error("Select readable text up to 10,000 characters.");
    }
    const settings = await getPreferences();
    const targetLanguage =
        message.operation === "respell" ? settings.respellLanguage : settings.targetLanguage;
    const request: TranslationRequest = {
        input: message.input,
        operation: message.operation,
        inputLanguage: settings.inputLanguage,
        targetLanguage,
        translateThenRespell: false,
        respellLanguage: settings.respellLanguage,
    };
    const signal = controller.signal;
    signal.throwIfAborted();
    let output = "";
    if (settings.local.enabled && message.operation === "respell") {
        throw new Error("Respelling uses Online. Switch to Online in the SAPO popup.");
    }
    if (!settings.local.enabled) {
        output = await transformOnline(request, controller);
    } else if (settings.local.source === "server") {
        const connection = await serverConnection(settings.local.baseUrl);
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
    port.onDisconnect.addListener(() => controller.abort());
    port.onMessage.addListener((message: TransformMessage) => {
        if (started || message?.type !== "start") return;
        started = true;
        void transform(message, controller)
            .catch((error: unknown): TransformReply => ({
                type: "error",
                message: errorMessage(error, "SAPO couldn’t finish the request."),
            }))
            .then((reply) => {
                if (!controller.signal.aborted) port.postMessage(reply);
            })
            .catch(() => undefined);
    });
});
