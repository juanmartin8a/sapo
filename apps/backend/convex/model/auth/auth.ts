import { expo } from "@better-auth/expo";
import { createClient } from "@convex-dev/better-auth";
import { convex, crossDomain } from "@convex-dev/better-auth/plugins";
import { requireActionCtx, type GenericCtx } from "@convex-dev/better-auth/utils";
import { APIError } from "better-auth/api";
import { betterAuth, type BetterAuthOptions } from "better-auth/minimal";
import { components, internal } from "../../_generated/api";
import type { DataModel } from "../../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../../_generated/server";
import authConfig from "../../auth.config";
import { rateLimiter } from "../../lib/rateLimiter";
import { sendAccountDeletionVerificationEmail } from "../email";
import { isRecord, parseString } from "../valueParsing";
import {
    decodeJwtClaims,
    exchangeNativeAppleAuthorizationCode,
    generateAppleClientSecret,
    getAppleNativeClientId,
    getAppleWebClientId,
    isAppleAuthConfigured,
    revokeAppleToken,
} from "./appleTokens";
import { demoAccess, getDemoAccessEmail } from "./demoAccess";

const APP_NAME = "SAPO";
const APP_SCHEME_ORIGIN = "sapo://";
const DEFAULT_CLIENT_ORIGIN = "https://sapo.surf";
const DEFAULT_DELETE_ACCOUNT_CALLBACK_URL = "https://sapo.surf/delete-account";
const SIGN_IN_PROVIDER_IDS = ["google", "apple"] as const;
const APPLE_EXCHANGE_CACHE_TTL_MS = 60_000;
const AUTH_CLEANUP_BATCH_SIZE = 100;
const AUTH_CLEANUP_MAX_BATCHES_PER_TABLE = 10;
const AUTH_RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000;

type NativeAppleAuthRequest = {
    authorizationCode: string;
    identityToken: string;
};

type PreparedNativeAppleAccountTokens = {
    authorizationCode: string;
    accountId: string;
    accessToken: string | null;
    accessTokenExpiresAt: Date | null;
    idToken: string;
    refreshToken: string;
};

const nativeAppleExchanges = new Map<
    string,
    { promise: Promise<PreparedNativeAppleAccountTokens>; expiresAtMs: number }
>();

export const authComponent = createClient<DataModel>(components.betterAuth, {
    verbose: false,
});

export type AuthenticatedUser = NonNullable<
    Awaited<ReturnType<typeof authComponent.safeGetAuthUser>>
>;

export function resolveBetterAuthUserId(user: unknown): string | null {
    if (!isRecord(user)) {
        return null;
    }

    const directId = parseString(user._id) ?? parseString(user.id);
    if (directId) {
        return directId;
    }

    if (isRecord(user.user)) {
        return parseString(user.user._id) ?? parseString(user.user.id);
    }

    return null;
}

async function hasSignInProviderAccount(
    ctx: QueryCtx | ActionCtx,
    userId: string
): Promise<boolean> {
    for (const providerId of SIGN_IN_PROVIDER_IDS) {
        const account = await ctx.runQuery(components.betterAuth.adapter.findOne, {
            model: "account",
            where: [
                { field: "providerId", value: providerId },
                { field: "userId", value: userId },
            ],
        });

        if (account) {
            return true;
        }
    }

    return false;
}

export async function resolveCurrentUser(ctx: QueryCtx | ActionCtx) {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user) {
        return null;
    }

    const userId = resolveBetterAuthUserId(user);
    if (!userId) {
        return null;
    }

    const demoUserId = parseString(process.env.DEMO_ACCESS_USER_ID);
    const isDemoUser = Boolean(demoUserId) && userId === demoUserId;
    if (!isDemoUser && !(await hasSignInProviderAccount(ctx, userId))) {
        return null;
    }

    return { user, userId };
}

export async function getCurrentUser(ctx: QueryCtx) {
    const auth = await resolveCurrentUser(ctx);
    if (!auth) {
        return null;
    }

    return {
        _id: auth.userId,
        email: auth.user.email,
    };
}

export async function provisionDemoUser(ctx: ActionCtx) {
    const email = getDemoAccessEmail();
    if (!email) {
        throw new Error("Missing DEMO_ACCESS_EMAIL environment variable.");
    }

    const context = await createAuth(ctx).$context;
    const existing = await context.internalAdapter.findUserByEmail(email);
    if (existing) {
        throw new Error(
            "This email already exists. Inspect that account before configuring DEMO_ACCESS_USER_ID; no account was changed."
        );
    }

    const user = await context.internalAdapter.createUser(
        {
            email,
            emailVerified: false,
            name: "Demo Reviewer",
        },
        { method: "admin" }
    );

    return { userId: user.id };
}

