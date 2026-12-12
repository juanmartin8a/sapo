import { create } from "zustand";

import type { SignInMethod } from "@/types/auth";

type SignInStoreState = {
    pendingProvider: SignInMethod | null;
    start: (provider: SignInMethod) => void;
    end: (provider: SignInMethod) => void;
    reset: () => void;
};

const useSignInStore = create<SignInStoreState>((set) => ({
    pendingProvider: null,
    start: (provider) => set({ pendingProvider: provider }),
    end: (provider) =>
        set((state) => (state.pendingProvider === provider ? { pendingProvider: null } : state)),
    reset: () => set({ pendingProvider: null }),
}));

export default useSignInStore;
