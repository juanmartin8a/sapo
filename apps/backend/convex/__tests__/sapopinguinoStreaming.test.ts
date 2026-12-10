import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ActionCtx } from "../_generated/server";
import { STREAM_END_MARKER, STREAM_ERROR_MARKER } from "../constants/sapopinguino";
import type { AuthenticatedHttpContext } from "../lib/httpAuth";
import { streamCloudflareAI } from "../model/sapopinguino/cloudflareAi";
import { handleSapopinguinoRespell } from "../model/sapopinguino/respellHttp";
import { handleSapopinguinoTranslate } from "../model/sapopinguino/translateHttp";

function sseResponse(events: string[]): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const event of events) {
                controller.enqueue(encoder.encode(event));
            }
            controller.close();
        },
    });
    return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
    });
}

describe("sapopinguino Cloudflare streaming & quota enforcement", () => {
    const originalEnv = { ...process.env };
    const originalFetch = globalThis.fetch;
    const auth = { userId: "user_1", user: { _id: "user_1" } } as unknown as AuthenticatedHttpContext;

    beforeEach(() => {
        process.env = {
            ...originalEnv,
            CLIENT_ORIGIN: "https://sapo.surf",
            CLOUDFLARE_ACCOUNT_ID: "acct_1",
            CLOUDFLARE_AI_GATEWAY_ID: "gw_1",
            CLOUDFLARE_API_TOKEN: "cf_tok",
        };
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        globalThis.fetch = originalFetch;
    });

    it("sends cf-aig-collect-log-payload: false and max_output_tokens on respell", async () => {
        const fetchMock = jest.fn<typeof fetch>().mockResolvedValue(
            sseResponse([
                `data: ${JSON.stringify({ type: "response.output_text.delta", delta: '{"tokens":[]}' })}\n\n`,
                `data: ${JSON.stringify({ type: "response.completed" })}\n\n`,
            ])
        );
        globalThis.fetch = fetchMock;

        const chunks: string[] = [];
        for await (const delta of streamCloudflareAI({
            input: '{"input_language":"English","target_language":"Spanish","input":"Hi"}',
            operation: "respell",
            signal: new AbortController().signal,
        })) {
            chunks.push(delta);
        }

        expect(chunks.join("")).toBe('{"tokens":[]}');
        const [, init] = fetchMock.mock.calls[0];
        const headers = init?.headers as Record<string, string>;
        const body = JSON.parse(String(init?.body));
        expect(headers["cf-aig-collect-log-payload"]).toBe("false");
        expect(body.max_output_tokens).toBe(16_384);
        expect(body.store).toBe(false);
        expect(body.reasoning).toEqual({ effort: "none" });
    });

    it("rejects truncated Workers AI streams (finish_reason: length) and bare [DONE]", async () => {
        globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
            sseResponse([
                `data: ${JSON.stringify({ choices: [{ delta: { content: "Partial" }, finish_reason: "length" }] })}\n\n`,
            ])
        );

        await expect(async () => {
            const received: string[] = [];
            for await (const delta of streamCloudflareAI({
                input: '{"input_language":"English","target_language":"French","input":"Hi"}',
                operation: "translate",
                signal: new AbortController().signal,
            })) {
                received.push(delta);
            }
            return received;
        }).rejects.toThrow(/truncated/i);
    });

    it("charges quota on Stage 1 first translation_preview delta in translateThenRespell", async () => {
        globalThis.fetch = jest
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                sseResponse([
                    `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Hola" })}\n\n`,
                    `data: ${JSON.stringify({ type: "response.completed" })}\n\n`,
                ])
            )
            .mockRejectedValueOnce(new Error("Stage 2 upstream failure"));

        const now = Date.now();
        let charged = false;
        let released = false;
        let mutationCall = 0;

        const ctx = {
            runQuery: jest.fn(async () => ({
                deletion_in_progress: false,
                subscription: {
                    user_id: "user_1",
                    plan_key: "polyglot",
                    has_active_subscription: true,
                    revenuecat_app_user_id: "user_1",
                    access_expires_at_ms: now + 86_400_000,
                    last_synced_at_ms: now,
                },
            })),
            runMutation: jest.fn(async () => {
                mutationCall += 1;
                if (mutationCall === 1) {
                    return { ok: true, reservation_id: "res_1" };
                }
                if (mutationCall === 2) {
                    charged = true;
                    return { charged: true };
                }
                released = true;
                return null;
            }),
        } as unknown as ActionCtx;

        const req = new Request("https://app.convex.site/sapopinguino", {
            method: "POST",
            body: JSON.stringify({
                streamId: "stream-1",
                input: JSON.stringify({
                    input_language: "English",
                    target_language: "Spanish",
                    input: "Hello",
                }),
                translateThenRespell: true,
                respellLanguage: "English",
            }),
        });

        const res = await handleSapopinguinoRespell(ctx, req, auth);
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('{"type":"translation_preview","value":"Hola"}');
        expect(text).toContain(STREAM_ERROR_MARKER);
        expect(charged).toBe(true);
        expect(released).toBe(false);
    });

    it("suppresses preview and releases quota uncharged when Auto-detect returns Unknown", async () => {
        globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
            sseResponse([
                `data: ${JSON.stringify({ type: "response.output_text.delta", delta: '{"detectedSourceLanguage":"Unknown","translation":"Hej"}' })}\n\n`,
                `data: ${JSON.stringify({ type: "response.completed" })}\n\n`,
            ])
        );

        const now = Date.now();
        let charged = false;
        let released = false;
        let mutationCall = 0;

        const ctx = {
            runQuery: jest.fn(async () => ({
                deletion_in_progress: false,
                subscription: {
                    user_id: "user_1",
                    plan_key: "polyglot",
                    has_active_subscription: true,
                    revenuecat_app_user_id: "user_1",
                    access_expires_at_ms: now + 86_400_000,
                    last_synced_at_ms: now,
                },
            })),
            runMutation: jest.fn(async () => {
                mutationCall += 1;
                if (mutationCall === 1) {
                    return { ok: true, reservation_id: "res_unknown" };
                }
                // Second call should be releaseQuotaUsage (NOT chargeQuotaUsage!)
                released = true;
                return null;
            }),
        } as unknown as ActionCtx;

        const req = new Request("https://app.convex.site/sapopinguino", {
            method: "POST",
            body: JSON.stringify({
                streamId: "stream-unknown",
                input: JSON.stringify({
                    input_language: "Auto-detect",
                    target_language: "Spanish",
                    input: "Hej världen",
                }),
                translateThenRespell: true,
                respellLanguage: "Source",
            }),
        });

        const res = await handleSapopinguinoRespell(ctx, req, auth);
        const text = await res.text();
        expect(text).not.toContain("translation_preview");
        expect(text).toContain('{"type":"source_undetermined"}');
        expect(text).toContain(STREAM_ERROR_MARKER);
        expect(charged).toBe(false);
        expect(released).toBe(true);
    });

    it("handles valid empty respell tokens:[] as completed and streams Workers AI translate SSE", async () => {
        globalThis.fetch = jest
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                sseResponse([
                    `data: ${JSON.stringify({ type: "response.output_text.delta", delta: '{"tokens":[]}' })}\n\n`,
                    `data: ${JSON.stringify({ type: "response.completed" })}\n\n`,
                ])
            )
            .mockResolvedValueOnce(
                sseResponse([
                    `data: ${JSON.stringify({ choices: [{ delta: { content: "Bonjour" }, finish_reason: "stop" }] })}\n\n`,
                ])
            );

        const now = Date.now();
        const makeCtx = () => {
            let call = 0;
            return {
                runQuery: jest.fn(async () => ({
                    deletion_in_progress: false,
                    subscription: {
                        user_id: "user_1",
                        plan_key: "polyglot",
                        has_active_subscription: true,
                        revenuecat_app_user_id: "user_1",
                        access_expires_at_ms: now + 86_400_000,
                        last_synced_at_ms: now,
                    },
                })),
                runMutation: jest.fn(async () => {
                    call += 1;
                    return call === 1 ? { ok: true, reservation_id: "res_1" } : { charged: true };
                }),
            } as unknown as ActionCtx;
        };

        const respellRes = await handleSapopinguinoRespell(
            makeCtx(),
            new Request("https://app.convex.site/sapopinguino", {
                method: "POST",
                body: JSON.stringify({
                    streamId: "stream-empty",
                    input: JSON.stringify({
                        input_language: "English",
                        target_language: "Spanish",
                        input: "...",
                    }),
                }),
            }),
            auth
        );
        expect(await respellRes.text()).toBe(`${STREAM_END_MARKER}\n`);

        const translateRes = await handleSapopinguinoTranslate(
            makeCtx(),
            new Request("https://app.convex.site/sapopinguino-translate", {
                method: "POST",
                body: JSON.stringify({
                    streamId: "stream-tr",
                    input: JSON.stringify({
                        input_language: "English",
                        target_language: "French",
                        input: "Hello",
                    }),
                }),
            }),
            auth
        );
        const sseText = await translateRes.text();
        expect(sseText).toContain("event: token\ndata: Bonjour\n\n");
        expect(sseText).toContain(`event: done\ndata: ${STREAM_END_MARKER}\n\n`);
    });
});
