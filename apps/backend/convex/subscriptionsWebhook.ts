import { httpAction } from "./_generated/server";
import { handleRevenueCatWebhook } from "./model/subscriptions/revenueCatWebhook";

export const revenueCatWebhook = httpAction(handleRevenueCatWebhook);
