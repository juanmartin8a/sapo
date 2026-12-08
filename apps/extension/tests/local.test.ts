import { expect, test } from "bun:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { transformLocal } from "../src/local";

const request: TranslationRequest = {
    input: "Nos vemos mañana.",
    inputLanguage: "Auto-detect",
    targetLanguage: "English",
    operation: "respell",
    translateThenRespell: true,
    respellLanguage: "Source",
};

test("a local combined result keeps the translation preview separate from the page edit", async () => {
    const preview: string[] = [];
    const result = await transformLocal(
        request,
        async ({ input }, _signal, onText) => {
            if (input === request.input) {
                expect(onText).toBeUndefined();
                return '{"translation":"See you tomorrow.","detectedSourceLanguage":"Spanish"}';
            }
            expect(input).toBe("See you tomorrow.");
            expect(preview).toEqual(["See you tomorrow."]);
            onText?.("Sí yu");
            onText?.(" tumóro.");
            return "Sí yu tumóro.";
        },
        new AbortController().signal,
        (chunk) => preview.push(chunk),
    );
    expect(result).toEqual({ preview: "See you tomorrow.", output: "Sí yu tumóro." });
});

test("stopping at the translation preview cancels the respelling stage", async () => {
    const controller = new AbortController();
    let stages = 0;
    await expect(
        transformLocal(
            { ...request, respellLanguage: "Spanish" },
            async (_prompt, _signal, onText) => {
                stages++;
                onText?.("See you tomorrow.");
                return "See you tomorrow.";
            },
            controller.signal,
            () => controller.abort(new Error("Stopped")),
        ),
    ).rejects.toThrow("Stopped");
    expect(stages).toBe(1);
});
