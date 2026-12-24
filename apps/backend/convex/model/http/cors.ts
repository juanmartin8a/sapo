import { HTTP_ROUTES } from "../../constants/http";
import { parseString } from "../valueParsing";

type CorsHeadersOptions = {
    contentType?: string;
    cacheControl?: string;
    allowedMethods: string;
    extraHeaders?: Record<string, string>;
};

const EXTENSION_ORIGIN_PATTERN =
    /^(?:chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;

function normalizeOrigin(origin: string): string {
    return origin.trim().replace(/\/+$/, "");
}

function parseConfiguredOrigins(rawValue: string | undefined): string[] {
    const value = parseString(rawValue);
    if (!value) {
        return [];
    }

    return value
        .split(",")
        .map(normalizeOrigin)
        .filter((origin) => origin.length > 0);
}

export function getAllowedCorsOrigin(request: Request): string | null {
    const rawRequestOrigin = request.headers.get("origin");
    if (!rawRequestOrigin) {
        return null;
    }

    const requestOrigin = normalizeOrigin(rawRequestOrigin);
    if (parseConfiguredOrigins(process.env.CLIENT_ORIGIN).includes(requestOrigin)) {
        return requestOrigin;
    }

    if (EXTENSION_ORIGIN_PATTERN.test(requestOrigin)) {
        const path = new URL(request.url).pathname;
        const isAiRoute =
            path === HTTP_ROUTES.SAPOPINGUINO_TRANSLATE ||
            path === HTTP_ROUTES.SAPOPINGUINO_RESPELL;
        if (
            isAiRoute &&
            parseConfiguredOrigins(process.env.SAPO_EXTENSION_ORIGINS).includes(requestOrigin)
        ) {
            return requestOrigin;
        }
    }

    return null;
}

export function isAllowedCorsRequest(request: Request): boolean {
    return !request.headers.get("origin") || getAllowedCorsOrigin(request) !== null;
}

export function buildCorsResponseHeaders(
    request: Request,
    options: CorsHeadersOptions
): Headers {
    const headers = new Headers({
        ...(options.contentType ? { "Content-Type": options.contentType } : {}),
        ...(options.cacheControl ? { "Cache-Control": options.cacheControl } : {}),
        "Access-Control-Allow-Methods": options.allowedMethods,
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        Vary: "Origin",
        ...(options.extraHeaders ?? {}),
    });

    const allowedOrigin = getAllowedCorsOrigin(request);
    if (allowedOrigin) {
        headers.set("Access-Control-Allow-Origin", allowedOrigin);
    }

    return headers;
}
