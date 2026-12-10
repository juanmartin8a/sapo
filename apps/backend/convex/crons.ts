import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
    "purge retained resend emails",
    { hours: 24 },
    internal.email.cleanupResend,
    {}
);

crons.interval(
    "purge expired auth data",
    { hours: 24 },
    internal.auth.cleanupExpiredAuthData,
    {}
);

crons.interval(
    "reconcile expired subscriptions",
    { minutes: 5 },
    internal.subscriptionsWorkers.reconcileExpiredSubscriptions,
    {}
);

crons.interval(
    "process pending user deletions",
    { minutes: 15 },
    internal.subscriptionsWorkers.processPendingUserDeletions,
    {}
);

crons.interval(
    "purge expired subscription data",
    { hours: 24 },
    internal.subscriptionsWorkers.purgeExpiredSubscriptionData,
    {}
);

export default crons;
