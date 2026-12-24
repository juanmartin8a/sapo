import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { EMPTY_MODEL } from "../src/constants/extension.ts";

let frame: HTMLIFrameElement | undefined;
let appended = 0;
let listening = false;
const page = "moz-extension://test/offscreen.html";

Object.assign(globalThis, {
    chrome: {
        offscreen: {
            Reason: { WORKERS: "WORKERS", BLOBS: "BLOBS" },
            createDocument: async ({ url }: { url: string }) => {
                assert.equal(url, "offscreen.html");
                assert.equal(listening, false);
                listening = true;
            },
        },
        runtime: {
            ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" },
            getContexts: async () => (listening ? [{}] : []),
            getURL: (path: string) => new URL(path, page).href,
            sendMessage: async (message: unknown) => {
                assert.deepEqual(message, { type: "engine:status" });
                if (!listening) throw new Error("No receiver");
                return EMPTY_MODEL;
            },
        },
    },
    document: {
        getElementById: (id: string) => (frame?.id === id ? frame : null),
        createElement: (tag: string) => {
            assert.equal(tag, "iframe");
            return {
                remove: () => {
                    frame = undefined;
                },
            };
        },
        body: {
            append(element: HTMLIFrameElement) {
                appended++;
                frame = element;
                queueMicrotask(() => element.onload?.(new Event("load")));
            },
        },
    },
});

const { browserModelStatus, openModelRuntime } = await import("../src/background/model-runtime.ts");

beforeEach(() => {
    Object.assign(globalThis, { SAPO_FIREFOX: true });
    frame = undefined;
    appended = 0;
    listening = false;
});

test("status is lazy and simultaneous Firefox requests share a single model frame", async () => {
    assert.deepEqual(await browserModelStatus(), EMPTY_MODEL);
    assert.equal(appended, 0);
    listening = true;
    const first = openModelRuntime();
    assert.equal(openModelRuntime(), first);
    const status = browserModelStatus();
    await first;
    assert.deepEqual(await status, EMPTY_MODEL);
    await openModelRuntime();
    assert.equal(appended, 1);
    assert.equal(frame?.src, page);
});

test("failed Firefox startup rejects pending requests and allows a fresh load", async () => {
    const opening = openModelRuntime();
    await Promise.all([
        assert.rejects(opening, /No receiver/),
        assert.rejects(browserModelStatus(), /No receiver/),
    ]);
    assert.equal(frame, undefined);
    listening = true;
    await openModelRuntime();
    assert.equal(appended, 2);
});

test("Chrome reuses its offscreen document without creating a Firefox frame", async () => {
    Object.assign(globalThis, { SAPO_FIREFOX: false });
    await openModelRuntime();
    assert.equal(listening, true);
    await openModelRuntime();
    assert.deepEqual(await browserModelStatus(), EMPTY_MODEL);
    assert.equal(appended, 0);
});
