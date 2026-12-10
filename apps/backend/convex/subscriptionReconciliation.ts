import { httpAction } from "./_generated/server";
import { authenticatedHttpAction } from "./lib/httpAuth";
import {
    getSubscriptionReconciliationResponseHeaders,
    handleSubscriptionReconciliation,
    handleSubscriptionReconciliationOptions,
} from "./model/subscriptions/reconciliationHttp";

export const subscriptionReconciliation = authenticatedHttpAction(
    handleSubscriptionReconciliation,
    getSubscriptionReconciliationResponseHeaders
);

export const subscriptionReconciliationOptions = httpAction(async (_ctx, request) =>
    handleSubscriptionReconciliationOptions(request)
);
