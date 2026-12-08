import { expect, test } from "bun:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { transformLocal } from "../src/local";
import type { TransformProgress } from "../src/messages";

const request: TranslationRequest = {
    input: "Nos vemos mañana.",
    inputLanguage: "Auto-detect",
    targetLanguage: "English",
    operation: "respell",
    translateThenRespell: true,
    respellLanguage: "Source",
};

test("a local combined result keeps the translation preview separate from the page edit", async () => {
    const progress: TransformProgress[] = [];
    const result = await transformLocal(
        request,
        async ({ input }, _signal, onText) => {
            if (input === request.input) {
                expect(onText).toBeUndefined();
                return '{"translation":"See you tomorrow.","detectedSourceLanguage":"Spanish"}';
            }
            expect(input).toBe("See you tomorrow.");
            expect(progress).toEqual([{ type: "preview", value: "See you tomorrow." }]);
            onText?.("Sí yu");
            onText?.(" tumóro.");
            return "Sí yu tumóro.";
        },
        new AbortController().signal,
        (chunk) => progress.push(chunk),
    );
    expect(result).toEqual({ preview: "See you tomorrow.", output: "Sí yu tumóro." });
    expect(progress).toEqual([
        { type: "preview", value: "See you tomorrow." },
        { type: "output", value: "Sí yu" },
        { type: "output", value: " tumóro." },
    ]);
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
            ({ type }) => {
                if (type === "preview") controller.abort(new Error("Stopped"));
            },
        ),
    ).rejects.toThrow("Stopped");
    expect(stages).toBe(1);
});
