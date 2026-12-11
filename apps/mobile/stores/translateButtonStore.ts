import { create } from "zustand";

export type TranslateButtonState = "next" | "loading" | "stop" | "repeat";

type TranslateButtonStoreState = {
    state: TranslateButtonState;
    switchState: (state: TranslateButtonState) => void;
};

const useTranslateButtonStore = create<TranslateButtonStoreState>((set, get) => ({
    state: "next",
    switchState: (state) => {
        if (get().state === state) {
            return;
        }
        set({ state });
    },
}));

export default useTranslateButtonStore;
