import { create } from "zustand";

import useTranslateButtonStore from "@/stores/translateButtonStore";

type PagerStoreState = {
    singleScreen: boolean;
    setSingleScreen: (enabled: boolean) => void;
    // Page index position (source of truth).
    pos: number;
    // Target page index used to animate HomePager; onPageSelected updates `pos`.
    newPos: number;
    setPos: (pos: number) => void;
    goToPage: (pos: number) => void;
};

function syncIdleButtonForPage(pos: number) {
    const { state, switchState } = useTranslateButtonStore.getState();
    if (pos === 1 && state === "next") {
        switchState("repeat");
    } else if (pos !== 1 && state === "repeat") {
        switchState("next");
    }
}

const usePagerStore = create<PagerStoreState>((set, get) => ({
    singleScreen: false,
    setSingleScreen: (singleScreen) => {
        const { singleScreen: currentSingleScreen, pos } = get();
        if (currentSingleScreen === singleScreen) {
            return;
        }
        if (pos !== 0) {
            syncIdleButtonForPage(0);
        }
        set({ singleScreen, pos: 0, newPos: 0 });
    },
    pos: 0,
    newPos: 0,
    setPos: (pos) => {
        if (get().singleScreen && pos !== 0) {
            return;
        }
        const { pos: currentPos, newPos: currentNewPos } = get();
        if (currentPos !== pos || currentNewPos !== pos) {
            if (currentPos !== pos) {
                syncIdleButtonForPage(pos);
            }
            set({ pos, newPos: pos });
        }
    },
    goToPage: (pos) => {
        if (get().singleScreen && pos !== 0) {
            return;
        }
        if (get().pos !== pos) {
            set({ newPos: pos });
        }
    },
}));

export default usePagerStore;
