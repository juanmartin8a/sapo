import assert from "node:assert/strict";
import { test } from "node:test";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { transformLocal } from "../src/lib/local.ts";
import type { TransformProgress } from "../src/types/messages.ts";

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
                assert.equal(onText, undefined);
                return '{"translation":"See you tomorrow.","detectedSourceLanguage":"Spanish"}';
            }
            assert.equal(input, "See you tomorrow.");
            assert.deepEqual(progress, [{ type: "preview", value: "See you tomorrow." }]);
            onText?.("Sí yu");
            onText?.(" tumóro.");
            return "Sí yu tumóro.";
        },
        new AbortController().signal,
        (chunk) => progress.push(chunk),
    );
    assert.deepEqual(result, { preview: "See you tomorrow.", output: "Sí yu tumóro." });
    assert.deepEqual(progress, [
        { type: "preview", value: "See you tomorrow." },
        { type: "output", value: "Sí yu" },
        { type: "output", value: " tumóro." },
    ]);
});

test("stopping at the translation preview cancels the respelling stage", async () => {
    const controller = new AbortController();
    let stages = 0;
    await assert.rejects(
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
        /Stopped/,
    );
    assert.equal(stages, 1);
});
