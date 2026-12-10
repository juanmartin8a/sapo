import { api } from "@sapo/backend/api";
import { ConvexHttpClient } from "convex/browser";
import { decodeJwt } from "jose";
import { ACTIVATION_RECHECK_MS } from "@/constants/extension";
import { cloudConfigured, convexOrigin, website } from "@/lib/settings";
import type { Account, AccountAccess } from "@/types/messages";

export type OnlineAuth = { token: string; userId: string };
type TransformRoute = { provider: "online"; auth: OnlineAuth } | { provider: "local" };
type AccountCheck = { access: AccountAccess; auth?: OnlineAuth };
type Plan =
    | { status: "signed-out" }
    | { status: "inactive" | "activating" }
    | { status: "active"; expiresAtMs: number };

let cachedToken: { value: string; userId: string; expiresAtMs: number } | undefined;
let cachedPlan: { userId: string; expiresAtMs: number; validUntil: number } | undefined;
let localOnlyUntil: number | undefined;
let pending:
    { promise: Promise<AccountCheck>; refreshPlan: boolean; refreshToken: boolean } | undefined;
export const LOCAL_ONLY_ACCESS_KEY = "confirmedLocalOnly";

const TOKEN_REFRESH_BUFFER_MS = 30_000;
const PLAN_CACHE_TTL_MS = 30_000;

function authRequest(path: "get-session" | "convex/token", signal: AbortSignal) {
    return fetch(`${website}/app/api/auth/${path}`, {
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        signal,
    });
}

async function websiteSession(signal: AbortSignal) {
    const response = await authRequest("get-session", signal);
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Couldn’t check the SAPO session.");
    const data = await response.json();
    if (data === null || data?.user === null) return null;
    const { id, name, email } = data?.user ?? {};
    if (typeof id !== "string" || !id) throw new Error("Invalid SAPO session.");
    const account: Account = {
        name: typeof name === "string" ? name : "",
        email: typeof email === "string" ? email : "",
    };
    return { userId: id, account };
}

async function fetchAccessToken(
    userId: string,
    refreshToken: boolean,
    signal: AbortSignal,
): Promise<string> {
    if (
        !refreshToken &&
        cachedToken?.userId === userId &&
        cachedToken.expiresAtMs > Date.now() + TOKEN_REFRESH_BUFFER_MS
    ) {
        return cachedToken.value;
    }
    const response = await authRequest("convex/token", signal);
    if (!response.ok) throw new Error("Couldn’t get the SAPO access token.");
    const { token } = await response.json();
    if (typeof token !== "string") throw new Error("Couldn’t get the SAPO access token.");
    // Decoding controls refresh timing and user matching only. Convex verifies the JWT.
    const claims = decodeJwt(token);
    if (claims.sub !== userId) throw new Error("SAPO account changed during the access check.");
    if (typeof claims.exp === "number" && Number.isFinite(claims.exp)) {
        cachedToken = { value: token, userId, expiresAtMs: claims.exp * 1000 };
    } else {
        cachedToken = undefined;
    }
    return token;
}

async function verifiedPlan(auth: OnlineAuth, signal: AbortSignal): Promise<Plan> {
    if (!convexOrigin) throw new Error("Missing Convex query URL.");
    const client = new ConvexHttpClient(convexOrigin, {
        auth: auth.token,
        logger: false,
        fetch: (url, options) =>
            fetch(url, { ...options, cache: "no-store", redirect: "error", signal }),
    });
    const plan = await client.query(api.subscription.getCurrentSubscriptionStatus, {
        expected_user_id: auth.userId,
    });
    if (plan === null) return { status: "signed-out" };
    if (plan.user_id !== auth.userId || typeof plan.has_active_subscription !== "boolean")
        throw new Error("Couldn’t verify Polyglot access.");
    if (!plan.has_active_subscription)
        return { status: plan.status === "activating" ? "activating" : "inactive" };

    const expiresAtMs = plan.access_expires_at_ms;
    if (typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs))
        throw new Error("Missing Polyglot expiration.");
    return expiresAtMs > Date.now() ? { status: "active", expiresAtMs } : { status: "inactive" };
}

