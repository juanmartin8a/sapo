import { v } from "convex/values";
import { components } from "./_generated/api";
import { internalMutation } from "./_generated/server";

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const cleanupResend = internalMutation({
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
        await ctx.scheduler.runAfter(0, components.resend.lib.cleanupOldEmails, {
            olderThan: ONE_WEEK_MS,
        });
        await ctx.scheduler.runAfter(0, components.resend.lib.cleanupAbandonedEmails, {
            olderThan: 4 * ONE_WEEK_MS,
        });
        return null;
    },
});
