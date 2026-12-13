import { createAuthClient } from "better-auth/client";
import { convexClient } from "@convex-dev/better-auth/client/plugins";
import { decodeJwt } from "jose";
import { AUTH_BASE_PATH } from "./auth-bootstrap";

let cachedToken: { value: string; userId: string; expiresAtMs: number } | null = null;
let tokenPromise: Promise<string> | null = null;
let lastSessionUserId: string | null = null;
let tokenGeneration = 0;

export function clearConvexAccessToken() {
    cachedToken = null;
    tokenPromise = null;
    lastSessionUserId = null;
    ++tokenGeneration;
}

export const isAuthConfigured = Boolean(
    import.meta.env.VITE_CONVEX_SITE_URL && import.meta.env.VITE_CONVEX_URL,
);

export function isSessionRejectedError(error: unknown): boolean {
    return Boolean(
        error &&
        typeof error === "object" &&
        (("status" in error && (error.status === 401 || error.status === 403)) ||
            ("code" in error && error.code === "ACCOUNT_CHANGED")),
    );
}

function createWebAuthClient() {
    return createAuthClient({
        baseURL: `${window.location.origin}${AUTH_BASE_PATH}`,
        basePath: AUTH_BASE_PATH,
        plugins: [convexClient()],
        fetchOptions: {
            plugins: [
                {
                    id: "sapo-session-cache",
                    name: "SAPO session cache",
                    hooks: {
                        onSuccess(context) {
                            const path = new URL(context.request.url, window.location.origin)
                                .pathname;
                            if (path.endsWith("/sign-out") || path.endsWith("/delete-user")) {
                                clearConvexAccessToken();
                            } else if (path.endsWith("/get-session")) {
                                const sessionUserId = context.data?.user?.id ?? null;
                                if (
                                    !sessionUserId ||
                                    (cachedToken && sessionUserId !== cachedToken.userId) ||
                                    (lastSessionUserId && sessionUserId !== lastSessionUserId)
                                ) {
                                    clearConvexAccessToken();
                                } else if (lastSessionUserId === null) {
                                    // Detach any pre-session in-flight token fetch so subsequent
                                    // callers fetch fresh credentials for this verified user.
                                    tokenPromise = null;
                                }
                                lastSessionUserId = sessionUserId;
                            }
                        },
                    },
                },
            ],
        },
    });
}

// Cookies stay HttpOnly. Construct a separate client only in the browser.
let browserClient: ReturnType<typeof createWebAuthClient> | undefined;

export function getAuthClient() {
    if (typeof window === "undefined") throw new Error("Authentication is browser-only.");
    if (!isAuthConfigured) throw new Error("Connect a Convex deployment to enable sign-in.");
    return (browserClient ??= createWebAuthClient());
}

export async function getConvexAccessToken(forceRefresh = false) {
    if (!forceRefresh && cachedToken && cachedToken.expiresAtMs > Date.now() + 30_000)
        return cachedToken.value;
    if (!forceRefresh && tokenPromise) return tokenPromise;
    const run = tokenGeneration;
    const pending = (async () => {
        const { data, error } = await getAuthClient().convex.token();
        if (error || !data?.token) {
            if (run === tokenGeneration && (error?.status === 401 || error?.status === 403))
                clearConvexAccessToken();
            throw Object.assign(new Error("Please sign in to continue."), {
                status: error?.status,
            });
        }
        // Decoding controls refresh timing only. Convex verifies the token itself.
        const claims = decodeJwt(data.token);
        if (run !== tokenGeneration || (lastSessionUserId && claims.sub !== lastSessionUserId))
            throw Object.assign(new Error("Your account changed. Please try again."), {
                code: "ACCOUNT_CHANGED",
            });
        if (claims.sub && claims.exp)
            cachedToken = {
                value: data.token,
                userId: claims.sub,
                expiresAtMs: claims.exp * 1000,
            };
        return data.token;
    })().finally(() => {
        if (tokenPromise === pending) tokenPromise = null;
    });
    tokenPromise = pending;
    return pending;
}
