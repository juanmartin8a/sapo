export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseString(value: unknown): string | null {
    if (typeof value !== "string") {
        return null;
    }

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function parseTimestampMs(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        return Math.floor(value);
    }

    if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed.length === 0) {
            return null;
        }

        if (/^\d+$/.test(trimmed)) {
            const numeric = Number(trimmed);
            return Number.isFinite(numeric) && numeric >= 0 ? Math.floor(numeric) : null;
        }

        const parsed = Date.parse(trimmed);
        return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
    }

    return null;
}

export function timingSafeEqual(a: string, b: string): boolean {
    const encoder = new TextEncoder();
    const aBytes = encoder.encode(a);
    const bBytes = encoder.encode(b);
    const maxLength = Math.max(aBytes.length, bBytes.length);

    let diff = aBytes.length ^ bBytes.length;
    for (let i = 0; i < maxLength; i += 1) {
        diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
    }

    return diff === 0;
}

export function formatErrorMessage(error: unknown, maxLength = 500): string {
    const raw =
        error instanceof Error
            ? error.message
            : typeof error === "string"
              ? error
              : "Unknown error";
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed.slice(0, maxLength) : "Unknown error";
}
