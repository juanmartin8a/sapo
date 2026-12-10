import { requireActionCtx, type GenericCtx } from "@convex-dev/better-auth/utils";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import type { DataModel } from "../../_generated/dataModel";
import { rateLimiter } from "../../lib/rateLimiter";
import { parseString, timingSafeEqual } from "../valueParsing";

const DEMO_CODE_PATTERN = /^\d{6}$/;

export function getDemoAccessEmail(): string | null {
    return parseString(process.env.DEMO_ACCESS_EMAIL)?.toLowerCase() ?? null;
}

export function matchesDemoCode(code: string, expected: string | undefined): boolean {
    if (!expected || !DEMO_CODE_PATTERN.test(expected) || !DEMO_CODE_PATTERN.test(code)) {
        return false;
    }

    return timingSafeEqual(code, expected);
}

export const demoAccess = (convexCtx: GenericCtx<DataModel>) =>
    ({
        id: "demo-access",
        endpoints: {
            signInDemo: createAuthEndpoint(
                "/sign-in/demo",
                {
                    method: "POST",
                    body: z.object({ code: z.string().regex(DEMO_CODE_PATTERN) }),
                },
                async (ctx) => {
                    // Use a global key for the single shared reviewer passcode so spoofed IP headers cannot bypass throttling.
                    const rateLimit = await rateLimiter.limit(
                        requireActionCtx(convexCtx),
                        "demoSignIn",
                        { key: "global" }
                    );
                    if (!rateLimit.ok) {
                        throw ctx.error("TOO_MANY_REQUESTS", {
                            message: "Too many demo sign-in attempts. Try again later.",
                        });
                    }

                    const userId = parseString(process.env.DEMO_ACCESS_USER_ID);
                    const demoEmail = getDemoAccessEmail();
                    if (
                        !userId ||
                        !demoEmail ||
                        !matchesDemoCode(ctx.body.code, process.env.DEMO_ACCESS_CODE)
                    ) {
                        throw ctx.error("UNAUTHORIZED", {
                            message: "Demo access is unavailable or the code is incorrect.",
                        });
                    }

                    const account = await ctx.context.internalAdapter.findUserByEmail(demoEmail);
                    const user = account?.user;
                    if (user && user.id !== userId) {
                        console.warn(
                            "Demo access configuration mismatch: DEMO_ACCESS_USER_ID does not match DEMO_ACCESS_EMAIL user."
                        );
                        throw ctx.error("SERVICE_UNAVAILABLE", {
                            message: "Demo access is not configured correctly. Please contact support.",
                        });
                    }
                    if (!user) {
                        throw ctx.error("UNAUTHORIZED", {
                            message: "Demo access is unavailable or the code is incorrect.",
                        });
                    }

                    const session = await ctx.context.internalAdapter.createSession(user.id);
                    if (!session) {
                        throw ctx.error("INTERNAL_SERVER_ERROR", {
                            message: "Unable to sign in.",
                        });
                    }

                    await setSessionCookie(ctx, { session, user });
                    return ctx.json({ success: true });
                }
            ),
        },
    }) satisfies BetterAuthPlugin;
