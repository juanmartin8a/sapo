import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { readBoundedRequestText } from "../http/requestBody";
import { isRecord, parseString, timingSafeEqual } from "../valueParsing";
import {
    isRevenueCatEnvironmentAllowedForUser,
    parseRevenueCatEnvironment,
    type RevenueCatEnvironment,
} from "./config";

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;
const MAX_WEBHOOK_TARGET_USER_IDS = 100;
const HMAC_REPLAY_TOLERANCE_SECONDS = 5 * 60;
const ANONYMOUS_RC_PREFIX = "$RCAnonymousID:";

type ParsedRevenueCatWebhook = {
    event_id: string;
    event_type: string;
    environment: RevenueCatEnvironment;
    target_user_ids: string[];
};

function normalizeBearerToken(value: string): string {
    return value.trim().replace(/^Bearer\s+/i, "").trim();
}

function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyRevenueCatHmacSignature(
    signatureHeader: string,
    rawBody: string,
    secret: string,
    nowSeconds = Math.floor(Date.now() / 1000)
): Promise<boolean> {
    const parts = signatureHeader.split(",").map((part) => part.trim());
    let timestamp: string | null = null;
    const signatureHexCandidates: string[] = [];

    for (const part of parts) {
        if (part.startsWith("t=")) {
            timestamp = part.slice(2).trim();
        } else if (part.startsWith("v1=")) {
            const candidate = part.slice(3).trim().toLowerCase();
            if (/^[0-9a-f]{64}$/.test(candidate)) {
                signatureHexCandidates.push(candidate);
            }
        }
    }

    if (!timestamp || !/^\d+$/.test(timestamp) || signatureHexCandidates.length === 0) {
        return false;
    }

    const parsedTimestamp = Number(timestamp);
    if (Math.abs(nowSeconds - parsedTimestamp) > HMAC_REPLAY_TOLERANCE_SECONDS) {
        return false;
    }

    const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const mac = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${timestamp}.${rawBody}`)
    );
    const expectedHex = bytesToHex(new Uint8Array(mac));
    return signatureHexCandidates.some((candidate) => timingSafeEqual(candidate, expectedHex));
}

export async function isAuthorizedRevenueCatWebhook(
    request: Request,
    rawBody: string
): Promise<boolean> {
    const expectedBearer = parseString(process.env.REVENUECAT_WEBHOOK_AUTH_SECRET);
    const expectedHmac = parseString(process.env.REVENUECAT_WEBHOOK_SIGNING_SECRET);

    if (!expectedBearer && !expectedHmac) {
        return false;
    }

    if (expectedBearer) {
        const authHeader = parseString(request.headers.get("authorization"));
        if (
            !authHeader ||
            !timingSafeEqual(normalizeBearerToken(authHeader), normalizeBearerToken(expectedBearer))
        ) {
            return false;
        }
    }

    if (expectedHmac) {
        const signatureHeader = parseString(
            request.headers.get("x-revenuecat-webhook-signature")
        );
        if (!signatureHeader) {
            return false;
        }
        const hmacOk = await verifyRevenueCatHmacSignature(signatureHeader, rawBody, expectedHmac);
        if (!hmacOk) {
            return false;
        }
    }

    return true;
}

function collectNonAnonymousUserIds(event: Record<string, unknown>): string[] {
    const ids = new Set<string>();
    const addCandidate = (value: unknown) => {
        if (ids.size >= MAX_WEBHOOK_TARGET_USER_IDS) {
            return;
        }
        const id = parseString(value);
        if (id && !id.startsWith(ANONYMOUS_RC_PREFIX)) {
            ids.add(id);
        }
    };

    addCandidate(event.app_user_id);
    addCandidate(event.original_app_user_id);

    for (const field of ["transferred_from", "transferred_to", "aliases"] as const) {
        const list = event[field];
        if (Array.isArray(list)) {
            for (const entry of list) {
                addCandidate(entry);
            }
        }
    }

    return Array.from(ids);
}

export function parseRevenueCatWebhookPayload(rawPayload: unknown): ParsedRevenueCatWebhook | null {
    if (!isRecord(rawPayload) || !isRecord(rawPayload.event)) {
        return null;
    }

    const event = rawPayload.event;
    const eventId = parseString(event.id);
    const eventType = parseString(event.type)?.toUpperCase();
    const environment = parseRevenueCatEnvironment(event.environment);

    if (!eventId || !eventType || !environment) {
        return null;
    }

    return {
        event_id: eventId,
        event_type: eventType,
        environment,
        target_user_ids: collectNonAnonymousUserIds(event),
    };
}

export async function handleRevenueCatWebhook(
    ctx: ActionCtx,
    request: Request
): Promise<Response> {
    const bodyResult = await readBoundedRequestText(request, MAX_WEBHOOK_BODY_BYTES);
    if (!bodyResult.ok) {
        return new Response(
            JSON.stringify({ error: bodyResult.status === 413 ? "payload_too_large" : "invalid_body" }),
            { status: bodyResult.status, headers: { "Content-Type": "application/json" } }
        );
    }

    if (!(await isAuthorizedRevenueCatWebhook(request, bodyResult.text))) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
        });
    }

    let rawJson: unknown;
    try {
        rawJson = JSON.parse(bodyResult.text);
    } catch {
        return new Response(JSON.stringify({ error: "invalid_json" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
        });
    }

    const parsed = parseRevenueCatWebhookPayload(rawJson);
    if (!parsed) {
        return new Response(JSON.stringify({ error: "invalid_webhook_payload" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
        });
    }

    const allowedUserIds = parsed.target_user_ids.filter((userId) =>
        isRevenueCatEnvironmentAllowedForUser(parsed.environment, userId)
    );

    if (allowedUserIds.length === 0) {
        return new Response(JSON.stringify({ ok: true, status: "ignored" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    }

    const ingested = await ctx.runMutation(internal.subscriptions.ingestAndEnqueueWebhookEvent, {
        event_id: parsed.event_id,
        event_type: parsed.event_type,
        environment: parsed.environment,
        target_user_ids: allowedUserIds,
    });

    return new Response(JSON.stringify({ ok: true, status: ingested.status }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });
}
