import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createMemo, createRoot, createSignal, createStore, flush } from "solid-js";
import { runTranslationStream } from "@sapo/client-core/translation-stream";
import { mockGlobals } from "../helpers/globals.ts";
import { createTestServer, srcAlias } from "../helpers/vite.ts";

const runtime = {
    createMemo,
    createSignal,
    createStore,
    runTranslationStream: (async () => ({ type: "stopped" })) as typeof runTranslationStream,
    getSession: async (): Promise<{ data?: { user: { id: string } } | null; error?: unknown }> => ({
        data: { user: { id: "account" } },
    }),
    getConvexAccessToken: async () => "verified-token",
};
mockGlobals(after, { __sapoTranslationTest: runtime });
const server = await createTestServer({
    ssr: { noExternal: ["solid-js"] },
    define: { "import.meta.env.VITE_CONVEX_SITE_URL": JSON.stringify("https://test.convex.site") },
    resolve: { alias: { "@": srcAlias } },
    plugins: [
        {
            name: "translation-test-services",
            enforce: "pre",
            resolveId(id) {
                if (id === "solid-js" || id === "@sapo/client-core/translation-stream")
                    return `\0${id}`;
                if (id.endsWith("/auth-client")) return "\0auth-client";
            },
            load(id) {
                if (id === "\0solid-js")
                    return "export const { createMemo, createSignal, createStore } = globalThis.__sapoTranslationTest;";
                if (id === "\0@sapo/client-core/translation-stream")
                    return "export const runTranslationStream = (...args) => globalThis.__sapoTranslationTest.runTranslationStream(...args);";
                if (id === "\0auth-client")
                    return `export const getAuthClient = () => ({ getSession: () => globalThis.__sapoTranslationTest.getSession() });
                            export const getConvexAccessToken = () => globalThis.__sapoTranslationTest.getConvexAccessToken();
                            export const isSessionRejectedError = (error) => Boolean(error && typeof error === "object" && (("status" in error && (error.status === 401 || error.status === 403)) || ("code" in error && error.code === "ACCOUNT_CHANGED")));`;
            },
        },
    ],
});
after(() => server.close());
const { createTranslationStore } = (await server.ssrLoadModule(
    "/src/stores/translationStore.ts",
)) as typeof import("../../src/stores/translationStore.ts");
const { requiresLocalModel } = (await server.ssrLoadModule(
    "/src/providers/translation-access.ts",
)) as typeof import("../../src/providers/translation-access.ts");

test("only signed-out users and confirmed inactive accounts require Local", () => {
    assert.equal(requiresLocalModel({ status: "signed_out", hasActiveSubscription: null }), true);
    assert.equal(requiresLocalModel({ status: "checking", hasActiveSubscription: null }), false);
    for (const active of [null, false, true]) {
        assert.equal(
            requiresLocalModel({ status: "authenticated", hasActiveSubscription: active }),
            active === false,
        );
    }
});

function store() {
    return createRoot((dispose) => {
        after(dispose);
        return createTranslationStore();
    });
}

test("translation state is isolated and preserves combined output and Unicode counts", async () => {
    const first = store();
    const second = store();
    first.setInput("A🐸");
    first.setPreferences({ operation: "respell", translateThenRespell: true });
    flush();
    assert.equal(first.characterCount(), 2);
    assert.equal(first.operationLabel(), "Translate & Respell");
    runtime.runTranslationStream = async (args, callbacks, dependencies) => {
        assert.equal(args.input, "A🐸");
        assert.equal(args.translateThenRespell, true);
        assert.deepEqual(await dependencies.getAuthContext(), {
            token: "verified-token",
            userId: "account",
        });
        callbacks.onToken({ type: "translation_preview", value: "Hello" });
        callbacks.onToken({ type: "word", output: "Jelou" });
        return { type: "stopped" };
    };
    await first.sendMessage("account");
    flush();
    assert.equal(first.state.translationPreview, "Hello");
    assert.equal(first.state.displayText, "Jelou");
    assert.equal(first.state.status, "completed");
    assert.equal(first.isRepeat(), true);
    assert.equal(second.state.input, "");
    assert.equal(second.state.displayText, "");
    assert.equal(second.state.operation, "translate");
});

