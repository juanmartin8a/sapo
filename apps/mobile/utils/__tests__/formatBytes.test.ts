import { describe, expect, it } from "@jest/globals";

import { formatBytes } from "@/utils/formatBytes";

describe("formatBytes", () => {
    it("formats bytes, kilobytes, megabytes, and gigabytes", () => {
        expect(formatBytes(0)).toBe("0 B");
        expect(formatBytes(512)).toBe("512 B");
        expect(formatBytes(1024)).toBe("1.00 KB");
        expect(formatBytes(15 * 1024)).toBe("15.0 KB");
        expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.50 MB");
        expect(formatBytes(2_588_147_712)).toBe("2.41 GB");
    });

    it("guards non-finite and negative byte counts", () => {
        expect(formatBytes(Number.NaN)).toBe("0 B");
        expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
        expect(formatBytes(-42)).toBe("0 B");
    });
});
