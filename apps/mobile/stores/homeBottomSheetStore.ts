// Home bottom-sheet flow overview:
// 1. When a sheet is already visible and a different sheet is requested, we set `loading` to true and store the key in
//    `bottomSheetToOpen`. The currently visible sheet compares its key (stored in `bottomSheet`) against `bottomSheetToOpen`.
//    If the keys differ while `loading` is true, the sheet closes itself and triggers `onClose`, which copies
//    `bottomSheetToOpen` into `bottomSheet`. At this stage both keys match, but `loading` stays true.
// 2. A sheet calls `.snapToIndex(0)` once both `bottomSheet` and `bottomSheetToOpen` match its key (or `bottomSheet` is undefined).
//    Once it reaches snap index 0 it calls `bottomSheetOpened()`, which keeps `bottomSheet` as-is, clears `bottomSheetToOpen`,
//    and turns `loading` false.
// 3. If a user interrupts the opening motion before reaching index 0, `loading` would otherwise stay true forever. Each sheet
//    maintains a `didReachInitialSnap` flag that flips to true the first time it reaches index 0 and resets to false on `onClose`.
//    When `onClose` fires while `didReachInitialSnap` is still false, call `bottomSheetClosed(true)` so the store resets.
// 4. When the first sheet opens (no previous sheet on screen), `bottomSheetClosed()` never runs, so `bottomSheet` is still
//    undefined when `bottomSheetOpened()` is invoked. In that case we copy `bottomSheetToOpen` into `bottomSheet` before
//    clearing it and turning `loading` false.

import { create } from "zustand";

import type { HomeBottomSheetKey } from "@/types/bottomSheets";

type HomeBottomSheetStoreState = {
    bottomSheet: HomeBottomSheetKey | undefined;
    bottomSheetToOpen: HomeBottomSheetKey | undefined;
    loading: boolean;
    showBottomSheet: (bottomSheet: HomeBottomSheetKey) => void;
    bottomSheetClosed: (byError?: boolean) => void;
    bottomSheetOpened: () => void;
};

const useHomeBottomSheetStore = create<HomeBottomSheetStoreState>((set, get) => ({
    bottomSheet: undefined,
    bottomSheetToOpen: undefined,
    loading: false,
    showBottomSheet: (bottomSheet) => {
        const current = get();
        if (current.loading || current.bottomSheet === bottomSheet) {
            return;
        }
        set({ bottomSheetToOpen: bottomSheet, loading: true });
    },
    bottomSheetClosed: (byError = false) => {
        const { bottomSheetToOpen } = get();

        if (byError) {
            set({ bottomSheet: undefined, bottomSheetToOpen: undefined, loading: false });
            return;
        }
        set({ bottomSheet: bottomSheetToOpen });
    },
    bottomSheetOpened: () => {
        const { bottomSheet, bottomSheetToOpen } = get();

        if (bottomSheet === undefined) {
            set({ bottomSheet: bottomSheetToOpen, bottomSheetToOpen: undefined, loading: false });
            return;
        }

        set({ bottomSheetToOpen: undefined, loading: false });
    },
}));

export default useHomeBottomSheetStore;
