import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { POST_OPTIONS_METHODS } from "../../constants/http";
import { SUBSCRIPTION_QUOTA_ERROR_CODES } from "../../constants/subscriptions";
import type { AuthenticatedHttpContext } from "../../lib/httpAuth";
import { rateLimiter } from "../../lib/rateLimiter";
import { buildCorsResponseHeaders } from "../http/cors";
import { readBoundedJsonRequestBody } from "../http/requestBody";
import { handleCorsOptionsRequest, jsonResponse } from "../http/responses";
import { isRecord, parseString } from "../valueParsing";
import { getRevenueCatOnDemandSyncAfterMs } from "./config";
import { resolveCurrentSubscriptionStatus } from "./status";
import { syncUserSubscriptionFromRevenueCat } from "./sync";

const MAX_RECONCILE_BODY_BYTES = 16 * 1024;

export function getSubscriptionReconciliationResponseHeaders(request: Request): Headers {
    return buildCorsResponseHeaders(request, {
        contentType: "application/json; charset=utf-8",
        cacheControl: "no-store",
        allowedMethods: POST_OPTIONS_METHODS,
    });
}

export function handleSubscriptionReconciliationOptions(request: Request): Response {
    return handleCorsOptionsRequest(request, getSubscriptionReconciliationResponseHeaders);
}

export async function handleSubscriptionReconciliation(
    ctx: ActionCtx,
    request: Request,
    auth: AuthenticatedHttpContext
): Promise<Response> {
    const bodyResult = await readBoundedJsonRequestBody<unknown>(request, {
        maxBytes: MAX_RECONCILE_BODY_BYTES,
    });
    if (!bodyResult.ok) {
        return jsonResponse(
            request,
            bodyResult.status,
            { error: bodyResult.status === 413 ? "payload_too_large" : "invalid_body" },
            getSubscriptionReconciliationResponseHeaders
        );
    }

    if (!isRecord(bodyResult.body)) {
        return jsonResponse(
            request,
            400,
            { error: "invalid_body" },
            getSubscriptionReconciliationResponseHeaders
        );
    }

    const expectedUserId = parseString(bodyResult.body.expected_user_id);
    if (!expectedUserId || expectedUserId !== auth.userId) {
        return jsonResponse(
            request,
            409,
            { error: "user_mismatch" },
            getSubscriptionReconciliationResponseHeaders
        );
    }

    const observedActive = bodyResult.body.observed_active;
    if (typeof observedActive !== "boolean") {
        return jsonResponse(
            request,
            400,
            { error: "invalid_observed_active" },
            getSubscriptionReconciliationResponseHeaders
        );
    }

    const forceRefresh = bodyResult.body.refresh === true;
    const nowMs = Date.now();
    const { deletion_in_progress, subscription: existing } = await ctx.runQuery(
        internal.subscriptions.getUserAccessSnapshot,
        { user_id: auth.userId, now_ms: nowMs }
    );

    if (deletion_in_progress) {
        return jsonResponse(
            request,
            409,
            { error: SUBSCRIPTION_QUOTA_ERROR_CODES.USER_DELETION_IN_PROGRESS },
            getSubscriptionReconciliationResponseHeaders
        );
    }

    const freshnessWindowMs = getRevenueCatOnDemandSyncAfterMs();
    const existingStatus = resolveCurrentSubscriptionStatus(existing, nowMs);

    // Preserve active & activating states without consuming a rate-limit token when not forcing refresh.
    if (!forceRefresh && existing && nowMs - existing.last_synced_at_ms < freshnessWindowMs) {
        if (existingStatus.status === "active") {
            return jsonResponse(
                request,
                200,
                {
                    ok: true,
                    status: "active",
                    subscription: {
                        has_active_subscription: true,
                        plan_key: existingStatus.plan_key,
                    },
                },
                getSubscriptionReconciliationResponseHeaders
            );
        }

        if (existingStatus.status === "activating") {
            return jsonResponse(
                request,
                202,
                {
                    ok: true,
                    status: "activating",
                    subscription: {
                        has_active_subscription: false,
                        plan_key: null,
                    },
                },
                getSubscriptionReconciliationResponseHeaders
            );
        }

        if (!observedActive && existingStatus.status === "inactive") {
            return jsonResponse(
                request,
                200,
                {
                    ok: true,
                    status: "inactive",
                    subscription: {
                        has_active_subscription: false,
                        plan_key: null,
                    },
                },
                getSubscriptionReconciliationResponseHeaders
            );
        }
    }

    const rateLimit = await rateLimiter.limit(ctx, "clientReconcile", { key: auth.userId });
    if (!rateLimit.ok) {
        const retryAfterSeconds = Math.max(1, Math.ceil((rateLimit.retryAfter ?? 60_000) / 1000));
        return jsonResponse(
            request,
            429,
            { error: "rate_limited" },
            getSubscriptionReconciliationResponseHeaders,
            { "Retry-After": String(retryAfterSeconds) }
        );
    }

    try {
        const synced = await syncUserSubscriptionFromRevenueCat(ctx, {
            user_id: auth.userId,
            expects_active: observedActive,
            clear_activating: false,
            skip_user_exists_check: true,
        });

        if (synced.status === "deletion_in_progress") {
            return jsonResponse(
                request,
                409,
                { error: SUBSCRIPTION_QUOTA_ERROR_CODES.USER_DELETION_IN_PROGRESS },
                getSubscriptionReconciliationResponseHeaders
            );
        }

        const resolved = resolveCurrentSubscriptionStatus(synced.subscription, Date.now());
        const httpStatus = resolved.status === "activating" ? 202 : 200;

        return jsonResponse(
            request,
            httpStatus,
            {
                ok: true,
                status: resolved.status,
                subscription: {
                    has_active_subscription: resolved.has_active_subscription,
                    plan_key: resolved.plan_key,
                },
            },
            getSubscriptionReconciliationResponseHeaders
        );
    } catch (error) {
        console.error("Subscription reconciliation failed:", error);
        return jsonResponse(
            request,
            503,
            { error: "reconciliation_unavailable" },
            getSubscriptionReconciliationResponseHeaders
        );
    }
}
