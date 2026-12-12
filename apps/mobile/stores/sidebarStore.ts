import { create } from "zustand";

type SidebarStoreState = {
    isOpen: boolean;
    setIsOpen: (isOpen: boolean) => void;
};

const useSidebarStore = create<SidebarStoreState>((set, get) => ({
    isOpen: false,
    setIsOpen: (isOpen) => {
        if (get().isOpen === isOpen) {
            return;
        }
        set({ isOpen });
    },
}));

export default useSidebarStore;
