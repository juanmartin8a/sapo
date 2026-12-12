import { createAuthClient } from "better-auth/react";
import type { BetterAuthClientPlugin } from "better-auth/client";
import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { expoClient } from "@better-auth/expo/client";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { CONVEX_SITE_URL } from "@/lib/client-config";

// Migrating to typescript 7 would remove the need for doing this but eslint does not support typescript 7 yet.
type AuthClient = ReturnType<
    typeof createAuthClient<{ plugins: [ReturnType<typeof convexClient>] }>
>;

function getExpoScheme(): string {
    const scheme = Constants.expoConfig?.scheme;
    if (Array.isArray(scheme)) {
        return scheme[0] ?? "";
    }
    return scheme ?? "";
}

function createNativeAuthClient(): AuthClient {
    const scheme = getExpoScheme();
    return createAuthClient({
        baseURL: CONVEX_SITE_URL ?? undefined,
        plugins: [
            convexClient(),
            expoClient({
                scheme,
                storagePrefix: scheme,
                storage: SecureStore,
            }),
        ],
    }) as unknown as AuthClient;
}

function createWebAuthClient(): AuthClient {
    // crossDomainClient touches localStorage, so only construct it on web.
    const webAuthClientPlugin = crossDomainClient() as unknown as BetterAuthClientPlugin;

    return createAuthClient({
        baseURL: CONVEX_SITE_URL ?? undefined,
        plugins: [convexClient(), webAuthClientPlugin],
    }) as unknown as AuthClient;
}

export const authClient = Platform.OS === "web" ? createWebAuthClient() : createNativeAuthClient();

export async function signOutCurrentSession() {
    const result = await authClient.signOut();

    if (result?.error) {
        if (__DEV__) {
            console.warn("Sign out failed", result.error);
        }
        throw new Error("Unable to sign out. Please try again.");
    }
}

export async function getConvexAccessToken() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const { data: convexTokenData } = await authClient.convex.token();
        const convexToken = convexTokenData?.token ?? null;

        if (convexToken) {
            return convexToken;
        }

        if (attempt === 0) {
            await authClient.getSession();
        }
    }

    return null;
}

export async function getConvexAccessTokenWithUserId() {
    let prefetchedUserId: string | null = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
        const userId: string | null =
            prefetchedUserId ?? (await authClient.getSession()).data?.user?.id ?? null;
        prefetchedUserId = null;

        if (!userId) {
            continue;
        }

        const { data: convexTokenData } = await authClient.convex.token();
        const convexToken = convexTokenData?.token ?? null;

        if (!convexToken) {
            continue;
        }

        const confirmedUserId = (await authClient.getSession()).data?.user?.id ?? null;

        if (userId === confirmedUserId) {
            return {
                token: convexToken,
                userId,
            };
        }

        prefetchedUserId = confirmedUserId;
    }

    return null;
}

export async function signInWithDemoCode(code: string) {
    const result = await authClient.$fetch("/sign-in/demo", {
        method: "POST",
        body: { code },
    });
    if (!result.error) {
        authClient.$store.notify("$sessionSignal");
    }

    return result;
}
