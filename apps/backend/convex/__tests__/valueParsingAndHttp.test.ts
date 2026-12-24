import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { HTTP_ROUTES } from "../constants/http";
import { buildCorsResponseHeaders, getAllowedCorsOrigin, isAllowedCorsRequest } from "../model/http/cors";
import { readBoundedJsonRequestBody, readBoundedRequestText } from "../model/http/requestBody";
import {
    formatErrorMessage,
    isRecord,
    parseString,
    parseTimestampMs,
    timingSafeEqual,
} from "../model/valueParsing";

describe("valueParsing", () => {
    it("rejects arrays in isRecord", () => {
        expect(isRecord({})).toBe(true);
        expect(isRecord({ a: 1 })).toBe(true);
        expect(isRecord([])).toBe(false);
        expect(isRecord(null)).toBe(false);
        expect(isRecord("str")).toBe(false);
    });

    it("parses strings and timestamps safely", () => {
        expect(parseString("  hello  ")).toBe("hello");
        expect(parseString("   ")).toBeNull();
        expect(parseTimestampMs(1700000000000)).toBe(1700000000000);
        expect(parseTimestampMs(-1)).toBeNull();
        expect(parseTimestampMs("2026-06-01T00:00:00Z")).toBe(Date.parse("2026-06-01T00:00:00Z"));
    });

    it("compares strings in constant time", () => {
        expect(timingSafeEqual("secret-123", "secret-123")).toBe(true);
        expect(timingSafeEqual("secret-123", "secret-124")).toBe(false);
        expect(timingSafeEqual("short", "much-longer")).toBe(false);
    });

    it("formats errors cleanly", () => {
        expect(formatErrorMessage(new Error("  boom  "))).toBe("boom");
        expect(formatErrorMessage("string failure")).toBe("string failure");
        expect(formatErrorMessage(null)).toBe("Unknown error");
    });
});

describe("http/cors", () => {
    const originalClientOrigin = process.env.CLIENT_ORIGIN;
    const originalExtOrigins = process.env.SAPO_EXTENSION_ORIGINS;
    const chromeOrigin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const firefoxOrigin = "moz-extension://12345678-1234-4321-aaaa-123456789abc";

    beforeEach(() => {
        delete process.env.CLIENT_ORIGIN;
        delete process.env.SAPO_EXTENSION_ORIGINS;
    });

    afterEach(() => {
        if (originalClientOrigin === undefined) {
            delete process.env.CLIENT_ORIGIN;
        } else {
            process.env.CLIENT_ORIGIN = originalClientOrigin;
        }
        if (originalExtOrigins === undefined) {
            delete process.env.SAPO_EXTENSION_ORIGINS;
        } else {
            process.env.SAPO_EXTENSION_ORIGINS = originalExtOrigins;
        }
    });

    it("fails closed when CLIENT_ORIGIN is unset and normalizes trailing slashes", () => {
        const req = new Request(`https://app.convex.site${HTTP_ROUTES.SAPOPINGUINO_TRANSLATE}`, {
            headers: { Origin: "https://sapo.surf" },
        });
        expect(isAllowedCorsRequest(req)).toBe(false);

        process.env.CLIENT_ORIGIN = "https://sapo.surf/, https://www.sapo.surf/";
        expect(getAllowedCorsOrigin(req)).toBe("https://sapo.surf");
        const headers = buildCorsResponseHeaders(req, { allowedMethods: "POST, OPTIONS" });
        expect(headers.get("Access-Control-Allow-Origin")).toBe("https://sapo.surf");
    });

    it.each([chromeOrigin, firefoxOrigin])("scopes %s strictly to allowed AI routes", (origin) => {
        const request = (path: string) =>
            new Request(`https://app.convex.site${path}`, { headers: { Origin: origin } });

        process.env.SAPO_EXTENSION_ORIGINS = origin === chromeOrigin ? firefoxOrigin : chromeOrigin;
        expect(isAllowedCorsRequest(request(HTTP_ROUTES.SAPOPINGUINO_TRANSLATE))).toBe(false);

        process.env.SAPO_EXTENSION_ORIGINS = `${chromeOrigin}, ${firefoxOrigin}/`;
        for (const path of [HTTP_ROUTES.SAPOPINGUINO_TRANSLATE, HTTP_ROUTES.SAPOPINGUINO_RESPELL]) {
            expect(getAllowedCorsOrigin(request(path))).toBe(origin);
        }
        expect(isAllowedCorsRequest(request(HTTP_ROUTES.SUBSCRIPTION_RECONCILIATION))).toBe(false);
    });

    it.each(["moz-extension://selection@sapo.surf", "moz-extension://*", `${firefoxOrigin}/page`])(
        "rejects malformed Firefox origins even when configured: %s",
        (origin) => {
            process.env.SAPO_EXTENSION_ORIGINS = origin;
            const request = new Request(`https://app.convex.site${HTTP_ROUTES.SAPOPINGUINO_RESPELL}`, {
                headers: { Origin: origin },
            });
            expect(isAllowedCorsRequest(request)).toBe(false);
        }
    );
});

describe("http/requestBody", () => {
    it("enforces strict Content-Length and streaming byte limits", async () => {
        const oversizedHeaderReq = new Request("https://example.com", {
            method: "POST",
            headers: { "content-length": "999" },
            body: "small",
        });
        expect(await readBoundedRequestText(oversizedHeaderReq, 100)).toEqual({
            ok: false,
            status: 413,
        });

        const oversizedStreamReq = new Request("https://example.com", {
            method: "POST",
            body: "a".repeat(200),
        });
        expect(await readBoundedRequestText(oversizedStreamReq, 100)).toEqual({
            ok: false,
            status: 413,
        });

        const validJsonReq = new Request("https://example.com", {
            method: "POST",
            headers: { "content-length": "   " },
            body: JSON.stringify({ hello: "world" }),
        });
        expect(await readBoundedJsonRequestBody(validJsonReq, { maxBytes: 100 })).toEqual({
            ok: true,
            body: { hello: "world" },
        });
    });
});
