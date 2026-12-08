import { api } from "@sapo/backend/api";
import { ConvexHttpClient } from "convex/browser";
import { decodeJwt } from "jose";
import { ACTIVATION_RECHECK_MS, type Account, type AccountAccess } from "./messages";
import { cloudConfigured, convexOrigin, website } from "./settings";

export type OnlineAuth = { token: string; userId: string };
type AccountCheck = { access: AccountAccess; auth?: OnlineAuth };
type Plan = { status: "free" | "activating" } | { status: "active"; expiresAtMs: number };

let cachedPlan: { userId: string; expiresAtMs: number; validUntil: number } | undefined;
let localOnlyUntil: number | undefined;
let pending: { promise: Promise<AccountCheck>; refreshPlan: boolean } | undefined;
export const LOCAL_ONLY_ACCESS_KEY = "confirmedLocalOnly";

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

async function verifiedPlan(auth: OnlineAuth, signal: AbortSignal): Promise<Plan> {
    if (!convexOrigin) throw new Error("Missing Convex query URL.");
    const client = new ConvexHttpClient(convexOrigin, {
        auth: auth.token,
        logger: false,
        fetch: (url, options) => fetch(url, { ...options, cache: "no-store", redirect: "error", signal }),
    });
    const plan = await client.query(api.subscription.getCurrentSubscriptionStatus, {
        expected_user_id: auth.userId,
    });
    if (plan?.user_id !== auth.userId || typeof plan.has_active_subscription !== "boolean")
        throw new Error("Couldn’t verify Polyglot access.");
    if (!plan.has_active_subscription)
        return { status: plan.status === "activating" ? "activating" : "free" };

    const expiresAtMs = plan.access_expires_at_ms;
    if (typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs))
        throw new Error("Missing Polyglot expiration.");
    return expiresAtMs > Date.now() ? { status: "active", expiresAtMs } : { status: "free" };
}

async function check(refreshPlan: boolean): Promise<AccountCheck> {
    if (!cloudConfigured) return { access: { status: "signed-out", account: null } };
    const signal = AbortSignal.timeout(7000);
    let account: Account | null = null;
    try {
        const session = await websiteSession(signal);
        if (!session) {
            cachedPlan = undefined;
            return { access: { status: "signed-out", account: null } };
        }
        const { userId } = session;
        account = session.account;
        if (cachedPlan?.userId !== userId) cachedPlan = undefined;
        const response = await authRequest("convex/token", signal);
        if (!response.ok) throw new Error("Couldn’t get the SAPO access token.");
        const { token } = await response.json();
        if (typeof token !== "string" || decodeJwt(token).sub !== userId)
            throw new Error("SAPO account changed during the access check.");
        const auth = { token, userId };
        if (!refreshPlan && cachedPlan && cachedPlan.validUntil > Date.now()) {
            return { access: { status: "active", account, expiresAtMs: cachedPlan.expiresAtMs }, auth };
        }
        const plan = await verifiedPlan(auth, signal);
        if (plan.status !== "active") {
            cachedPlan = undefined;
            return { access: { ...plan, account } };
        }
        cachedPlan = {
            userId,
            expiresAtMs: plan.expiresAtMs,
            validUntil: Math.min(Date.now() + 30_000, plan.expiresAtMs),
        };
        return { access: { ...plan, account }, auth };
    } catch {
        cachedPlan = undefined;
        return { access: { status: "unavailable", account } };
    }
}

export function checkAccountAccess(refreshPlan = false): Promise<AccountCheck> {
    if (pending) {
        return refreshPlan && !pending.refreshPlan
            ? pending.promise.then(() => checkAccountAccess(true))
            : pending.promise;
    }
    const freshPlan = refreshPlan || !cachedPlan || cachedPlan.validUntil <= Date.now();
    const promise = check(freshPlan)
        .then(async (result) => {
            const status = result.access.status;
            localOnlyUntil =
                status === "activating" ? Date.now() + ACTIVATION_RECHECK_MS
                : status === "signed-out" || status === "free" ? Date.now() + 5 * 60_000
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
    pending = { promise, refreshPlan: freshPlan };
    return promise;
}

export function requiresLocal() {
    if (!cloudConfigured) return true;
    if (pending) return false;
    return localOnlyUntil === undefined ? undefined : localOnlyUntil > Date.now();
}

export function forgetOnlineAccess(userId: string) {
    if (cachedPlan?.userId !== userId) return;
    cachedPlan = undefined;
    void globalThis.chrome?.runtime?.sendMessage({ type: "account:recheck" }).catch(() => undefined);
}
