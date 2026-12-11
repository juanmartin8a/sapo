import { createSecureJsonCache } from "@/lib/secure-storage";

const CONFIRMED_SUBSCRIPTION_CACHE_KEY = "sapo.confirmed-subscription.v1";
const CACHE_VERSION = 1;
const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000;

export type ConfirmedSubscriptionSnapshot = {
    userId: string;
    status: "active" | "inactive";
    accessExpiresAtMs: number | null;
    confirmedAtMs: number;
};

type StoredConfirmedSubscriptionSnapshot = ConfirmedSubscriptionSnapshot & {
    version: typeof CACHE_VERSION;
};

export function parseConfirmedSubscriptionSnapshot(
    value: unknown,
): StoredConfirmedSubscriptionSnapshot | null {
    if (!value || typeof value !== "object") {
        return null;
    }

    const snapshot = value as Record<string, unknown>;
    const isActive = snapshot.status === "active";
    const accessExpiresAtMs = snapshot.accessExpiresAtMs;

    if (
        snapshot.version !== CACHE_VERSION ||
        typeof snapshot.userId !== "string" ||
        snapshot.userId.length === 0 ||
        (snapshot.status !== "active" && snapshot.status !== "inactive") ||
        typeof snapshot.confirmedAtMs !== "number" ||
        !Number.isFinite(snapshot.confirmedAtMs) ||
        (isActive &&
            (typeof accessExpiresAtMs !== "number" || !Number.isFinite(accessExpiresAtMs))) ||
        (!isActive && accessExpiresAtMs !== null)
    ) {
        return null;
    }

    return {
        version: CACHE_VERSION,
        userId: snapshot.userId,
        status: snapshot.status,
        accessExpiresAtMs: isActive ? (accessExpiresAtMs as number) : null,
        confirmedAtMs: snapshot.confirmedAtMs,
    };
}

const cache = createSecureJsonCache<
    StoredConfirmedSubscriptionSnapshot,
    ConfirmedSubscriptionSnapshot
>({
    key: CONFIRMED_SUBSCRIPTION_CACHE_KEY,
    label: "confirmed subscription state",
    parse: parseConfirmedSubscriptionSnapshot,
    serialize: (snapshot) => ({ version: CACHE_VERSION, ...snapshot }),
});

export async function loadConfirmedSubscriptionSnapshot(
    userId: string,
    nowMs = Date.now(),
): Promise<ConfirmedSubscriptionSnapshot | null> {
    const snapshot = await cache.load();
    if (!snapshot || snapshot.userId !== userId) {
        return null;
    }

    if (
        snapshot.status === "active" &&
        (snapshot.accessExpiresAtMs === null ||
            nowMs >= snapshot.accessExpiresAtMs ||
            nowMs + CLOCK_ROLLBACK_TOLERANCE_MS < snapshot.confirmedAtMs)
    ) {
        return null;
    }

    const { version: _version, ...confirmedSnapshot } = snapshot;
    return confirmedSnapshot;
}

export const persistConfirmedSubscriptionSnapshot = cache.persist;
export const clearConfirmedSubscriptionSnapshot = cache.clear;