async function check(refreshPlan: boolean, refreshToken: boolean): Promise<AccountCheck> {
    if (!cloudConfigured) return { access: { status: "signed-out", account: null } };
    const signal = AbortSignal.timeout(7000);
    let account: Account | null = null;
    try {
        const session = await websiteSession(signal);
        if (!session) {
            cachedPlan = undefined;
            cachedToken = undefined;
            return { access: { status: "signed-out", account: null } };
        }
        const { userId } = session;
        account = session.account;
        if (cachedPlan?.userId !== userId) cachedPlan = undefined;
        if (cachedToken?.userId !== userId) cachedToken = undefined;
        const token = await fetchAccessToken(userId, refreshToken, signal);
        const auth = { token, userId };
        if (!refreshPlan && cachedPlan && cachedPlan.validUntil > Date.now()) {
            return {
                access: { status: "active", account, expiresAtMs: cachedPlan.expiresAtMs },
                auth,
            };
        }
        const plan = await verifiedPlan(auth, signal);
        if (plan.status === "signed-out") {
            cachedPlan = undefined;
            cachedToken = undefined;
            return { access: { status: "signed-out", account: null } };
        }
        if (plan.status !== "active") {
            cachedPlan = undefined;
            return { access: { ...plan, account } };
        }
        cachedPlan = {
            userId,
            expiresAtMs: plan.expiresAtMs,
            validUntil: Math.min(Date.now() + PLAN_CACHE_TTL_MS, plan.expiresAtMs),
        };
        return { access: { ...plan, account }, auth };
    } catch {
        cachedPlan = undefined;
        cachedToken = undefined;
        return { access: { status: "unavailable", account } };
    }
}

export function checkAccountAccess(refreshPlan = false): Promise<AccountCheck> {
    if (pending) {
        return refreshPlan && (!pending.refreshPlan || !pending.refreshToken)
            ? pending.promise.then(() => checkAccountAccess(true))
            : pending.promise;
    }
    const freshPlan = refreshPlan || !cachedPlan || cachedPlan.validUntil <= Date.now();
    const promise = check(freshPlan, refreshPlan)
        .then(async (result) => {
            const status = result.access.status;
            localOnlyUntil =
                status === "activating"
                    ? Date.now() + ACTIVATION_RECHECK_MS
                    : status === "signed-out" || status === "inactive"
                      ? Date.now() + 5 * 60_000
                      : 0;
            // A suspended service worker can remember Local without caching Online authorization.
            await globalThis.chrome?.storage?.session
                .set({ [LOCAL_ONLY_ACCESS_KEY]: localOnlyUntil })
                .catch(() => undefined);
            return result;
        })
        .finally(() => {
            pending = undefined;
        });
    pending = { promise, refreshPlan: freshPlan, refreshToken: refreshPlan };
    return promise;
}

export async function resolveTransformRoute(
    localEnabled: boolean,
    signal: AbortSignal,
    onCheckingAccess?: () => void,
): Promise<TransformRoute> {
    if (localEnabled || !cloudConfigured) return { provider: "local" };
    onCheckingAccess?.();
    const { access, auth } = await checkAccountAccess();
    signal.throwIfAborted();
    if (access.status === "unavailable") {
        throw new Error("Couldn’t check Polyglot access. Retry or select Local in the SAPO popup.");
    }
    if (access.status === "active") {
        if (!auth || access.expiresAtMs <= Date.now()) {
            throw new Error("Polyglot access changed. Try again.");
        }
        return { provider: "online", auth };
    }
    return { provider: "local" };
}

export function requiresLocal() {
    if (!cloudConfigured) return true;
    if (pending) return false;
    return localOnlyUntil === undefined ? undefined : localOnlyUntil > Date.now();
}

export function forgetOnlineAccess(userId: string) {
    if (cachedToken?.userId === userId) cachedToken = undefined;
    if (cachedPlan?.userId !== userId) return;
    cachedPlan = undefined;
    void globalThis.chrome?.runtime
        ?.sendMessage({ type: "account:recheck" })
        .catch(() => undefined);
}
