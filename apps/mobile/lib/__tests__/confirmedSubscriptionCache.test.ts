import { describe, expect, it } from "@jest/globals";

import { parseConfirmedSubscriptionSnapshot } from "@/lib/confirmed-subscription-cache";

describe("confirmed subscription cache", () => {
    it("accepts a valid active snapshot", () => {
        expect(
            parseConfirmedSubscriptionSnapshot({
                version: 1,
                userId: "user-a",
                status: "active",
                accessExpiresAtMs: 10_000,
                confirmedAtMs: 5_000,
            }),
        ).toEqual({
            version: 1,
            userId: "user-a",
            status: "active",
            accessExpiresAtMs: 10_000,
            confirmedAtMs: 5_000,
        });
    });

    it("accepts a valid inactive snapshot and strips unknown legacy fields", () => {
        expect(
            parseConfirmedSubscriptionSnapshot({
                version: 1,
                userId: "user-a",
                status: "inactive",
                planKey: "free",
                accessExpiresAtMs: null,
                confirmedAtMs: 5_000,
            }),
        ).toEqual({
            version: 1,
            userId: "user-a",
            status: "inactive",
            accessExpiresAtMs: null,
            confirmedAtMs: 5_000,
        });
    });

    it("rejects malformed and unbounded active snapshots", () => {
        expect(parseConfirmedSubscriptionSnapshot(null)).toBeNull();
        expect(
            parseConfirmedSubscriptionSnapshot({
                version: 1,
                userId: "user-a",
                status: "active",
                accessExpiresAtMs: null,
                confirmedAtMs: 5_000,
            }),
        ).toBeNull();
    });
});
