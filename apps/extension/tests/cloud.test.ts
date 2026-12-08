import { afterAll, expect, test } from "bun:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { TransformProgress } from "../src/messages";

const userId = "extension-test-user";
const token =
    Buffer.from('{"alg":"RS256"}').toString("base64url") +
    "." +
    Buffer.from(JSON.stringify({ sub: userId })).toString("base64url") +
    ".signature";
const auth = { token, userId };
let accountMode: "active" | "free" | "expired" | "activating" | "signed-out" | "error" | "switched" = "active";
let planRequests = 0;
const request: TranslationRequest = {
    input: "Good morning",
    inputLanguage: "English",
    targetLanguage: "Spanish",
    operation: "translate",
    translateThenRespell: false,
    respellLanguage: "Spanish",
};

function stream(data: string) {
    return new Response(data, { headers: { "Content-Type": "text/event-stream" } });
}

function respellStream(tokens: object[]) {
    return new Response(tokens.map((token) => JSON.stringify(token)).join("\n") + "\n<end:)>\n");
}

const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(incoming) {
        switch (new URL(incoming.url).pathname) {
            case "/app/api/auth/get-session":
                return Response.json(accountMode === "signed-out" ? null : {
                    user: {
                        id: accountMode === "switched" ? "other-user" : userId,
                        email: "test@example.invalid",
                    },
                });
            case "/app/api/auth/convex/token":
                return Response.json({ token });
            case "/api/query": {
                planRequests++;
                expect(incoming.headers.get("Authorization")).toBe(`Bearer ${token}`);
                expect(await incoming.json()).toMatchObject({
                    path: "subscription:getCurrentSubscriptionStatus",
                    args: [{ expected_user_id: userId }],
                });
                if (accountMode === "error") return new Response(null, { status: 503 });
                return Response.json({
                    status: "success",
                    value: {
                        user_id: userId,
                        status: accountMode === "activating" ? "activating" : "inactive",
                        has_active_subscription: accountMode === "active" || accountMode === "expired",
                        access_expires_at_ms: Date.now() + (accountMode === "expired" ? -1000 : 60_000),
                    },
                });
            }
            case "/sapopinguino-translate": {
                expect(incoming.headers.get("Authorization")).toBe(`Bearer ${token}`);
                const { input } = JSON.parse((await incoming.json()).input);
                if (input === "revoked")
                    return Response.json({ error: "subscription_required" }, { status: 403 });
                const reply = "event: token\ndata: Buenos días\n\n";
                return stream(
                    input === "incomplete" ? reply : reply + "event: done\ndata: <end:)>\n\n",
                );
            }
            case "/sapopinguino": {
                const payload = await incoming.json();
                if (payload.translateThenRespell) {
                    expect(JSON.parse(payload.input).target_language).toBe("French");
                    expect(payload.respellLanguage).toBe("English");
                    return respellStream([
                        { type: "translation_preview", value: "Bon" },
                        { type: "translation_preview", value: "jour" },
                        { type: "respell_start", value: "Starting" },
                        { type: "word", output: "Bohn-zhoor" },
                    ]);
                }
                return respellStream([
                    { type: "word", output: "Gud" },
                    { type: "whitespace", value: " " },
                    { type: "word", output: "mórning" },
                    { type: "punctuation", value: "!" },
                ]);
            }
            default:
                return new Response(null, { status: 404 });
        }
    },
});

Object.assign(globalThis, {
    SAPO_WEBSITE_ORIGIN: server.url.origin,
    SAPO_CONVEX_SITE_ORIGIN: server.url.origin,
    SAPO_CONVEX_ORIGIN: server.url.origin,
});
const { transformOnline } = await import("../src/cloud");
const { checkAccountAccess, requiresLocal } = await import("../src/access");

afterAll(() => server.stop(true));

test("online translation accepts the shared client's completion marker", async () => {
    expect(await transformOnline(request, new AbortController(), auth)).toEqual({ output: "Buenos días" });
});

test("online respelling assembles words, whitespace, and punctuation", async () => {
    const result = await transformOnline(
        { ...request, operation: "respell" },
        new AbortController(),
        auth,
    );
    expect(result).toEqual({ output: "Gud mórning!" });
});

test("Translate first sends both languages and keeps only the pronunciation", async () => {
    const progress: TransformProgress[] = [];
    const result = await transformOnline(
        {
            ...request,
            operation: "respell",
            targetLanguage: "French",
            respellLanguage: "English",
            translateThenRespell: true,
        },
        new AbortController(),
        auth,
        (chunk) => progress.push(chunk),
    );
    expect(result).toEqual({ output: "Bohn-zhoor", preview: "Bonjour" });
    expect(progress).toEqual([
        { type: "preview", value: "Bon" },
        { type: "preview", value: "jour" },
        { type: "output", value: "Bohn-zhoor" },
    ]);
});

