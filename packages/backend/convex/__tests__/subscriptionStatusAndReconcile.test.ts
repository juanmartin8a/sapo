import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ActionCtx } from "../_generated/server";
import { SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS } from "../constants/subscriptions";
import type { AuthenticatedHttpContext } from "../lib/httpAuth";
import { handleSubscriptionReconciliation } from "../model/subscriptions/reconciliationHttp";
import { resolveCurrentSubscriptionStatus } from "../model/subscriptions/status";

describe("subscriptions/status & reconciliationHttp", () => {
    const originalEnv = { ...process.env };
    const originalFetch = globalThis.fetch;
    const auth = { userId: "user_1", user: { _id: "user_1" } } as unknown as AuthenticatedHttpContext;

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: "https://sapo.surf",
            REVENUECAT_WEBHOOK_ENVIRONMENT: "PRODUCTION",
            REVENUECAT_PROJECT_ID: "proj_1",
            REVENUECAT_POLYGLOT_ENTITLEMENT_ID: "entl_polyglot",
            REVENUECAT_CI_SUBSCRIPTIONS_R_API_KEY: "sk_read",
        };
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        globalThis.fetch = originalFetch;
    });

    it("resolves active (including renewal grace), activating, and inactive statuses accurately", () => {
        const now = 10_000_000;
        expect(
            resolveCurrentSubscriptionStatus(
                { has_active_subscription: true, plan_key: "polyglot", access_expires_at_ms: now + 5000 },
                now
            )
        ).toEqual({ status: "active", has_active_subscription: true, plan_key: "polyglot" });

        // Still active within 16-minute renewal propagation grace
        expect(
            resolveCurrentSubscriptionStatus(
                { has_active_subscription: true, plan_key: "polyglot", access_expires_at_ms: now - 5_000 },
                now
            )
        ).toEqual({ status: "active", has_active_subscription: true, plan_key: "polyglot" });

        // Inactive after grace elapses
        expect(
            resolveCurrentSubscriptionStatus(
                {
                    has_active_subscription: true,
                    plan_key: "polyglot",
                    access_expires_at_ms: now - SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS - 1,
                },
                now
            )
        ).toEqual({ status: "inactive", has_active_subscription: false, plan_key: null });

        expect(
            resolveCurrentSubscriptionStatus(
                { has_active_subscription: false, plan_key: null, activating_until_ms: now + 5000 },
                now
            )
        ).toEqual({ status: "activating", has_active_subscription: false, plan_key: null });
    });

    it("rejects mismatched expected_user_id with 409", async () => {
        const ctx = {} as unknown as ActionCtx;
        const req = new Request("https://app.convex.site/subscription/reconcile", {
            method: "POST",
            body: JSON.stringify({ expected_user_id: "user_other", observed_active: true }),
        });

        const res = await handleSubscriptionReconciliation(ctx, req, auth);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: "user_mismatch" });
    });

    it("preserves activating state on observed_active: false pre-purchase checks", async () => {
        const fetchMock = jest.fn<typeof fetch>();
        globalThis.fetch = fetchMock;

        const now = Date.now();
        const ctx = {
            runQuery: jest.fn(async () => ({
                deletion_in_progress: false,
                subscription: {
                    user_id: "user_1",
                    plan_key: null,
                    has_active_subscription: false,
                    revenuecat_app_user_id: "user_1",
                    activating_until_ms: now + 120_000,
                    last_synced_at_ms: now - 5_000,
                },
            })),
            runMutation: jest.fn(),
        } as unknown as ActionCtx;

        const req = new Request("https://app.convex.site/subscription/reconcile", {
            method: "POST",
            body: JSON.stringify({ expected_user_id: "user_1", observed_active: false }),
        });

        const res = await handleSubscriptionReconciliation(ctx, req, auth);
        expect(res.status).toBe(202);
        expect(await res.json()).toEqual({
            ok: true,
            status: "activating",
            subscription: { has_active_subscription: false, plan_key: null },
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("returns 429 with Retry-After when client reconciliation rate limit is hit", async () => {
        const now = Date.now();
        const ctx = {
            runQuery: jest.fn(async () => ({
                deletion_in_progress: false,
                subscription: null,
            })),
            runMutation: jest.fn(async () => ({ ok: false, retryAfter: 45_000 })),
        } as unknown as ActionCtx;

        const req = new Request("https://app.convex.site/subscription/reconcile", {
            method: "POST",
            body: JSON.stringify({ expected_user_id: "user_1", observed_active: false, refresh: true }),
        });

        const res = await handleSubscriptionReconciliation(ctx, req, auth);
        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("45");
        expect(now).toBeGreaterThan(0);
    });

    it("returns 200 inactive cleanly on forced refresh when subscription was refunded/expired", async () => {
        globalThis.fetch = jest
            .fn<typeof fetch>()
            .mockResolvedValue(
                new Response(JSON.stringify({ object: "list", items: [], next_page: null }), {
                    status: 200,
                })
            );

        const now = Date.now();
        let mutationCall = 0;
        const ctx = {
            runQuery: jest.fn(async () => ({
                deletion_in_progress: false,
                subscription: {
                    user_id: "user_1",
                    plan_key: "polyglot",
                    has_active_subscription: true,
                    revenuecat_app_user_id: "user_1",
                    access_expires_at_ms: now + 86_400_000,
                    last_synced_at_ms: now - 10_000,
                },
            })),
            runMutation: jest.fn(async () => {
                mutationCall += 1;
                if (mutationCall === 1) {
                    return { ok: true };
                }
                return {
                    status: "applied",
                    started_activating: false,
                    subscription: {
                        user_id: "user_1",
                        plan_key: null,
                        has_active_subscription: false,
                        revenuecat_app_user_id: "user_1",
                        last_synced_at_ms: now,
                    },
                };
            }),
        } as unknown as ActionCtx;

        const req = new Request("https://app.convex.site/subscription/reconcile", {
            method: "POST",
            body: JSON.stringify({
                expected_user_id: "user_1",
                observed_active: false,
                refresh: true,
            }),
        });

        const res = await handleSubscriptionReconciliation(ctx, req, auth);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            ok: true,
            status: "inactive",
            subscription: { has_active_subscription: false, plan_key: null },
        });
    });
});
