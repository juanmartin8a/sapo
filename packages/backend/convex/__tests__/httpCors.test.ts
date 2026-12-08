import { afterEach, describe, expect, it } from "@jest/globals";

import { buildCorsResponseHeaders, isAllowedCorsRequest } from "../model/http/cors";
import { HTTP_ROUTES } from "../constants/http";

const originalEnv = process.env;

function headersFor(request: Request) {
    return buildCorsResponseHeaders(request, {
        contentType: "application/json",
        allowedMethods: "POST, OPTIONS",
    });
}

describe("HTTP CORS headers", () => {
    afterEach(() => {
        process.env = originalEnv;
    });

    it("allows configured browser origins", () => {
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: "https://app.example.com",
            NODE_ENV: "production",
        };

        const headers = headersFor(
            new Request("https://api.example.com", {
                headers: {
                    Origin: "https://app.example.com",
                },
            })
        );

        expect(headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");
    });

    it("fails closed for browser origins in production when unconfigured", () => {
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: undefined,
            NODE_ENV: "production",
            CONVEX_DEPLOYMENT: "prod:example",
        };

        const headers = headersFor(
            new Request("https://api.example.com", {
                headers: {
                    Origin: "https://evil.example.com",
                },
            })
        );

        expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
        expect(
            isAllowedCorsRequest(
                new Request("https://api.example.com", {
                    headers: {
                        Origin: "https://evil.example.com",
                    },
                })
            )
        ).toBe(false);
    });

    it("fails closed for browser origins outside production too", () => {
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: undefined,
            NODE_ENV: "development",
            CONVEX_DEPLOYMENT: "dev:example",
        };

        const request = new Request("https://api.example.com", {
            headers: {
                Origin: "https://app.example.com",
            },
        });
        const headers = headersFor(request);

        expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
        expect(isAllowedCorsRequest(request)).toBe(false);
    });

    it("does not require CORS for native no-origin requests", () => {
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: undefined,
            NODE_ENV: "production",
            CONVEX_DEPLOYMENT: "prod:example",
        };

        const headers = headersFor(new Request("https://api.example.com"));

        expect(headers.has("Access-Control-Allow-Origin")).toBe(false);
        expect(headers.get("Access-Control-Allow-Methods")).toBe("POST, OPTIONS");
        expect(isAllowedCorsRequest(new Request("https://api.example.com"))).toBe(true);
    });

    it.each([HTTP_ROUTES.SAPOPINGUINO_TRANSLATE, HTTP_ROUTES.SAPOPINGUINO_RESPELL])(
        "accepts exact configured Chrome extension origins for %s",
        (path) => {
            const origin = `chrome-extension://${"a".repeat(32)}`;
            process.env = {
                ...originalEnv,
                CLIENT_ORIGIN: undefined,
                SAPO_EXTENSION_ORIGINS: `chrome-extension://${"b".repeat(32)}, ${origin}`,
            };
            for (const method of ["OPTIONS", "POST"]) {
                const request = new Request(`https://api.example.com${path}`, {
                    method,
                    headers: { Origin: origin },
                });
                expect(isAllowedCorsRequest(request)).toBe(true);
                expect(headersFor(request).get("Access-Control-Allow-Origin")).toBe(origin);
            }
        }
    );

    it("rejects other extension origins and keeps the allowlist scoped to translation and respelling", () => {
        const origin = `chrome-extension://${"a".repeat(32)}`;
        const otherExtension = `chrome-extension://${"b".repeat(32)}`;
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: undefined,
            SAPO_EXTENSION_ORIGINS: `${origin}, chrome-extension://*, https://other.example`,
        };
        for (const [path, requestOrigin] of [
            [HTTP_ROUTES.SAPOPINGUINO_TRANSLATE, otherExtension],
            [HTTP_ROUTES.SAPOPINGUINO_TRANSLATE, "https://other.example"],
            [HTTP_ROUTES.SUBSCRIPTION_RECONCILIATION, origin],
        ]) {
            const request = new Request(`https://api.example.com${path}`, {
                headers: { Origin: requestOrigin },
            });
            expect(isAllowedCorsRequest(request)).toBe(false);
            expect(headersFor(request).has("Access-Control-Allow-Origin")).toBe(false);
        }
    });
});