test("a partial stream with no completion marker cannot become an edit", async () => {
    await expect(
        transformOnline({ ...request, input: "incomplete" }, new AbortController(), auth),
    ).rejects.toThrow("couldn’t finish");
});

test("cancelling an online request at the preview preserves the cancellation reason", async () => {
    const controller = new AbortController();
    await expect(
        transformOnline(
            {
                ...request,
                operation: "respell",
                targetLanguage: "French",
                respellLanguage: "English",
                translateThenRespell: true,
            },
            controller,
            auth,
            ({ type }) => {
                if (type === "preview") controller.abort(new Error("Provider changed"));
            },
        ),
    ).rejects.toThrow("Provider changed");
});

test("an internal stream deadline reports a timeout without aborting the caller controller", async () => {
    const originalFetch = globalThis.fetch;
    const originalSetTimeout = globalThis.setTimeout;
    let triggerResponseTimeout: (() => void) | undefined;
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if (delay === 15_000) {
            triggerResponseTimeout = () => callback(...args);
        }
        return originalSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout;
    globalThis.fetch = (async () => {
        expect(triggerResponseTimeout).toBeDefined();
        triggerResponseTimeout?.();
        return stream("event: token\ndata: Buenos días\n\nevent: done\ndata: <end:)>\n\n");
    }) as unknown as typeof fetch;
    const controller = new AbortController();
    try {
        await expect(transformOnline(request, controller, auth)).rejects.toThrow(
            "SAPO timed out. Try the selection again.",
        );
        expect(controller.signal.aborted).toBe(false);
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.setTimeout = originalSetTimeout;
    }
});

test("only confirmed, unexpired Polyglot access grants Online authorization", async () => {
    accountMode = "active";
    const previousRequests = planRequests;
    const check = checkAccountAccess(true);
    expect(checkAccountAccess()).toBe(check);
    expect(await check).toMatchObject({ access: { status: "active" }, auth });
    expect(requiresLocal()).toBe(false);
    expect(planRequests).toBe(previousRequests + 1);

    expect(await checkAccountAccess()).toMatchObject({ access: { status: "active" } });
    expect(planRequests).toBe(previousRequests + 1);

    for (const [mode, expected] of [
        ["expired", "free"],
        ["free", "free"],
        ["activating", "activating"],
        ["signed-out", "signed-out"],
    ] as const) {
        accountMode = mode;
        const result = await checkAccountAccess(true);
        expect(result.access.status).toBe(expected);
        expect(result.auth).toBeUndefined();
        expect(requiresLocal()).toBe(true);
    }
    expect(planRequests).toBe(previousRequests + 4);
});

test("an old access decision expires and a renewed plan is checked before routing", async () => {
    const originalNow = Date.now;
    let now = Date.now();
    Date.now = () => now;
    try {
        accountMode = "free";
        await checkAccountAccess(true);
        expect(requiresLocal()).toBe(true);
        now += 5 * 60_000 + 1;
        expect(requiresLocal()).toBe(false);

        accountMode = "active";
        const before = planRequests;
        const first = await checkAccountAccess();
        expect(first.access.status).toBe("active");
        if (first.access.status !== "active") throw new Error("Expected confirmed Polyglot.");
        now = first.access.expiresAtMs + 1;
        expect(requiresLocal()).toBe(false);
        expect(await checkAccountAccess()).toMatchObject({ access: { status: "active" }, auth });
        expect(planRequests).toBe(before + 2);
    } finally {
        Date.now = originalNow;
    }
});

test("an Online subscription denial invalidates a cached active plan", async () => {
    accountMode = "active";
    await checkAccountAccess(true);
    const before = planRequests;
    accountMode = "free";
    await expect(transformOnline({ ...request, input: "revoked" }, new AbortController(), auth))
        .rejects.toThrow("require an active Polyglot subscription");
    expect(await checkAccountAccess()).toMatchObject({ access: { status: "free" } });
    expect(requiresLocal()).toBe(true);
    expect(planRequests).toBe(before + 1);
});

test("a failed access check or changed account stays unverified", async () => {
    accountMode = "error";
    expect(await checkAccountAccess(true)).toEqual({
        access: {
            status: "unavailable",
            account: { name: "", email: "test@example.invalid" },
        },
    });
    expect(requiresLocal()).toBe(false);
    const beforeSwitch = planRequests;
    accountMode = "switched";
    expect(await checkAccountAccess(true)).toMatchObject({ access: { status: "unavailable" } });
    expect(planRequests).toBe(beforeSwitch);
});
