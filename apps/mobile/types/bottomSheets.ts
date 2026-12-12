import type { HOME_BOTTOM_SHEET_KEYS } from "@/constants/bottomSheets";

export type HomeBottomSheetKey =
    (typeof HOME_BOTTOM_SHEET_KEYS)[keyof typeof HOME_BOTTOM_SHEET_KEYS];
