import { describe, expect, it, jest } from "@jest/globals";

import {
    DEFAULT_SUBSCRIPTION_PLAN_LIMITS,
    INPUT_CHARACTERS_QUOTA_UNIT,
    SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS,
} from "../../constants/subscriptions";
import { reserveSubscriptionQuotaUsage } from "../model/webhook";
import { isUsageRequestRateLimited } from "../model/usageRateLimit";

type UsageRow = { user_id: string; state: string; created_at_ms: number };

type SubscriptionState = {
    plan_key: "free" | "polyglot" | null;
    has_active_subscription: boolean;
    billing_cycle_start_at_ms?: number;
    billing_cycle_end_at_ms?: number;
    access_expires_at_ms?: number;
};

const activeSubscription: SubscriptionState = {
    plan_key: "polyglot",
    has_active_subscription: true,
    billing_cycle_start_at_ms: 1,
    billing_cycle_end_at_ms: 100_000,
    access_expires_at_ms: 100_000,
};

function createContext(rows: UsageRow[], subscription: SubscriptionState | null = null) {
    const reads: number[] = [];
    return {
        reads,
        ctx: {
            db: {
                query: (table: string) => {
                    expect(["usage_events", "user_deletion_queue", "subscription_states"]).toContain(table);
                    return {
                        withIndex: (_index: string, buildRange: (range: { eq: (field: keyof UsageRow, value: unknown) => unknown; gt: (field: "created_at_ms", value: number) => unknown }) => unknown) => {
                            const filters: ((row: UsageRow) => boolean)[] = [];
                            const range = {
                                eq: (field: keyof UsageRow, value: unknown) => {
                                    filters.push((row) => row[field] === value);
                                    return range;
                                },
                                gt: (field: "created_at_ms", value: number) => {
                                    filters.push((row) => row[field] > value);
                                    return range;
                                },
                            };
                            buildRange(range);
                            return {
                                collect: async () => [],
                                first: async () => null,
                                unique: async () => subscription,
                                take: jest.fn(async (limit: number) => {
                                    const result = rows.filter((row) => filters.every((filter) => filter(row))).slice(0, limit);
                                    reads.push(result.length);
                                    return result;
                                }),
                            };
                        },
                    };
                },
            },
        },
    };
}

