import { createSecureJsonCache } from "@/lib/secure-storage";

const CONFIRMED_USER_CACHE_KEY = "sapo.confirmed-user.v1";
const CACHE_VERSION = 1;

export type ConfirmedUserSnapshot = {
    userId: string;
    email: string;
};

type StoredConfirmedUserSnapshot = ConfirmedUserSnapshot & {
    version: typeof CACHE_VERSION;
};

export function parseConfirmedUserSnapshot(value: unknown): StoredConfirmedUserSnapshot | null {
    if (!value || typeof value !== "object") {
        return null;
    }

    const snapshot = value as Record<string, unknown>;
    if (
        snapshot.version !== CACHE_VERSION ||
        typeof snapshot.userId !== "string" ||
        snapshot.userId.length === 0 ||
        typeof snapshot.email !== "string" ||
        snapshot.email.length === 0
    ) {
        return null;
    }

    return {
        version: CACHE_VERSION,
        userId: snapshot.userId,
        email: snapshot.email,
    };
}

const cache = createSecureJsonCache<StoredConfirmedUserSnapshot, ConfirmedUserSnapshot>({
    key: CONFIRMED_USER_CACHE_KEY,
    label: "confirmed user",
    parse: parseConfirmedUserSnapshot,
    serialize: (snapshot) => ({ version: CACHE_VERSION, ...snapshot }),
});

export async function loadConfirmedUserSnapshot(
    userId: string,
): Promise<ConfirmedUserSnapshot | null> {
    const snapshot = await cache.load();
    if (!snapshot || snapshot.userId !== userId) {
        return null;
    }

    const { version: _version, ...confirmedUser } = snapshot;
    return confirmedUser;
}

export const persistConfirmedUserSnapshot = cache.persist;
export const clearConfirmedUserSnapshot = cache.clear;
