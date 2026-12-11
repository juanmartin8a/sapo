import { describe, expect, it, jest } from "@jest/globals";
import type {
    CustomerInfo,
    PurchasesEntitlementInfo,
    PurchasesSubscriptionInfo,
} from "react-native-purchases";

import {
    getRevenueCatSubscriptionState,
    hasCurrentRevenueCatEntitlementAccess,
    hasCurrentRevenueCatProductAccess,
} from "@/lib/revenuecat";

const mockSetLogLevel = jest.fn<() => Promise<void>>();
const mockIsConfigured = jest.fn<() => Promise<boolean>>();
const mockConfigure = jest.fn();
const mockGetAppUserID = jest.fn<() => Promise<string>>();
const mockIsAnonymous = jest.fn<() => Promise<boolean>>();
const mockLogOut = jest.fn<() => Promise<void>>();

jest.mock("react-native-purchases", () => ({
    __esModule: true,
    default: {
        LOG_LEVEL: { DEBUG: "DEBUG", WARN: "WARN" },
        setLogLevel: () => mockSetLogLevel(),
        isConfigured: () => mockIsConfigured(),
        configure: (...args: unknown[]) => mockConfigure(...args),
        getAppUserID: () => mockGetAppUserID(),
        isAnonymous: () => mockIsAnonymous(),
        logOut: () => mockLogOut(),
    },
}));

function entitlement(overrides: Partial<PurchasesEntitlementInfo> = {}): PurchasesEntitlementInfo {
    return {
        isActive: true,
        expirationDateMillis: 6_000,
        ...overrides,
    } as PurchasesEntitlementInfo;
}

function subscription(
    overrides: Partial<PurchasesSubscriptionInfo> = {},
): PurchasesSubscriptionInfo {
    return {
        isActive: true,
        expiresDate: new Date(6_000).toISOString(),
        gracePeriodExpiresDate: null,
        ...overrides,
    } as PurchasesSubscriptionInfo;
}

describe("RevenueCat entitlement access", () => {
    it("accepts active unexpired and lifetime entitlements", () => {
        expect(hasCurrentRevenueCatEntitlementAccess(entitlement(), 5_000)).toBe(true);
        expect(
            hasCurrentRevenueCatEntitlementAccess(
                entitlement({ expirationDateMillis: null }),
                5_000,
            ),
        ).toBe(true);
    });

    it("rejects inactive and expired entitlements", () => {
        expect(hasCurrentRevenueCatEntitlementAccess(entitlement({ isActive: false }), 5_000)).toBe(
            false,
        );
        expect(
            hasCurrentRevenueCatEntitlementAccess(
                entitlement({ expirationDateMillis: 5_000 }),
                5_000,
            ),
        ).toBe(false);
    });

    it("accepts product access through the end of a grace period", () => {
        expect(
            hasCurrentRevenueCatProductAccess(
                subscription({
                    expiresDate: new Date(4_000).toISOString(),
                    gracePeriodExpiresDate: new Date(6_000).toISOString(),
                }),
                5_000,
            ),
        ).toBe(true);
    });

    it("rejects inactive and expired product subscriptions", () => {
        expect(hasCurrentRevenueCatProductAccess(subscription({ isActive: false }), 5_000)).toBe(
            false,
        );
        expect(
            hasCurrentRevenueCatProductAccess(
                subscription({ expiresDate: new Date(5_000).toISOString() }),
                5_000,
            ),
        ).toBe(false);
        expect(
            hasCurrentRevenueCatProductAccess(
                subscription({ expiresDate: null, gracePeriodExpiresDate: null }),
                5_000,
            ),
        ).toBe(false);
    });

    it("uses a stable fingerprint for inactive customer info", () => {
        const customerInfo = {
            entitlements: { active: {} },
            subscriptionsByProductIdentifier: {},
        } as unknown as CustomerInfo;

        const state = getRevenueCatSubscriptionState(customerInfo);
        expect(state.isActive).toBe(false);
        expect(state.expirationAtMs).toBeNull();
        expect(state.fingerprint).toBe("inactive:none");
    });

    it("configures RevenueCat anonymously on cold signed-out logout so offerings can load", async () => {
        const previousKey = process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE_API_KEY;
        process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE_API_KEY = "appl_test_key";

        try {
            jest.clearAllMocks();
            let configured = false;
            mockSetLogLevel.mockResolvedValue(undefined);
            mockIsConfigured.mockImplementation(async () => configured);
            mockConfigure.mockImplementation(() => {
                configured = true;
            });
            mockGetAppUserID.mockResolvedValue("$RCAnonymousID:abc");
            mockIsAnonymous.mockResolvedValue(true);

            let isolatedLogOutRevenueCatIdentity!: typeof import("@/lib/revenuecat").logOutRevenueCatIdentity;
            jest.isolateModules(() => {
                isolatedLogOutRevenueCatIdentity =
                    jest.requireActual<typeof import("@/lib/revenuecat")>(
                        "@/lib/revenuecat",
                    ).logOutRevenueCatIdentity;
            });

            await expect(isolatedLogOutRevenueCatIdentity(null)).resolves.toBe(true);

            expect(mockConfigure).toHaveBeenCalledWith({ apiKey: "appl_test_key" });
            expect(mockLogOut).not.toHaveBeenCalled();
        } finally {
            if (previousKey === undefined) {
                delete process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE_API_KEY;
            } else {
                process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE_API_KEY = previousKey;
            }
        }
    });
});
