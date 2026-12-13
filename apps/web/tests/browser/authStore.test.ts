import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRoot, createStore, flush } from "solid-js";
import { deferred, nextTick } from "../helpers/async.ts";
import { mockGlobals } from "../helpers/globals.ts";
import { createTestServer } from "../helpers/vite.ts";
import { readAccountPreview } from "../../src/lib/auth-preview.ts";
import type { AuthBootstrap } from "../../src/lib/auth-bootstrap.ts";

type User = { id: string; name: string; email: string };
type SessionResult = { data: { user: User } | null; error?: unknown };
type Subscription = {
    has_active_subscription: boolean;
    status?: string;
    access_expires_at_ms?: number;
};
const user: User = { id: "first", name: "First", email: "first@example.com" };
let session: SessionResult;
let readSession: () => Promise<SessionResult>;
let readUser: () => Promise<(User & { _id: string }) | null>;
let listeners: { update: (value: Subscription) => void; error: () => void; active: boolean }[] = [];
let authChanges = 0;
let cachedSession: unknown = null;
let cookie = "";
let cacheReads = 0;
let tokenCalls = 0;
let tokenClears = 0;
const runtime = {
    createStore,
    clearConvexAccessToken() {
        tokenClears++;
    },
    clearLegacyAuth() {},
    migrateLegacySession: async () => false,
    readLegacyAccountPreview: () =>
        readAccountPreview({
            getSessionData: () => {
                cacheReads++;
                return cachedSession;
            },
            getCookie: () => cookie,
        }),
    getAuthClient: () => ({
        getSession: () => readSession(),
        signOut: async () => {
            session = { data: null };
            cachedSession = null;
            cookie = "";
            return {};
        },
    }),
    getConvexAccessToken: async () => {
        tokenCalls++;
        return "verified-token";
    },
    isAuthConfigured: true,
    isSessionRejectedError: (error: unknown) =>
        Boolean(
            error &&
            typeof error === "object" &&
            (("status" in error && (error.status === 401 || error.status === 403)) ||
                ("code" in error && error.code === "ACCOUNT_CHANGED")),
        ),
    ConvexHttpClient: class {
        setAuth() {}
        query() {
            return readUser();
        }
    },
    ConvexClient: class {
        setAuth() {
            authChanges++;
        }
        onUpdate(
            _query: unknown,
            _args: unknown,
            update: (value: Subscription) => void,
            error: () => void,
        ) {
            const listener = { update, error, active: true };
            listeners.push(listener);
            return () => {
                listener.active = false;
            };
        }
        async close() {}
    },
};
mockGlobals(after, { __sapoAuthTest: runtime });
const server = await createTestServer({
    define: {
        "import.meta.env.VITE_CONVEX_URL": JSON.stringify("https://test.convex.cloud"),
        "import.meta.env.VITE_CONVEX_SITE_URL": JSON.stringify("https://test.convex.site"),
    },
    ssr: { noExternal: ["convex", "solid-js"] },
    plugins: [
        {
            name: "auth-test-services",
            enforce: "pre",
            resolveId(id) {
                if (id === "@/lib/auth-bootstrap")
                    return fileURLToPath(
                        new URL("../../src/lib/auth-bootstrap.ts", import.meta.url),
                    );
                if (
                    [
                        "solid-js",
                        "@/lib/auth-client",
                        "@/lib/auth-legacy",
                        "convex/browser",
                        "@sapo/backend/api",
                    ].includes(id)
                )
                    return `\0${id}`;
            },
            load(id) {
                if (id === "\0solid-js")
                    return "export const { createStore } = globalThis.__sapoAuthTest;";
                if (id === "\0@/lib/auth-client")
                    return "export const { clearConvexAccessToken, getAuthClient, getConvexAccessToken, isAuthConfigured, isSessionRejectedError } = globalThis.__sapoAuthTest;";
                if (id === "\0convex/browser")
                    return "export const { ConvexClient, ConvexHttpClient } = globalThis.__sapoAuthTest;";
                if (id === "\0@/lib/auth-legacy")
                    return "export const { clearLegacyAuth, readLegacyAccountPreview } = globalThis.__sapoAuthTest; export const migrateLegacySession = () => globalThis.__sapoAuthTest.migrateLegacySession();";
                if (id === "\0@sapo/backend/api")
                    return "export const api = { auth: { getCurrentUser: 'user' }, subscription: { getCurrentSubscriptionStatus: 'plan' } };";
            },
        },
    ],
});
after(() => server.close());
const { createAuthStore } = (await server.ssrLoadModule(
    "/src/stores/authStore.ts",
)) as typeof import("../../src/stores/authStore.ts");

