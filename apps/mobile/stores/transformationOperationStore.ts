import { create } from "zustand";

import type { TransformationOperation } from "@/constants/subscription";

type TransformationOperationStoreState = {
    operation: TransformationOperation;
    translateThenRespell: boolean;
    setTranslateThenRespell: (enabled: boolean) => void;
    setOperation: (operation: TransformationOperation) => void;
};

const useTransformationOperationStore = create<TransformationOperationStoreState>((set, get) => ({
    operation: "translate",
    translateThenRespell: false,
    setTranslateThenRespell: (translateThenRespell) => {
        if (get().translateThenRespell !== translateThenRespell) {
            set({ translateThenRespell });
        }
    },
    setOperation: (operation) => {
        if (get().operation !== operation) {
            set({ operation });
        }
    },
}));

export default useTransformationOperationStore;
