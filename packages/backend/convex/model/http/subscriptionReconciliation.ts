import type { ActionCtx } from "../../_generated/server";
import { POST_OPTIONS_METHODS } from "../../constants/http";
import { SUBSCRIPTION_PLAN_KEYS } from "../../constants/subscriptions";
import type { AuthenticatedHttpContext } from "../../lib/httpAuth";
import { reconcileObservedSubscriptionStateHandler } from "../subscriptions/workers";
import { getSubscriptionStateByUserId } from "../subscriptions/componentApi";
import { hasActivePolyglotAccess } from "../subscriptions/revenueCatApi";
import { buildCorsResponseHeaders } from "./cors";
import {
    handleCorsOptionsRequest,
    jsonResponse as buildJsonResponse,
} from "./responses";
import { isRecord, readBoundedJsonRequestBody } from "./requestBody";

const MAX_RECONCILIATION_REQUEST_BODY_BYTES = 2_048;

export function responseHeaders(request: Request) {
    return buildCorsResponseHeaders(request, {
        contentType: "application/json",
        cacheControl: "no-store",
        allowedMethods: POST_OPTIONS_METHODS,
    });
}

function jsonResponse(
    request: Request,
    status: number,
    payload: Record<string, unknown>,
    extraHeaders?: Record<string, string>
) {
    return buildJsonResponse(request, status, payload, responseHeaders, extraHeaders);
}

export async function handleSubscriptionReconciliationOptionsRequest(
    _ctx: ActionCtx,
    request: Request
) {
    return handleCorsOptionsRequest(request, responseHeaders);
}

export async function handleSubscriptionReconciliationRequest(
    ctx: ActionCtx,
    request: Request,
    auth: AuthenticatedHttpContext
) {
    if (request.method !== "POST") {
        return jsonResponse(
            request,
            405,
            { ok: false, error: "Method not allowed" },
            { Allow: POST_OPTIONS_METHODS }
        );
    }

    const bodyResult = await readBoundedJsonRequestBody<unknown>(request, {
        maxBytes: MAX_RECONCILIATION_REQUEST_BODY_BYTES,
        emptyBody: {},
    });

    if (!bodyResult.ok || !isRecord(bodyResult.body)) {
        const status = bodyResult.ok ? 400 : bodyResult.status;
        return jsonResponse(request, status, {
            ok: false,
            error: status === 413 ? "Request body too large" : "Invalid JSON payload",
        });
    }

    const requestBody = bodyResult.body;
    if (
        typeof requestBody.expected_user_id !== "string" ||
        requestBody.expected_user_id !== auth.userId
    ) {
        return jsonResponse(request, 409, {
            ok: false,
            error: "Authenticated user does not match reconciliation target",
        });
    }

    if (typeof requestBody.observed_active !== "boolean") {
        return jsonResponse(request, 400, {
            ok: false,
            error: "observed_active must be a boolean",
        });
    }

    let result: Awaited<ReturnType<typeof reconcileObservedSubscriptionStateHandler>>;
    let hasActiveSubscription = false;
    try {
        result = await reconcileObservedSubscriptionStateHandler(ctx, {
            user_id: auth.userId,
            observed_active: requestBody.observed_active,
            refresh: requestBody.refresh === true,
        });
        if (
            result.status !== "refresh_failed" &&
            result.status !== "rate_limited" &&
            "has_active_subscription" in result && result.has_active_subscription
        ) {
            const state = await getSubscriptionStateByUserId(ctx, auth.userId);
            hasActiveSubscription = hasActivePolyglotAccess(state, Date.now());
        }
    } catch (error) {
        console.error("Subscription reconciliation failed", error);
        return jsonResponse(request, 503, {
            ok: false,
            error: "Unable to reconcile subscription state",
        });
    }

    if (result.status === "rate_limited") {
        const retryAfterMs = Math.max(0, result.retry_at_ms - Date.now());
        return jsonResponse(
            request,
            429,
            {
                ok: false,
                status: "rate_limited",
                error: "Too many subscription reconciliation requests",
                retry_after_ms: retryAfterMs,
            },
            { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }
        );
    }

    if (result.status === "refresh_failed") {
        console.error("Subscription reconciliation failed", result.error);
        return jsonResponse(request, 503, {
            ok: false,
            status: "unavailable",
            error: "Unable to reconcile subscription state",
        });
    }

    if (result.status === "deletion_in_progress" || result.status === "user_missing") {
        return jsonResponse(request, 409, {
            ok: false,
            error: "Subscription state cannot be reconciled for this account",
        });
    }

    const subscription = {
        has_active_subscription: hasActiveSubscription,
        // Older mobile builds require the legacy value to parse inactive purchase responses.
        plan_key: hasActiveSubscription
            ? SUBSCRIPTION_PLAN_KEYS.POLYGLOT
            : requestBody.accepts_null_plan_key === true ? null : "free",
    };

    if (!hasActiveSubscription && result.status === "pending_active") {
        return jsonResponse(request, 202, {
            ok: true,
            status: "activating",
            subscription,
            retry_at_ms: result.pending_active_expires_at_ms,
        });
    }

    if (!hasActiveSubscription && result.status === "sync_in_progress") {
        return jsonResponse(request, 202, {
            ok: true,
            status: "reconciling",
            subscription,
            retry_at_ms: result.retry_at_ms,
        });
    }

    return jsonResponse(request, 200, {
        ok: true,
        status: hasActiveSubscription ? "active" : "inactive",
        subscription,
    });
}
