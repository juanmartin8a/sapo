import { Workpool } from "@convex-dev/workpool";
import { components } from "../_generated/api";

export const revenueCatPool = new Workpool(components.revenueCatPool, {
    maxParallelism: 5,
    retryActionsByDefault: true,
    defaultRetryBehavior: {
        maxAttempts: 6,
        initialBackoffMs: 5_000,
        base: 3,
    },
});
