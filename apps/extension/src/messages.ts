import type { TranslationRequest } from "@sapo/client-core/translation-request";

export type Operation = TranslationRequest["operation"];

export type ContentMessage =
    { type: "selection:show" } | { type: "selection:operate"; operation: Operation };

export type TransformMessage =
    { type: "start"; operation: Operation; input: string } | { type: "heartbeat" };

export type TransformReply =
    { type: "complete"; output: string } | { type: "error"; message: string };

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
