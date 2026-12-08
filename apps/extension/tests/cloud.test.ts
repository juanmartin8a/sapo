import { afterAll, expect, test } from "bun:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";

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
                    return stream(
                        'event: token\ndata: {"type":"translation_preview","value":"Bonjour"}\n\n' +
                            'event: token\ndata: {"type":"respell_start"}\n\n' +
                            'event: token\ndata: {"type":"word","output":"Bohn-zhoor"}\n\n' +
                            "event: done\ndata: <end:)>\n\n",
                    );
                }
                return stream(
                    'event: token\ndata: {"type":"word","output":"Gud mórning"}\n\nevent: done\ndata: <end:)>\n\n',
                );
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
    expect(await transformOnline(request, new AbortController())).toBe("Buenos días");
});

test("online respelling assembles the pronunciation output", async () => {
    const result = await transformOnline(
        { ...request, operation: "respell" },
        new AbortController(),
    );
    expect(result).toBe("Gud mórning");
});

test("Translate first sends both languages and keeps only the pronunciation", async () => {
    const preview: string[] = [];
    const result = await transformOnline(
        {
            ...request,
            operation: "respell",
            targetLanguage: "French",
            respellLanguage: "English",
            translateThenRespell: true,
        },
        new AbortController(),
        (token) => {
            if (token.type === "translation_preview" && token.value) preview.push(token.value);
        },
    );
    expect(result).toBe("Bohn-zhoor");
    expect(preview).toEqual(["Bonjour"]);
});

test("a partial stream with no completion marker cannot become an edit", async () => {
    await expect(
        transformOnline({ ...request, input: "incomplete" }, new AbortController()),
    ).rejects.toThrow("couldn’t finish");
});