test("clearing an in-flight request cancels it and ignores its late output and completion", async () => {
    const translation = store();
    let finish!: () => void;
    let pendingArgs!: Parameters<typeof runTranslationStream>[0];
    let pendingCallbacks!: Parameters<typeof runTranslationStream>[1];
    let calls = 0;
    runtime.runTranslationStream = async (args, callbacks) => {
        calls++;
        pendingArgs = args;
        pendingCallbacks = callbacks;
        await new Promise<void>((resolve) => {
            finish = resolve;
        });
        return { type: "stopped" };
    };
    translation.setInput("Private input");
    flush();
    const pending = translation.sendMessage("account");
    await translation.sendMessage("account");
    assert.equal(calls, 1);
    assert.equal(translation.busy(), true);
    translation.clear();
    flush();
    assert.equal(pendingArgs.abortController.signal.aborted, true);
    pendingCallbacks.onToken({ type: "translate", value: "Stale output" });
    finish();
    await pending;
    flush();
    assert.equal(translation.state.status, "idle");
    assert.equal(translation.state.input, "");
    assert.equal(translation.state.displayText, "");
    assert.equal(translation.isRepeat(), false);
});

test("a deadline reports an error even though the shared stream aborts its controller", async () => {
    const translation = store();
    runtime.runTranslationStream = async (args) => {
        args.abortController.abort();
        return { type: "timeout", reason: "idle" };
    };
    translation.setInput("Hello");
    flush();
    await translation.sendMessage("account");
    flush();
    assert.equal(translation.state.status, "error");
    assert.equal(translation.state.error, "The request timed out. Please try again.");
    assert.equal(translation.busy(), false);
});

for (const outcome of ["inactive", "stopped", "cancelled"] as const) {
    test(`a stream deadline cannot complete successfully when it returns ${outcome}`, async () => {
        const translation = store();
        runtime.runTranslationStream = async (args) => {
            args.abortController.abort();
            return { type: outcome };
        };
        translation.setInput("Hello");
        flush();
        await translation.sendMessage("account");
        flush();
        assert.equal(translation.state.status, "error");
        assert.equal(translation.state.error, "The request timed out. Please try again.");
    });
}

test("an intentional stop preserves partial output without reporting a deadline error", async () => {
    const translation = store();
    let finish!: () => void;
    runtime.runTranslationStream = async (args, callbacks) => {
        callbacks.onToken({ type: "translate", value: "Partial output" });
        await new Promise<void>((resolve) => {
            finish = resolve;
        });
        assert.equal(args.abortController.signal.aborted, true);
        return { type: "timeout", reason: "idle" };
    };
    translation.setInput("Hello");
    flush();
    const pending = translation.sendMessage("account");
    flush();
    translation.stopStream();
    finish();
    await pending;
    flush();
    assert.equal(translation.state.status, "stopped");
    assert.equal(translation.state.displayText, "Partial output");
    assert.equal(translation.state.error, null);
    assert.equal(translation.busy(), false);
});

test("the real stream's total deadline during authentication cannot complete a translation", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    context.mock.method(runtime, "runTranslationStream", runTranslationStream);
    const fetch = context.mock.method(globalThis, "fetch", async () => {
        throw new Error("An expired request must not reach the translation endpoint.");
    });
    let finishSession!: (session: Awaited<ReturnType<typeof runtime.getSession>>) => void;
    let firstSession = true;
    context.mock.method(runtime, "getSession", async () => {
        if (firstSession) {
            firstSession = false;
            return new Promise<Awaited<ReturnType<typeof runtime.getSession>>>((resolve) => {
                finishSession = resolve;
            });
        }
        return { data: { user: { id: "account" } } };
    });
    const translation = store();
    translation.setInput("Hello");
    flush();
    const pending = translation.sendMessage("account");
    context.mock.timers.tick(135_000);
    finishSession({ data: { user: { id: "account" } } });
    await pending;
    flush();
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(translation.state.status, "error");
    assert.equal(translation.state.error, "The request timed out. Please try again.");
});

test("local translation requires no account and repeat identity includes the model", async () => {
    let model = "first";
    let cloudCalls = 0;
    runtime.runTranslationStream = async () => {
        cloudCalls++;
        return { type: "stopped" };
    };
    const translation = createRoot((dispose) => {
        after(dispose);
        return createTranslationStore({
            enabled: () => true,
            identity: () => model,
            transform: async (request, _signal, onToken) => {
                assert.equal(request.input, "Hello");
                onToken({ type: "translate", value: "Hola" });
            },
        });
    });
    translation.setInput("Hello");
    flush();
    await translation.sendMessage();
    flush();
    assert.equal(cloudCalls, 0);
    assert.equal(translation.state.displayText, "Hola");
    assert.equal(translation.state.status, "completed");
    assert.equal(translation.isRepeat(), true);
    model = "second";
    assert.equal(translation.isRepeat(), false);
});

