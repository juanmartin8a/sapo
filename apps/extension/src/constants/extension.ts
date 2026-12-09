import { languages } from "@sapo/client-core/constants/languages";
import type { BrowserModelState, SelectionAction } from "@/types/messages";

export const MAX_INPUT_CHARACTERS = 10_000;

export const ACTIVATION_RECHECK_MS = 10_000;

export const MODEL_CHANNEL = "sapo:browser-model";

export const EMPTY_MODEL: BrowserModelState = { status: "empty", label: "" };

export const SELECTION_ACTIONS = [
    ["highlight", "Highlight"],
    ["translate", "Translate"],
    ["respell", "Respell"],
] as const satisfies readonly (readonly [SelectionAction, string])[];

export const outputLanguages: readonly string[] = Object.values(languages);

export const combinedRespellLanguages: readonly string[] = ["Source", ...outputLanguages];
