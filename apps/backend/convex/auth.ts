import { v } from "convex/values";
import { internalAction, query } from "./_generated/server";
import {
    cleanupExpiredAuthData as cleanupExpiredAuthDataHandler,
    getCurrentUser as getCurrentUserHandler,
    provisionDemoUser as provisionDemoUserHandler,
} from "./model/auth/auth";

export const getCurrentUser = query({
    args: {},
    returns: v.union(
        v.null(),
        v.object({
            _id: v.string(),
            email: v.string(),
        })
    ),
    handler: getCurrentUserHandler,
});

// Operator-invoked provisioning action (`npx convex run auth:provisionDemoUser`) for the review demo account.
export const provisionDemoUser = internalAction({
    args: {},
    returns: v.object({ userId: v.string() }),
    handler: provisionDemoUserHandler,
});

export const cleanupExpiredAuthData = internalAction({
    args: {},
    returns: v.null(),
    handler: cleanupExpiredAuthDataHandler,
});
