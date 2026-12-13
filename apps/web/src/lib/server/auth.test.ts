import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { createWebAuthServer, handleAuthCallback, handleAuthProxy } from "./auth.ts";

const siteUrl = "https://test.convex.site";
const origin = "https://sapo.example";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "test" }] });
const account = { id: "account-a", name: "Alice", email: "alice@example.com" };
const expiry = Math.floor(Date.now() / 1000) + 900;
async function token(claims: JWTPayload = {}) {
    return new SignJWT({
        ...account,
        sessionId: "session-a",
        hasActiveSubscription: true,
        ...claims,
    })
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuer(siteUrl)
        .setAudience("convex")
        .setSubject(account.id)
        .setIssuedAt()
        .setExpirationTime(expiry)
        .sign(privateKey);
}
function incoming(path = "/", cookie = "", init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (cookie) headers.set("cookie", cookie);
    return new Request(`${origin}${path}`, { ...init, headers });
}
function post(path: string, data: unknown, cookie = "") {
    return incoming(path, cookie, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(data),
    });
}
function server(
    fetcher: typeof fetch = async () => {
        throw new Error("Unexpected network request");
    },
    secureCookies = true,
) {
    return createWebAuthServer({ siteUrl, secureCookies, keys, fetch: fetcher });
}
const sessionCookie = "__Secure-better-auth.session_token=session-a.signature";

test("guests require no network and leftover JWTs cannot restore a signed-out account", async () => {
    for (const cookie of ["", `__Secure-better-auth.convex_jwt=${await token()}`]) {
        const result = await server().bootstrap(incoming("/", cookie));
        assert.deepEqual(result.auth, { status: "signed_out", account: null });
        assert.equal(result.headers.get("cache-control"), "private, no-store");
    }
});

test("a verified cookie supplies the initial profile with no session request or exposed credentials", async () => {
    const jwt = await token();
    const result = await server().bootstrap(
        incoming("/", `${sessionCookie}; __Secure-better-auth.convex_jwt=${jwt}`),
    );
    assert.deepEqual(result.auth, {
        status: "authenticated",
        account: {
            userId: account.id,
            name: account.name,
            email: account.email,
        },
    });
    assert.ok(!JSON.stringify(result.auth).includes(jwt));
    assert.ok(!("hasActiveSubscription" in result.auth.account!));
});

test("signing in again uses the app session even when an obsolete root cookie remains", async () => {
    for (const secure of [false, true]) {
        const prefix = secure ? "__Secure-better-auth." : "better-auth.";
        const current = `${prefix}session_token=session-a.signature`;
        const obsolete = `${prefix}session_token=revoked-session.signature`;
        const jwt = await token();
        // The browser orders /app cookies before cookies at the root path.
        const cookie = `${current}; ${prefix}convex_jwt=${jwt}; ${obsolete}`;
        const service = server(async (_url, init) => {
            assert.equal(
                new Headers(init?.headers).get("cookie"),
                `${sessionCookie}; __Secure-better-auth.convex_jwt=${jwt}`,
            );
            return Response.json({ user: account });
        }, secure);
        const initial = await service.bootstrap(incoming("/", cookie));
        assert.equal(initial.auth.status, "authenticated");
        assert.equal(initial.auth.account?.userId, account.id);
        const session = await service.proxy(incoming("/app/api/auth/get-session", cookie));
        assert.deepEqual(await session.json(), { user: account });
    }
});

