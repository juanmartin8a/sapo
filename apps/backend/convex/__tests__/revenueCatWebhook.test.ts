import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ActionCtx } from "../_generated/server";
import {
    handleRevenueCatWebhook,
    isAuthorizedRevenueCatWebhook,
    parseRevenueCatWebhookPayload,
    verifyRevenueCatHmacSignature,
} from "../model/subscriptions/revenueCatWebhook";

async function signHmac(secret: string, timestamp: number, body: string): Promise<string> {
    const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const mac = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${timestamp}.${body}`)
    );
    const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
    return `t=${timestamp},v1=${hex}`;
}

describe("subscriptions/revenueCatWebhook", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            REVENUECAT_WEBHOOK_ENVIRONMENT: "PRODUCTION",
            REVENUECAT_WEBHOOK_AUTH_SECRET: "wh_secret_123",
        };
        delete process.env.REVENUECAT_WEBHOOK_SIGNING_SECRET;
    });

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it("verifies HMAC-SHA256 webhook signatures and rejects replay/tampering", async () => {
        const body = JSON.stringify({ event: { id: "evt_1" } });
        const nowSec = 1_700_000_000;
        const validSig = await signHmac("hmac_secret", nowSec, body);

        expect(await verifyRevenueCatHmacSignature(validSig, body, "hmac_secret", nowSec)).toBe(
            true
        );
        const rotatedSig = `${validSig},v1=${"0".repeat(64)}`;
        expect(await verifyRevenueCatHmacSignature(rotatedSig, body, "hmac_secret", nowSec)).toBe(
            true
        );
        expect(
            await verifyRevenueCatHmacSignature(validSig, `${body} `, "hmac_secret", nowSec)
        ).toBe(false);
        expect(
            await verifyRevenueCatHmacSignature(validSig, body, "hmac_secret", nowSec + 600)
        ).toBe(false);
    });

    it("fails closed when secrets are missing and enforces both Bearer and HMAC when configured", async () => {
        delete process.env.REVENUECAT_WEBHOOK_AUTH_SECRET;
        const emptyReq = new Request("https://example.com/webhooks/revenuecat", { method: "POST" });
        expect(await isAuthorizedRevenueCatWebhook(emptyReq, "{}")).toBe(false);

        const body = '{"event":{"id":"evt_1"}}';
        const nowSec = Math.floor(Date.now() / 1000);
        const validSig = await signHmac("hmac_key", nowSec, body);

        process.env.REVENUECAT_WEBHOOK_AUTH_SECRET = "Bearer topsecret";
        process.env.REVENUECAT_WEBHOOK_SIGNING_SECRET = "hmac_key";

        const missingHmacReq = new Request("https://example.com/webhooks/revenuecat", {
            method: "POST",
            headers: { Authorization: "Bearer topsecret" },
        });
        expect(await isAuthorizedRevenueCatWebhook(missingHmacReq, body)).toBe(false);

        const bothValidReq = new Request("https://example.com/webhooks/revenuecat", {
            method: "POST",
            headers: {
                Authorization: "Bearer topsecret",
                "X-RevenueCat-Webhook-Signature": validSig,
            },
        });
        expect(await isAuthorizedRevenueCatWebhook(bothValidReq, body)).toBe(true);
    });

    it("strips anonymous IDs and extracts TRANSFER targets without keeping raw payloads", () => {
        const parsed = parseRevenueCatWebhookPayload({
            event: {
                id: "evt_transfer",
                type: "transfer",
                environment: "PRODUCTION",
                app_user_id: "$RCAnonymousID:abc",
                transferred_from: ["$RCAnonymousID:abc", "user_old"],
                transferred_to: ["user_new"],
            },
        });

        expect(parsed).toEqual({
            event_id: "evt_transfer",
            event_type: "TRANSFER",
            environment: "PRODUCTION",
            target_user_ids: ["user_old", "user_new"],
        });
    });

    it("atomically ingests valid webhooks and skips anonymous-only webhooks", async () => {
        const runMutation = jest.fn(async () => ({ status: "inserted" }));
        const ctx = { runMutation } as unknown as ActionCtx;

        const anonRes = await handleRevenueCatWebhook(
            ctx,
            new Request("https://example.com/webhooks/revenuecat", {
                method: "POST",
                headers: { Authorization: "Bearer wh_secret_123" },
                body: JSON.stringify({
                    event: {
                        id: "evt_anon",
                        type: "INITIAL_PURCHASE",
                        environment: "PRODUCTION",
                        app_user_id: "$RCAnonymousID:xyz",
                    },
                }),
            })
        );
        expect(anonRes.status).toBe(200);
        expect(await anonRes.json()).toEqual({ ok: true, status: "ignored" });
        expect(runMutation).not.toHaveBeenCalled();

        const validRes = await handleRevenueCatWebhook(
            ctx,
            new Request("https://example.com/webhooks/revenuecat", {
                method: "POST",
                headers: { Authorization: "Bearer wh_secret_123" },
                body: JSON.stringify({
                    event: {
                        id: "evt_valid",
                        type: "INITIAL_PURCHASE",
                        environment: "PRODUCTION",
                        app_user_id: "user_1",
                    },
                }),
            })
        );
        expect(validRes.status).toBe(200);
        expect(await validRes.json()).toEqual({ ok: true, status: "inserted" });
        expect(runMutation).toHaveBeenCalledTimes(1);

        const unauthorizedRes = await handleRevenueCatWebhook(
            ctx,
            new Request("https://example.com/webhooks/revenuecat", {
                method: "POST",
                body: "{}",
            })
        );
        expect(unauthorizedRes.status).toBe(401);
    });
});
