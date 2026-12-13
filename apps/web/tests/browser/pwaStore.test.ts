import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { createRoot, createStore, flush } from "solid-js";
import { nextTick } from "../helpers/async.ts";
import { mockGlobals } from "../helpers/globals.ts";
import { createTestServer } from "../helpers/vite.ts";

mockGlobals(after, { __sapoPwaTest: { createStore } });
const server = await createTestServer({
    define: { "import.meta.env.PROD": "true" },
    ssr: { noExternal: ["solid-js"] },
    plugins: [
        {
            name: "pwa-test-runtime",
            enforce: "pre",
            resolveId(id) {
                if (id === "solid-js") return "\0solid-js";
            },
            load(id) {
                if (id === "\0solid-js")
                    return "export const { createStore } = globalThis.__sapoPwaTest;";
            },
        },
    ],
});
after(() => server.close());
const { createPwaStore } = (await server.ssrLoadModule(
    "/src/stores/pwaStore.ts",
)) as typeof import("../../src/stores/pwaStore.ts");

function createTestStore(enabled: boolean) {
    return createRoot((dispose) => {
        after(dispose);
        return createPwaStore(enabled);
    });
}

function setupPwa(t: TestContext, enabled: boolean, legacyScope = "https://sapo.example/app/") {
    let reloads = 0;
    const window = Object.assign(new EventTarget(), {
        location: {
            origin: "https://sapo.example",
            reload: () => {
                reloads++;
            },
        },
        matchMedia: () => ({ matches: true }),
    });
    const registrations: { script: string; scope?: string }[] = [];
    const registration: {
        waiting: { postMessage: (message: unknown) => void } | null;
        installing: { onstatechange: (() => void) | null } | null;
        onupdatefound: (() => void) | null;
    } = {
        waiting: null,
        installing: null,
        onupdatefound: null,
    };
    let unregistered = false;
    const serviceWorker = Object.assign(new EventTarget(), {
        controller: null as object | null,
        getRegistration: async () => ({
            scope: legacyScope,
            unregister: async () => {
                unregistered = true;
            },
        }),
        register: async (script: string, options: RegistrationOptions) => {
            registrations.push({ script, scope: options.scope });
            return registration;
        },
    });
    const navigator = {
        onLine: false,
        serviceWorker,
    };
    const restoreGlobals: (() => void)[] = [];
    mockGlobals((fn) => restoreGlobals.push(fn), { window, navigator });
    const pwa = createTestStore(enabled);
    let disposed = false;
    let disposeStore: (() => void) | null = null;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        disposeStore?.();
    };
    t.after(() => {
        dispose();
        for (const restore of restoreGlobals.splice(0)) restore();
    });
    const initialize = () => {
        disposeStore = pwa.initialize();
        return dispose;
    };
    return {
        pwa,
        initialize,
        dispose,
        window,
        navigator,
        registration,
        registrations,
        reloads: () => reloads,
        unregistered: () => unregistered,
    };
}

test("responsive web tracks connectivity and retires the legacy worker without enabling installation", async (t) => {
    const environment = setupPwa(t, false);
    const { pwa } = environment;
    const dispose = environment.initialize();
    await nextTick();
    assert.equal(environment.unregistered(), true);
    assert.deepEqual(environment.registrations, []);
    assert.equal(pwa.state.installed, false);
    assert.equal(pwa.state.online, false);
    const event = new Event("beforeinstallprompt", { cancelable: true });
    environment.window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(pwa.state.installable, false);
    environment.navigator.onLine = true;
    environment.window.dispatchEvent(new Event("online"));
    flush();
    assert.equal(pwa.state.online, true);
    dispose();
    environment.navigator.onLine = false;
    environment.window.dispatchEvent(new Event("offline"));
    flush();
    assert.equal(pwa.state.online, true);
});

test("only the PWA registers its scoped worker and handles installation", async (t) => {
    const environment = setupPwa(t, true);
    const { pwa } = environment;
    const dispose = environment.initialize();
    await nextTick();
    assert.deepEqual(environment.registrations, [{ script: "/pwa/sw.js", scope: "/pwa/" }]);
    assert.equal(pwa.state.installed, true);
    let prompted = false;
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        prompt: async () => {
            prompted = true;
        },
        userChoice: Promise.resolve({ outcome: "accepted" as const }),
    });
    environment.window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    flush();
    assert.equal(pwa.state.installable, true);
    await pwa.install();
    assert.equal(prompted, true);
    assert.equal(pwa.state.installable, false);
    dispose();
    const afterDispose = new Event("beforeinstallprompt", { cancelable: true });
    environment.window.dispatchEvent(afterDispose);
    assert.equal(afterDispose.defaultPrevented, false);
});

test("legacy cleanup never unregisters a broader or unrelated worker", async (t) => {
    const environment = setupPwa(t, false, "https://sapo.example/");
    environment.initialize();
    await nextTick();
    assert.equal(environment.unregistered(), false);
});

test("install prompt rejections are caught, installing listeners clean up, and update deduplicates reload", async (t) => {
    const environment = setupPwa(t, true);
    const { pwa } = environment;
    environment.navigator.serviceWorker.controller = {};
    const dispose = environment.initialize();
    await nextTick();

    // Prompt rejection must not produce an unhandled rejection.
    environment.window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
            prompt: async () => {
                throw new Error("Prompt invalidated");
            },
            userChoice: Promise.resolve({ outcome: "dismissed" as const }),
        }),
    );
    flush();
    await pwa.install();
    flush();
    assert.equal(pwa.state.installable, false);

    // Installing worker listener cleans up when superseded and on dispose.
    const firstWorker = { onstatechange: null as (() => void) | null };
    const secondWorker = { onstatechange: null as (() => void) | null };
    environment.registration.installing = firstWorker;
    environment.registration.onupdatefound?.();
    assert.equal(typeof firstWorker.onstatechange, "function");

    environment.registration.installing = secondWorker;
    environment.registration.onupdatefound?.();
    assert.equal(firstWorker.onstatechange, null);
    assert.equal(typeof secondWorker.onstatechange, "function");

    const posted: unknown[] = [];
    environment.registration.waiting = {
        postMessage: (message) => posted.push(message),
    };
    secondWorker.onstatechange?.();
    flush();
    assert.equal(pwa.state.updateAvailable, true);

    // Calling update() twice reloads once on controllerchange.
    pwa.update();
    pwa.update();
    assert.deepEqual(posted, ["SKIP_WAITING", "SKIP_WAITING"]);
    environment.navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
    assert.equal(environment.reloads(), 1);

    // Dispose detaches both installing.onstatechange and pending controllerchange.
    pwa.update();
    dispose();
    assert.equal(secondWorker.onstatechange, null);
    assert.equal(environment.registration.onupdatefound, null);
    environment.navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
    assert.equal(environment.reloads(), 1);
});