function setup(
    options: { cache?: unknown; cookie?: string; href?: string; initialAuth?: AuthBootstrap } = {},
) {
    session = { data: { user } };
    readSession = async () => session;
    readUser = async () =>
        session.data ? { _id: session.data.user.id, ...session.data.user } : null;
    listeners = [];
    authChanges = 0;
    cachedSession = options.cache ?? null;
    cookie = options.cookie ?? "";
    cacheReads = 0;
    tokenCalls = 0;
    tokenClears = 0;
    runtime.migrateLegacySession = async () => false;
    const restoreGlobals: (() => void)[] = [];
    mockGlobals((fn) => restoreGlobals.push(fn), {
        window: { location: { href: options.href ?? "https://sapo.example/" } },
    });
    let dispose!: () => void;
    const auth = createRoot((cleanup) => {
        dispose = cleanup;
        return createAuthStore(options.initialAuth);
    });
    return {
        auth,
        dispose() {
            auth.dispose();
            dispose();
            for (const restore of restoreGlobals.splice(0)) restore();
        },
    };
}

async function authenticate(auth: ReturnType<typeof createAuthStore>) {
    await auth.refreshSession();
    listeners
        .at(-1)!
        .update({ has_active_subscription: true, access_expires_at_ms: Date.now() + 60_000 });
    flush();
    assert.equal(auth.state.status, "authenticated");
    assert.equal(auth.state.hasActiveSubscription, true);
}

test("focus revalidation preserves the account, plan, and live subscription", async () => {
    const { auth, dispose } = setup();
    try {
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        await authenticate(auth);
        const listener = listeners[0];
        const previousAuthChanges = authChanges;
        let finish!: (value: Awaited<ReturnType<typeof readUser>>) => void;
        readUser = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        // Let revalidation reach the authoritative user request.
        await new Promise<void>((resolve) => setImmediate(resolve));
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.userId, user.id);
        assert.equal(auth.state.hasActiveSubscription, true);
        assert.equal(listener.active, true);
        finish({ _id: user.id, ...user });
        await refresh;
        flush();
        assert.equal(listeners.length, 1);
        assert.equal(authChanges, previousAuthChanges);
        listener.update({ has_active_subscription: false });
        flush();
        assert.equal(auth.state.hasActiveSubscription, false);
    } finally {
        dispose();
    }
});

test("SSR identity is available before mounting and never implies paid access", async () => {
    const { auth, dispose } = setup({
        initialAuth: {
            status: "authenticated",
            account: {
                userId: user.id,
                name: user.name,
                email: user.email,
            },
        },
    });
    try {
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.name, user.name);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(cacheReads, 0);
        readUser = async () => {
            throw new Error("offline");
        };
        await auth.initialize();
        flush();
        assert.equal(auth.state.name, user.name);
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.ok(auth.state.error);
    } finally {
        dispose();
    }
});

