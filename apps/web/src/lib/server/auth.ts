import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { splitSetCookieHeader } from "better-auth/cookies";
import { AUTH_BASE_PATH, type AuthBootstrap } from "../auth-bootstrap.ts";
import { translatorBase } from "../translator-paths.ts";
import { isIP } from "node:net";

const COOKIE_PREFIX = "__Secure-better-auth.";
const PRIVATE_HEADERS = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
};
const signedOut: AuthBootstrap = { status: "signed_out", account: null };
const checking: AuthBootstrap = { status: "checking", account: null };
const ENDPOINTS = new Set([
    "GET /get-session",
    "GET /convex/token",
    "POST /sign-in/social",
    "POST /sign-out",
    "POST /delete-user",
    "POST /migrate",
]);

function cancelBody(response: Response) {
    void response.body?.cancel().catch(() => undefined);
}

function isJsonContentType(header: string | null) {
    if (!header) return false;
    const mediaType = header.split(";", 1)[0].trim().toLowerCase();
    return mediaType === "application/json";
}

function rawSetCookies(response: Response) {
    return response.headers.getSetCookie().flatMap(splitSetCookieHeader);
}

// Only public keys are cached across requests. Identity is always request-local.
export function createWebAuthServer(options: {
    siteUrl: string;
    secureCookies: boolean;
    vercelProxy?: boolean;
    fetch?: typeof fetch;
    keys?: JWTVerifyGetKey;
}) {
    const parsedSiteUrl = new URL(options.siteUrl);
    if (parsedSiteUrl.protocol !== "https:") throw new Error("Convex auth requires HTTPS.");
    const siteUrl = parsedSiteUrl.origin;
    const request = options.fetch ?? fetch;
    const flowCookieName = options.secureCookies ? "__Host-sapo-auth-flow" : "sapo-auth-flow";
    const flowCookie = (value: string, maxAge: number) =>
        `${flowCookieName}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${options.secureCookies ? "; Secure" : ""}`;
    const keys =
        options.keys ??
        createRemoteJWKSet(new URL(`${siteUrl}/api/auth/convex/jwks`), {
            timeoutDuration: 3000,
        });

    function authCookies(value: string | null) {
        const cookies = (value ?? "")
            .split(";")
            .map((cookie) => cookie.trim())
            .filter((cookie) => /^(?:__Secure-)?better-auth\.[\w.-]+=/.test(cookie))
            .map((cookie) => (cookie.startsWith("better-auth.") ? `__Secure-${cookie}` : cookie));
        // Browsers send more specific paths first. During migration, prefer the
        // existing scoped session until it is validated and moved to the root.
        const unique = new Map<string, string>();
        for (const cookie of cookies) {
            const name = cookie.slice(0, cookie.indexOf("="));
            if (!unique.has(name)) unique.set(name, cookie);
        }
        return [...unique.values()].join("; ");
    }

    function cookieValue(cookies: string, name: string) {
        const matches = cookies
            .split("; ")
            .filter((cookie) => cookie.startsWith(`${COOKIE_PREFIX}${name}=`));
        if (matches.length !== 1) return null;
        try {
            return decodeURIComponent(matches[0].slice(matches[0].indexOf("=") + 1));
        } catch {
            return null;
        }
    }

    function setCookies(response: Response) {
        return rawSetCookies(response).flatMap(scopeCookie);
    }

    function scopeCookie(cookie: string) {
        const [name] = cookie.split("=");
        if (!/^(?:__Secure-)?better-auth\.[\w.-]+$/.test(name)) return [];
        // Share credentials between the two translator surfaces, and never inherit an upstream domain.
        let scoped = cookie
            .replace(/;\s*Domain=[^;]*/gi, "")
            .replace(/;\s*Path=[^;]*/gi, "")
            .replace(/;\s*SameSite=[^;]*/gi, "")
            .replace(/;\s*Secure\b/gi, "")
            .replace(/;\s*HttpOnly\b/gi, "");
        if (!options.secureCookies) scoped = scoped.replace(/^__Secure-/, "");
        const scopedName = scoped.slice(0, scoped.indexOf("="));
        return [
            `${scoped}; Path=/; HttpOnly; SameSite=Lax${options.secureCookies ? "; Secure" : ""}`,
            // Remove earlier path variants when setting or clearing a cookie.
            // Otherwise signing out can expose an older session cookie again.
            ...["/app", "/pwa", "/app/", "/pwa/"].map(
                (path) =>
                    `${scopedName}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${options.secureCookies ? "; Secure" : ""}`,
            ),
        ];
    }

    function verifiedSessionCookies(data: unknown, cookies: string) {
        const session = data as {
            session?: { token?: unknown; expiresAt?: string };
            user?: { id?: unknown };
        } | null;
        const token = cookieValue(cookies, "session_token");
        const rawToken = session?.session?.token;
        const expiry = Date.parse(session?.session?.expiresAt ?? "");
        if (
            !token ||
            typeof rawToken !== "string" ||
            !session?.user?.id ||
            !token.startsWith(`${rawToken}.`) ||
            !Number.isFinite(expiry) ||
            expiry <= Date.now()
        )
            return [];
        return scopeCookie(
            `${COOKIE_PREFIX}session_token=${encodeURIComponent(token)}; Expires=${new Date(expiry).toUTCString()}`,
        );
    }

    async function upstream(
        incoming: Request,
        path: string,
        init: { method?: string; body?: string; cookies?: string } = {},
    ) {
        const headers = new Headers({
            accept: "application/json",
            cookie: init.cookies ?? authCookies(incoming.headers.get("cookie")),
            origin: new URL(incoming.url).origin,
        });
        if (init.body) headers.set("content-type", "application/json");
        const userAgent = incoming.headers.get("user-agent");
        if (userAgent) headers.set("user-agent", userAgent);
        // Vercel overwrites this header. Preserve per-client rate limits only
        // behind that trusted ingress; never accept arbitrary forwarded IPs.
        if (options.vercelProxy) {
            const ip = incoming.headers.get("x-forwarded-for")?.split(",")[0].trim();
            if (ip && isIP(ip)) headers.set("x-forwarded-for", ip);
        }
        return request(`${siteUrl}/api/auth${path}`, {
            method: init.method ?? "GET",
            headers,
            body: init.body,
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(5000),
        });
    }

    async function verify(token: string): Promise<AuthBootstrap> {
        const { payload } = await jwtVerify(token, keys, {
            issuer: siteUrl,
            audience: "convex",
            algorithms: ["RS256", "EdDSA"],
            requiredClaims: ["sub", "exp", "iat", "sessionId"],
        });
        if (
            !payload.sub ||
            typeof payload.sessionId !== "string" ||
            typeof payload.email !== "string" ||
            payload.email.length > 320 ||
            (payload.name != null &&
                (typeof payload.name !== "string" || payload.name.length > 256))
        )
            throw new Error("Invalid account snapshot.");
        return {
            status: "authenticated",
            account: {
                userId: payload.sub,
                name: typeof payload.name === "string" ? payload.name : null,
                email: payload.email,
            },
        };
    }

    async function bootstrap(incoming: Request) {
        const cookies = authCookies(incoming.headers.get("cookie"));
        const headers = new Headers(PRIVATE_HEADERS);
        if (!cookieValue(cookies, "session_token")) return { auth: signedOut, headers };
        const token = cookieValue(cookies, "convex_jwt");
        if (token) {
            try {
                return { auth: await verify(token), headers };
            } catch {
                // An expired cache needs one refresh; never trust decoded claims.
            }
        }
        try {
            const response = await upstream(incoming, "/convex/token");
            if (response.status === 401 || response.status === 403) {
                cancelBody(response);
                for (const cookie of setCookies(response)) headers.append("set-cookie", cookie);
                for (const name of ["session_token", "convex_jwt"])
                    for (const cookie of scopeCookie(`${COOKIE_PREFIX}${name}=; Max-Age=0`))
                        headers.append("set-cookie", cookie);
                return { auth: signedOut, headers };
            }
            if (!response.ok) {
                cancelBody(response);
                return { auth: checking, headers };
            }
            const data = (await response.json()) as { token?: unknown };
            const auth = typeof data.token === "string" ? await verify(data.token) : checking;
            for (const cookie of setCookies(response)) headers.append("set-cookie", cookie);
            return { auth, headers };
        } catch {
            return { auth: checking, headers };
        }
    }

    async function proxy(incoming: Request) {
        const url = new URL(incoming.url);
        const path = url.pathname.slice(AUTH_BASE_PATH.length).replace(/\/$/, "");
        const origin = incoming.headers.get("origin");
        if (
            (origin && origin !== url.origin) ||
            incoming.headers.get("sec-fetch-site") === "cross-site"
        )
            return new Response(null, { status: 403, headers: PRIVATE_HEADERS });
        if (!ENDPOINTS.has(`${incoming.method} ${path}`))
            return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
        if (incoming.method === "POST" && !isJsonContentType(incoming.headers.get("content-type")))
            return new Response(null, { status: 415, headers: PRIVATE_HEADERS });
        try {
            let body = incoming.method === "POST" ? await incoming.text() : undefined;
            if (body && body.length > 16_384)
                return new Response(null, { status: 413, headers: PRIVATE_HEADERS });
            if (path === "/migrate") return await migrate(incoming, body ?? "");
            let flow: string | undefined;
            if (path === "/sign-in/social") {
                let data: Record<string, unknown>;
                let callback: URL;
                try {
                    const parsed: unknown = JSON.parse(body || "{}");
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                        return new Response(null, { status: 400, headers: PRIVATE_HEADERS });
                    data = parsed as Record<string, unknown>;
                    if (
                        typeof data.provider !== "string" ||
                        !["google", "apple"].includes(data.provider)
                    )
                        return new Response(null, { status: 400, headers: PRIVATE_HEADERS });
                    if (data.callbackURL !== undefined && typeof data.callbackURL !== "string")
                        return new Response(null, { status: 400, headers: PRIVATE_HEADERS });
                    callback = new URL(data.callbackURL ?? "/auth-callback/", url.origin);
                } catch {
                    return new Response(null, { status: 400, headers: PRIVATE_HEADERS });
                }
                flow = crypto.randomUUID();
                // Only allow the two same-origin translator destinations.
                const basePath =
                    callback.origin === url.origin && callback.pathname === "/pwa/auth-callback/"
                        ? "/pwa"
                        : "";
                data.callbackURL = `${url.origin}${basePath}/auth-callback/?flow=${flow}`;
                data.errorCallbackURL = `${url.origin}${basePath}/auth/`;
                body = JSON.stringify(data);
            }
            const response = await upstream(incoming, `${path}${url.search}`, {
                method: incoming.method,
                body,
            });
            const headers = new Headers(PRIVATE_HEADERS);
            headers.set("content-type", response.headers.get("content-type") ?? "application/json");
            const retryAfter = response.headers.get("retry-after");
            if (retryAfter) headers.set("retry-after", retryAfter);
            let responseBody: BodyInit | null = response.body;
            // Older browsers send their scoped session to this unchanged API.
            // Promote only the session confirmed by Better Auth, preserving expiry.
            if (path === "/get-session" && response.ok) {
                const cookies = authCookies(incoming.headers.get("cookie"));
                const text = await response.text();
                responseBody = text;
                const data: unknown = JSON.parse(text);
                for (const cookie of verifiedSessionCookies(data, cookies))
                    headers.append("set-cookie", cookie);
            }
            for (const cookie of setCookies(response)) headers.append("set-cookie", cookie);
            if (flow && response.ok) headers.append("set-cookie", flowCookie(flow, 600));
            const location = response.headers.get("location");
            if (location) headers.set("location", location);
            return new Response(responseBody, { status: response.status, headers });
        } catch {
            return Response.json(
                { message: "Authentication is temporarily unavailable. Please try again." },
                { status: 503, headers: PRIVATE_HEADERS },
            );
        }
    }

    async function migrate(incoming: Request, rawBody: string) {
        const headers = new Headers(PRIVATE_HEADERS);
        // A current browser session always takes precedence over an old cache.
        if (cookieValue(authCookies(incoming.headers.get("cookie")), "session_token"))
            return Response.json({ migrated: false }, { headers });
        let body: { cookies?: unknown };
        try {
            const parsed: unknown = JSON.parse(rawBody);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                return new Response(null, { status: 400, headers });
            body = parsed as { cookies?: unknown };
        } catch {
            return new Response(null, { status: 400, headers });
        }
        if (typeof body.cookies !== "string" || body.cookies.length > 16_384)
            return new Response(null, { status: 400, headers });
        const cookies = authCookies(body.cookies);
        const token = cookieValue(cookies, "session_token");
        if (!token) return Response.json({ migrated: false }, { headers });
        // Validate with the actual session record before accepting legacy credentials.
        const response = await upstream(incoming, "/get-session?disableCookieCache=true", {
            cookies,
        });
        if (response.status === 401 || response.status === 403) {
            cancelBody(response);
            return Response.json({ migrated: false }, { headers });
        }
        if (!response.ok) {
            cancelBody(response);
            throw new Error("Session migration unavailable.");
        }
        const verified = verifiedSessionCookies(await response.json(), cookies);
        if (!verified.length) return Response.json({ migrated: false }, { headers });
        for (const cookie of verified) headers.append("set-cookie", cookie);
        for (const cookie of setCookies(response)) headers.append("set-cookie", cookie);
        return Response.json({ migrated: true }, { headers });
    }

    async function callback(incoming: Request) {
        const url = new URL(incoming.url);
        const token = url.searchParams.get("ott");
        const flow = url.searchParams.get("flow");
        const expectedFlow = (incoming.headers.get("cookie") ?? "")
            .split(";")
            .map((cookie) => cookie.trim())
            .find((cookie) => cookie.startsWith(`${flowCookieName}=`))
            ?.slice(flowCookieName.length + 1);
        const headers = new Headers(PRIVATE_HEADERS);
        headers.set("location", `${translatorBase(url.pathname)}/auth/?error=sign_in_failed`);
        // Bind the callback to the browser that started sign-in, including OTT flows.
        if (!token || token.length > 2048 || !flow || flow !== expectedFlow)
            return new Response(null, { status: 303, headers });
        headers.append("set-cookie", flowCookie("", 0));
        try {
            const response = await upstream(incoming, "/cross-domain/one-time-token/verify", {
                method: "POST",
                body: JSON.stringify({ token }),
                // A callback must not inherit the previous account's cached session.
                cookies: "",
            });
            if (!response.ok) {
                cancelBody(response);
                return new Response(null, { status: 303, headers });
            }
            const data = (await response.json()) as {
                session?: { token?: unknown };
                user?: { id?: unknown };
            };
            const cookies = setCookies(response);
            if (typeof data.session?.token !== "string" || cookies.length === 0)
                return new Response(null, { status: 303, headers });
            // Reading the new session also seeds Convex's signed profile JWT.
            // Preserve raw cookie wire encoding and RFC 6265 last-wins Set-Cookie order.
            const cookieHeader = authCookies(
                rawSetCookies(response)
                    .reverse()
                    .map((cookie) => cookie.split(";", 1)[0].trim())
                    .join("; "),
            );
            const session = await upstream(incoming, "/get-session", { cookies: cookieHeader });
            if (!session.ok) {
                cancelBody(session);
                return new Response(null, { status: 303, headers });
            }
            const confirmed = (await session.json()) as { user?: { id?: unknown } } | null;
            if (!confirmed?.user?.id || confirmed.user.id !== data.user?.id)
                return new Response(null, { status: 303, headers });
            for (const cookie of cookies) headers.append("set-cookie", cookie);
            for (const cookie of setCookies(session)) headers.append("set-cookie", cookie);
            headers.set("location", `${translatorBase(url.pathname)}/`);
            return new Response(null, { status: 303, headers });
        } catch {
            return new Response(null, { status: 303, headers });
        }
    }

    return { bootstrap, proxy, callback };
}

let server: ReturnType<typeof createWebAuthServer> | undefined;

export function getWebAuthServer() {
    const siteUrl = import.meta.env?.VITE_CONVEX_SITE_URL;
    if (!siteUrl) return null;
    return (server ??= createWebAuthServer({
        siteUrl,
        secureCookies: Boolean(import.meta.env?.PROD),
        vercelProxy: process.env.VERCEL === "1",
    }));
}

export function handleAuthProxy(request: Request) {
    return (
        getWebAuthServer()?.proxy(request) ??
        Response.json(
            { message: "Authentication is temporarily unavailable. Please try again." },
            { status: 503, headers: PRIVATE_HEADERS },
        )
    );
}

export function handleAuthCallback(request: Request) {
    const webAuth = getWebAuthServer();
    if (webAuth) return webAuth.callback(request);
    const url = new URL(request.url);
    return new Response(null, {
        status: 303,
        headers: {
            ...PRIVATE_HEADERS,
            Location: `${translatorBase(url.pathname)}/auth/?error=sign_in_failed`,
        },
    });
}
