import { afterEach, describe, expect, it, jest } from "@jest/globals";

import {
    authClient,
    getConvexAccessTokenWithUserId,
    signOutCurrentSession,
} from "@/lib/auth-client";

const mockSignOut = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockGetSession = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConvexToken = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.mock("better-auth/react", () => ({
    createAuthClient: () => ({
        signOut: (...args: unknown[]) => mockSignOut(...args),
        getSession: (...args: unknown[]) => mockGetSession(...args),
        convex: {
            token: (...args: unknown[]) => mockConvexToken(...args),
        },
    }),
}));

jest.mock("@convex-dev/better-auth/client/plugins", () => ({
    convexClient: () => ({}),
    crossDomainClient: () => ({}),
}));

jest.mock("@better-auth/expo/client", () => ({
    expoClient: () => ({}),
}));

jest.mock("expo-constants", () => ({
    __esModule: true,
    default: { expoConfig: { scheme: "sapo" } },
}));

describe("signOutCurrentSession", () => {
    afterEach(() => {
        jest.clearAllMocks();
        jest.restoreAllMocks();
    });

    it("rejects an HTTP error returned without throwing", async () => {
        jest.spyOn(console, "warn").mockImplementation(() => {});
        mockSignOut.mockResolvedValue({
            data: null,
            error: { message: "Unavailable", status: 503, statusText: "Service Unavailable" },
        });

        await expect(signOutCurrentSession()).rejects.toThrow("Unable to sign out");
        expect(authClient.signOut).toBeDefined();
    });

    it("accepts a confirmed sign-out", async () => {
        mockSignOut.mockResolvedValue({
            data: { success: true, url: undefined, redirect: undefined },
            error: null,
        });

        await expect(signOutCurrentSession()).resolves.toBeUndefined();
    });

    it("propagates transport failures", async () => {
        mockSignOut.mockRejectedValue(new Error("Offline"));

        await expect(signOutCurrentSession()).rejects.toThrow("Offline");
    });
});

describe("getConvexAccessTokenWithUserId", () => {
    afterEach(() => {
        jest.clearAllMocks();
        jest.restoreAllMocks();
    });

    it("retries getSession when post-token confirmation returns null", async () => {
        mockGetSession
            .mockResolvedValueOnce({ data: { user: { id: "user_1" } } })
            .mockResolvedValueOnce({ data: null })
            .mockResolvedValueOnce({ data: { user: { id: "user_1" } } })
            .mockResolvedValueOnce({ data: { user: { id: "user_1" } } });
        mockConvexToken
            .mockResolvedValueOnce({ data: { token: "token_stale" } })
            .mockResolvedValueOnce({ data: { token: "token_fresh" } });

        await expect(getConvexAccessTokenWithUserId()).resolves.toEqual({
            token: "token_fresh",
            userId: "user_1",
        });
        expect(mockGetSession).toHaveBeenCalledTimes(4);
    });

    it("reuses a switched user id on retry without an extra getSession call", async () => {
        mockGetSession
            .mockResolvedValueOnce({ data: { user: { id: "user_1" } } })
            .mockResolvedValueOnce({ data: { user: { id: "user_2" } } })
            .mockResolvedValueOnce({ data: { user: { id: "user_2" } } });
        mockConvexToken
            .mockResolvedValueOnce({ data: { token: "token_1" } })
            .mockResolvedValueOnce({ data: { token: "token_2" } });

        await expect(getConvexAccessTokenWithUserId()).resolves.toEqual({
            token: "token_2",
            userId: "user_2",
        });
        expect(mockGetSession).toHaveBeenCalledTimes(3);
    });
});