describe("paid access to quota reservations", () => {
    const nowMs = SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS + 60_000;

    it.each([
        ["missing state", null],
        ["inactive account", { plan_key: null, has_active_subscription: false }],
        ["legacy free account", { plan_key: "free", has_active_subscription: false }],
        ["legacy free plan with a stale active flag", { ...activeSubscription, plan_key: "free", access_expires_at_ms: nowMs + 1 }],
        ["revoked subscription inside the renewal window", { ...activeSubscription, has_active_subscription: false, access_expires_at_ms: nowMs - 1 }],
        ["expired subscription", { ...activeSubscription, access_expires_at_ms: 60_000 }],
        ["missing billing window", { ...activeSubscription, access_expires_at_ms: nowMs + 1, billing_cycle_start_at_ms: undefined }],
    ] as [string, SubscriptionState | null][])("rejects both operations for %s", async (_label, subscription) => {
        const { ctx, reads } = createContext([], subscription);

        for (const operation of ["translate", "respell"] as const) {
            await expect(reserveSubscriptionQuotaUsage(ctx as never, {
                user_id: "user_1",
                req_id: `${operation}:new`,
                operation,
                input_char_count: 1,
                now_ms: nowMs,
            })).resolves.toEqual({ allowed: false, reason: "subscription_required" });
        }
        expect(reads).toEqual([]);
    });

    it.each([
        ["translate", 10_000, 500_000, 60_000],
        ["respell", 2_000, 100_000, 60_000],
        ["translate", 10_000, 500_000, 100_000 + SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS - 1],
        ["respell", 2_000, 100_000, 100_000 + SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS - 1],
    ] as const)("preserves the paid %s quota (%i/%i) at %i when a legacy period shares its store identity", async (operation, inputLimit, monthlyLimit, requestAtMs) => {
        const storePeriodId = "store:subscription:1";
        const state = { ...activeSubscription, store_subscription_period_id: storePeriodId };
        const paidPeriod = {
            _id: "paid_period",
            user_id: "user_1",
            window_type: "billing_cycle",
            window_key: "billing_cycle:1:100000",
            period_start_at_ms: 1,
            period_end_at_ms: 100_000,
            plan_key: "polyglot",
            active_subscription: true,
            store_subscription_period_id: storePeriodId,
            status: "closed",
            closed_at_ms: 10_000,
        };
        const counter = {
            _id: "paid_counter",
            quota_period_id: paidPeriod._id,
            quota_unit: INPUT_CHARACTERS_QUOTA_UNIT,
            operation,
            charged_units: 150,
            input_limit: inputLimit,
            period_limit: monthlyLimit,
        };
        const patch = jest.fn();
        const insert = jest.fn<(table: string, document: Record<string, unknown>) => Promise<string>>()
            .mockResolvedValue("new_usage_event");
        const ctx = {
            db: {
                query: (table: string) => ({
                    withIndex: () => ({
                        unique: async () => state,
                        first: async () => null,
                        take: async () => [],
                        collect: async () => {
                            if (table === "quota_periods") {
                                return [
                                    {
                                        ...paidPeriod,
                                        _id: "legacy_period",
                                        window_type: "anchored_monthly",
                                        plan_key: "free",
                                        active_subscription: false,
                                        status: "open",
                                    },
                                    paidPeriod,
                                ];
                            }
                            if (table === "quota_period_counters") return [counter];
                            if (table === "subscription_plan_limits") {
                                return [{ ...DEFAULT_SUBSCRIPTION_PLAN_LIMITS.polyglot, is_active: true }];
                            }
                            return [];
                        },
                    }),
                }),
                patch,
                insert,
            },
            scheduler: { runAfter: jest.fn() },
        };

        await expect(reserveSubscriptionQuotaUsage(ctx as never, {
            user_id: "user_1",
            req_id: `${operation}:paid`,
            operation,
            input_char_count: 100,
            now_ms: requestAtMs,
        })).resolves.toMatchObject({
            allowed: true,
            quota_period_id: paidPeriod._id,
            plan_key: "polyglot",
            input_limit: inputLimit,
            monthly_limit: monthlyLimit,
            used_chars: counter.charged_units,
        });

        expect(patch).toHaveBeenCalledWith("quota_periods", paidPeriod._id, expect.objectContaining({ status: "open" }));
        expect(patch).toHaveBeenCalledWith("quota_periods", "legacy_period", expect.objectContaining({ status: "closed" }));
        expect(insert).toHaveBeenCalledTimes(1);
        expect(insert).toHaveBeenCalledWith("usage_events", expect.objectContaining({ quota_period_id: paidPeriod._id }));
    });
});

describe("usage rate limits", () => {
    it("blocks three concurrent requests regardless of operation or age", async () => {
        const { ctx, reads } = createContext(Array.from({ length: 1_000 }, () => ({
            user_id: "user_1", state: "processing", created_at_ms: 0,
        })));
        await expect(isUsageRequestRateLimited(ctx as never, "user_1", 60_000)).resolves.toBe(true);
        expect(reads).toEqual([3]);
    });

    it("rejects a burst before creating quota counters or scheduling upstream work", async () => {
        const { ctx } = createContext(Array.from({ length: 3 }, () => ({
            user_id: "user_1", state: "processing", created_at_ms: 1,
        })), activeSubscription);
        await expect(reserveSubscriptionQuotaUsage(ctx as never, {
            user_id: "user_1",
            req_id: "translate:new",
            operation: "translate",
            input_char_count: 1,
            now_ms: 60_000,
        })).resolves.toEqual({ allowed: false, reason: "request_rate_limited" });
    });

    it("counts failed and completed attempts in the rolling minute", async () => {
        const { ctx, reads } = createContext(Array.from({ length: 1_000 }, (_, index) => ({
            user_id: "user_1", state: index % 2 ? "failed" : "completed", created_at_ms: 1,
        })));
        await expect(isUsageRequestRateLimited(ctx as never, "user_1", 60_000)).resolves.toBe(true);
        expect(reads).toEqual([0, 30]);
    });

    it("allows requests below the limit and excludes other users and expired attempts", async () => {
        const { ctx } = createContext([
            ...Array.from({ length: 29 }, () => ({ user_id: "user_1", state: "completed", created_at_ms: 1 })),
            { user_id: "user_1", state: "failed", created_at_ms: 0 },
            ...Array.from({ length: 100 }, () => ({ user_id: "user_2", state: "processing", created_at_ms: 1 })),
        ]);
        await expect(isUsageRequestRateLimited(ctx as never, "user_1", 60_000)).resolves.toBe(false);
    });
});
