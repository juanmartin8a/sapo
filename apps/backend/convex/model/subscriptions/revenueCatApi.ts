import {
    SUBSCRIPTION_PLAN_KEYS,
    SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS,
    type SubscriptionPlanKey,
} from "../../constants/subscriptions";
import { isRecord, parseString, parseTimestampMs } from "../valueParsing";
import {
    isRevenueCatEnvironmentAllowedForUser,
    parseRevenueCatEnvironment,
    type RevenueCatEnvironment,
} from "./config";

const REVENUECAT_API_ORIGIN = "https://api.revenuecat.com";
const REVENUECAT_REQUEST_TIMEOUT_MS = 10_000;
const REVENUECAT_MAX_PAGINATION_REQUESTS = 10;
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

type RevenueCatSubscriptionSnapshot =
    | {
          has_active_subscription: true;
          plan_key: SubscriptionPlanKey;
          store: string;
          store_subscription_id: string;
          environment: RevenueCatEnvironment;
          period_start_at_ms: number;
          period_end_at_ms: number;
          access_expires_at_ms: number;
      }
    | {
          has_active_subscription: false;
          plan_key: null;
      };

export type SubscriptionAccessState = {
    has_active_subscription: boolean;
    plan_key: SubscriptionPlanKey | null;
    access_expires_at_ms?: number;
    activating_until_ms?: number;
};

export class RevenueCatApiError extends Error {
    readonly status: number | null;
    readonly retryable: boolean;

    constructor(message: string, options: { status: number | null; retryable: boolean }) {
        super(message);
        this.name = "RevenueCatApiError";
        this.status = options.status;
        this.retryable = options.retryable;
    }
}

function requireRevenueCatEnv(
    name:
        | "REVENUECAT_PROJECT_ID"
        | "REVENUECAT_POLYGLOT_ENTITLEMENT_ID"
        | "REVENUECAT_CI_SUBSCRIPTIONS_R_API_KEY"
        | "REVENUECAT_CI_CUSTOMERS_RW_API_KEY"
): string {
    const value = parseString(process.env[name]);
    if (!value) {
        throw new RevenueCatApiError(`Missing ${name}`, { status: null, retryable: false });
    }
    return value;
}

export function resolveRevenueCatV2Url(pathOrUrl: string): string {
    const url = new URL(pathOrUrl, REVENUECAT_API_ORIGIN);
    if (url.origin !== REVENUECAT_API_ORIGIN || !url.pathname.startsWith("/v2/")) {
        throw new RevenueCatApiError("Invalid RevenueCat v2 URL", {
            status: null,
            retryable: false,
        });
    }
    return url.toString();
}

async function revenueCatFetchJson(
    url: string,
    apiKey: string,
    method: "GET" | "DELETE" = "GET"
): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
        response = await fetch(resolveRevenueCatV2Url(url), {
            method,
            headers: {
                Authorization: `Bearer ${apiKey}`,
                Accept: "application/json",
            },
            signal: AbortSignal.timeout(REVENUECAT_REQUEST_TIMEOUT_MS),
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : "Network error";
        throw new RevenueCatApiError(`RevenueCat request failed: ${message}`, {
            status: null,
            retryable: true,
        });
    }

    if (response.status === 204) {
        return { status: 204, body: null };
    }

    if (response.status === 404) {
        let errorBody: unknown = null;
        try {
            const text = await response.text();
            if (text.trim().length > 0) {
                errorBody = JSON.parse(text);
            }
        } catch {
            errorBody = null;
        }
        return { status: 404, body: errorBody };
    }

    if (!response.ok) {
        const errorText = (await response.text().catch(() => "")).slice(0, 300);
        throw new RevenueCatApiError(
            `RevenueCat API returned ${response.status}${errorText ? `: ${errorText}` : ""}`,
            {
                status: response.status,
                retryable: RETRYABLE_STATUS_CODES.has(response.status),
            }
        );
    }

    try {
        const body = await response.json();
        return { status: response.status, body };
    } catch {
        throw new RevenueCatApiError("RevenueCat API returned invalid JSON", {
            status: response.status,
            retryable: true,
        });
    }
}

function isResourceMissing404Body(body: unknown): boolean {
    if (body === null) {
        return true;
    }
    if (!isRecord(body)) {
        return false;
    }
    return parseString(body.type) === "resource_missing";
}

function itemGrantsEntitlement(item: Record<string, unknown>, entitlementId: string): boolean {
    const entitlements = isRecord(item.entitlements) ? item.entitlements : null;
    const items = entitlements && Array.isArray(entitlements.items) ? entitlements.items : null;
    if (!items) {
        return false;
    }

    return items.some((entry) => isRecord(entry) && parseString(entry.id) === entitlementId);
}

type ActiveSubscriptionCandidate = Extract<
    RevenueCatSubscriptionSnapshot,
    { has_active_subscription: true }
>;

