import { Resend } from "@convex-dev/resend";
import { components } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { readBoundedRequestText } from "./http/requestBody";
import { parseString } from "./valueParsing";

const EMAIL_FROM = "S A P O <donotreply@sapo.surf>";
const MAX_RESEND_WEBHOOK_BYTES = 256 * 1024;

export function getEmailTestMode(): boolean {
    const rawValue = process.env.EMAIL_TEST_MODE?.trim().toLowerCase();
    if (!rawValue || rawValue === "false") {
        return false;
    }
    if (rawValue === "true") {
        return true;
    }

    throw new Error(`Invalid EMAIL_TEST_MODE: expected "true" or "false", received "${rawValue}"`);
}

function getResendClient(webhookSecret?: string): Resend {
    const apiKey = parseString(process.env.RESEND_API_KEY);
    return new Resend(components.resend, {
        ...(apiKey ? { apiKey } : {}),
        ...(webhookSecret ? { webhookSecret } : {}),
        testMode: getEmailTestMode(),
    });
}

export async function handleResendWebhook(ctx: ActionCtx, request: Request): Promise<Response> {
    const webhookSecret = parseString(process.env.RESEND_WEBHOOK_SECRET);
    if (!webhookSecret) {
        throw new Error("Missing RESEND_WEBHOOK_SECRET environment variable");
    }

    const client = getResendClient(webhookSecret);
    const bodyResult = await readBoundedRequestText(request, MAX_RESEND_WEBHOOK_BYTES);
    if (!bodyResult.ok) {
        return new Response(
            bodyResult.status === 413 ? "Payload Too Large" : "Bad Request",
            { status: bodyResult.status }
        );
    }

    const boundedRequest = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: bodyResult.text,
    });

    try {
        return await client.handleResendEventWebhook(ctx, boundedRequest);
    } catch (error) {
        const message = error instanceof Error ? error.message.toLowerCase() : "";
        if (
            message.includes("signature") ||
            message.includes("svix") ||
            message.includes("timestamp") ||
            message.includes("header")
        ) {
            console.warn("Rejected Resend webhook signature:", error);
            return new Response("Invalid webhook signature", { status: 400 });
        }
        throw error;
    }
}

export async function sendAccountDeletionVerificationEmail(
    ctx: ActionCtx,
    to: string,
    url: string
) {
    return getResendClient().sendEmail(ctx, {
        from: EMAIL_FROM,
        to,
        subject: "Verify Account Deletion",
        template: {
            id: "verify_account_deletion",
            variables: { URL: url },
        },
    });
}
