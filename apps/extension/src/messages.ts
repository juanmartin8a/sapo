import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { Theme } from "./settings";

export type Operation = TranslationRequest["operation"];

export type LanguagePreferences = Pick<TranslationRequest, "targetLanguage" | "respellLanguage">;
export type SelectionDefaults = LanguagePreferences & {
    respellTargetLanguage: string;
    combinedRespellLanguage: string;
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
    ({ type: "complete" } & TransformOutput) | { type: "error"; message: string };
export type TransformOutput = { output: string; preview?: string };
export type TransformProgress =
    | { type: "preview"; value: string }
    | { type: "output"; value: string };
export type TransformReply =
    | TransformResult
    | TransformProgress
    | { type: "checking-access" }
    | { type: "running"; provider: string };

export interface Account {
    name: string;
    email: string;
}

export type AccountAccess =
    | { status: "signed-out"; account: null }
    | { status: "unavailable"; account: Account | null }
    | { status: "free" | "activating"; account: Account }
    | { status: "active"; account: Account; expiresAtMs: number };

export const ACTIVATION_RECHECK_MS = 10_000;

export type BrowserModelState = {
    label: string;
    error?: string;
} & (
    | { status: "empty" | "loading" | "error" }
    | { status: "ready"; instanceId: string; acceleration: "auto" | "cpu" }
);

export const EMPTY_MODEL: BrowserModelState = { status: "empty", label: "" };

export const MODEL_CHANNEL = "sapo:browser-model";

export function errorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}