test("restored respelling uses the local model when signed out", async () => {
    const translation = createRoot((dispose) => {
        after(dispose);
        return createTranslationStore({
            enabled: () =>
                requiresLocalModel({ status: "signed_out", hasActiveSubscription: null }),
            identity: () => "selected-model",
            transform: async (request, _signal, onToken) => {
                assert.equal(request.operation, "respell");
                assert.equal(request.translateThenRespell, true);
                onToken({ type: "translation_preview", value: "Hola" });
                onToken({ type: "respell_text", value: "OH-lah" });
            },
        });
    });
    runtime.runTranslationStream = async () => assert.fail("A local request reached the backend");
    translation.setInput("Hello");
    translation.setPreferences({ operation: "respell", translateThenRespell: true });
    flush();
    assert.equal(translation.usesLocalModel(), true);
    await translation.sendMessage();
    flush();
    assert.equal(translation.state.operation, "respell");
    assert.equal(translation.state.status, "completed");
    assert.equal(translation.state.translationPreview, "Hola");
    assert.equal(translation.state.displayText, "OH-lah");
    assert.equal(translation.state.mouthTriggerVersion, 1);
    assert.equal(translation.isRepeat(), true);
});

test("online respelling still requires sign-in and uses the online stream", async () => {
    let onlineCalls = 0;
    runtime.runTranslationStream = async (args, callbacks) => {
        onlineCalls++;
        assert.equal(args.operation, "respell");
        callbacks.onToken({ type: "word", output: "Jelou" });
        return { type: "stopped" };
    };
    const translation = createRoot((dispose) => {
        after(dispose);
        return createTranslationStore({
            enabled: () => false,
            identity: () => "selected-model",
            transform: async () => assert.fail("An online request reached the local model"),
        });
    });
    translation.setInput("Hello");
    translation.setPreferences({ operation: "respell" });
    flush();
    await translation.sendMessage();
    flush();
    assert.match(translation.state.error!, /Sign in/);
    assert.equal(onlineCalls, 0);
    await translation.sendMessage("account");
    flush();
    assert.equal(onlineCalls, 1);
    assert.equal(translation.state.status, "completed");
    assert.equal(translation.state.displayText, "Jelou");
});

test("401 token errors report session expiration instead of a connection error", async (context) => {
    context.mock.method(runtime, "runTranslationStream", runTranslationStream);
    context.mock.method(runtime, "getConvexAccessToken", async () => {
        throw Object.assign(new Error("Please sign in to continue."), { status: 401 });
    });
    const translation = store();
    translation.setInput("Hello");
    flush();
    await translation.sendMessage("account");
    flush();
    assert.equal(translation.state.status, "error");
    assert.equal(translation.state.error, "Your session has expired. Please sign in again.");
});

test("unexpected cancelled or inactive stream results do not complete silently", async () => {
    for (const outcome of ["cancelled", "inactive"] as const) {
        const translation = store();
        runtime.runTranslationStream = async () => ({ type: outcome });
        translation.setInput("Hello");
        flush();
        await translation.sendMessage("account");
        flush();
        assert.equal(translation.state.status, "error");
        assert.equal(translation.state.error, "The response was interrupted. Please try again.");
    }
});

test("transient 503 session check errors report a connection error instead of session expiration", async (context) => {
    context.mock.method(runtime, "runTranslationStream", runTranslationStream);
    context.mock.method(runtime, "getSession", async () => ({
        data: null,
        error: { status: 503, message: "Service unavailable" },
    }));
    const translation = store();
    translation.setInput("Hello");
    flush();
    await translation.sendMessage("account");
    flush();
    assert.equal(translation.state.status, "error");
    assert.equal(translation.state.error, "Couldn’t connect. Check your connection and try again.");
});

test("isRepeat updates reactively and characterCount handles Unicode code points accurately", async () => {
    const [model, setModel] = createSignal("model-a");
    let repeated!: () => boolean;
    const translation = createRoot((dispose) => {
        after(dispose);
        const instance = createTranslationStore({
            enabled: () => true,
            identity: model,
            transform: async (_request, _signal, onToken) => {
                onToken({ type: "translate", value: "Hola" });
            },
        });
        repeated = createMemo(() => instance.isRepeat());
        return instance;
    });

    for (const [sample, expected] of [
        ["", 0],
        ["🐸🎵𐐷", 3],
        ["🇲🇽", 2],
        ["👩‍💻", 3],
        ["\uD800", 1],
    ] as const) {
        translation.setInput(sample);
        flush();
        assert.equal(translation.characterCount(), expected);
    }

    translation.setInput("Hello");
    flush();
    assert.equal(repeated(), false);
    await translation.sendMessage();
    flush();
    assert.equal(repeated(), true);

    setModel("model-b");
    flush();
    assert.equal(repeated(), false);

    setModel("model-a");
    flush();
    assert.equal(repeated(), true);

    translation.clear();
    flush();
    assert.equal(repeated(), false);
});
