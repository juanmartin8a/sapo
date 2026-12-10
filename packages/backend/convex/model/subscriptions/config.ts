import { parseString } from "../valueParsing";

export type RevenueCatEnvironment = "PRODUCTION" | "SANDBOX";

const DEFAULT_ON_DEMAND_SYNC_AFTER_MS = 8 * 60 * 60 * 1000;
const MAX_ON_DEMAND_SYNC_AFTER_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RECONCILIATION_BATCH_LIMIT = 10;
const MAX_RECONCILIATION_BATCH_LIMIT = 50;

function parseIntegerEnvOverride(
    name: string,
    defaultValue: number,
    min: number,
    max: number
): number {
    const raw = parseString(process.env[name]);
    if (!raw) {
        return defaultValue;
    }

    if (!/^\d+$/.test(raw)) {
        throw new Error(`Invalid ${name}: expected an integer between ${min} and ${max}`);
    }

    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
        throw new Error(`Invalid ${name}: expected an integer between ${min} and ${max}`);
    }

    return parsed;
}

export function getRevenueCatOnDemandSyncAfterMs(): number {
    return parseIntegerEnvOverride(
        "REVENUECAT_ON_DEMAND_SYNC_AFTER_MS",
        DEFAULT_ON_DEMAND_SYNC_AFTER_MS,
        0,
        MAX_ON_DEMAND_SYNC_AFTER_MS
    );
}

export function getRevenueCatReconciliationBatchLimit(): number {
    return parseIntegerEnvOverride(
        "REVENUECAT_RECONCILIATION_BATCH_LIMIT",
        DEFAULT_RECONCILIATION_BATCH_LIMIT,
        1,
        MAX_RECONCILIATION_BATCH_LIMIT
    );
}

function getConfiguredRevenueCatEnvironment(): RevenueCatEnvironment {
    const raw = parseString(process.env.REVENUECAT_WEBHOOK_ENVIRONMENT)?.toUpperCase();
    if (raw === "PRODUCTION" || raw === "SANDBOX") {
        return raw;
    }

    throw new Error(
        'Missing or invalid REVENUECAT_WEBHOOK_ENVIRONMENT: expected "PRODUCTION" or "SANDBOX"'
    );
}

export function parseRevenueCatEnvironment(value: unknown): RevenueCatEnvironment | null {
    const raw = parseString(value)?.toUpperCase();
    if (raw === "PRODUCTION" || raw === "SANDBOX") {
        return raw;
    }
    return null;
}

export function isRevenueCatEnvironmentAllowedForUser(
    environment: RevenueCatEnvironment,
    userId: string
): boolean {
    const configured = getConfiguredRevenueCatEnvironment();

    if (configured === "SANDBOX") {
        return environment === "SANDBOX";
    }

    if (environment === "PRODUCTION") {
        return true;
    }

    const demoUserId = parseString(process.env.DEMO_ACCESS_USER_ID);
    return Boolean(demoUserId) && userId === demoUserId;
}