async function deleteExpiredAuthTableRows(
    ctx: ActionCtx,
    input:
        | {
              model: "session" | "verification";
              where: { field: "expiresAt"; operator: "lt"; value: number }[];
          }
        | {
              model: "rateLimit";
              where: { field: "lastRequest"; operator: "lt"; value: number }[];
          }
): Promise<boolean> {
    for (let batch = 0; batch < AUTH_CLEANUP_MAX_BATCHES_PER_TABLE; batch += 1) {
        const result = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
            input,
            paginationOpts: { cursor: null, numItems: AUTH_CLEANUP_BATCH_SIZE },
        });
        if (result.isDone || result.count === 0) {
            return false;
        }
    }

    return true;
}

export async function cleanupExpiredAuthData(ctx: ActionCtx): Promise<null> {
    const nowMs = Date.now();
    const hasMoreSessions = await deleteExpiredAuthTableRows(ctx, {
        model: "session",
        where: [{ field: "expiresAt", operator: "lt", value: nowMs }],
    });
    const hasMoreVerifications = await deleteExpiredAuthTableRows(ctx, {
        model: "verification",
        where: [{ field: "expiresAt", operator: "lt", value: nowMs }],
    });
    const hasMoreRateLimits = await deleteExpiredAuthTableRows(ctx, {
        model: "rateLimit",
        where: [
            { field: "lastRequest", operator: "lt", value: nowMs - AUTH_RATE_LIMIT_RETENTION_MS },
        ],
    });

    if (hasMoreSessions || hasMoreVerifications || hasMoreRateLimits) {
        await ctx.scheduler.runAfter(1_000, internal.auth.cleanupExpiredAuthData, {});
    }

    return null;
}

function getClientOrigins(): string[] {
    const raw = parseString(process.env.CLIENT_ORIGIN) ?? DEFAULT_CLIENT_ORIGIN;
    return raw
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter((origin) => origin.length > 0);
}

function pruneExpiredNativeAppleExchanges(nowMs: number) {
    for (const [key, entry] of nativeAppleExchanges) {
        if (entry.expiresAtMs <= nowMs) {
            nativeAppleExchanges.delete(key);
        }
    }
}

function getNativeAppleAuthRequest(hookContext: unknown): NativeAppleAuthRequest | null {
    const body = isRecord(hookContext) && isRecord(hookContext.body) ? hookContext.body : null;
    if (!body || body.provider !== "apple") {
        return null;
    }

    const idTokenObj = isRecord(body.idToken) ? body.idToken : null;
    if (!idTokenObj) {
        return null;
    }

    const authorizationCode = parseString(idTokenObj.refreshToken);
    const identityToken = parseString(idTokenObj.token);
    if (!authorizationCode) {
        throw new Error("Missing Sign in with Apple authorization code for native auth");
    }
    if (!identityToken) {
        throw new Error("Missing Sign in with Apple identity token for native auth");
    }

    return { authorizationCode, identityToken };
}

async function createNativeAppleTokenExchange(
    request: NativeAppleAuthRequest
): Promise<PreparedNativeAppleAccountTokens> {
    const tokens = await exchangeNativeAppleAuthorizationCode(request.authorizationCode);
    const nativeClientId = getAppleNativeClientId();
    const requestClaims = decodeJwtClaims(request.identityToken);
    const tokenClaims = decodeJwtClaims(tokens.idToken);

    const requestAudience = parseString(requestClaims.aud);
    const requestSubject = parseString(requestClaims.sub);
    const tokenAudience = parseString(tokenClaims.aud);
    const tokenSubject = parseString(tokenClaims.sub);

    if (requestAudience !== nativeClientId || tokenAudience !== nativeClientId) {
        throw new Error("Sign in with Apple token audience does not match native client id");
    }
    if (!requestSubject || requestSubject !== tokenSubject) {
        throw new Error("Sign in with Apple authorization code does not match identity token");
    }

    return {
        authorizationCode: request.authorizationCode,
        accountId: tokenSubject,
        accessToken: tokens.accessToken,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt
            ? new Date(tokens.accessTokenExpiresAt)
            : null,
        idToken: tokens.idToken,
        refreshToken: tokens.refreshToken,
    };
}