test("a fresh SSR account connects once without repeating session reads", async () => {
    const { auth, dispose } = setup({
        initialAuth: {
            status: "authenticated",
            account: {
                userId: user.id,
                name: user.name,
                email: user.email,
            },
        },
    });
    try {
        readSession = async () => {
            throw new Error("Unexpected session fetch");
        };
        await auth.initialize();
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.name, user.name);
        assert.equal(tokenCalls, 1);
        assert.equal(listeners.length, 1);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(auth.state.error, null);
    } finally {
        dispose();
    }
});

test("known guests render signed out and do not make an initial session request", async () => {
    const { auth, dispose } = setup({ initialAuth: { status: "signed_out", account: null } });
    try {
        let reads = 0;
        readSession = async () => {
            ++reads;
            return { data: null };
        };
        assert.equal(auth.state.status, "signed_out");
        await auth.initialize();
        await auth.refreshIfStale();
        assert.equal(reads, 0);
        assert.equal(cacheReads, 0);
    } finally {
        dispose();
    }
});

test("focus events reuse a fresh account and coalesce stale revalidation", async (context) => {
    context.mock.timers.enable({ apis: ["Date"] });
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        let reads = 0;
        readSession = async () => {
            ++reads;
            return session;
        };
        await Promise.all([auth.refreshIfStale(), auth.refreshIfStale()]);
        assert.equal(reads, 0);
        context.mock.timers.tick(5 * 60 * 1000);
        await Promise.all([auth.refreshIfStale(), auth.refreshIfStale()]);
        assert.equal(reads, 2); // Initial and confirming session checks, shared by both events.
        assert.equal(listeners.length, 1);
    } finally {
        dispose();
    }
});

test("a migrated session is checked even when SSR had no first-party cookie", async () => {
    const { auth, dispose } = setup({ initialAuth: { status: "signed_out", account: null } });
    runtime.migrateLegacySession = async () => true;
    try {
        await auth.initialize();
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.userId, user.id);
    } finally {
        dispose();
    }
});

test("focus cannot race an in-progress legacy migration", async () => {
    const { auth, dispose } = setup({ initialAuth: { status: "signed_out", account: null } });
    let finish!: (migrated: boolean) => void;
    runtime.migrateLegacySession = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    try {
        let reads = 0;
        readSession = async () => {
            ++reads;
            return session;
        };
        const initialized = auth.initialize();
        const focus = auth.refreshIfStale();
        assert.equal(reads, 0);
        finish(true);
        await Promise.all([initialized, focus]);
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(reads, 2);
    } finally {
        dispose();
    }
});

test("network failures preserve verified identity, while a missing session signs out", async () => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        readSession = async () => {
            throw new Error("offline");
        };
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.userId, user.id);
        assert.equal(listeners[0].active, true);
        assert.ok(auth.state.error);
        readSession = async () => ({ data: null });
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(listeners[0].active, false);
        listeners[0].update({
            has_active_subscription: true,
            access_expires_at_ms: Date.now() + 60_000,
        });
        flush();
        assert.equal(auth.state.hasActiveSubscription, null);
    } finally {
        dispose();
    }
});

test("an initial verification failure stays unresolved and can be retried", async () => {
    const { auth, dispose } = setup();
    try {
        readSession = async () => ({ data: null, error: { status: 503 } });
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        assert.ok(auth.state.error);
        readSession = async () => session;
        await authenticate(auth);
    } finally {
        dispose();
    }
});

test("switching accounts clears the previous identity before verification", async () => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        const oldListener = listeners[0];
        const nextUser = { ...user, id: "second", name: "Second" };
        session = { data: { user: nextUser } };
        let finish!: (value: Awaited<ReturnType<typeof readUser>>) => void;
        readUser = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        await new Promise<void>((resolve) => setImmediate(resolve));
        flush();
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(oldListener.active, false);
        finish({ _id: nextUser.id, ...nextUser });
        await refresh;
        flush();
        assert.equal(auth.state.userId, nextUser.id);
        oldListener.update({
            has_active_subscription: true,
            access_expires_at_ms: Date.now() + 60_000,
        });
        flush();
        assert.equal(auth.state.hasActiveSubscription, null);
    } finally {
        dispose();
    }
});

