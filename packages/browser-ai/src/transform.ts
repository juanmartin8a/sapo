import { AUTO_DETECT_LANGUAGE_LABEL } from "@sapo/client-core/constants/languages";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { TranslationStreamToken } from "@sapo/client-core/translation-stream";
import { LOCAL_INPUT_LIMIT } from "./config";
import {
    localRespellPrompt,
    localTranslationPrompt,
    parseDetectedTranslation,
    type LocalPrompt,
} from "./prompt";

const SPOKEN_TEXT = /[\p{L}\p{N}]/u;
const SOURCE_UNDETERMINED_MESSAGE =
    "Couldn’t determine the source language. Choose a Source or Respell language.";

export type LocalGenerate = (
    prompt: LocalPrompt,
    signal: AbortSignal,
    onText?: (text: string) => void,
) => Promise<string>;

function checkInputLimit(input: string) {
    if (input.length <= LOCAL_INPUT_LIMIT) return;
    const codePoints = input[Symbol.iterator]();
    for (let count = 0; count <= LOCAL_INPUT_LIMIT; count++) {
        if (codePoints.next().done) return;
    }
    throw new Error(
        `Local requests support up to ${LOCAL_INPUT_LIMIT.toLocaleString()} characters.`,
    );
}

export async function runLocalTransformation(
    request: TranslationRequest,
    generate: LocalGenerate,
    signal: AbortSignal,
    onToken: (token: TranslationStreamToken) => void,
) {
    signal.throwIfAborted();
    checkInputLimit(request.input);

    if (request.operation === "translate") {
        await generate(localTranslationPrompt(request), signal, (value) =>
            onToken({ type: "translate", value }),
        );
        return;
    }

    let respellInput = request.input;
    let respellSource = request.inputLanguage;
    let respellTarget = request.targetLanguage;
    if (request.translateThenRespell) {
        respellSource = request.targetLanguage;
        respellTarget =
            request.respellLanguage === "Source" ? request.inputLanguage : request.respellLanguage;
        const onPreview = (value: string) => onToken({ type: "translation_preview", value });
        if (respellTarget === AUTO_DETECT_LANGUAGE_LABEL) {
            if (!/\p{L}/u.test(request.input)) throw new Error(SOURCE_UNDETERMINED_MESSAGE);

            const output = await generate(localTranslationPrompt(request, true), signal);
            signal.throwIfAborted();
            const detected = parseDetectedTranslation(output);
            if (!detected.sourceLanguage) throw new Error(SOURCE_UNDETERMINED_MESSAGE);
            respellInput = detected.translation;
            respellTarget = detected.sourceLanguage;
            onPreview(respellInput);
        } else if (
            request.inputLanguage === request.targetLanguage ||
            !SPOKEN_TEXT.test(request.input)
        ) {
            onPreview(respellInput);
        } else {
            respellInput = await generate(localTranslationPrompt(request), signal, onPreview);
        }
    }

    signal.throwIfAborted();
    if (respellSource === respellTarget || !SPOKEN_TEXT.test(respellInput)) {
        onToken({ type: "respell_text", value: respellInput });
        return;
    }
    await generate(
        localRespellPrompt(respellInput, respellSource, respellTarget),
        signal,
        (value) => onToken({ type: "respell_text", value }),
    );
}
