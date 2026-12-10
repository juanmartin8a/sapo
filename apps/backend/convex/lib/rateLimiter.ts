import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

export const rateLimiter = new RateLimiter(components.rateLimiter, {
    aiUsage: { kind: "fixed window", rate: 30, period: MINUTE },
    clientReconcile: { kind: "token bucket", rate: 3, period: HOUR, capacity: 3 },
    demoSignIn: { kind: "fixed window", rate: 5, period: 15 * MINUTE },
    deleteUser: { kind: "fixed window", rate: 3, period: HOUR },
});