test("an in-flight refresh cannot restore identity after sign-out", async () => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        let finish!: (value: Awaited<ReturnType<typeof readUser>>) => void;
        readUser = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        await new Promise<void>((resolve) => setImmediate(resolve));
        const signedOut = auth.signOut();
        flush();
        assert.equal(auth.state.status, "signed_out");
        finish({ _id: user.id, ...user });
        await Promise.all([refresh, signedOut]);
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.sessionRevision, 1);
        assert.equal(auth.state.userId, null);
    } finally {
        dispose();
    }
});

test("session refresh preserves a plan-check error until the plan recovers", async () => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        listeners[0].error();
        flush();
        const error = auth.state.error;
        assert.ok(error);
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.error, error);
        listeners.at(-1)!.update({ has_active_subscription: false });
        flush();
        assert.equal(auth.state.error, null);
    } finally {
        dispose();
    }
});

test("a plan subscription failure can be recovered by refreshing the plan", async (context) => {
    const { auth, dispose } = setup();
    context.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
    try {
        await authenticate(auth);
        listeners[0].error();
        flush();
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.ok(auth.state.error);
        await auth.refreshPlan();
        assert.equal(listeners.length, 2);
        assert.equal(listeners[0].active, false);
        listeners[1].update({
            has_active_subscription: true,
            access_expires_at_ms: Date.now() + 60_000,
        });
        flush();
        assert.equal(auth.state.hasActiveSubscription, true);
        assert.equal(auth.state.error, null);
    } finally {
        dispose();
    }
});

test("refreshing an inactive plan asks Convex to reconcile without sending translation input", async (context) => {
    const { auth, dispose } = setup();
    const request = context.mock.method(globalThis, "fetch", async () =>
        Response.json({ subscription: { has_active_subscription: true } }),
    );
    try {
        await auth.refreshSession();
        listeners[0].update({ has_active_subscription: false });
        flush();

        const refresh = auth.refreshPlan();
        flush();
        assert.equal(auth.state.isRefreshingPlan, true);
        await auth.refreshPlan();
        await refresh;
        flush();

        assert.equal(request.mock.callCount(), 1);
        const [url, init] = request.mock.calls[0].arguments;
        assert.equal(String(url), "https://test.convex.site/subscription/reconcile");
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer verified-token");
        assert.deepEqual(JSON.parse(String(init?.body)), {
            expected_user_id: "first",
            observed_active: false,
            refresh: true,
        });
        assert.equal(auth.state.isRefreshingPlan, false);
        // The HTTP response itself must not grant entitlement.
        assert.equal(auth.state.hasActiveSubscription, false);
        listeners[0].update({ has_active_subscription: false, status: "activating" });
        flush();
        assert.equal(auth.state.isSubscriptionActivating, true);
        listeners[0].update({
            has_active_subscription: true,
            status: "active",
            access_expires_at_ms: Date.now() + 60_000,
        });
        flush();
        assert.equal(auth.state.isSubscriptionActivating, false);
        assert.equal(auth.state.hasActiveSubscription, true);
    } finally {
        dispose();
    }
});

test("plan refresh reports account deletion in progress on 409 user_deletion_in_progress", async (context) => {
    const { auth, dispose } = setup();
    let call = 0;
    context.mock.method(globalThis, "fetch", async () => {
        call++;
        if (call === 1) {
            return new Response(JSON.stringify({ error: "user_deletion_in_progress" }), {
                status: 409,
                headers: { "Content-Type": "application/json" },
            });
        }
        return new Response(JSON.stringify({ error: "user_mismatch" }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
        });
    });
    try {
        await authenticate(auth);
        await auth.refreshPlan();
        flush();
        assert.equal(auth.state.planRefreshError, "Account deletion is in progress.");
        assert.equal(auth.state.isRefreshingPlan, false);

        await auth.refreshPlan();
        flush();
        assert.equal(auth.state.planRefreshError, "Couldn’t refresh your plan. Please try again.");
        assert.equal(auth.state.isRefreshingPlan, false);
    } finally {
        dispose();
    }
});

