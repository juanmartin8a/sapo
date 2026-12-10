import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { HTTP_ROUTES } from "./constants/http";
import { authComponent, createAuth } from "./model/auth/auth";
import { handleResendWebhook } from "./model/email";
import {
    sapopinguino,
    sapopinguinoOptions,
    sapopinguinoTranslate,
    sapopinguinoTranslateOptions,
} from "./sapopinguinoHttp";
import {
    subscriptionReconciliation,
    subscriptionReconciliationOptions,
} from "./subscriptionReconciliation";
import { revenueCatWebhook } from "./subscriptionsWebhook";

const http = httpRouter();

authComponent.registerRoutesLazy(http, createAuth, { cors: true });

http.route({
    path: HTTP_ROUTES.RESEND_WEBHOOK,
    method: "POST",
    handler: httpAction(handleResendWebhook),
});

http.route({
    path: HTTP_ROUTES.SAPOPINGUINO_RESPELL,
    method: "POST",
    handler: sapopinguino,
});

http.route({
    path: HTTP_ROUTES.SAPOPINGUINO_RESPELL,
    method: "OPTIONS",
    handler: sapopinguinoOptions,
});

http.route({
    path: HTTP_ROUTES.SAPOPINGUINO_TRANSLATE,
    method: "POST",
    handler: sapopinguinoTranslate,
});

http.route({
    path: HTTP_ROUTES.SAPOPINGUINO_TRANSLATE,
    method: "OPTIONS",
    handler: sapopinguinoTranslateOptions,
});

http.route({
    path: HTTP_ROUTES.SUBSCRIPTION_RECONCILIATION,
    method: "POST",
    handler: subscriptionReconciliation,
});

http.route({
    path: HTTP_ROUTES.SUBSCRIPTION_RECONCILIATION,
    method: "OPTIONS",
    handler: subscriptionReconciliationOptions,
});

http.route({
    path: HTTP_ROUTES.REVENUECAT_WEBHOOK,
    method: "POST",
    handler: revenueCatWebhook,
});

export default http;