async function prepareNativeAppleAccountTokens(hookContext: unknown) {
    const request = getNativeAppleAuthRequest(hookContext);
    if (!request) {
        return null;
    }

    const nowMs = Date.now();
    pruneExpiredNativeAppleExchanges(nowMs);

    const existing = nativeAppleExchanges.get(request.authorizationCode);
    if (existing) {
        return existing.promise;
    }

    const promise = createNativeAppleTokenExchange(request);
    nativeAppleExchanges.set(request.authorizationCode, {
        promise,
        expiresAtMs: nowMs + APPLE_EXCHANGE_CACHE_TTL_MS,
    });
    promise.catch(() => {
        nativeAppleExchanges.delete(request.authorizationCode);
    });

    return promise;
}

async function applyNativeAppleAccountTokens<T extends Record<string, unknown>>(
    account: T,
    hookContext: unknown
) {
    const tokens = await prepareNativeAppleAccountTokens(hookContext);
    if (!tokens) {
        return;
    }

    try {
        if (account.providerId !== "apple") {
            throw new Error("Native Sign in with Apple token exchange reached a non-Apple account");
        }
        if (typeof account.accountId === "string" && account.accountId !== tokens.accountId) {
            throw new Error("Sign in with Apple authorization code does not match account id");
        }

        return {
            data: {
                ...account,
                accessToken: tokens.accessToken,
                accessTokenExpiresAt: tokens.accessTokenExpiresAt,
                idToken: tokens.idToken,
                refreshToken: tokens.refreshToken,
            },
        };
    } finally {
        nativeAppleExchanges.delete(tokens.authorizationCode);
    }
}

function buildDeleteAccountVerificationUrl(token: string): string {
    const baseUrl =
        parseString(process.env.DELETE_ACCOUNT_CALLBACK_URL) ??
        DEFAULT_DELETE_ACCOUNT_CALLBACK_URL;
    const separator = baseUrl.includes("?") ? "&" : "?";
    return `${baseUrl}${separator}token=${encodeURIComponent(token)}`;
}

async function revokeAppleAccountTokens(ctx: ActionCtx, userId: string): Promise<void> {
    const accounts: Record<string, unknown>[] = [];
    let cursor: string | null = null;

    do {
        const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
            model: "account",
            paginationOpts: { cursor, numItems: 20 },
            where: [
                { field: "userId", value: userId },
                { field: "providerId", value: "apple" },
            ],
        })) as { page?: unknown[]; continueCursor?: string | null; isDone?: boolean };

        for (const item of result.page ?? []) {
            if (isRecord(item)) {
                accounts.push(item);
            }
        }
        cursor = result.isDone ? null : (result.continueCursor ?? null);
    } while (cursor);

    if (accounts.length === 0) {
        return;
    }

    const webClientId = getAppleWebClientId();
    const nativeClientId = parseString(process.env.APPLE_APP_BUNDLE_IDENTIFIER);
    const tokensToRevoke: {
        token: string;
        tokenTypeHint: "access_token" | "refresh_token";
        clientId: string;
    }[] = [];

    for (const account of accounts) {
        if (account.providerId !== "apple") {
            continue;
        }

        const idToken = parseString(account.idToken);
        const refreshToken = parseString(account.refreshToken);
        if (!idToken || !refreshToken) {
            console.warn(
                JSON.stringify({
                    event: "apple_revocation_skipped_missing_tokens",
                    user_id: userId,
                })
            );
            continue;
        }

        const claims = decodeJwtClaims(idToken);
        const clientId =
            nativeClientId && claims.aud === nativeClientId
                ? nativeClientId
                : claims.aud === webClientId
                  ? webClientId
                  : null;

        if (!clientId) {
            throw new Error("Sign in with Apple token audience does not match configured client ids");
        }

        tokensToRevoke.push({
            token: refreshToken,
            tokenTypeHint: "refresh_token",
            clientId,
        });

        const accessToken = parseString(account.accessToken);
        if (accessToken) {
            tokensToRevoke.push({
                token: accessToken,
                tokenTypeHint: "access_token",
                clientId,
            });
        }
    }

    await Promise.all(tokensToRevoke.map((token) => revokeAppleToken(token)));
}

async function prepareAuthenticatedUserDeletion(
    ctx: GenericCtx<DataModel>,
    user: unknown
): Promise<void> {
    const actionCtx = requireActionCtx(ctx);
    const userId = resolveBetterAuthUserId(user);
    if (!userId) {
        throw new Error("Missing Better Auth user id during account deletion");
    }

    const attemptId = crypto.randomUUID();
    await actionCtx.runAction(internal.subscriptionsWorkers.prepareUserAccountDeletion, {
        user_id: userId,
        attempt_id: attemptId,
    });

    try {
        await revokeAppleAccountTokens(actionCtx, userId);
    } catch (error) {
        await actionCtx
            .runMutation(internal.subscriptions.abortPreparingUserDeletion, {
                user_id: userId,
                attempt_id: attemptId,
            })
            .catch((abortError) => {
                console.error("Failed to abort preparing user deletion:", abortError);
            });
        throw error;
    }
}