test("signing out cancels a plan refresh and discards its result", async (context) => {
    const { auth, dispose } = setup();
    let finish!: (response: Response) => void;
    const request = context.mock.method(
        globalThis,
        "fetch",
        () =>
            new Promise<Response>((resolve) => {
                finish = resolve;
            }),
    );
    try {
        await authenticate(auth);
        const refresh = auth.refreshPlan();
        await new Promise<void>((resolve) => setImmediate(resolve));
        await auth.signOut();

        assert.equal(request.mock.calls[0].arguments[1]?.signal?.aborted, true);
        finish(new Response(null, { status: 503 }));
        await refresh;
        flush();

        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.isRefreshingPlan, false);
        assert.equal(auth.state.planRefreshError, null);
    } finally {
        dispose();
    }
});

test("plan expiry rejects stale updates and a live renewal restores access", async (context) => {
    const { auth, dispose } = setup();
    context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    try {
        await authenticate(auth);
        const listener = listeners[0];
        const expiresAt = Date.now() + 1000;
        const active = { has_active_subscription: true, access_expires_at_ms: expiresAt };
        listener.update(active);
        context.mock.timers.tick(999);
        flush();
        assert.equal(auth.state.hasActiveSubscription, true);
        context.mock.timers.tick(1);
        flush();
        assert.equal(auth.state.hasActiveSubscription, false);
        listener.update(active);
        flush();
        assert.equal(auth.state.hasActiveSubscription, false);
        listener.update({ ...active, access_expires_at_ms: expiresAt + 10_000 });
        flush();
        assert.equal(auth.state.hasActiveSubscription, true);
        assert.equal(listener.active, true);
        assert.equal(auth.state.status, "authenticated");
    } finally {
        dispose();
    }
});

test("authoritative rejection clears a previously verified account", async () => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        readUser = async () => null;
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(listeners[0].active, false);
    } finally {
        dispose();
    }
});

function previewOptions(expiresAtMs = Date.now() + 60_000) {
    return {
        cache: {
            user: { ...user, name: "Cached Alice", image: "https://untrusted.example/image" },
            session: {
                userId: user.id,
                token: "session-a",
                expiresAt: new Date(expiresAtMs).toISOString(),
            },
            status: "authenticated",
            hasActiveSubscription: true,
        },
        cookie: "__Secure-better-auth.session_token=session-a.signature",
    };
}

test("cached account display appears immediately without granting identity or plan access", async () => {
    const { auth, dispose } = setup(previewOptions());
    const preview = () => auth.state.accountPreview;
    try {
        // Construction stays identical for SSR and hydration; storage is read on mount.
        assert.equal(cacheReads, 0);
        assert.equal(preview(), null);
        let finish!: (value: Awaited<ReturnType<typeof readUser>>) => void;
        readUser = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        flush();
        assert.equal(cacheReads, 1);
        assert.equal(preview()?.name, "Cached Alice");
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.name, null);
        assert.equal(auth.state.email, null);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(tokenCalls, 0);
        assert.equal(listeners.length, 0);
        await new Promise<void>((resolve) => setImmediate(resolve));
        // Better Auth responded, but Convex has not confirmed the account yet.
        assert.equal(preview()?.name, "Cached Alice");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.status, "checking");
        finish({ _id: user.id, ...user });
        await refresh;
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.userId, user.id);
        assert.equal(auth.state.name, user.name);
        assert.equal(preview(), null);
        assert.equal(auth.state.hasActiveSubscription, null);
    } finally {
        dispose();
    }
});