function parseActiveSubscriptionCandidate(
    item: unknown,
    args: { entitlementId: string; appUserId: string; nowMs: number }
): ActiveSubscriptionCandidate | null {
    if (!isRecord(item) || item.gives_access !== true) {
        return null;
    }

    if (!itemGrantsEntitlement(item, args.entitlementId)) {
        return null;
    }

    const environment = parseRevenueCatEnvironment(item.environment);
    if (!environment || !isRevenueCatEnvironmentAllowedForUser(environment, args.appUserId)) {
        return null;
    }

    const store = parseString(item.store);
    const storeSubscriptionId =
        parseString(item.store_subscription_identifier) ?? parseString(item.id);
    const periodStartAtMs = parseTimestampMs(item.current_period_starts_at);
    const periodEndAtMs = parseTimestampMs(item.current_period_ends_at);
    const graceExpiresAtMs = parseTimestampMs(item.grace_period_expires_at);

    if (!store || !storeSubscriptionId || periodStartAtMs === null || periodEndAtMs === null) {
        return null;
    }

    const accessExpiresAtMs = Math.max(periodEndAtMs, graceExpiresAtMs ?? 0);
    if (accessExpiresAtMs <= args.nowMs) {
        return null;
    }

    return {
        has_active_subscription: true,
        plan_key: SUBSCRIPTION_PLAN_KEYS.POLYGLOT,
        store,
        store_subscription_id: storeSubscriptionId,
        environment,
        period_start_at_ms: periodStartAtMs,
        period_end_at_ms: periodEndAtMs,
        access_expires_at_ms: accessExpiresAtMs,
    };
}

export async function fetchCustomerSubscriptionSnapshot(
    appUserId: string,
    nowMs = Date.now()
): Promise<RevenueCatSubscriptionSnapshot> {
    const projectId = requireRevenueCatEnv("REVENUECAT_PROJECT_ID");
    const entitlementId = requireRevenueCatEnv("REVENUECAT_POLYGLOT_ENTITLEMENT_ID");
    const apiKey = requireRevenueCatEnv("REVENUECAT_CI_SUBSCRIPTIONS_R_API_KEY");

    let nextUrl: string | null =
        `/v2/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(appUserId)}/subscriptions`;
    let bestCandidate: ActiveSubscriptionCandidate | null = null;
    let requestCount = 0;

    while (nextUrl) {
        if (requestCount >= REVENUECAT_MAX_PAGINATION_REQUESTS) {
            throw new RevenueCatApiError("RevenueCat subscriptions pagination limit exceeded", {
                status: null,
                retryable: false,
            });
        }

        requestCount += 1;
        const { status, body } = await revenueCatFetchJson(nextUrl, apiKey, "GET");
        if (status === 404) {
            if (requestCount === 1 && isResourceMissing404Body(body)) {
                return { has_active_subscription: false, plan_key: null };
            }
            throw new RevenueCatApiError("Unexpected RevenueCat 404 during subscription lookup", {
                status: 404,
                retryable: requestCount > 1,
            });
        }

        if (!isRecord(body) || !Array.isArray(body.items)) {
            throw new RevenueCatApiError("Unexpected RevenueCat subscriptions payload", {
                status,
                retryable: true,
            });
        }

        for (const item of body.items) {
            const candidate = parseActiveSubscriptionCandidate(item, {
                entitlementId,
                appUserId,
                nowMs,
            });
            if (!candidate) {
                continue;
            }

            if (
                !bestCandidate ||
                candidate.access_expires_at_ms > bestCandidate.access_expires_at_ms ||
                (candidate.access_expires_at_ms === bestCandidate.access_expires_at_ms &&
                    candidate.period_end_at_ms > bestCandidate.period_end_at_ms)
            ) {
                bestCandidate = candidate;
            }
        }

        nextUrl = parseString(body.next_page);
    }

    return bestCandidate ?? { has_active_subscription: false, plan_key: null };
}

export async function deleteRevenueCatCustomer(appUserId: string): Promise<void> {
    const projectId = requireRevenueCatEnv("REVENUECAT_PROJECT_ID");
    const apiKey = requireRevenueCatEnv("REVENUECAT_CI_CUSTOMERS_RW_API_KEY");
    const path = `/v2/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(appUserId)}`;

    const { status, body } = await revenueCatFetchJson(path, apiKey, "DELETE");
    if (status === 404 && !isResourceMissing404Body(body)) {
        throw new RevenueCatApiError("Unexpected RevenueCat 404 during customer deletion", {
            status: 404,
            retryable: false,
        });
    }
}

export function buildQuotaPeriodKey(args: {
    environment: RevenueCatEnvironment;
    store: string;
    store_subscription_id: string;
    period_start_at_ms: number;
}): string {
    return `store:${args.environment}:${args.store}:${args.store_subscription_id}:${args.period_start_at_ms}`;
}

export function getEffectiveAccessExpiresAtMs(
    state: SubscriptionAccessState | null | undefined
): number | null {
    if (
        state?.has_active_subscription !== true ||
        state.plan_key !== SUBSCRIPTION_PLAN_KEYS.POLYGLOT ||
        typeof state.access_expires_at_ms !== "number"
    ) {
        return null;
    }

    return state.access_expires_at_ms + SUBSCRIPTION_RENEWAL_PROPAGATION_GRACE_MS;
}

export function hasActivePolyglotAccess(
    state: SubscriptionAccessState | null | undefined,
    nowMs: number
): boolean {
    const effectiveExpiresAtMs = getEffectiveAccessExpiresAtMs(state);
    return effectiveExpiresAtMs !== null && effectiveExpiresAtMs > nowMs;
}
