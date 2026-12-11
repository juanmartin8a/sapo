const BYTE_UNITS = ["KB", "MB", "GB"] as const;

export function formatBytes(bytes: number) {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return "0 B";
    }

    if (bytes < 1024) {
        return `${bytes} B`;
    }

    let value = bytes;
    let unitIndex = -1;

    do {
        value /= 1024;
        unitIndex += 1;
    } while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1);

    return `${value.toFixed(value >= 10 ? 1 : 2)} ${BYTE_UNITS[unitIndex]}`;
}