test("a cached account remains display-only offline and clears when the server denies it", async () => {
    const { auth, dispose } = setup(previewOptions());
    try {
        readSession = async () => {
            throw new Error("offline");
        };
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.accountPreview?.name, "Cached Alice");
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(tokenCalls, 0);
        assert.equal(listeners.length, 0);
        readSession = async () => ({ data: null });
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.accountPreview, null);
        assert.equal(cacheReads, 1);
    } finally {
        dispose();
    }
});

test("a different live account discards the cached name before Convex verification", async () => {
    const { auth, dispose } = setup(previewOptions());
    try {
        const nextUser = { ...user, id: "second", name: "Second" };
        session = { data: { user: nextUser } };
        let finish!: (value: Awaited<ReturnType<typeof readUser>>) => void;
        readUser = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        await new Promise<void>((resolve) => setImmediate(resolve));
        flush();
        assert.equal(auth.state.accountPreview, null);
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        finish({ _id: nextUser.id, ...nextUser });
        await refresh;
        flush();
        assert.equal(auth.state.name, "Second");
        assert.equal(auth.state.userId, "second");
    } finally {
        dispose();
    }
});

test("unauthorized responses clear cached identity at either session check", async () => {
    for (const rejectAt of [1, 2]) {
        const { auth, dispose } = setup(previewOptions());
        try {
            let requests = 0;
            readSession = async () =>
                ++requests === rejectAt ? { data: null, error: { status: 401 } } : session;
            await auth.refreshSession();
            flush();
            assert.equal(auth.state.accountPreview, null);
            assert.equal(auth.state.status, "signed_out");
            assert.equal(auth.state.userId, null);
            assert.equal(auth.state.hasActiveSubscription, null);
        } finally {
            dispose();
        }
    }
});

test("cached display expires even when the session check cannot reach the server", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { auth, dispose } = setup(previewOptions(Date.now() + 1000));
    try {
        readSession = async () => {
            throw new Error("offline");
        };
        await auth.refreshSession();
        flush();
        assert.equal(auth.state.accountPreview?.name, "Cached Alice");
        context.mock.timers.tick(1000);
        flush();
        assert.equal(auth.state.accountPreview, null);
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.status, "checking");
    } finally {
        dispose();
    }
});

test("OAuth callbacks and sign-in errors do not show the previous cached account", async () => {
    for (const search of ["?ott=new-session", "?error=access_denied"]) {
        const { auth, dispose } = setup({
            ...previewOptions(),
            href: `https://sapo.example/${search}`,
        });
        try {
            readSession = async () => {
                throw new Error("offline");
            };
            await auth.refreshSession();
            flush();
            assert.equal(auth.state.accountPreview, null);
            assert.equal(cacheReads, 0);
        } finally {
            dispose();
        }
    }
});

test("sign-out clears the preview and a pending response cannot restore it", async () => {
    const { auth, dispose } = setup(previewOptions());
    try {
        let finish!: (value: SessionResult) => void;
        readSession = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        await new Promise<void>((resolve) => setImmediate(resolve));
        flush();
        assert.equal(auth.state.accountPreview?.name, "Cached Alice");
        const signedOut = auth.signOut();
        flush();
        assert.equal(auth.state.accountPreview, null);
        finish({ data: { user } });
        await Promise.all([refresh, signedOut]);
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.accountPreview, null);
        assert.equal(auth.state.userId, null);
        assert.equal(listeners.length, 0);
    } finally {
        dispose();
    }
});