async function finalizeAuthenticatedUserDeletion(
    ctx: GenericCtx<DataModel>,
    user: unknown
): Promise<void> {
    const actionCtx = requireActionCtx(ctx);
    const userId = resolveBetterAuthUserId(user);
    if (!userId) {
        throw new Error("Missing Better Auth user id during account deletion cleanup");
    }

    await actionCtx.runAction(internal.subscriptionsWorkers.queueDeletedUserDataCleanup, {
        user_id: userId,
    });
}

function createAuthOptions(ctx: GenericCtx<DataModel>) {
    const secret = parseString(process.env.BETTER_AUTH_SECRET);
    if (!secret) {
        throw new Error("Missing BETTER_AUTH_SECRET environment variable");
    }

    const baseURL = parseString(process.env.CONVEX_SITE_URL);
    if (!baseURL) {
        throw new Error("Missing CONVEX_SITE_URL environment variable");
    }

    const clientOrigins = getClientOrigins();
    const siteUrl =
        clientOrigins.find((origin) => origin.startsWith("https://") || origin.startsWith("http://")) ??
        DEFAULT_CLIENT_ORIGIN;

    const googleClientId = parseString(process.env.GOOGLE_CLIENT_ID);
    const googleClientSecret = parseString(process.env.GOOGLE_CLIENT_SECRET);
    const appleNativeClientId = parseString(process.env.APPLE_APP_BUNDLE_IDENTIFIER);

    return {
        appName: APP_NAME,
        baseURL,
        secret,
        trustedOrigins: [APP_SCHEME_ORIGIN, ...clientOrigins, "https://appleid.apple.com"],
        database: authComponent.adapter(ctx),
        rateLimit: {
            enabled: true,
            storage: "database",
            window: 60,
            max: 100,
            customRules: {
                "/delete-user": {
                    window: 60 * 60,
                    max: 3,
                },
            },
        },
        session: {
            cookieCache: {
                enabled: true,
                maxAge: 5 * 60,
            },
        },
        databaseHooks: {
            user: {
                create: {
                    before: async (user, hookContext) => {
                        await prepareNativeAppleAccountTokens(hookContext);
                        return { data: user };
                    },
                },
            },
            account: {
                create: {
                    before: applyNativeAppleAccountTokens,
                },
                update: {
                    before: applyNativeAppleAccountTokens,
                },
            },
        },
        user: {
            deleteUser: {
                enabled: true,
                deleteTokenExpiresIn: 60 * 60,
                sendDeleteAccountVerification: async ({ user, token }) => {
                    const actionCtx = requireActionCtx(ctx);
                    const limit = await rateLimiter.limit(actionCtx, "deleteUser", {
                        key: user.id,
                    });
                    if (!limit.ok) {
                        throw new APIError("TOO_MANY_REQUESTS", {
                            message: "Too many account deletion requests. Please try again later.",
                        });
                    }

                    await sendAccountDeletionVerificationEmail(
                        actionCtx,
                        user.email,
                        buildDeleteAccountVerificationUrl(token)
                    );
                },
                beforeDelete: async (user) => {
                    await prepareAuthenticatedUserDeletion(ctx, user);
                },
                afterDelete: async (user) => {
                    try {
                        await finalizeAuthenticatedUserDeletion(ctx, user);
                    } catch (error) {
                        console.error(
                            "Failed to queue account deletion cleanup after auth delete:",
                            error
                        );
                    }
                },
            },
        },
        socialProviders: {
            ...(googleClientId && googleClientSecret
                ? {
                      google: {
                          prompt: "select_account" as const,
                          clientId: googleClientId,
                          clientSecret: googleClientSecret,
                      },
                  }
                : {}),
            ...(isAppleAuthConfigured()
                ? {
                      apple: async () => ({
                          clientId: getAppleWebClientId(),
                          clientSecret: await generateAppleClientSecret(getAppleWebClientId()),
                          ...(appleNativeClientId
                              ? { appBundleIdentifier: appleNativeClientId }
                              : {}),
                      }),
                  }
                : {}),
        },
        plugins: [
            demoAccess(ctx),
            expo(),
            convex({ authConfig }),
            crossDomain({ siteUrl }),
        ],
    } satisfies BetterAuthOptions;
}

export const createAuth = (ctx: GenericCtx<DataModel>) => betterAuth(createAuthOptions(ctx));
