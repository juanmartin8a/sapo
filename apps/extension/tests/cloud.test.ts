import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { TransformProgress } from "../src/types/messages.ts";

const TEST_ORIGIN = "https://sapo.example.invalid";
const userId = "extension-test-user";

function makeJwt(payload: Record<string, unknown>) {
    return (
        Buffer.from('{"alg":"RS256"}').toString("base64url") +
        "." +
        Buffer.from(JSON.stringify(payload)).toString("base64url") +
        ".signature"
    );
}

const token = makeJwt({ sub: userId });
const auth = { token, userId };

let accountMode:
    | "active"
    | "inactive"
    | "expired"
    | "activating"
    | "signed-out"
    | "null-plan"
    | "error"
    | "session-error"
    | "switched" = "active";
let tokenResponse = token;
let planRequests = 0;
let tokenRequests = 0;
let sessionRequests = 0;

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
    return new Response(tokens.map((item) => JSON.stringify(item)).join("\n") + "\n<end:)>\n");
}

function header(headers: HeadersInit | undefined, name: string) {
    return new Headers(headers).get(name);
}

const originalFetch = globalThis.fetch;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const bodyText =
        typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "";
    const authHeader =
        header(init?.headers, "Authorization") ??
        (input instanceof Request ? input.headers.get("Authorization") : null);

    switch (url.pathname) {
        case "/app/api/auth/get-session":
            sessionRequests++;
            if (accountMode === "session-error") return new Response(null, { status: 503 });
            return Response.json(
                accountMode === "signed-out"
                    ? null
                    : {
                          user: {
                              id: accountMode === "switched" ? "other-user" : userId,
                              email: "test@example.invalid",
                          },
                      },
            );
        case "/app/api/auth/convex/token":
            tokenRequests++;
            return Response.json({ token: tokenResponse });
        case "/api/query": {
            planRequests++;
            assert.equal(authHeader, `Bearer ${tokenResponse}`);
            const parsed = JSON.parse(bodyText);
            assert.equal(parsed.path, "subscription:getCurrentSubscriptionStatus");
            assert.deepEqual(parsed.args, [{ expected_user_id: userId }]);
            if (accountMode === "error") return new Response(null, { status: 503 });
            if (accountMode === "null-plan")
                return Response.json({ status: "success", value: null });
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
            assert.equal(authHeader, `Bearer ${token}`);
            const { input: text } = JSON.parse(JSON.parse(bodyText).input);
            if (text === "revoked")
                return Response.json({ error: "subscription_required" }, { status: 403 });
            if (text === "offline") throw new TypeError("Network error");
            const reply = "event: token\ndata: Buenos días\n\n";
            return stream(text === "incomplete" ? reply : reply + "event: done\ndata: <end:)>\n\n");
        }
        case "/sapopinguino": {
            const payload = JSON.parse(bodyText);
            if (payload.translateThenRespell) {
                assert.equal(JSON.parse(payload.input).target_language, "French");
                assert.equal(payload.respellLanguage, "English");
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
}) as typeof fetch;

Object.assign(globalThis, {
    SAPO_WEBSITE_ORIGIN: TEST_ORIGIN,
    SAPO_CONVEX_SITE_ORIGIN: TEST_ORIGIN,
    SAPO_CONVEX_ORIGIN: TEST_ORIGIN,
});

const { transformOnline } = await import("../src/lib/cloud.ts");
const { checkAccountAccess, requiresLocal, resolveTransformRoute } =
    await import("../src/lib/access.ts");

after(() => {
    globalThis.fetch = originalFetch;
});

test("online translation accepts the shared client's completion marker", async () => {
    assert.deepEqual(await transformOnline(request, new AbortController(), auth), {
        output: "Buenos días",
    });
});

test("online respelling assembles words, whitespace, and punctuation", async () => {
    const result = await transformOnline(
        { ...request, operation: "respell" },
        new AbortController(),
        auth,
    );
    assert.deepEqual(result, { output: "Gud mórning!" });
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
    assert.deepEqual(result, { output: "Bohn-zhoor", preview: "Bonjour" });
    assert.deepEqual(progress, [
        { type: "preview", value: "Bon" },
        { type: "preview", value: "jour" },
        { type: "output", value: "Bohn-zhoor" },
    ]);
});

test("a partial stream with no completion marker reports an interrupted response", async () => {
    await assert.rejects(
        transformOnline({ ...request, input: "incomplete" }, new AbortController(), auth),
        /response was interrupted/,
    );
});

test("a transport failure reports a connection error", async () => {
    await assert.rejects(
        transformOnline({ ...request, input: "offline" }, new AbortController(), auth),
        /Couldn’t connect/,
    );
});

test("cancelling an online request at the preview preserves the cancellation reason", async () => {
    const controller = new AbortController();
    await assert.rejects(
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
        /Provider changed/,
    );
});

test("an internal stream deadline reports a timeout without aborting the caller controller", async () => {
    const activeFetch = globalThis.fetch;
    const originalSetTimeout = globalThis.setTimeout;
    let triggerResponseTimeout: (() => void) | undefined;
    globalThis.setTimeout = ((
        callback: (...args: unknown[]) => void,
        delay?: number,
        ...args: unknown[]
    ) => {
        if (delay === 15_000) {
            triggerResponseTimeout = () => callback(...args);
        }
        return originalSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout;
    globalThis.fetch = (async () => {
        assert.notEqual(triggerResponseTimeout, undefined);
        triggerResponseTimeout?.();
        return stream("event: token\ndata: Buenos días\n\nevent: done\ndata: <end:)>\n\n");
    }) as unknown as typeof fetch;
    const controller = new AbortController();
    try {
        await assert.rejects(
            transformOnline(request, controller, auth),
            /SAPO timed out\. Try the selection again\./,
        );
        assert.equal(controller.signal.aborted, false);
    } finally {
        globalThis.fetch = activeFetch;
        globalThis.setTimeout = originalSetTimeout;
    }
});

test("only confirmed, unexpired Polyglot access grants Online authorization", async () => {
    accountMode = "active";
    tokenResponse = token;
    const previousRequests = planRequests;
    const check = checkAccountAccess(true);
    assert.equal(checkAccountAccess(), check);
    const confirmed = await check;
    assert.equal(confirmed.access.status, "active");
    assert.deepEqual(confirmed.auth, auth);
    assert.equal(requiresLocal(), false);
    assert.equal(planRequests, previousRequests + 1);

    assert.equal((await checkAccountAccess()).access.status, "active");
    assert.equal(planRequests, previousRequests + 1);

    for (const [mode, expected] of [
        ["expired", "inactive"],
        ["inactive", "inactive"],
        ["activating", "activating"],
        ["signed-out", "signed-out"],
        ["null-plan", "signed-out"],
    ] as const) {
        accountMode = mode;
        const result = await checkAccountAccess(true);
        assert.equal(result.access.status, expected);
        assert.equal(result.auth, undefined);
        assert.equal(requiresLocal(), true);
    }
    assert.equal(planRequests, previousRequests + 5);
});

test("an unexpired JWT is reused across plan TTL expiry while still verifying session and plan", async () => {
    const originalNow = Date.now;
    let now = Date.now();
    Date.now = () => now;
    accountMode = "active";
    tokenResponse = makeJwt({ sub: userId, exp: Math.floor(now / 1000) + 300 });
    try {
        const beforeTokens = tokenRequests;
        const beforeSessions = sessionRequests;
        const beforePlans = planRequests;

        const first = await checkAccountAccess(true);
        assert.equal(first.access.status, "active");
        assert.equal(tokenRequests, beforeTokens + 1);
        assert.equal(sessionRequests, beforeSessions + 1);
        assert.equal(planRequests, beforePlans + 1);

        // Within the 30s plan TTL: reuses both token and plan while checking session.
        const second = await checkAccountAccess();
        assert.equal(second.access.status, "active");
        assert.equal(second.auth?.token, tokenResponse);
        assert.equal(tokenRequests, beforeTokens + 1);
        assert.equal(sessionRequests, beforeSessions + 2);
        assert.equal(planRequests, beforePlans + 1);

        // Past the 30s plan TTL with a valid 5-minute JWT: refreshes plan without fetching a new JWT.
        now += 31_000;
        const third = await checkAccountAccess();
        assert.equal(third.access.status, "active");
        assert.equal(third.auth?.token, tokenResponse);
        assert.equal(tokenRequests, beforeTokens + 1);
        assert.equal(sessionRequests, beforeSessions + 3);
        assert.equal(planRequests, beforePlans + 2);

        // Inside the 30s JWT refresh buffer: fetches a fresh JWT.
        now += 245_000;
        tokenResponse = makeJwt({ sub: userId, exp: Math.floor(now / 1000) + 300 });
        const fourth = await checkAccountAccess();
        assert.equal(fourth.access.status, "active");
        assert.equal(fourth.auth?.token, tokenResponse);
        assert.equal(tokenRequests, beforeTokens + 2);
        assert.equal(sessionRequests, beforeSessions + 4);
        assert.equal(planRequests, beforePlans + 3);
    } finally {
        Date.now = originalNow;
        tokenResponse = token;
    }
});

test("an old access decision expires and a renewed plan is checked before routing", async () => {
    const originalNow = Date.now;
    let now = Date.now();
    Date.now = () => now;
    try {
        accountMode = "inactive";
        await checkAccountAccess(true);
        assert.equal(requiresLocal(), true);
        now += 5 * 60_000 + 1;
        assert.equal(requiresLocal(), false);

        accountMode = "active";
        const before = planRequests;
        const first = await checkAccountAccess();
        assert.equal(first.access.status, "active");
        if (first.access.status !== "active") throw new Error("Expected confirmed Polyglot.");
        now = first.access.expiresAtMs + 1;
        assert.equal(requiresLocal(), false);
        const renewed = await checkAccountAccess();
        assert.equal(renewed.access.status, "active");
        assert.deepEqual(renewed.auth, auth);
        assert.equal(planRequests, before + 2);
    } finally {
        Date.now = originalNow;
    }
});

test("an Online subscription denial invalidates a cached active plan", async () => {
    accountMode = "active";
    await checkAccountAccess(true);
    const before = planRequests;
    accountMode = "inactive";
    await assert.rejects(
        transformOnline({ ...request, input: "revoked" }, new AbortController(), auth),
        /require an active Polyglot subscription/,
    );
    assert.equal((await checkAccountAccess()).access.status, "inactive");
    assert.equal(requiresLocal(), true);
    assert.equal(planRequests, before + 1);
});

test("a failed access check or changed account stays unverified", async () => {
    accountMode = "error";
    assert.deepEqual(await checkAccountAccess(true), {
        access: {
            status: "unavailable",
            account: { name: "", email: "test@example.invalid" },
        },
    });
    assert.equal(requiresLocal(), false);
    const beforeSwitch = planRequests;
    accountMode = "switched";
    assert.equal((await checkAccountAccess(true)).access.status, "unavailable");
    assert.equal(planRequests, beforeSwitch);
});

test("a guest to active website sign-in is detected without waiting for the local-only hint to expire", async () => {
    accountMode = "signed-out";
    assert.equal((await checkAccountAccess(true)).access.status, "signed-out");
    assert.equal(requiresLocal(), true);

    accountMode = "active";
    tokenResponse = token;
    const beforeSessions = sessionRequests;
    const result = await checkAccountAccess();
    assert.equal(sessionRequests, beforeSessions + 1);
    assert.equal(result.access.status, "active");
    assert.deepEqual(result.auth, auth);
    assert.equal(requiresLocal(), false);
});

test("an account-check outage while Online is selected surfaces the error without sending to Local", async () => {
    // Record a prior guest hint so requiresLocal() is true before the outage.
    accountMode = "signed-out";
    assert.equal((await checkAccountAccess(true)).access.status, "signed-out");
    assert.equal(requiresLocal(), true);

    let localReceiverCalls = 0;
    let onlineReceiverCalls = 0;
    const runTransform = async (localEnabled: boolean) => {
        const phases: string[] = [];
        const route = await resolveTransformRoute(localEnabled, new AbortController().signal, () =>
            phases.push("checking-access"),
        );
        if (route.provider === "online") {
            onlineReceiverCalls++;
        } else {
            localReceiverCalls++;
        }
        return { route, phases };
    };

    // Session endpoint returns HTTP 503 while Online is selected: must fail before sending to Local.
    accountMode = "session-error";
    await assert.rejects(
        runTransform(false),
        /Couldn’t check Polyglot access\. Retry or select Local in the SAPO popup\./,
    );
    assert.equal(localReceiverCalls, 0);
    assert.equal(onlineReceiverCalls, 0);

    // Once the session endpoint recovers with an active account, the selection routes to Online.
    accountMode = "active";
    tokenResponse = token;
    const recovered = await runTransform(false);
    assert.equal(recovered.route.provider, "online");
    assert.deepEqual(recovered.phases, ["checking-access"]);
    assert.equal(onlineReceiverCalls, 1);
    assert.equal(localReceiverCalls, 0);

    // Explicit Local selection routes directly to Local without checking access.
    const beforeSessions = sessionRequests;
    const explicitLocal = await runTransform(true);
    assert.equal(explicitLocal.route.provider, "local");
    assert.deepEqual(explicitLocal.phases, []);
    assert.equal(sessionRequests, beforeSessions);
    assert.equal(localReceiverCalls, 1);

    // Confirmed non-active (signed-out) account falls through to Local cleanly.
    accountMode = "signed-out";
    const confirmedGuest = await runTransform(false);
    assert.equal(confirmedGuest.route.provider, "local");
    assert.deepEqual(confirmedGuest.phases, ["checking-access"]);
    assert.equal(localReceiverCalls, 2);
});