test("cross-tab session changes immediately revoke local access and supersede pending checks", async () => {
    const { auth, dispose } = setup(previewOptions());
    try {
        await authenticate(auth);
        const oldListener = listeners[0];
        let finish!: (value: SessionResult) => void;
        readSession = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        const refresh = auth.refreshSession();
        await new Promise<void>((resolve) => setImmediate(resolve));
        const changed = auth.handleSessionChange();
        const changedAgain = auth.handleSessionChange();
        flush();
        assert.equal(auth.state.status, "checking");
        assert.equal(auth.state.userId, null);
        assert.equal(auth.state.accountPreview, null);
        assert.equal(auth.state.hasActiveSubscription, null);
        assert.equal(oldListener.active, false);
        session = { data: { user: { ...user, id: "second", name: "Second" } } };
        readSession = async () => session;
        finish({ data: { user } });
        await Promise.all([refresh, changed, changedAgain]);
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.userId, "second");
        assert.equal(auth.state.name, "Second");
        assert.equal(cacheReads, 1);
        oldListener.update({
            has_active_subscription: true,
            access_expires_at_ms: Date.now() + 60_000,
        });
        flush();
        assert.equal(auth.state.hasActiveSubscription, null);
    } finally {
        dispose();
    }
});

test("disposed stores do not restore previews or start another session check", async () => {
    const { auth, dispose } = setup(previewOptions());
    dispose();
    await auth.refreshSession();
    await auth.handleSessionChange();
    assert.equal(cacheReads, 0);
    assert.equal(tokenCalls, 0);
});

test("isRefreshing tracks in-flight checks and handleSessionChange(null) clears tokens and supersedes refreshes", async () => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        const firstRefresh = deferred<SessionResult>();
        readSession = () => firstRefresh.promise;
        const pendingRefresh = auth.refreshSession();
        assert.equal(auth.isRefreshing(), true);

        const clearsBefore = tokenClears;
        const secondRefresh = deferred<SessionResult>();
        readSession = () => secondRefresh.promise;
        const signedOutCheck = auth.handleSessionChange(null);
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.state.userId, null);
        assert.ok(tokenClears > clearsBefore);

        firstRefresh.resolve({ data: { user } });
        await pendingRefresh;
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.isRefreshing(), true);

        secondRefresh.resolve({ data: null });
        await signedOutCheck;
        flush();
        assert.equal(auth.state.status, "signed_out");
        assert.equal(auth.isRefreshing(), false);
    } finally {
        dispose();
    }
});

test("initialize aborts on concurrent handleSessionChange and reconciles mismatched SSR users", async () => {
    const migration = deferred<boolean>();
    const { auth, dispose } = setup();
    try {
        runtime.migrateLegacySession = () => migration.promise;
        const init = auth.initialize();
        assert.equal(auth.isRefreshing(), true);
        const switched = auth.handleSessionChange();
        migration.resolve(false);
        await Promise.all([init, switched]);
        flush();
        assert.equal(auth.state.status, "authenticated");
        assert.equal(auth.state.userId, user.id);
        assert.equal(auth.isRefreshing(), false);
    } finally {
        dispose();
    }

    const ssr = setup({
        initialAuth: {
            status: "authenticated",
            account: {
                userId: "stale-user",
                email: "stale@example.com",
                name: "Stale",
            },
        },
    });
    try {
        const clearsBefore = tokenClears;
        await ssr.auth.initialize();
        flush();
        assert.ok(tokenClears > clearsBefore);
        assert.equal(ssr.auth.state.status, "authenticated");
        assert.equal(ssr.auth.state.userId, user.id);
    } finally {
        ssr.dispose();
    }
});

test("refreshPlan ignores a 409 body that resolves after sign-out", async (context) => {
    const { auth, dispose } = setup();
    try {
        await authenticate(auth);
        const body = deferred<{ error: string }>();
        context.mock.method(globalThis, "fetch", async () => ({
            status: 409,
            ok: false,
            json: () => body.promise,
        }));
        const refreshing = auth.refreshPlan();
        await nextTick();
        const signingOut = auth.signOut();
        body.resolve({ error: "user_deletion_in_progress" });
        await Promise.all([refreshing, signingOut]);
        flush();
        assert.equal(auth.state.planRefreshError, null);
        assert.equal(auth.state.isRefreshingPlan, false);
    } finally {
        dispose();
    }
});
