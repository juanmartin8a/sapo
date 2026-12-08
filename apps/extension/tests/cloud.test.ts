import { afterAll, expect, test } from "bun:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { TransformProgress } from "../src/messages";

const userId = "extension-test-user";
const token =
    Buffer.from('{"alg":"RS256"}').toString("base64url") +
    "." +
    Buffer.from(JSON.stringify({ sub: userId })).toString("base64url") +
    ".signature";
const request: TranslationRequest = {
    input: "Good morning",
    inputLanguage: "English",
    targetLanguage: "Spanish",
    operation: "translate",
    translateThenRespell: false,
    respellLanguage: "Spanish",
};

function stream(data: string) {
    return new Response(data, { headers: { "Content-Type": "text/event-stream" } });
}

function respellStream(tokens: object[]) {
    return new Response(tokens.map((token) => JSON.stringify(token)).join("\n") + "\n<end:)>\n");
}

const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(incoming) {
        switch (new URL(incoming.url).pathname) {
            case "/app/api/auth/get-session":
                return Response.json({ user: { id: userId } });
            case "/app/api/auth/convex/token":
                return Response.json({ token });
            case "/sapopinguino-translate": {
                expect(incoming.headers.get("Authorization")).toBe(`Bearer ${token}`);
                const { input } = JSON.parse((await incoming.json()).input);
                const reply = "event: token\ndata: Buenos días\n\n";
                return stream(
                    input === "incomplete" ? reply : reply + "event: done\ndata: <end:)>\n\n",
                );
            }
            case "/sapopinguino": {
                const payload = await incoming.json();
                if (payload.translateThenRespell) {
                    expect(JSON.parse(payload.input).target_language).toBe("French");
                    expect(payload.respellLanguage).toBe("English");
                    return respellStream([
                        { type: "translation_preview", value: "Bon" },
                        { type: "translation_preview", value: "jour" },
                        { type: "respell_start", value: "Starting" },
                        { type: "word", output: "Bohn-zhoor" },
                    ]);
                }
                return respellStream([
                    { type: "word", output: "Gud" },
                    { type: "whitespace", value: " " },
                    { type: "word", output: "mórning" },
                    { type: "punctuation", value: "!" },
                ]);
            }
            default:
                return new Response(null, { status: 404 });
        }
    },
});

Object.assign(globalThis, {
    SAPO_WEBSITE_ORIGIN: server.url.origin,
    SAPO_CONVEX_SITE_ORIGIN: server.url.origin,
});
const { transformOnline } = await import("../src/cloud");

afterAll(() => server.stop(true));

test("online translation accepts the shared client's completion marker", async () => {
    expect(await transformOnline(request, new AbortController())).toEqual({ output: "Buenos días" });
});

test("online respelling assembles words, whitespace, and punctuation", async () => {
    const result = await transformOnline(
        { ...request, operation: "respell" },
        new AbortController(),
    );
    expect(result).toEqual({ output: "Gud mórning!" });
});

test("Translate first sends both languages and keeps only the pronunciation", async () => {
    const progress: TransformProgress[] = [];
    const result = await transformOnline(
        {
            ...request,
            operation: "respell",
            targetLanguage: "French",
            respellLanguage: "English",
            translateThenRespell: true,
        },
        new AbortController(),
        (chunk) => progress.push(chunk),
    );
    expect(result).toEqual({ output: "Bohn-zhoor", preview: "Bonjour" });
    expect(progress).toEqual([
        { type: "preview", value: "Bon" },
        { type: "preview", value: "jour" },
        { type: "output", value: "Bohn-zhoor" },
    ]);
});

test("a partial stream with no completion marker cannot become an edit", async () => {
    await expect(
        transformOnline({ ...request, input: "incomplete" }, new AbortController()),
    ).rejects.toThrow("couldn’t finish");
});

test("cancelling an online request at the preview preserves the cancellation reason", async () => {
    const controller = new AbortController();
    await expect(
        transformOnline(
            {
                ...request,
                operation: "respell",
                targetLanguage: "French",
                respellLanguage: "English",
                translateThenRespell: true,
            },
            controller,
            ({ type }) => {
                if (type === "preview") controller.abort(new Error("Provider changed"));
            },
        ),
    ).rejects.toThrow("Provider changed");
});
