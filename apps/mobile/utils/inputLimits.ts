import { DEFAULT_SUBSCRIPTION_PLAN_LIMITS } from "@sapo/backend/constants/subscriptions";
import { LOCAL_TRANSLATION_INPUT_LIMIT } from "@/constants/localModels";
import type { TransformationOperation } from "@/constants/subscription";

export function getInputLimit(
    operation: TransformationOperation,
    hasActiveSubscription: boolean | null,
    isLocalTranslation = false,
) {
    if (operation === "translate" && isLocalTranslation) {
        return LOCAL_TRANSLATION_INPUT_LIMIT;
    }

    if (hasActiveSubscription !== true) {
        return null;
    }

    return operation === "respell"
        ? DEFAULT_SUBSCRIPTION_PLAN_LIMITS.polyglot.respell_input_char_limit
        : DEFAULT_SUBSCRIPTION_PLAN_LIMITS.polyglot.translate_input_char_limit;
}

export function getCharacterCount(text: string) {
    let count = 0;

    for (let index = 0; index < text.length; index += 1) {
        const codeUnit = text.charCodeAt(index);

        if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && index + 1 < text.length) {
            const nextCodeUnit = text.charCodeAt(index + 1);

            if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
                index += 1;
            }
        }

        count += 1;
    }

    return count;
}
