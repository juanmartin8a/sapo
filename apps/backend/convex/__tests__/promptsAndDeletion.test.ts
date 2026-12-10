import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { NonRetryableError } from "@convex-dev/workpool";
import type { ActionCtx } from "../_generated/server";
import { revenueCatPool } from "../lib/workpool";
import { respellPrompt, translatePrompt } from "../model/sapopinguino/prompts.generated";
import {
    cleanupDeletedUserHandler,
    prepareUserAccountDeletionHandler,
    processPendingUserDeletionsHandler,
} from "../model/subscriptions/deletion";
import { retryActivationHandler } from "../model/subscriptions/sync";

describe("generated prompts freshness", () => {
    it("matches convex/prompts Markdown sources", () => {
        const promptsDir = path.resolve(__dirname, "../prompts");
        const respellMd = fs.readFileSync(path.join(promptsDir, "respell.md"), "utf8").trim();
        const translateMd = fs.readFileSync(path.join(promptsDir, "translate.md"), "utf8").trim();

        expect(respellPrompt.trim()).toBe(respellMd);
        expect(translatePrompt.trim()).toBe(translateMd);
    });
});

describe("subscriptions/deletion & activation retries", () => {
    const originalEnv = { ...process.env };
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            REVENUECAT_WEBHOOK_ENVIRONMENT: "PRODUCTION",
            REVENUECAT_PROJECT_ID: "proj_1",
            REVENUECAT_POLYGLOT_ENTITLEMENT_ID: "entl_polyglot",
            REVENUECAT_CI_SUBSCRIPTIONS_R_API_KEY: "sk_read",
            REVENUECAT_CI_CUSTOMERS_RW_API_KEY: "sk_write",
        };
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        globalThis.fetch = originalFetch;
    });

    it("does not block account deletion if RevenueCat is transiently unreachable", async () => {
        globalThis.fetch = jest.fn<typeof fetch>().mockRejectedValue(new Error("RC down"));
        const runMutation = jest.fn(async () => null);
        const runQuery = jest.fn(async () => null);
        const ctx = { runMutation, runQuery } as unknown as ActionCtx;

        await expect(
            prepareUserAccountDeletionHandler(ctx, { user_id: "user_1", attempt_id: "att_1" })
        ).resolves.toBeNull();
        expect(runMutation).toHaveBeenCalledTimes(1);
    });

    it("refuses cleanup with NonRetryableError if Better Auth user still exists", async () => {
        let queryCall = 0;
        const ctx = {
            runQuery: jest.fn(async () => {
                queryCall += 1;
                if (queryCall === 1) {
                    return {
                        user_id: "user_1",
                        revenuecat_app_user_id: "user_1",
                        status: "pending_cleanup",
                    };
                }
                return { _id: "user_1" };
            }),
            runMutation: jest.fn(),
        } as unknown as ActionCtx;

        await expect(
            cleanupDeletedUserHandler(ctx, { user_id: "user_1" })
        ).rejects.toBeInstanceOf(NonRetryableError);
    });

    it("auto-aborts expired preparing rows for live users and skips already-running cleanup work", async () => {
        let queryCall = 0;
        const runMutation = jest.fn(async () => null);
        const ctx = {
            runQuery: jest.fn(async () => {
                queryCall += 1;
                if (queryCall === 1) {
                    return {
                        pending_cleanup: [{ user_id: "user_deleted", cleanup_work_id: "work_1" }],
                        expired_preparing: [{ user_id: "user_live", attempt_id: "att_stale" }],
                    };
                }
                if (queryCall === 2) {
                    // Better Auth user_live still exists
                    return { _id: "user_live" };
                }
                // revenueCatPool.status for work_1 -> still running!
                return { state: "running", previousAttempts: 1 };
            }),
            runMutation,
        } as unknown as ActionCtx;

        await processPendingUserDeletionsHandler(ctx);
        // Only abortPreparingUserDeletion called (NOT duplicate queueUserDeletionCleanup for work_1!)
        expect(runMutation).toHaveBeenCalledTimes(1);
    });

    it("continues activation retry schedule across transient RevenueCat 503 errors", async () => {
        globalThis.fetch = jest
            .fn<typeof fetch>()
            .mockResolvedValue(new Response("upstream unavailable", { status: 503 }));

        const enqueueActionSpy = jest
            .spyOn(revenueCatPool, "enqueueAction")
            .mockResolvedValue("work_next" as never);
        const now = Date.now();
        let queryCall = 0;
        const runMutation = jest.fn(async () => null);
        const ctx = {
            runQuery: jest.fn(async () => {
                queryCall += 1;
                if (queryCall === 1) {
                    return {
                        user_id: "user_1",
                        plan_key: null,
                        has_active_subscription: false,
                        revenuecat_app_user_id: "user_1",
                        activating_until_ms: now + 120_000,
                        last_synced_at_ms: now - 5_000,
                    };
                }
                if (queryCall === 2) {
                    // userExistsInBetterAuth
                    return { _id: "user_1" };
                }
                return null;
            }),
            runMutation,
        } as unknown as ActionCtx;

        try {
            await expect(
                retryActivationHandler(ctx, { user_id: "user_1", attempt: 0 })
            ).resolves.toBeNull();
            // Should have enqueued attempt 1 via Workpool instead of clearing activating state!
            expect(runMutation).not.toHaveBeenCalled();
            expect(enqueueActionSpy).toHaveBeenCalledTimes(1);
            expect(enqueueActionSpy.mock.calls[0]?.[2]).toEqual({
                user_id: "user_1",
                attempt: 1,
                expected_activating_until_ms: now + 120_000,
            });
            expect(enqueueActionSpy.mock.calls[0]?.[3]).toMatchObject({ retry: false });
        } finally {
            enqueueActionSpy.mockRestore();
        }
    });
});
