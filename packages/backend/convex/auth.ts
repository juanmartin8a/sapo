import { v } from "convex/values";
import { internalAction, query } from "./_generated/server";
import {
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

export const provisionDemoUser = internalAction({
    args: {},
    returns: v.object({ userId: v.string() }),
    handler: provisionDemoUserHandler,
});
