import { api } from "@sapo/backend/api";
import { ConvexHttpClient } from "convex/browser";
import { decodeJwt } from "jose";
import type { Account, AccountAccess } from "./messages";
import { cloudConfigured, convexOrigin, website } from "./settings";

export type OnlineAuth = { token: string; userId: string };
type AccountCheck = { access: AccountAccess; auth?: OnlineAuth };
type Plan = { status: "free" | "activating" } | { status: "active"; expiresAtMs: number };

let cachedPlan: { userId: string; plan: Plan; validUntil: number } | undefined;
let latestAccess: AccountAccess | undefined;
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
        let plan =
            !refreshPlan && cachedPlan && cachedPlan.validUntil > Date.now()
                ? cachedPlan.plan
                : undefined;
        if (plan && plan.status !== "active") return { access: { ...plan, account } };

        const response = await authRequest("convex/token", signal);
        if (!response.ok) throw new Error("Couldn’t get the SAPO access token.");
        const { token } = await response.json();
        if (typeof token !== "string" || decodeJwt(token).sub !== userId)
            throw new Error("SAPO account changed during the access check.");
        const auth = { token, userId };
        if (plan?.status !== "active" || plan.expiresAtMs <= Date.now()) {
            plan = await verifiedPlan(auth, signal);
            const freshUntil = Date.now() + 30_000;
            cachedPlan = {
                userId,
                plan,
                validUntil:
                    plan.status === "active" ? Math.min(freshUntil, plan.expiresAtMs) : freshUntil,
            };
        }
        if (plan.status === "active") return { access: { ...plan, account }, auth };
        return { access: { ...plan, account } };
    } catch {
        cachedPlan = undefined;
        return { access: { status: "unavailable", account } };
    }
}

function isLocalOnly(access: AccountAccess) {
    return (
        access.status === "signed-out" ||
        access.status === "free" ||
        access.status === "activating" ||
        (access.status === "active" && access.expiresAtMs <= Date.now())
    );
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
            latestAccess = result.access;
            // A suspended service worker can remember Local without caching Online authorization.
            await globalThis.chrome?.storage?.session
                .set({ [LOCAL_ONLY_ACCESS_KEY]: isLocalOnly(result.access) })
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
    return latestAccess && isLocalOnly(latestAccess);
}
