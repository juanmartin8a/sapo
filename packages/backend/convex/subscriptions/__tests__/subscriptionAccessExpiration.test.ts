import { describe, expect, it, jest } from "@jest/globals";

import { applyReconciledSubscriptionState, resolveSubscriptionAccessExpirationAtMs } from "../model/webhook";

describe("subscription access expiration", () => {
    it("uses RevenueCat active-entitlement expiration during grace", () => {
        expect(
            resolveSubscriptionAccessExpirationAtMs({
                has_active_subscription: true,
                snapshot: {
                    period_start_at_ms: 1_000,
                    period_end_at_ms: 2_000,
                    access_expires_at_ms: 5_000,
                },
            })
        ).toBe(5_000);
    });

    it("preserves known access expiration for the same billing period", () => {
        expect(
            resolveSubscriptionAccessExpirationAtMs({
                has_active_subscription: true,
                snapshot: {
                    period_start_at_ms: 1_000,
                    period_end_at_ms: 2_000,
                },
                existing_state: {
                    has_active_subscription: true,
                    billing_cycle_start_at_ms: 1_000,
                    billing_cycle_end_at_ms: 2_000,
                    access_expires_at_ms: 5_000,
                },
            })
        ).toBe(5_000);
    });

    it("does not carry an old grace deadline into a changed billing period", () => {
        expect(
            resolveSubscriptionAccessExpirationAtMs({
                has_active_subscription: true,
                snapshot: {
                    period_start_at_ms: 2_000,
                    period_end_at_ms: 6_000,
                },
                existing_state: {
                    has_active_subscription: true,
                    billing_cycle_start_at_ms: 1_000,
                    billing_cycle_end_at_ms: 2_000,
                    access_expires_at_ms: 5_000,
                },
            })
        ).toBe(6_000);
    });

    it("clears access expiration when RevenueCat revokes access", () => {
        expect(
            resolveSubscriptionAccessExpirationAtMs({
                has_active_subscription: false,
                snapshot: {},
                existing_state: {
                    has_active_subscription: true,
                    access_expires_at_ms: 5_000,
                },
            })
        ).toBeUndefined();
    });
});

describe("subscription billing window reconciliation", () => {
    function setup() {
        const nowMs = Date.now();
        const state = {
            _id: "state_1",
            user_id: "user_1",
            revenuecat_app_user_id: "user_1",
            plan_key: "polyglot",
            has_active_subscription: true,
            window_type: "billing_cycle",
            window_start_at_ms: 1,
            window_end_at_ms: nowMs,
            last_synced_at_ms: 1,
            sync_attempt_id: "sync_1",
            sync_expires_at_ms: nowMs + 60_000,
            created_at_ms: 1,
        };
        const patch = jest.fn();
        const replace = jest.fn();
        const insert = jest.fn();
        const ctx = {
            db: {
                query: (table: string) => {
                    switch (table) {
                        case "user_deletion_queue":
                            return { withIndex: () => ({ collect: async () => [] }) };
                        case "subscription_states":
                            return { withIndex: () => ({ unique: async () => state }) };
                        case "quota_periods":
                            return { withIndex: () => ({ collect: async () => [
                                { _id: "period_1", status: "open" },
                            ] }) };
                        default:
                            throw new Error(`Unexpected table: ${table}`);
                    }
                },
                patch,
                replace,
                insert,
            },
        };

        return { ctx, patch, replace, insert, nowMs };
    }

    it("preserves the last confirmed state when an active snapshot has no billing start", async () => {
        const { ctx, patch, replace, insert, nowMs } = setup();
        await expect(applyReconciledSubscriptionState(ctx as never, {
            user_id: "user_1",
            revenuecat_app_user_id: "user_1",
            sync_attempt_id: "sync_1",
            synced_at_ms: nowMs,
            snapshot: { has_active_subscription: true, period_end_at_ms: nowMs + 60_000 },
        })).rejects.toThrow("missing valid billing cycle bounds");
        expect(patch).not.toHaveBeenCalled();
        expect(replace).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
    });

    it("closes the old billing period without opening a replacement quota period", async () => {
        const { ctx, patch, replace, insert, nowMs } = setup();
        await expect(applyReconciledSubscriptionState(ctx as never, {
            user_id: "user_1",
            revenuecat_app_user_id: "user_1",
            sync_attempt_id: "sync_1",
            synced_at_ms: nowMs,
            snapshot: { has_active_subscription: false },
        })).resolves.toMatchObject({ status: "updated", plan_key: null, has_active_subscription: false });

        expect(replace).toHaveBeenCalledWith("subscription_states", "state_1", expect.objectContaining({
            plan_key: null,
            has_active_subscription: false,
        }));
        expect(replace.mock.calls[0][2]).not.toHaveProperty("window_key");
        expect(patch).toHaveBeenCalledWith("quota_periods", "period_1", expect.objectContaining({
            status: "closed",
            closed_at_ms: nowMs,
        }));
        expect(insert).not.toHaveBeenCalled();
    });
});
