import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const pwaWorkerSource = readFileSync(new URL("../public/pwa/sw.js", import.meta.url), "utf8");

function loadPwaWorker(environment: Record<string, unknown> = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    runInNewContext(pwaWorkerSource, {
        self: {
            location: { origin: "https://sapo.example" },
            addEventListener: (name: string, listener: (event: unknown) => void) =>
                listeners.set(name, listener),
        },
        URL,
        ...environment,
    });
    return listeners;
}

test("the worker never intercepts API, cross-origin, or mutation requests", () => {
    const listeners = loadPwaWorker();
    for (const request of [
        { method: "GET", url: "https://sapo.example/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/support/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/about/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/auth/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/settings/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/account/delete-account/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/api/languages" },
        { method: "GET", url: "https://sapo.example/app/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/app/settings/", mode: "navigate" },
        { method: "GET", url: "https://sapo.example/pwa-other/", mode: "navigate" },
        {
            method: "GET",
            url: "https://sapo.example/pwa/auth-callback/?ott=secret&flow=1",
            mode: "navigate",
        },
        { method: "GET", url: "https://sapo.example/pwa/api/auth/get-session" },
        { method: "GET", url: "https://sapo.example/app/api/auth/get-session" },
        { method: "POST", url: "https://sapo.example/app/api/stripe/webhook" },
        {
            method: "GET",
            url: "https://backend.convex.site/api/auth/get-session",
        },
        { method: "POST", url: "https://backend.convex.site/sapopinguino" },
    ]) {
        let intercepted = false;
        listeners.get("fetch")!({
            request,
            respondWith: () => {
                intercepted = true;
            },
        });
        assert.equal(intercepted, false, request.url);
    }
});

test("offline navigation uses the static notice and never caches user pages", async () => {
    const cacheReads: string[] = [];
    let response: Promise<unknown> | undefined;
    const listeners = loadPwaWorker({
        fetch: async () => {
            throw new Error("offline");
        },
        caches: {
            match: async (url: string) => {
                cacheReads.push(url);
                return "offline notice";
            },
        },
    });
    listeners.get("fetch")!({
        request: {
            method: "GET",
            url: "https://sapo.example/pwa/settings",
            mode: "navigate",
        },
        respondWith: (value: Promise<unknown>) => {
            response = value;
        },
    });
    assert.equal(await response, "offline notice");
    assert.deepEqual(cacheReads, ["/pwa/offline.html"]);
});

test("offline navigation returns a 503 Response when the offline cache has been evicted", async () => {
    let response: Promise<Response> | undefined;
    const listeners = loadPwaWorker({
        Response,
        fetch: async () => {
            throw new Error("offline");
        },
        caches: {
            match: async () => undefined,
        },
    });
    listeners.get("fetch")!({
        request: {
            method: "GET",
            url: "https://sapo.example/pwa/",
            mode: "navigate",
        },
        respondWith: (value: Promise<Response>) => {
            response = value;
        },
    });
    const fallback = await response;
    assert.equal(fallback?.status, 503);
    assert.equal(await fallback?.text(), "Offline");
});

test("the legacy app worker retires itself and removes only its own caches", async () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const deleted: string[] = [];
    let unregistered = false;
    let skippedWaiting = false;
    let activation: Promise<unknown> | undefined;
    runInNewContext(readFileSync(new URL("../public/app/sw.js", import.meta.url), "utf8"), {
        self: {
            skipWaiting: () => {
                skippedWaiting = true;
            },
            registration: {
                unregister: async () => {
                    unregistered = true;
                },
            },
            addEventListener: (name: string, listener: (event: unknown) => void) =>
                listeners.set(name, listener),
        },
        caches: {
            keys: async () => [
                "sapo-app-shell-v1",
                "sapo-app-shell-v2",
                "sapo-pwa-shell-v2",
                "other",
            ],
            delete: async (key: string) => {
                deleted.push(key);
            },
        },
    });
    listeners.get("install")!({});
    listeners.get("activate")!({
        waitUntil: (value: Promise<unknown>) => {
            activation = value;
        },
    });
    await activation;
    assert.equal(skippedWaiting, true);
    assert.equal(unregistered, true);
    assert.deepEqual(deleted, ["sapo-app-shell-v1", "sapo-app-shell-v2"]);
    assert.equal(listeners.has("fetch"), false);
});
