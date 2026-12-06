import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { Theme } from "./settings";

export type Operation = TranslationRequest["operation"];

export type LanguagePreferences = Pick<TranslationRequest, "targetLanguage" | "respellLanguage">;
export type SelectionDefaults = LanguagePreferences & {
    respellTargetLanguage: string;
    translateThenRespell: boolean;
};
export type SelectionContext = { theme: Theme; provider: string };

export const MAX_INPUT_CHARACTERS = 10_000;
export const SELECTION_ACTIONS = [
    ["highlight", "Highlight"],
    ["translate", "Translate"],
    ["respell", "Respell"],
] as const;
export type SelectionAction = (typeof SELECTION_ACTIONS)[number][0];
export type ContentMessage =
    | { type: "selection:status" }
    | { type: "selection:set-quick-actions"; enabled: boolean }
    | { type: "selection:apply"; action: SelectionAction };

export type TransformMessage =
    | {
          type: "start";
          operation: Operation;
          input: string;
          languages: LanguagePreferences;
          translateThenRespell: boolean;
      }
    | { type: "heartbeat" };

export type TransformResult =
    { type: "complete"; output: string } | { type: "error"; message: string };
export type TransformReply = TransformResult | { type: "stoppable" };

export interface Account {
    name: string;
    email: string;
}

export interface BrowserModelState {
    status: "empty" | "loading" | "ready" | "error";
    label: string;
    error?: string;
}

export const EMPTY_MODEL: BrowserModelState = { status: "empty", label: "" };

export const MODEL_CHANNEL = "sapo:browser-model";

export function errorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}
