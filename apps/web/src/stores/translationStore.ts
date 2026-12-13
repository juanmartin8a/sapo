import { createMemo, createSignal, createStore } from "solid-js";
import {
    AUTO_DETECT_LANGUAGE_LABEL,
    DEFAULT_TARGET_LANGUAGE_ID,
    languages,
} from "@sapo/client-core/constants/languages";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import type { TranslationStreamToken } from "@sapo/client-core/translation-stream";
import { DEFAULT_PREFERENCES, type Preferences } from "@/lib/preferences";
import { streamTranslation } from "@/lib/translation-stream";

type MobilePane = "input" | "output";
type TranslationStatus = "idle" | "loading" | "streaming" | "completed" | "stopped" | "error";

const DEFAULT_TARGET_LANGUAGE = languages[DEFAULT_TARGET_LANGUAGE_ID];

function countCodePoints(text: string): number {
    let count = 0;
    for (let index = 0; index < text.length;) {
        count++;
        index += text.codePointAt(index)! > 0xffff ? 2 : 1;
    }
    return count;
}

interface LocalTransformation {
    enabled: () => boolean;
    identity: () => string;
    transform: (
        request: TranslationRequest,
        signal: AbortSignal,
        onToken: (token: TranslationStreamToken) => void,
    ) => Promise<void>;
}

export function createTranslationStore(local?: LocalTransformation) {
    const [state, setState] = createStore({
        ...DEFAULT_PREFERENCES,
        input: "",
        displayText: "",
        translationPreview: "",
        status: "idle" as TranslationStatus,
        error: null as string | null,
        mobilePane: "input" as MobilePane,
        mouthTriggerVersion: 0,
    });
    let activeController: AbortController | null = null;
    const [lastSubmission, setLastSubmission] = createSignal<{
        request: TranslationRequest;
        provider: string;
    } | null>(null);
    const localProvider = () => (local?.enabled() ? local : undefined);
    const usesLocalModel = () => localProvider() !== undefined;
    const busy = () => state.status === "loading" || state.status === "streaming";
    const characterCount = createMemo(() => countCodePoints(state.input));
    const operationLabel = () =>
        state.operation === "translate"
            ? "Translate"
            : state.translateThenRespell
              ? "Translate & Respell"
              : "Respell";

    function stopStream() {
        activeController?.abort();
        activeController = null;
        setState((draft) => {
            if (draft.status === "loading" || draft.status === "streaming")
                draft.status = "stopped";
        });
    }

    async function sendMessage(expectedUserId?: string) {
        if (activeController || !state.input.trim()) return;
        const request: TranslationRequest = {
            operation: state.operation,
            inputLanguage: state.sourceLanguage,
            targetLanguage: state.targetLanguage,
            respellLanguage: state.respellLanguage,
            translateThenRespell: state.operation === "respell" && state.translateThenRespell,
            input: state.input,
        };
        const selectedLocal = localProvider();
        setLastSubmission({
            request,
            provider: selectedLocal?.identity() ?? "online",
        });
        const controller = new AbortController();
        activeController = controller;
        setState((draft) => {
            draft.displayText = "";
            draft.translationPreview = "";
            draft.error = null;
            draft.status = "loading";
            draft.mobilePane = "output";
        });
        try {
            const onToken = (token: TranslationStreamToken) => {
                if (activeController !== controller) return;
                setState((draft) => {
                    draft.status = "streaming";
                    if (token.type === "translation_preview")
                        draft.translationPreview += token.value ?? "";
                    else {
                        draft.displayText +=
                            token.type === "word" ? (token.output ?? "") : (token.value ?? "");
                        if (
                            token.type === "word" ||
                            token.type === "translate" ||
                            (token.type === "respell_text" && token.value?.trim())
                        )
                            draft.mouthTriggerVersion++;
                    }
                });
            };
            if (selectedLocal) {
                await selectedLocal.transform(request, controller.signal, onToken);
            } else {
                if (!expectedUserId) throw new Error("Sign in to use Online mode.");
                await streamTranslation(request, controller, onToken, expectedUserId);
            }
            if (activeController === controller)
                setState((draft) => {
                    draft.status = "completed";
                });
        } catch (error) {
            if (activeController === controller)
                setState((draft) => {
                    draft.status = "error";
                    draft.error =
                        error instanceof Error
                            ? error.message
                            : "Something went wrong. Please try again.";
                });
        } finally {
            if (activeController === controller) activeController = null;
        }
    }

    return {
        state,
        busy,
        characterCount,
        operationLabel,
        usesLocalModel,
        setInput: (input: string) =>
            setState((draft) => {
                draft.input = input;
            }),
        setPreferences: (preferences: Partial<Preferences>) => {
            stopStream();
            setState((draft) => {
                Object.assign(draft, preferences);
                draft.error = null;
            });
        },
        setMobilePane: (pane: MobilePane) =>
            setState((draft) => {
                draft.mobilePane = pane;
            }),
        setError: (error: string | null) =>
            setState((draft) => {
                draft.error = error;
            }),
        swapLanguages: () => {
            stopStream();
            setState((draft) => {
                const source = draft.sourceLanguage;
                draft.sourceLanguage = draft.targetLanguage;
                draft.targetLanguage =
                    source === AUTO_DETECT_LANGUAGE_LABEL ? DEFAULT_TARGET_LANGUAGE : source;
            });
        },
        clear: () => {
            stopStream();
            setLastSubmission(null);
            setState((draft) => {
                draft.input = "";
                draft.displayText = "";
                draft.translationPreview = "";
                draft.status = "idle";
                draft.error = null;
                draft.mobilePane = "input";
            });
        },
        isRepeat: () => {
            const previous = lastSubmission();
            return Boolean(
                previous &&
                previous.provider === (localProvider()?.identity() ?? "online") &&
                state.input === previous.request.input &&
                state.operation === previous.request.operation &&
                state.sourceLanguage === previous.request.inputLanguage &&
                state.targetLanguage === previous.request.targetLanguage &&
                state.respellLanguage === previous.request.respellLanguage &&
                (state.operation === "respell" && state.translateThenRespell) ===
                    previous.request.translateThenRespell,
            );
        },
        sendMessage,
        stopStream,
    };
}
