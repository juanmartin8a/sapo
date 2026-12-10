import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS } from "../constants/subscriptions";
import {
    getRevenueCatOnDemandSyncAfterMs,
    getRevenueCatReconciliationBatchLimit,
    isRevenueCatEnvironmentAllowedForUser,
} from "../model/subscriptions/config";
import {
    buildQuotaPeriodKey,
    deleteRevenueCatCustomer,
    fetchCustomerSubscriptionSnapshot,
    getEffectiveAccessExpiresAtMs,
    hasActivePolyglotAccess,
    resolveRevenueCatV2Url,
    RevenueCatApiError,
} from "../model/subscriptions/revenueCatApi";

describe("subscriptions/config", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        process.env = { ...originalEnv };
    });

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it("enforces PRODUCTION vs SANDBOX policy and DEMO_ACCESS_USER_ID exception", () => {
        delete process.env.REVENUECAT_WEBHOOK_ENVIRONMENT;
        expect(() => isRevenueCatEnvironmentAllowedForUser("PRODUCTION", "u1")).toThrow();

        process.env.REVENUECAT_WEBHOOK_ENVIRONMENT = "PRODUCTION";
        process.env.DEMO_ACCESS_USER_ID = "demo_user";
        expect(isRevenueCatEnvironmentAllowedForUser("PRODUCTION", "u1")).toBe(true);
        expect(isRevenueCatEnvironmentAllowedForUser("SANDBOX", "u1")).toBe(false);
        expect(isRevenueCatEnvironmentAllowedForUser("SANDBOX", "demo_user")).toBe(true);

        process.env.REVENUECAT_WEBHOOK_ENVIRONMENT = "SANDBOX";
        expect(isRevenueCatEnvironmentAllowedForUser("SANDBOX", "u1")).toBe(true);
        expect(isRevenueCatEnvironmentAllowedForUser("PRODUCTION", "u1")).toBe(false);
    });

    it("validates operational integer overrides strictly", () => {
        delete process.env.REVENUECAT_ON_DEMAND_SYNC_AFTER_MS;
        delete process.env.REVENUECAT_RECONCILIATION_BATCH_LIMIT;
        expect(getRevenueCatOnDemandSyncAfterMs()).toBe(8 * 60 * 60 * 1000);
        expect(getRevenueCatReconciliationBatchLimit()).toBe(10);

        process.env.REVENUECAT_ON_DEMAND_SYNC_AFTER_MS = "0";
        expect(getRevenueCatOnDemandSyncAfterMs()).toBe(0);

        process.env.REVENUECAT_RECONCILIATION_BATCH_LIMIT = "999";
        expect(() => getRevenueCatReconciliationBatchLimit()).toThrow();
    });
});

