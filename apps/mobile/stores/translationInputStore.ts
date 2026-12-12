import { create } from "zustand";

type TranslationInputStoreState = {
    text: string;
    characterCount: number;
    hasText: boolean;

    setText: (text: string, characterCount: number) => void;
    reset: () => void;
};

const useTranslationInputStore = create<TranslationInputStoreState>((set) => ({
    text: "",
    characterCount: 0,
    hasText: false,
    setText: (text: string, characterCount: number) => {
        set({ text, characterCount, hasText: text.trim().length > 0 });
    },
    reset: () => {
        set({ text: "", characterCount: 0, hasText: false });
    },
}));

export default useTranslationInputStore;
