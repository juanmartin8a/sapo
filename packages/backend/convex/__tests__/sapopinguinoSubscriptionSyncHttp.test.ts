import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { getFunctionAddress } from "convex/server";

import { components } from "../_generated/api";
import { handleSapopinguinoRequest } from "../model/sapopinguino/respellHttp";
import { handleSapopinguinoTranslateRequest } from "../model/sapopinguino/translateHttp";
import type { CurrentSubscriptionState } from "../model/subscriptions/revenueCatApi";
import { reserveSubscriptionQuotaUsage } from "../subscriptions/model/webhook";
import { sapopinguino } from "../sapopinguinoHttp";
import { sapopinguinoTranslate } from "../sapopinguinoTranslate";

jest.mock("../betterAuth/auth", () => ({
    authComponent: { safeGetAuthUser: async () => null },
}));

const originalEnv = process.env;

function createSubscriptionState(): CurrentSubscriptionState {
    return {
        user_id: "user_1",
        revenuecat_app_user_id: "rc_user_1",
        plan_key: null,
        has_active_subscription: false,
        last_synced_at_ms: 1_000,
    };
}

function createContendedContext() {
    let stateQueryCount = 0;

    return {
        runQuery: jest.fn(async (_functionRef: unknown, args: Record<string, unknown>) => {
            if (args.model === "user") {
                return { createdAt: 900 };
            }

            if (args.user_id === "user_1") {
                stateQueryCount += 1;
                return stateQueryCount % 2 === 1
                    ? createSubscriptionState()
                    : { blocks_revenuecat_reconciliation: false };
            }

            throw new Error("Unexpected subscription sync query");
        }),
        runMutation: jest.fn(async () => ({
            status: "in_progress",
            revenuecat_app_user_id: "rc_user_1",
            plan_key: null,
            has_active_subscription: false,
            last_synced_at_ms: 1_000,
            retry_at_ms: 93_000,
        })),
    };
}

function createRequest(translateThenRespell = false) {
    return new Request("https://example.com/sapopinguino", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            input: JSON.stringify({ input: "hello", input_language: "English", target_language: "Spanish" }),
            streamId: "stream_1",
            translateThenRespell,
        }),
    });
}

describe("Sapopinguino subscription enforcement", () => {
    afterEach(() => {
        process.env = originalEnv;
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it.each([sapopinguinoTranslate, sapopinguino])("requires a session on the online HTTP action", async (action) => {
        const fetchMock = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"));
        const handler = (action as unknown as { _handler: (ctx: object, request: Request) => Promise<Response> })._handler;
        const response = await handler({}, createRequest());
        expect(response.status).toBe(401);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ["translation", handleSapopinguinoTranslateRequest, false],
        ["respelling", handleSapopinguinoRequest, false],
        ["translate & respell", handleSapopinguinoRequest, true],
    ] as const)("rejects a free account before starting %s", async (_label, handler, combined) => {
        const state = { ...createSubscriptionState(), last_synced_at_ms: Date.now() };
        const fetchMock = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"));
        const refs = components.subscriptions.webhook;
        const ctx = {
            runQuery: async (ref: unknown, args: { user_id: string }) => {
                expect(args.user_id).toBe(state.user_id);
                const fn = getFunctionAddress(ref);
                if (fn.reference === getFunctionAddress(refs.getSubscriptionStateByUserId).reference) {
                    return state;
                }
                expect(fn).toEqual(getFunctionAddress(refs.getUserDeletionOperationState));
                return { blocks_revenuecat_reconciliation: false };
            },
            runMutation: async (ref: unknown, args: Parameters<typeof reserveSubscriptionQuotaUsage>[1]) => {
                expect(getFunctionAddress(ref)).toEqual(getFunctionAddress(refs.reserveSubscriptionQuotaUsage));
                expect(args.user_id).toBe(state.user_id);
                const db = {
                    query(table: string) {
                        if (table === "user_deletion_queue") return { withIndex: () => ({ collect: async () => [] }) };
                        expect(table).toBe("subscription_states");
                        return { withIndex: () => ({ unique: async () => ({ ...state, plan_key: "free" }) }) };
                    },
                };
                return reserveSubscriptionQuotaUsage({ db } as never, args);
            },
        };
        const response = await handler(ctx as never, createRequest(combined), { userId: state.user_id } as never);
        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toMatchObject({ error: "subscription_required" });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ["translate", handleSapopinguinoTranslateRequest],
        ["respell", handleSapopinguinoRequest],
    ])("returns retryable 503 for %s after bounded polling", async (_operation, handler) => {
        process.env = {
            ...originalEnv,
            REVENUECAT_ON_DEMAND_SYNC_AFTER_MS: "1000",
        };
        jest.useFakeTimers();
        jest.spyOn(Date, "now").mockReturnValue(3_000);
        const responsePromise = handler(
            createContendedContext() as any,
            createRequest(),
            { userId: "user_1" } as any
        );

        await jest.advanceTimersByTimeAsync(1_750);
        const response = await responsePromise;

        expect(response.status).toBe(503);
        expect(response.headers.get("Retry-After")).toBe("1");
    });
});