describe("subscriptions/revenueCatApi", () => {
    const originalEnv = { ...process.env };
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            REVENUECAT_WEBHOOK_ENVIRONMENT: "PRODUCTION",
            REVENUECAT_PROJECT_ID: "proj_123",
            REVENUECAT_POLYGLOT_ENTITLEMENT_ID: "entl_polyglot",
            REVENUECAT_CI_SUBSCRIPTIONS_R_API_KEY: "sk_read",
            REVENUECAT_CI_CUSTOMERS_RW_API_KEY: "sk_write",
        };
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        globalThis.fetch = originalFetch;
    });

    it("prevents SSRF on RevenueCat v2 URLs", () => {
        expect(resolveRevenueCatV2Url("/v2/projects/p/customers/c/subscriptions")).toBe(
            "https://api.revenuecat.com/v2/projects/p/customers/c/subscriptions"
        );
        expect(() => resolveRevenueCatV2Url("https://evil.example/v2/test")).toThrow(
            RevenueCatApiError
        );
        expect(() => resolveRevenueCatV2Url("/v1/subscribers/test")).toThrow(RevenueCatApiError);
    });

    it("selects the active Polyglot subscription respecting gives_access and environment", async () => {
        const nowMs = 1_700_000_000_000;
        globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValue(
            new Response(
                JSON.stringify({
                    object: "list",
                    items: [
                        {
                            id: "sub_sandbox",
                            gives_access: true,
                            environment: "SANDBOX",
                            store: "app_store",
                            store_subscription_identifier: "orig_sandbox",
                            current_period_starts_at: nowMs - 10_000,
                            current_period_ends_at: nowMs + 86_400_000,
                            entitlements: { items: [{ id: "entl_polyglot" }] },
                        },
                        {
                            id: "sub_revoked",
                            gives_access: false,
                            environment: "PRODUCTION",
                            store: "app_store",
                            store_subscription_identifier: "orig_revoked",
                            current_period_starts_at: nowMs - 10_000,
                            current_period_ends_at: nowMs + 86_400_000,
                            entitlements: { items: [{ id: "entl_polyglot" }] },
                        },
                        {
                            id: "sub_active",
                            gives_access: true,
                            environment: "PRODUCTION",
                            store: "app_store",
                            store_subscription_identifier: "orig_active",
                            current_period_starts_at: nowMs - 10_000,
                            current_period_ends_at: nowMs + 86_400_000,
                            grace_period_expires_at: nowMs + 172_800_000,
                            entitlements: { items: [{ id: "entl_polyglot" }] },
                        },
                    ],
                    next_page: null,
                }),
                { status: 200 }
            )
        );

        const snapshot = await fetchCustomerSubscriptionSnapshot("user_1", nowMs);
        expect(snapshot).toEqual({
            has_active_subscription: true,
            plan_key: "polyglot",
            store: "app_store",
            store_subscription_id: "orig_active",
            environment: "PRODUCTION",
            period_start_at_ms: nowMs - 10_000,
            period_end_at_ms: nowMs + 86_400_000,
            access_expires_at_ms: nowMs + 172_800_000,
        });
    });

    it("treats page-1 resource_missing 404 as inactive, but throws on page-2 404", async () => {
        const nowMs = 1_700_000_000_000;
        globalThis.fetch = jest
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ type: "resource_missing" }), { status: 404 })
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        object: "list",
                        items: [
                            {
                                id: "sub_1",
                                gives_access: true,
                                environment: "PRODUCTION",
                                store: "app_store",
                                store_subscription_identifier: "orig_1",
                                current_period_starts_at: nowMs - 10_000,
                                current_period_ends_at: nowMs + 86_400_000,
                                entitlements: { items: [{ id: "entl_polyglot" }] },
                            },
                        ],
                        next_page: "/v2/projects/proj_123/customers/user_1/subscriptions?starting_after=sub_1",
                    }),
                    { status: 200 }
                )
            )
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ type: "resource_missing" }), { status: 404 })
            );

        expect(await fetchCustomerSubscriptionSnapshot("missing_user", nowMs)).toEqual({
            has_active_subscription: false,
            plan_key: null,
        });

        await expect(fetchCustomerSubscriptionSnapshot("user_1", nowMs)).rejects.toMatchObject({
            status: 404,
            retryable: true,
        });
    });

    it("handles customer deletion 404 idempotency and error classification", async () => {
        globalThis.fetch = jest
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ type: "resource_missing" }), { status: 404 })
            )
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ type: "not_found" }), { status: 404 })
            )
            .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
            .mockResolvedValueOnce(new Response("rate limited", { status: 429 }));

        await expect(deleteRevenueCatCustomer("missing_user")).resolves.toBeUndefined();
        await expect(deleteRevenueCatCustomer("wrong_project")).rejects.toMatchObject({
            status: 404,
            retryable: false,
        });
        await expect(deleteRevenueCatCustomer("u1")).rejects.toMatchObject({
            status: 401,
            retryable: false,
        });
        await expect(deleteRevenueCatCustomer("u1")).rejects.toMatchObject({
            status: 429,
            retryable: true,
        });
    });

    it("computes stable period keys and includes renewal propagation grace in effective access", () => {
        expect(
            buildQuotaPeriodKey({
                environment: "PRODUCTION",
                store: "app_store",
                store_subscription_id: "tx_1",
                period_start_at_ms: 1000,
            })
        ).toBe("store:PRODUCTION:app_store:tx_1:1000");

        const state = {
            has_active_subscription: true,
            plan_key: "polyglot" as const,
            access_expires_at_ms: 10_000,
        };
        expect(getEffectiveAccessExpiresAtMs(state)).toBe(
            10_000 + SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS
        );
        expect(hasActivePolyglotAccess(state, 10_000 + 15 * 60 * 1000)).toBe(true);
        expect(hasActivePolyglotAccess(state, 10_000 + 17 * 60 * 1000)).toBe(false);
    });
});
