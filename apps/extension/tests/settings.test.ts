import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import {
    getSettingsSnapshot,
    parsePreferences,
    readLanguages,
    saveStoredSettings,
    serverOrigin,
    shouldAbortTransform,
} from "../src/lib/settings.ts";

let localStore: Record<string, unknown> = {};
let sessionStore: Record<string, unknown> = {};

const originalChrome = globalThis.chrome;

function installChromeMock() {
    globalThis.chrome = {
        storage: {
            local: {
                get: async (key: string) => ({ [key]: localStore[key] }),
                set: async (items: Record<string, unknown>) => {
                    Object.assign(localStore, items);
                },
            },
            session: {
                get: async (key: string) => ({ [key]: sessionStore[key] }),
                set: async (items: Record<string, unknown>) => {
                    Object.assign(sessionStore, items);
                },
            },
        },
    } as unknown as typeof chrome;
}

beforeEach(() => {
    localStore = {};
    sessionStore = {};
    installChromeMock();
});

after(() => {
    globalThis.chrome = originalChrome;
});

test("parsePreferences falls back safely on invalid values", () => {
    const parsed = parsePreferences({
        theme: "neon",
        targetLanguage: "Klingon",
        translateThenRespell: "yes",
        local: { source: "invalid", baseUrl: "not-a-url" },
    });
    assert.equal(parsed.theme, "system");
    assert.equal(parsed.translateThenRespell, false);
    assert.equal(parsed.local.source, "server");
});

test("readLanguages validates combined respell choices including Source", () => {
    const defaults = parsePreferences({
        targetLanguage: "Spanish",
        respellLanguage: "French",
        respellTargetLanguage: "German",
        combinedRespellLanguage: "Source",
        translateThenRespell: true,
    });
    assert.deepEqual(
        readLanguages({ targetLanguage: "Italian", respellLanguage: "Source" }, defaults, true),
        { targetLanguage: "Italian", respellLanguage: "Source" },
    );
    assert.deepEqual(
        readLanguages({ targetLanguage: "Invalid", respellLanguage: "Source" }, defaults, false),
        { targetLanguage: "Spanish", respellLanguage: "French" },
    );
});

test("saveStoredSettings clears stale server API key when baseUrl changes", async () => {
    await saveStoredSettings(
        { local: { baseUrl: "http://127.0.0.1:11434/v1", serverModel: "llama3" } },
        "secret-a",
    );
    let snapshot = await getSettingsSnapshot();
    assert.equal(snapshot.serverKey, "secret-a");

    // Non-server patch preserves existing server key.
    await saveStoredSettings({ theme: "dark" });
    snapshot = await getSettingsSnapshot();
    assert.equal(snapshot.preferences.theme, "dark");
    assert.equal(snapshot.serverKey, "secret-a");

    // Changing baseUrl without a new key clears the previous origin's key.
    await saveStoredSettings({ local: { baseUrl: "http://127.0.0.1:1234/v1" } });
    snapshot = await getSettingsSnapshot();
    assert.equal(snapshot.serverKey, "");
});

test("serverOrigin extracts HTTP(S) origins and rejects invalid schemes", () => {
    assert.equal(serverOrigin("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434");
    assert.equal(serverOrigin("https://llm.example.com/api"), "https://llm.example.com");
    assert.equal(serverOrigin("ftp://example.com"), null);
    assert.equal(serverOrigin("not-a-url"), null);
});

test("shouldAbortTransform only aborts requests affected by provider or model changes", () => {
    const base = parsePreferences({}).local;
    const online = { ...base, enabled: false };
    const localA = { ...base, enabled: true, serverModel: "model-a" };
    const localB = { ...base, enabled: true, serverModel: "model-b" };

    assert.equal(shouldAbortTransform({ local: online, usingLocal: false }, online, online), false);
    assert.equal(shouldAbortTransform({ local: online, usingLocal: false }, online, localA), true);
    assert.equal(shouldAbortTransform({ local: localA, usingLocal: true }, localA, localA), false);
    assert.equal(shouldAbortTransform({ local: localA, usingLocal: true }, localA, localB), true);
    assert.equal(shouldAbortTransform({ local: localA, usingLocal: true }, localA, online), true);
});