test("setting and clearing sessions removes obsolete cookie paths in development and production", async () => {
    for (const secure of [false, true]) {
        for (const value of ["new-session.signature; Max-Age=604800", "; Max-Age=0"]) {
            const response = await server(
                async () =>
                    Response.json(
                        {},
                        {
                            headers: {
                                "set-cookie": `__Secure-better-auth.session_token=${value}; Path=/; Secure; HttpOnly`,
                            },
                        },
                    ),
                secure,
            ).proxy(
                value.startsWith(";")
                    ? post("/app/api/auth/sign-out", {})
                    : incoming("/app/api/auth/get-session"),
            );
            const cookies = response.headers.getSetCookie();
            const prefix = secure ? "__Secure-better-auth." : "better-auth.";
            assert.equal(cookies.length, 5);
            assert.ok(cookies[0].startsWith(`${prefix}session_token=${value};`));
            assert.ok(cookies[0].includes("Path=/;"));
            for (const [index, path] of ["/app", "/pwa", "/app/", "/pwa/"].entries()) {
                assert.equal(
                    cookies[index + 1],
                    `${prefix}session_token=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
                );
            }
        }
    }
});

test("a browser with old cookies can sign out, complete OAuth again, and restore its account", async () => {
    const jwt = await token();
    const cookies = new Map<string, { name: string; value: string; path: string }>();
    function apply(response: Response) {
        for (const cookie of response.headers.getSetCookie()) {
            const [pair, ...attributes] = cookie.split("; ");
            const separator = pair.indexOf("=");
            const name = pair.slice(0, separator);
            const value = pair.slice(separator + 1);
            const path =
                attributes.find((attribute) => attribute.startsWith("Path="))?.slice(5) ?? "/";
            const key = `${name}:${path}`;
            if (attributes.includes("Max-Age=0")) cookies.delete(key);
            else cookies.set(key, { name, value, path });
        }
    }
    function browserCookies(path: string) {
        return [...cookies.values()]
            .filter(
                (cookie) =>
                    path === cookie.path || path.startsWith(`${cookie.path.replace(/\/$/, "")}/`),
            )
            .sort((a, b) => b.path.length - a.path.length)
            .map((cookie) => `${cookie.name}=${cookie.value}`)
            .join("; ");
    }
    // A previous app version left root and trailing-slash variants behind.
    for (const path of ["/", "/app/", "/app"])
        apply(new Response(null, { headers: { "set-cookie": `${sessionCookie}; Path=${path}` } }));
    const service = server(async (url, init) => {
        if (String(url).endsWith("/sign-out"))
            return Response.json(
                {},
                {
                    headers: {
                        "set-cookie": "__Secure-better-auth.session_token=; Path=/; Max-Age=0",
                    },
                },
            );
        if (String(url).endsWith("/verify"))
            return Response.json(
                { session: { token: "new-session" }, user: account },
                {
                    headers: {
                        "set-cookie":
                            "__Secure-better-auth.session_token=new-session.signature; Path=/; Secure; HttpOnly",
                    },
                },
            );
        assert.equal(
            new Headers(init?.headers).get("cookie"),
            "__Secure-better-auth.session_token=new-session.signature",
        );
        return Response.json(
            { user: account },
            {
                headers: {
                    "set-cookie": `__Secure-better-auth.convex_jwt=${jwt}; Path=/; Secure; HttpOnly`,
                },
            },
        );
    });
    apply(
        await service.proxy(
            post("/app/api/auth/sign-out", {}, browserCookies("/app/api/auth/sign-out")),
        ),
    );
    assert.equal(browserCookies("/"), "");
    assert.equal(browserCookies("/app/"), "");
    assert.equal(browserCookies("/pwa/"), "");
    apply(
        await service.callback(
            incoming(
                "/auth-callback/?ott=new-ott&flow=browser-nonce",
                "__Host-sapo-auth-flow=browser-nonce",
            ),
        ),
    );
    const restored = await service.bootstrap(incoming("/", browserCookies("/")));
    assert.equal(restored.auth.status, "authenticated");
    assert.equal(restored.auth.account?.userId, account.id);
    const restoredPwa = await service.bootstrap(incoming("/pwa/", browserCookies("/pwa/")));
    assert.equal(restoredPwa.auth.account?.userId, account.id);
    assert.equal(
        [...cookies.values()].filter((cookie) => cookie.name.endsWith("session_token")).length,
        1,
    );
});

test("existing scoped sessions move to the root only after confirmation by Better Auth", async () => {
    for (const secure of [false, true]) {
        const prefix = secure ? "__Secure-better-auth." : "better-auth.";
        const data = {
            user: account,
            session: { token: "session-a", expiresAt: "2099-01-01T00:00:00.000Z" },
        };
        const response = await server(async (_url, init) => {
            assert.equal(new Headers(init?.headers).get("cookie"), sessionCookie);
            return Response.json(data);
        }, secure).proxy(
            incoming(
                "/app/api/auth/get-session",
                `${prefix}session_token=session-a.signature; ${prefix}session_token=obsolete.signature`,
            ),
        );
        assert.deepEqual(await response.json(), data);
        const cookies = response.headers.getSetCookie();
        assert.match(
            cookies[0],
            /session_token=session-a.signature; Expires=[^;]+; Path=\/; HttpOnly; SameSite=Lax/,
        );
        assert.equal(cookies[0].startsWith(prefix), true);
        assert.equal(cookies[0].endsWith("; Secure"), secure);
        for (const [index, path] of ["/app", "/pwa", "/app/", "/pwa/"].entries())
            assert.ok(cookies[index + 1].includes(`Path=${path}; Max-Age=0;`));
    }
});

test("missing, expired, and mismatched sessions cannot be promoted to root cookies", async () => {
    for (const data of [
        null,
        { user: account },
        { user: account, session: { token: "different", expiresAt: "2099-01-01" } },
        { user: account, session: { token: "session-a", expiresAt: "2000-01-01" } },
    ]) {
        const response = await server(async () => Response.json(data)).proxy(
            incoming("/app/api/auth/get-session", sessionCookie),
        );
        assert.equal(response.headers.getSetCookie().length, 0);
    }
});

test("invalid signatures, issuers, audiences, expiry and claims never become initial identity", async () => {
    const invalid = [
        "corrupt",
        (await token()).replace(/.$/, "!"),
        await new SignJWT({ sessionId: "session-a", ...account })
            .setProtectedHeader({ alg: "RS256", kid: "test" })
            .setIssuer("https://other.example")
            .setAudience("convex")
            .setSubject(account.id)
            .setIssuedAt()
            .setExpirationTime(expiry)
            .sign(privateKey),
        await new SignJWT({ sessionId: "session-a", ...account })
            .setProtectedHeader({ alg: "RS256", kid: "test" })
            .setIssuer(siteUrl)
            .setAudience("other")
            .setSubject(account.id)
            .setIssuedAt()
            .setExpirationTime(expiry)
            .sign(privateKey),
        await new SignJWT({ sessionId: "session-a", ...account })
            .setProtectedHeader({ alg: "RS256", kid: "test" })
            .setIssuer(siteUrl)
            .setAudience("convex")
            .setSubject(account.id)
            .setIssuedAt()
            .setExpirationTime(1)
            .sign(privateKey),
        await token({ sessionId: null }),
        await token({ email: {} }),
    ];
    for (const jwt of invalid) {
        let requests = 0;
        const result = await server(async () => {
            ++requests;
            return new Response(null, { status: 401 });
        }).bootstrap(incoming("/", `${sessionCookie}; __Secure-better-auth.convex_jwt=${jwt}`));
        assert.equal(requests, 1);
        assert.deepEqual(result.auth, { status: "signed_out", account: null });
    }
});

test("an expired cache refreshes once and forwards only authentication cookies", async () => {
    const jwt = await token();
    const result = await server(async (url, init) => {
        assert.equal(url, `${siteUrl}/api/auth/convex/token`);
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("cookie"), sessionCookie);
        assert.equal(headers.get("origin"), origin);
        assert.equal(headers.get("authorization"), null);
        assert.equal(init?.redirect, "manual");
        assert.ok(init?.signal);
        return Response.json(
            { token: jwt },
            {
                headers: {
                    "set-cookie": `__Secure-better-auth.convex_jwt=${jwt}; Domain=test.convex.site; Path=/; Secure; HttpOnly`,
                },
            },
        );
    }).bootstrap(incoming("/", `${sessionCookie}; unrelated=private`));
    assert.equal(result.auth.account?.name, "Alice");
    assert.match(result.headers.getSetCookie()[0], /Path=\/; HttpOnly; SameSite=Lax; Secure$/);
    assert.ok(!result.headers.getSetCookie()[0].includes("Domain="));
});

test("network failures remain unresolved rather than signing the user out", async () => {
    const result = await server(async () => {
        throw new Error("private upstream details");
    }).bootstrap(incoming("/", sessionCookie));
    assert.deepEqual(result.auth, { status: "checking", account: null });
    assert.ok(!JSON.stringify(result).includes("private upstream details"));
});

test("concurrent requests cannot share account identity", async () => {
    const shared = server();
    const alice = await token();
    const bob = await new SignJWT({ name: "Bob", email: "bob@example.com", sessionId: "session-b" })
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuer(siteUrl)
        .setAudience("convex")
        .setSubject("account-b")
        .setIssuedAt()
        .setExpirationTime(expiry)
        .sign(privateKey);
    const [a, b, guest] = await Promise.all([
        shared.bootstrap(
            incoming("/", `${sessionCookie}; __Secure-better-auth.convex_jwt=${alice}`),
        ),
        shared.bootstrap(incoming("/", `${sessionCookie}; __Secure-better-auth.convex_jwt=${bob}`)),
        shared.bootstrap(incoming()),
    ]);
    assert.equal(a.auth.account?.name, "Alice");
    assert.equal(b.auth.account?.name, "Bob");
    assert.equal(guest.auth.account, null);
});

test("the proxy rejects cross-origin requests, unsupported endpoints and non-JSON mutations", async () => {
    for (const request of [
        incoming("/app/api/auth/get-session", "", {
            headers: { origin: "https://attacker.example" },
        }),
        incoming("/app/api/auth/get-session", "", { headers: { "sec-fetch-site": "cross-site" } }),
        incoming("/app/api/auth/sign-in/demo"),
        incoming("/app/api/auth/cross-domain/one-time-token/verify"),
        incoming("/app/api/auth/sign-out", "", { method: "POST", body: "form=value" }),
    ]) {
        const response = await server().proxy(request);
        assert.ok([403, 404, 415].includes(response.status));
        assert.equal(response.headers.get("cache-control"), "private, no-store");
    }
});

test("the proxy preserves query parameters and scopes refreshed cookies to the app", async () => {
    const response = await server(async (url, init) => {
        assert.equal(url, `${siteUrl}/api/auth/get-session?disableCookieCache=true`);
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("cookie"), sessionCookie);
        assert.equal(headers.get("x-forwarded-host"), null);
        assert.equal(headers.get("better-auth-cookie"), null);
        return Response.json(
            { user: account },
            {
                headers: {
                    "set-cookie":
                        "__Secure-better-auth.session_data=snapshot; Path=/; Domain=test.convex.site; Secure",
                },
            },
        );
    }).proxy(incoming("/app/api/auth/get-session?disableCookieCache=true", sessionCookie));
    assert.equal(response.status, 200);
    assert.match(response.headers.getSetCookie()[0], /Path=\/; HttpOnly; SameSite=Lax; Secure$/);
    assert.ok(!response.headers.get("set-cookie")!.includes("Domain="));
});

test("only Vercel's trusted client IP is forwarded for backend rate limits", async () => {
    for (const vercelProxy of [false, true]) {
        const service = createWebAuthServer({
            siteUrl,
            secureCookies: true,
            keys,
            vercelProxy,
            fetch: async (_url, init) => {
                assert.equal(
                    new Headers(init?.headers).get("x-forwarded-for"),
                    vercelProxy ? "192.0.2.1" : null,
                );
                return Response.json(null);
            },
        });
        await service.proxy(
            incoming("/app/api/auth/get-session", "", {
                headers: { "x-forwarded-for": "192.0.2.1", "x-real-ip": "attacker" },
            }),
        );
    }
});

test("development cookies work on loopback without weakening production cookie attributes", async () => {
    const response = await server(async (_url, init) => {
        assert.equal(new Headers(init?.headers).get("cookie"), sessionCookie);
        return Response.json(null, {
            headers: {
                "set-cookie":
                    "__Secure-better-auth.session_token=; Max-Age=0; Path=/; Secure; HttpOnly",
            },
        });
    }, false).proxy(
        incoming("/app/api/auth/get-session", "better-auth.session_token=session-a.signature"),
    );
    assert.ok(response.headers.get("set-cookie")!.startsWith("better-auth.session_token="));
    assert.ok(!response.headers.get("set-cookie")!.includes("; Secure"));
    assert.match(response.headers.get("set-cookie")!, /Max-Age=0/);
});

test("OAuth initiation binds the fixed callback to a fresh HttpOnly browser nonce", async () => {
    let flow = "";
    const response = await server(async (_url, init) => {
        const body = JSON.parse(init?.body as string);
        const callback = new URL(body.callbackURL);
        assert.equal(callback.origin, origin);
        assert.equal(callback.pathname, "/auth-callback/");
        flow = callback.searchParams.get("flow")!;
        assert.ok(flow.length > 30);
        assert.equal(body.errorCallbackURL, `${origin}/auth/`);
        return Response.json({ url: "https://accounts.google.com/oauth" });
    }).proxy(
        post("/app/api/auth/sign-in/social", {
            provider: "google",
            callbackURL: "https://attacker.example",
        }),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie")!, new RegExp(`__Host-sapo-auth-flow=${flow};`));
    assert.match(response.headers.get("set-cookie")!, /HttpOnly; SameSite=Lax; Secure$/);
});

test("OAuth callbacks exchange once, confirm the new account and redirect without credentials", async () => {
    for (const basePath of ["", "/pwa"]) {
        const calls: string[] = [];
        const response = await server(async (url, init) => {
            calls.push(String(url));
            const cookies = new Headers(init?.headers).get("cookie");
            if (String(url).endsWith("/verify")) {
                assert.equal(cookies, "");
                assert.deepEqual(JSON.parse(init?.body as string), { token: "one-use-token" });
                return Response.json(
                    { session: { token: "session-a" }, user: account },
                    {
                        headers: {
                            "set-cookie":
                                "__Secure-better-auth.session_token=session-a.signature; Path=/; Secure; HttpOnly",
                        },
                    },
                );
            }
            assert.equal(cookies, sessionCookie);
            return Response.json(
                { user: account },
                {
                    headers: {
                        "set-cookie":
                            "__Secure-better-auth.convex_jwt=signed-profile; Path=/; Secure; HttpOnly",
                    },
                },
            );
        }).callback(
            incoming(
                `${basePath}/auth-callback/?ott=one-use-token&flow=browser-nonce`,
                "__Host-sapo-auth-flow=browser-nonce; __Secure-better-auth.session_token=old-account.signature",
            ),
        );
        assert.equal(calls.length, 2);
        assert.equal(response.status, 303);
        assert.equal(response.headers.get("location"), `${basePath}/`);
        assert.equal(response.headers.getSetCookie().length, 11);
        assert.equal(await response.text(), "");
    }
});

test("OAuth callbacks reject missing or mismatched browser state before exchanging a token", async () => {
    for (const cookie of ["", "__Host-sapo-auth-flow=another-browser"]) {
        const response = await server().callback(
            incoming("/auth-callback/?ott=token&flow=browser-nonce", cookie),
        );
        assert.equal(response.headers.get("location"), "/auth/?error=sign_in_failed");
        assert.ok(
            !response.headers.getSetCookie().some((cookie) => cookie.includes("session_token=")),
        );
    }
});

test("failed callback confirmation cannot install another account", async () => {
    const response = await server(async (url) =>
        String(url).endsWith("/verify")
            ? Response.json(
                  { session: { token: "session-a" }, user: account },
                  { headers: { "set-cookie": sessionCookie } },
              )
            : Response.json({ user: { ...account, id: "different" } }),
    ).callback(
        incoming(
            "/auth-callback/?ott=token&flow=browser-nonce",
            "__Host-sapo-auth-flow=browser-nonce",
        ),
    );
    assert.equal(response.headers.get("location"), "/auth/?error=sign_in_failed");
    assert.ok(!response.headers.getSetCookie().some((cookie) => cookie.includes("session_token=")));
});

test("legacy credentials are validated against the session record before migration", async () => {
    const response = await server(async (url) => {
        assert.equal(url, `${siteUrl}/api/auth/get-session?disableCookieCache=true`);
        return Response.json(
            {
                user: account,
                session: { token: "session-a", expiresAt: "2099-01-01T00:00:00.000Z" },
            },
            {
                headers: {
                    "set-cookie":
                        "__Secure-better-auth.convex_jwt=signed-profile; Path=/; Secure; HttpOnly",
                },
            },
        );
    }).proxy(post("/app/api/auth/migrate", { cookies: sessionCookie }));
    assert.deepEqual(await response.json(), { migrated: true });
    assert.equal(response.headers.getSetCookie().length, 10);
    assert.match(
        response.headers.getSetCookie()[0],
        /session_token=session-a.signature; Expires=[^;]+; Path=\/; HttpOnly/,
    );
});

test("migration never replaces first-party credentials or accepts expired legacy credentials", async () => {
    const current = await server().proxy(
        post(
            "/app/api/auth/migrate",
            { cookies: sessionCookie },
            "__Secure-better-auth.session_token=new-session.signature",
        ),
    );
    assert.deepEqual(await current.json(), { migrated: false });
    const expired = await server(async () => new Response(null, { status: 401 })).proxy(
        post("/app/api/auth/migrate", { cookies: sessionCookie }),
    );
    assert.deepEqual(await expired.json(), { migrated: false });
    assert.equal(expired.headers.getSetCookie().length, 0);
});

test("PWA sign-in returns to its own namespace and rejects external callback destinations", async () => {
    for (const callbackURL of [
        `${origin}/pwa/auth-callback/`,
        "https://attacker.example/pwa/auth-callback/",
        `${origin}/pwa-other/auth-callback/`,
    ]) {
        const basePath = callbackURL === `${origin}/pwa/auth-callback/` ? "/pwa" : "";
        const response = await server(async (_url, init) => {
            const body = JSON.parse(init?.body as string);
            const callback = new URL(body.callbackURL);
            assert.equal(callback.origin, origin);
            assert.equal(callback.pathname, `${basePath}/auth-callback/`);
            assert.ok(callback.searchParams.get("flow"));
            assert.equal(body.errorCallbackURL, `${origin}${basePath}/auth/`);
            return Response.json({ url: "https://accounts.google.com/oauth" });
        }).proxy(post("/app/api/auth/sign-in/social", { provider: "google", callbackURL }));
        assert.equal(response.status, 200);
    }
});

test("PWA SSR verifies the shared signed session", async () => {
    const jwt = await token();
    const result = await server().bootstrap(
        incoming("/pwa/", `${sessionCookie}; __Secure-better-auth.convex_jwt=${jwt}`),
    );
    assert.equal(result.auth.status, "authenticated");
    assert.equal(result.auth.account?.userId, account.id);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
});

test("auth proxy enforces 16 KiB limit on migrate and returns 400 on malformed JSON", async () => {
    const oversized = await server().proxy(
        new Request(`${origin}/app/api/auth/migrate`, {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({ padding: "x".repeat(20_000), cookies: "" }),
        }),
    );
    assert.equal(oversized.status, 413);

    for (const path of ["/app/api/auth/sign-in/social", "/app/api/auth/migrate"]) {
        for (const body of ["{not-json", "", "null"]) {
            const response = await server().proxy(
                new Request(`${origin}${path}`, {
                    method: "POST",
                    headers: { "content-type": "application/json", origin },
                    body,
                }),
            );
            assert.equal(response.status, 400, `${path} (${body})`);
        }
    }
});

test("OAuth callback preserves raw percent-encoded cookie values when confirming session", async () => {
    let forwardedCookie = "";
    const encodedToken = "session%25a%3Bb.signature";
    const response = await server(async (url, init) => {
        if (String(url).endsWith("/cross-domain/one-time-token/verify")) {
            return Response.json(
                { session: { token: "session-a" }, user: account },
                {
                    headers: {
                        "set-cookie": `__Secure-better-auth.session_token=${encodedToken}; Path=/; HttpOnly; Secure`,
                    },
                },
            );
        }
        forwardedCookie = new Headers(init?.headers).get("cookie") ?? "";
        return Response.json({ user: account });
    }).callback(
        incoming(
            "/auth-callback/?ott=one-use-token&flow=browser-nonce",
            "__Host-sapo-auth-flow=browser-nonce",
        ),
    );
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/");
    assert.equal(forwardedCookie, `__Secure-better-auth.session_token=${encodedToken}`);
});

test("OAuth callback applies RFC 6265 last-wins order when duplicate Set-Cookie headers arrive", async () => {
    let forwardedCookie = "";
    const response = await server(async (url, init) => {
        if (String(url).endsWith("/cross-domain/one-time-token/verify")) {
            const headers = new Headers({ "content-type": "application/json" });
            headers.append(
                "set-cookie",
                "__Secure-better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; Secure",
            );
            headers.append(
                "set-cookie",
                "__Secure-better-auth.session_token=fresh.signature; Path=/; HttpOnly; Secure",
            );
            return new Response(JSON.stringify({ session: { token: "fresh" }, user: account }), {
                headers,
            });
        }
        forwardedCookie = new Headers(init?.headers).get("cookie") ?? "";
        return Response.json({ user: account });
    }).callback(
        incoming(
            "/auth-callback/?ott=one-use-token&flow=browser-nonce",
            "__Host-sapo-auth-flow=browser-nonce",
        ),
    );
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/");
    assert.equal(forwardedCookie, "__Secure-better-auth.session_token=fresh.signature");
});

test("auth proxy matches JSON content-type case-insensitively and rejects non-JSON subtypes", async () => {
    const accepted = await server(async () => Response.json({ ok: true })).proxy(
        new Request(`${origin}/app/api/auth/sign-out`, {
            method: "POST",
            headers: { "content-type": "Application/JSON; charset=utf-8", origin },
            body: "{}",
        }),
    );
    assert.equal(accepted.status, 200);

    const rejected = await server().proxy(
        new Request(`${origin}/app/api/auth/sign-out`, {
            method: "POST",
            headers: { "content-type": "application/json-patch+json", origin },
            body: "{}",
        }),
    );
    assert.equal(rejected.status, 415);
});

test("unconfigured auth route helpers emit private headers and namespace-scoped redirects", async () => {
    const proxyResponse = await handleAuthProxy(new Request(`${origin}/app/api/auth/get-session`));
    assert.equal(proxyResponse.status, 503);
    assert.equal(proxyResponse.headers.get("cache-control"), "private, no-store");
    assert.equal(proxyResponse.headers.get("referrer-policy"), "no-referrer");
    assert.equal(proxyResponse.headers.get("x-content-type-options"), "nosniff");

    for (const [path, expectedLocation] of [
        ["/auth-callback/", "/auth/?error=sign_in_failed"],
        ["/pwa/auth-callback/", "/pwa/auth/?error=sign_in_failed"],
    ]) {
        const callbackResponse = await handleAuthCallback(new Request(`${origin}${path}`));
        assert.equal(callbackResponse.status, 303);
        assert.equal(callbackResponse.headers.get("location"), expectedLocation);
        assert.equal(callbackResponse.headers.get("cache-control"), "private, no-store");
        assert.equal(callbackResponse.headers.get("referrer-policy"), "no-referrer");
        assert.equal(callbackResponse.headers.get("x-content-type-options"), "nosniff");
    }
});
