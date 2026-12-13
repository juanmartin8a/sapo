import assert from "node:assert/strict";
import { after, test } from "node:test";
import { deferred, nextTick } from "../helpers/async.ts";
import { mockGlobals } from "../helpers/globals.ts";
import { createTestServer } from "../helpers/vite.ts";

mockGlobals(after, { window: { location: { origin: "https://sapo.example" } } });
const server = await createTestServer({
    define: {
        "import.meta.env.VITE_CONVEX_URL": JSON.stringify("https://test.convex.cloud"),
        "import.meta.env.VITE_CONVEX_SITE_URL": JSON.stringify("https://test.convex.site"),
    },
});
after(() => server.close());
const originalFetch = globalThis.fetch;
let fetchRequest: typeof fetch = async () => {
    throw new Error("Unexpected request");
};
globalThis.fetch = (...args) => fetchRequest(...args);
after(() => {
    globalThis.fetch = originalFetch;
});
const auth = (await server.ssrLoadModule(
    "/src/lib/auth-client.ts",
)) as typeof import("../../src/lib/auth-client.ts");
function jwt(userId = "account-a", expires = Math.floor(Date.now() / 1000) + 900) {
    return `${btoa(JSON.stringify({ alg: "RS256" }))}.${btoa(JSON.stringify({ sub: userId, exp: expires }))}.signature`;
}

test("the browser uses first-party auth URLs and coalesces token requests", async () => {
    auth.clearConvexAccessToken();
    let calls = 0;
    fetchRequest = async (url) => {
        assert.equal(String(url), "https://sapo.example/app/api/auth/convex/token");
        ++calls;
        return Response.json({ token: jwt() });
    };
    const [first, second] = await Promise.all([
        auth.getConvexAccessToken(),
        auth.getConvexAccessToken(),
    ]);
    assert.equal(first, second);
    await auth.getConvexAccessToken();
    assert.equal(calls, 1);
    await auth.getConvexAccessToken(true);
    assert.equal(calls, 2);
});

test("session changes invalidate a cached token before the next account uses it", async () => {
    auth.clearConvexAccessToken();
    let userId = "account-a";
    let calls = 0;
    fetchRequest = async (url) => {
        if (String(url).endsWith("/get-session")) return Response.json({ user: { id: userId } });
        ++calls;
        return Response.json({ token: jwt(userId) });
    };
    const first = await auth.getConvexAccessToken();
    userId = "account-b";
    await auth.getAuthClient().getSession();
    const second = await auth.getConvexAccessToken();
    assert.notEqual(first, second);
    assert.equal(calls, 2);
});

test("a token response arriving after sign-out cannot restore the token cache", async () => {
    auth.clearConvexAccessToken();
    let finish!: (response: Response) => void;
    fetchRequest = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const pending = auth.getConvexAccessToken();
    await new Promise<void>((resolve) => setImmediate(resolve));
    auth.clearConvexAccessToken();
    finish(Response.json({ token: jwt() }));
    await assert.rejects(pending, /account changed/);
});

test("same-user get-session does not invalidate an in-flight token request, while signed-out get-session does", async () => {
    auth.clearConvexAccessToken();
    let finishToken!: (response: Response) => void;
    let sessionUser: { id: string } | null = { id: "account-a" };
    fetchRequest = (url) => {
        if (String(url).endsWith("/get-session"))
            return Promise.resolve(Response.json(sessionUser ? { user: sessionUser } : null));
        return new Promise((resolve) => {
            finishToken = resolve;
        });
    };

    const sameUserPending = auth.getConvexAccessToken();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await auth.getAuthClient().getSession();
    const expected = jwt("account-a");
    finishToken(Response.json({ token: expected }));
    assert.equal(await sameUserPending, expected);

    auth.clearConvexAccessToken();
    sessionUser = null;
    const signedOutPending = auth.getConvexAccessToken();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await auth.getAuthClient().getSession();
    finishToken(Response.json({ token: jwt("account-a") }));
    await assert.rejects(signedOutPending, /account changed/);

    auth.clearConvexAccessToken();
    sessionUser = { id: "account-b" };
    const switchedPending = auth.getConvexAccessToken();
    await nextTick();
    await auth.getAuthClient().getSession();
    // A caller after get-session must start a fresh fetch for account-b instead
    // of coalescing onto the pre-session account-a token request.
    const accountBToken = deferred<Response>();
    const prevFinish = finishToken;
    fetchRequest = () => accountBToken.promise;
    const nextCallerToken = auth.getConvexAccessToken();
    prevFinish(Response.json({ token: jwt("account-a") }));
    await assert.rejects(switchedPending, /account changed/);
    const expectedB = jwt("account-b");
    accountBToken.resolve(Response.json({ token: expectedB }));
    assert.equal(await nextCallerToken, expectedB);
});

test("forceRefresh issues a new token request and 401 clears stale session identity", async () => {
    auth.clearConvexAccessToken();
    const first = deferred<Response>();
    const second = deferred<Response>();
    let calls = 0;
    fetchRequest = () => {
        calls++;
        return calls === 1 ? first.promise : second.promise;
    };

    const initial = auth.getConvexAccessToken();
    await nextTick();
    const forced = auth.getConvexAccessToken(true);
    await nextTick();
    assert.equal(calls, 2);
    const tokenA = jwt("account-a");
    const tokenB = jwt("account-a", Math.floor(Date.now() / 1000) + 1200);
    first.resolve(Response.json({ token: tokenA }));
    second.resolve(Response.json({ token: tokenB }));
    assert.equal(await initial, tokenA);
    assert.equal(await forced, tokenB);

    // Populate lastSessionUserId as account-a, then fail with 401 on forceRefresh.
    fetchRequest = (url) => {
        if (String(url).endsWith("/get-session"))
            return Promise.resolve(Response.json({ user: { id: "account-a" } }));
        return Promise.resolve(new Response(null, { status: 401 }));
    };
    await auth.getAuthClient().getSession();
    await assert.rejects(auth.getConvexAccessToken(true), /Please sign in/);

    // Subsequent token fetch for account-b must not be blocked by stale account-a state.
    const expectedB = jwt("account-b");
    fetchRequest = () => Promise.resolve(Response.json({ token: expectedB }));
    assert.equal(await auth.getConvexAccessToken(), expectedB);
});
