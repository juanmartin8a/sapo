import { create } from "zustand";

import {
    DEFAULT_SOURCE_LANGUAGE_ID,
    DEFAULT_TARGET_LANGUAGE_ID,
    languages,
    languagesPlusAutoDetect,
} from "@sapo/client-core/constants/languages";

type LanguageSelectionStoreState = {
    sourceLanguageId: number;
    targetLanguageId: number;
    respellLanguage: string;
    selectSourceLanguage: (id: number) => void;
    selectTargetLanguage: (id: number) => void;
    selectRespellLanguage: (language: string) => void;
};

export function resolveSelectedLanguages(state: {
    sourceLanguageId: number;
    targetLanguageId: number;
}) {
    const inputLanguage =
        languagesPlusAutoDetect[state.sourceLanguageId as keyof typeof languagesPlusAutoDetect] ??
        languagesPlusAutoDetect[DEFAULT_SOURCE_LANGUAGE_ID];
    const targetLanguage =
        languages[state.targetLanguageId as keyof typeof languages] ??
        languages[DEFAULT_TARGET_LANGUAGE_ID];

    return { inputLanguage, targetLanguage };
}

const useLanguageSelectionStore = create<LanguageSelectionStoreState>((set, get) => ({
    sourceLanguageId: DEFAULT_SOURCE_LANGUAGE_ID,
    targetLanguageId: DEFAULT_TARGET_LANGUAGE_ID,
    respellLanguage: "Source",
    selectSourceLanguage: (sourceLanguageId) => {
        if (get().sourceLanguageId === sourceLanguageId) {
            return;
        }
        set({ sourceLanguageId });
    },
    selectTargetLanguage: (targetLanguageId) => {
        if (get().targetLanguageId === targetLanguageId) {
            return;
        }
        set({ targetLanguageId });
    },
    selectRespellLanguage: (respellLanguage) => {
        if (get().respellLanguage === respellLanguage) {
            return;
        }
        set({ respellLanguage });
    },
}));

export default useLanguageSelectionStore;
