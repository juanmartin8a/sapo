import type { TranslationStreamArguments } from "./translation-stream";

export interface TranslationRequest {
    operation: TranslationStreamArguments["operation"];
    inputLanguage: string;
    targetLanguage: string;
    input: string;
    translateThenRespell: boolean;
    respellLanguage: string;
}
