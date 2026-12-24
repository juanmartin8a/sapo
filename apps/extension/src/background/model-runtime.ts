import { EMPTY_MODEL } from "@/constants/extension";
import type { BrowserModelState } from "@/types/messages";

const modelPath = "offscreen.html";
export const modelPage = chrome.runtime.getURL(modelPath);
const frameId = "model-runtime";
let opening: Promise<void> | undefined;

async function hasModelRuntime() {
    if (SAPO_FIREFOX) return Boolean(document.getElementById(frameId));
    const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [modelPage],
    });
    return contexts.length > 0;
}

async function readModelStatus(): Promise<BrowserModelState> {
    const state = await chrome.runtime.sendMessage({ type: "engine:status" });
    if (!state) throw new Error("The browser model failed to start. Try again.");
    return state;
}

export async function browserModelStatus(): Promise<BrowserModelState> {
    if (opening) await opening;
    if (!(await hasModelRuntime())) return EMPTY_MODEL;
    try {
        return await readModelStatus();
    } catch (error) {
        if (!(await hasModelRuntime())) return EMPTY_MODEL;
        throw error;
    }
}

async function createModelRuntime() {
    if (await hasModelRuntime()) return;
    if (!SAPO_FIREFOX) {
        await chrome.offscreen.createDocument({
            url: modelPath,
            reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.BLOBS],
            justification:
                "Keep the optional on-device GGUF model and its inference worker in memory after the toolbar popup closes.",
        });
        return;
    }

    // The persistent Firefox background page owns the frame. Check the listener
    // before the manager sends files, since a load event alone can't confirm script startup.
    const frame = document.createElement("iframe");
    frame.id = frameId;
    frame.src = modelPage;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        await new Promise<void>((resolve, reject) => {
            timeout = setTimeout(
                () => reject(new Error("Browser model startup timed out.")),
                10_000,
            );
            frame.onload = () => {
                void readModelStatus().then(() => resolve(), reject);
            };
            document.body.append(frame);
        });
    } catch (error) {
        frame.remove();
        throw error;
    } finally {
        clearTimeout(timeout);
        frame.onload = null;
    }
}

export function openModelRuntime() {
    opening ??= createModelRuntime().finally(() => {
        opening = undefined;
    });
    return opening;
}
