import type { TranslationRequest } from "@sapo/client-core/translation-request";

export type Theme = "system" | "light" | "dark";

export type Operation = TranslationRequest["operation"];

export type LanguagePreferences = Pick<TranslationRequest, "targetLanguage" | "respellLanguage">;

export type SelectionDefaults = LanguagePreferences & {
    respellTargetLanguage: string;
    combinedRespellLanguage: string;
    translateThenRespell: boolean;
};

export type SelectionContext = { theme: Theme; provider: string };

export type SelectionAction = "highlight" | "translate" | "respell";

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

export type TransformOutput = { output: string; preview?: string };

export type TransformResult =
    ({ type: "complete" } & TransformOutput) | { type: "error"; message: string };

export type TransformProgress =
    { type: "preview"; value: string } | { type: "output"; value: string };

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
    | { status: "inactive" | "activating"; account: Account }
    | { status: "active"; account: Account; expiresAtMs: number };

export type BrowserModelState =
    | { status: "empty" | "loading"; label: string }
    | { status: "error"; label: string; error: string }
    | { status: "ready"; label: string; instanceId: string; acceleration: "auto" | "cpu" };

export type BrowserModelChannelMessage =
    | { type: "state"; state: BrowserModelState; notice?: string }
    | { type: "load"; files: File[]; acceleration: "auto" | "cpu" }
    | { type: "unload" };
