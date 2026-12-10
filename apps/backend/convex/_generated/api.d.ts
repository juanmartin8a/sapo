/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as constants_http from "../constants/http.js";
import type * as constants_sapopinguino from "../constants/sapopinguino.js";
import type * as constants_subscriptions from "../constants/subscriptions.js";
import type * as crons from "../crons.js";
import type * as email from "../email.js";
import type * as http from "../http.js";
import type * as lib_httpAuth from "../lib/httpAuth.js";
import type * as lib_rateLimiter from "../lib/rateLimiter.js";
import type * as lib_workpool from "../lib/workpool.js";
import type * as model_auth_appleTokens from "../model/auth/appleTokens.js";
import type * as model_auth_auth from "../model/auth/auth.js";
import type * as model_auth_demoAccess from "../model/auth/demoAccess.js";
import type * as model_email from "../model/email.js";
import type * as model_http_cors from "../model/http/cors.js";
import type * as model_http_requestBody from "../model/http/requestBody.js";
import type * as model_http_responses from "../model/http/responses.js";
import type * as model_sapopinguino_cloudflareAi from "../model/sapopinguino/cloudflareAi.js";
import type * as model_sapopinguino_input from "../model/sapopinguino/input.js";
import type * as model_sapopinguino_parsers from "../model/sapopinguino/parsers.js";
import type * as model_sapopinguino_quota from "../model/sapopinguino/quota.js";
import type * as model_sapopinguino_respellHttp from "../model/sapopinguino/respellHttp.js";
import type * as model_sapopinguino_translateHttp from "../model/sapopinguino/translateHttp.js";
import type * as model_subscriptions_config from "../model/subscriptions/config.js";
import type * as model_subscriptions_deletion from "../model/subscriptions/deletion.js";
import type * as model_subscriptions_reconciliationHttp from "../model/subscriptions/reconciliationHttp.js";
import type * as model_subscriptions_revenueCatApi from "../model/subscriptions/revenueCatApi.js";
import type * as model_subscriptions_revenueCatWebhook from "../model/subscriptions/revenueCatWebhook.js";
import type * as model_subscriptions_status from "../model/subscriptions/status.js";
import type * as model_subscriptions_sync from "../model/subscriptions/sync.js";
import type * as model_valueParsing from "../model/valueParsing.js";
import type * as sapopinguinoHttp from "../sapopinguinoHttp.js";
import type * as subscription from "../subscription.js";
import type * as subscriptionReconciliation from "../subscriptionReconciliation.js";
import type * as subscriptions from "../subscriptions.js";
import type * as subscriptionsWebhook from "../subscriptionsWebhook.js";
import type * as subscriptionsWorkers from "../subscriptionsWorkers.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  "constants/http": typeof constants_http;
  "constants/sapopinguino": typeof constants_sapopinguino;
  "constants/subscriptions": typeof constants_subscriptions;
  crons: typeof crons;
  email: typeof email;
  http: typeof http;
  "lib/httpAuth": typeof lib_httpAuth;
  "lib/rateLimiter": typeof lib_rateLimiter;
  "lib/workpool": typeof lib_workpool;
  "model/auth/appleTokens": typeof model_auth_appleTokens;
  "model/auth/auth": typeof model_auth_auth;
  "model/auth/demoAccess": typeof model_auth_demoAccess;
  "model/email": typeof model_email;
  "model/http/cors": typeof model_http_cors;
  "model/http/requestBody": typeof model_http_requestBody;
  "model/http/responses": typeof model_http_responses;
  "model/sapopinguino/cloudflareAi": typeof model_sapopinguino_cloudflareAi;
  "model/sapopinguino/input": typeof model_sapopinguino_input;
  "model/sapopinguino/parsers": typeof model_sapopinguino_parsers;
  "model/sapopinguino/quota": typeof model_sapopinguino_quota;
  "model/sapopinguino/respellHttp": typeof model_sapopinguino_respellHttp;
  "model/sapopinguino/translateHttp": typeof model_sapopinguino_translateHttp;
  "model/subscriptions/config": typeof model_subscriptions_config;
  "model/subscriptions/deletion": typeof model_subscriptions_deletion;
  "model/subscriptions/reconciliationHttp": typeof model_subscriptions_reconciliationHttp;
  "model/subscriptions/revenueCatApi": typeof model_subscriptions_revenueCatApi;
  "model/subscriptions/revenueCatWebhook": typeof model_subscriptions_revenueCatWebhook;
  "model/subscriptions/status": typeof model_subscriptions_status;
  "model/subscriptions/sync": typeof model_subscriptions_sync;
  "model/valueParsing": typeof model_valueParsing;
  sapopinguinoHttp: typeof sapopinguinoHttp;
  subscription: typeof subscription;
  subscriptionReconciliation: typeof subscriptionReconciliation;
  subscriptions: typeof subscriptions;
  subscriptionsWebhook: typeof subscriptionsWebhook;
  subscriptionsWorkers: typeof subscriptionsWorkers;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
  resend: import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  revenueCatPool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"revenueCatPool">;
};
