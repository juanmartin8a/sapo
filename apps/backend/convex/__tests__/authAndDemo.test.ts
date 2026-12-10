import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ActionCtx } from "../_generated/server";
import {
    decodeJwtClaims,
    generateAppleClientSecret,
    isAppleAuthConfigured,
} from "../model/auth/appleTokens";
import { cleanupExpiredAuthData, resolveBetterAuthUserId } from "../model/auth/auth";
import { getDemoAccessEmail, matchesDemoCode } from "../model/auth/demoAccess";
import { getEmailTestMode } from "../model/email";

function toPkcs8Pem(bytes: Uint8Array): string {
    const base64 = Buffer.from(bytes).toString("base64");
    return `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----`;
}

describe("auth helpers", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        process.env = { ...originalEnv };
    });

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it("resolves Better Auth user IDs preferring _id and id over optional userId", () => {
        expect(resolveBetterAuthUserId({ _id: "doc_1", id: "id_1", userId: "legacy_1" })).toBe(
            "doc_1"
        );
        expect(resolveBetterAuthUserId({ id: "id_1", userId: "legacy_1" })).toBe("id_1");
        expect(resolveBetterAuthUserId({ user: { id: "nested_1" } })).toBe("nested_1");
        expect(resolveBetterAuthUserId({ userId: "only_legacy" })).toBeNull();
    });

    it("validates demo access codes and reads DEMO_ACCESS_EMAIL from env", () => {
        expect(matchesDemoCode("012345", "012345")).toBe(true);
        expect(matchesDemoCode("012345", "012346")).toBe(false);
        expect(matchesDemoCode("12345", "12345")).toBe(false);
        expect(matchesDemoCode("abcdef", "abcdef")).toBe(false);
        expect(matchesDemoCode("012345", undefined)).toBe(false);

        delete process.env.DEMO_ACCESS_EMAIL;
        expect(getDemoAccessEmail()).toBeNull();
        process.env.DEMO_ACCESS_EMAIL = "  Reviewer@Example.COM ";
        expect(getDemoAccessEmail()).toBe("reviewer@example.com");
    });

    it("caches Apple ES256 client secret JWTs and validates claims", async () => {
        delete process.env.APPLE_CLIENT_ID;
        expect(isAppleAuthConfigured()).toBe(false);

        const keyPair = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"]
        );
        const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));

        process.env.APPLE_CLIENT_ID = "surf.sapo.web";
        process.env.APPLE_TEAM_ID = "TEAM123456";
        process.env.APPLE_KEY_ID = "KEY1234567";
        process.env.APPLE_PRIVATE_KEY = toPkcs8Pem(pkcs8);

        expect(isAppleAuthConfigured()).toBe(true);

        const first = await generateAppleClientSecret("surf.sapo.web");
        const second = await generateAppleClientSecret("surf.sapo.web");
        expect(first).toBe(second);

        const claims = decodeJwtClaims(first);
        expect(claims.sub).toBe("surf.sapo.web");
        expect(claims.aud).toBe("https://appleid.apple.com");
        expect(() => decodeJwtClaims("not-a-jwt")).toThrow();
    });

    it("parses EMAIL_TEST_MODE case-insensitively and rejects invalid values", () => {
        delete process.env.EMAIL_TEST_MODE;
        expect(getEmailTestMode()).toBe(false);

        process.env.EMAIL_TEST_MODE = " TRUE ";
        expect(getEmailTestMode()).toBe(true);

        process.env.EMAIL_TEST_MODE = "false";
        expect(getEmailTestMode()).toBe(false);

        process.env.EMAIL_TEST_MODE = "yes";
        expect(() => getEmailTestMode()).toThrow(/EMAIL_TEST_MODE/);
    });

    it("purges expired Better Auth session, verification, and rateLimit rows and schedules continuation when needed", async () => {
        const runMutation = jest.fn(async (_fn: unknown, args: { input: { model: string } }) => ({
            count: args.input.model === "session" ? 100 : 2,
            isDone: args.input.model !== "session",
        }));
        const runAfter = jest.fn(async () => "sched_1");
        const ctx = {
            runMutation,
            scheduler: { runAfter },
        } as unknown as ActionCtx;

        await expect(cleanupExpiredAuthData(ctx)).resolves.toBeNull();
        // 10 batches for session (not done) + 1 each for verification and rateLimit
        expect(runMutation).toHaveBeenCalledTimes(12);
        expect(runAfter).toHaveBeenCalledTimes(1);
    });
});
