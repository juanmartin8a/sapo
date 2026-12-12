import { Alert } from "react-native";
import { create } from "zustand";

import { SUBSCRIPTION_QUOTA_ERROR_CODES } from "@sapo/backend/constants/subscriptions";
import {
    getOnlineAction,
    ONLINE_ACTION_LABELS,
    type OnlineAction,
    type TransformationOperation,
} from "@/constants/subscription";
import { CONVEX_SITE_URL } from "@/lib/client-config";
import {
    getLoadedLocalTranslationModelId,
    isLocalTranslationAbortError,
    stopActiveLocalTranslation,
    translateWithLocalModel,
} from "@/lib/local-translation";
import {
    getTranslationStreamEndpointPath,
    runTranslationStream,
    type TranslationStreamToken,
} from "@/lib/translation-stream";
import useLanguageSelectionStore, { resolveSelectedLanguages } from "./languageSelectionStore";
import useLocalModelStore from "./localModelStore";
import usePagerStore from "./pagerStore";
import useTransformationOperationStore from "./transformationOperationStore";
import useTranslateButtonStore, { type TranslateButtonState } from "./translateButtonStore";
import useTranslationInputStore from "./translationInputStore";

const LOCAL_MODEL_SELECTION_ALERT_TITLE = "Select a local model";
const LOCAL_MODEL_SELECTION_ALERT_MESSAGE =
    "A local model must be selected before using offline translations.";

type ActiveStreamSnapshot = {
    abortController: AbortController | null;
    localStop: (() => Promise<void>) | null;
};

type TranslationStreamError = {
    message: string;
    subscriptionRequired?: true;
};

type TranslationStoreState = {
    displayText: string;
    translationPreview: string;
    isCombinedResponse: boolean;
    mouthTriggerVersion: number;
    streamStartVersion: number;
    hasReceivedStreamToken: boolean;
    streamError: TranslationStreamError | null;
    abortController: AbortController | null;
    activeStreamId: string | null;
    activeLocalStop: (() => Promise<void>) | null;
    isStreaming: boolean;
    lastInput: string | null;

    disconnectStream: () => void;
    reset: () => void;
    sendMessage: (input: string) => Promise<void>;
    stopStream: () => void;
};

const IDLE_STREAM_HANDLES = {
    abortController: null,
    activeStreamId: null,
    activeLocalStop: null,
    isStreaming: false,
} as const;

function createStreamId() {
    return (
        globalThis.crypto?.randomUUID?.() ??
        `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    );
}

function getHttpStreamError(args: {
    status: number;
    errorCode: string | null;
    message: string;
    action: OnlineAction;
    actionLabel: string;
    authErrorMessage: string;
    endpointPath: string;
}): TranslationStreamError {
    if (args.errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.SUBSCRIPTION_REQUIRED) {
        const localOption =
            args.action === "translate"
                ? " You can translate locally for free with a downloaded model."
                : "";
        return {
            message: `Couldn’t start ${args.actionLabel} because your account doesn’t have active Polyglot access.${localOption}`,
            subscriptionRequired: true,
        };
    }

    if (args.status === 401) {
        return { message: args.authErrorMessage };
    }

    if (args.status === 503) {
        return { message: `Couldn’t start ${args.actionLabel} right now. Try again in a moment.` };
    }

    console.error(
        `[translationStore] Stream request failed status=${args.status} endpoint=${args.endpointPath}`,
    );
    return { message: args.message };
}

const useTranslationStore = create<TranslationStoreState>((set, get) => {
    let activeSendMessageId: string | null = null;

    const clearActiveSendMessage = () => {
        activeSendMessageId = null;
    };

    const setTranslateButtonState = (nextState: TranslateButtonState) => {
        useTranslateButtonStore.getState().switchState(nextState);
    };

    const setIdleTranslateButtonState = () => {
        const pagerPos = usePagerStore.getState().pos;
        setTranslateButtonState(pagerPos === 1 ? "repeat" : "next");
    };

    const getActiveStreamSnapshot = (): ActiveStreamSnapshot => {
        const { abortController, activeLocalStop } = get();
        return { abortController, localStop: activeLocalStop };
    };

    const abortActiveStream = (snapshot: ActiveStreamSnapshot) => {
        if (!snapshot.abortController && !snapshot.localStop) {
            return;
        }

        void (async () => {
            try {
                if (snapshot.localStop) {
                    await snapshot.localStop();
                }
            } catch (error) {
                if (__DEV__) {
                    console.warn("Unable to stop active local translation", error);
                }
            } finally {
                snapshot.abortController?.abort();
            }
        })();
    };

    const appendToken = (token: TranslationStreamToken) => {
        const text = token.type === "word" ? (token.output ?? "") : (token.value ?? "");
        if (text.length === 0) {
            return;
        }
        const shouldTriggerMouth = token.type === "word" || token.type === "translate";
        set((state) => ({
            displayText: state.displayText + text,
            mouthTriggerVersion: shouldTriggerMouth
                ? state.mouthTriggerVersion + 1
                : state.mouthTriggerVersion,
            streamStartVersion: state.hasReceivedStreamToken
                ? state.streamStartVersion
                : state.streamStartVersion + 1,
            hasReceivedStreamToken: true,
        }));
    };

    const markStreamError = (message = "An error occurred", subscriptionRequired?: true) => {
        set({ streamError: { message, subscriptionRequired } });
        setIdleTranslateButtonState();
    };

    const runLocalTranslationRequest = async (args: {
        streamId: string;
        input: string;
        inputLanguage: string;
        targetLanguage: string;
        isLatestSendMessage: () => boolean;
    }) => {
        let readyLocalModelState = useLocalModelStore.getState();

        if (!readyLocalModelState.selectedModelId || !readyLocalModelState.isDownloaded) {
            try {
                await useLocalModelStore.getState().refreshDownloadedStatus();

                if (!args.isLatestSendMessage()) {
                    return;
                }

                readyLocalModelState = useLocalModelStore.getState();
            } catch (error) {
                if (!args.isLatestSendMessage()) {
                    return;
                }

                clearActiveSendMessage();
                setIdleTranslateButtonState();
                set({ streamError: null });

                if (__DEV__) {
                    console.warn("Unable to refresh local model status", error);
                }

                Alert.alert(
                    "Unable to check local model",
                    "Unable to check the local model status. Please try again.",
                );
                return;
            }
        }

        if (!readyLocalModelState.selectedModelId || !readyLocalModelState.isDownloaded) {
            clearActiveSendMessage();
            setIdleTranslateButtonState();
            set({ streamError: null });
            Alert.alert(LOCAL_MODEL_SELECTION_ALERT_TITLE, LOCAL_MODEL_SELECTION_ALERT_MESSAGE);
            return;
        }

        if (
            !readyLocalModelState.isLoaded ||
            readyLocalModelState.loadedModelId !== readyLocalModelState.selectedModelId
        ) {
            clearActiveSendMessage();
            setIdleTranslateButtonState();
            set({ streamError: null });
            Alert.alert(
                "Load local model",
                "Press Load model in the sidebar before starting a local translation.",
            );
            return;
        }

        const abortController = new AbortController();
        const stopLocalTranslation = async () => {
            abortController.abort();
            await stopActiveLocalTranslation();
        };

        set({
            lastInput: args.input,
            displayText: "",
            translationPreview: "",
            isCombinedResponse: false,
            streamError: null,
            abortController,
            activeStreamId: args.streamId,
            activeLocalStop: stopLocalTranslation,
            isStreaming: true,
            hasReceivedStreamToken: false,
        });
        usePagerStore.getState().goToPage(1);

        const isActiveLocalRequest = () =>
            get().abortController === abortController && get().activeStreamId === args.streamId;
        let acceptLocalTokens = true;

        try {
            setTranslateButtonState("stop");

            const translatedText = await translateWithLocalModel(
                {
                    inputLanguage: args.inputLanguage,
                    targetLanguage: args.targetLanguage,
                    input: args.input,
                },
                {
                    signal: abortController.signal,
                    onToken: (token) => {
                        if (!acceptLocalTokens || !isActiveLocalRequest()) {
                            return;
                        }

                        appendToken({ type: "translate", value: token });
                    },
                },
            );

            if (!isActiveLocalRequest()) {
                return;
            }

            acceptLocalTokens = false;

            if (translatedText.trim().length === 0) {
                markStreamError("Local model returned an empty translation.");
                return;
            }

            set((state) => ({
                displayText: translatedText,
                mouthTriggerVersion: state.mouthTriggerVersion + 1,
            }));
            setIdleTranslateButtonState();
        } catch (error) {
            acceptLocalTokens = false;

            if (isLocalTranslationAbortError(error)) {
                if (getLoadedLocalTranslationModelId() === null) {
                    useLocalModelStore.getState().setLoaded(false);
                }
            } else if (isActiveLocalRequest()) {
                console.error("Local translation failed:", error);
                markStreamError("Local translation failed. Please try again.");
            }
        } finally {
            acceptLocalTokens = false;

            if (isActiveLocalRequest()) {
                set(IDLE_STREAM_HANDLES);
            }

            if (activeSendMessageId === args.streamId) {
                clearActiveSendMessage();
            }
        }
    };

    const runRemoteTranslationRequest = async (args: {
        streamId: string;
        input: string;
        inputLanguage: string;
        targetLanguage: string;
        operation: TransformationOperation;
        translateThenRespell: boolean;
    }) => {
        const endpointPath = getTranslationStreamEndpointPath(args.operation);
        const convexSiteUrl = CONVEX_SITE_URL;

        usePagerStore.getState().goToPage(1);

        if (!convexSiteUrl) {
            console.error("Missing EXPO_PUBLIC_CONVEX_SITE_URL for SSE request");
            clearActiveSendMessage();
            set({
                streamError: { message: "An error occurred" },
                ...IDLE_STREAM_HANDLES,
            });
            setIdleTranslateButtonState();
            return;
        }

        const abortController = new AbortController();

        if (__DEV__) {
            console.log(
                `[translationStore] Starting stream request operation=${args.operation} endpoint=${endpointPath}`,
            );
        }

        set({
            lastInput: args.input,
            displayText: "",
            translationPreview: "",
            streamError: null,
            abortController,
            activeStreamId: args.streamId,
            activeLocalStop: null,
            isCombinedResponse: args.translateThenRespell,
            isStreaming: true,
            hasReceivedStreamToken: false,
        });

        const isActiveRequest = () =>
            get().abortController === abortController && get().activeStreamId === args.streamId;
        const action = getOnlineAction(args.operation, args.translateThenRespell);
        const actionLabel = ONLINE_ACTION_LABELS[action];
        const authErrorMessage = `Couldn’t verify your sign-in for ${actionLabel}. Try again.`;

        try {
            if (args.translateThenRespell) {
                setTranslateButtonState("stop");
            }

            const result = await runTranslationStream(
                {
                    operation: args.operation,
                    translateThenRespell: args.translateThenRespell,
                    respellLanguage: useLanguageSelectionStore.getState().respellLanguage,
                    convexSiteUrl,
                    inputLanguage: args.inputLanguage,
                    targetLanguage: args.targetLanguage,
                    input: args.input,
                    streamId: args.streamId,
                    abortController,
                },
                {
                    isActive: isActiveRequest,
                    onToken: (token) => {
                        if (!isActiveRequest()) {
                            return "stop";
                        }

                        setTranslateButtonState("stop");
                        if (token.type === "translation_preview") {
                            set((state) => ({
                                translationPreview: state.translationPreview + (token.value ?? ""),
                            }));
                        } else if (token.type !== "respell_start") {
                            appendToken(token);
                        }
                        return "continue";
                    },
                    onDone: setIdleTranslateButtonState,
                    onStreamError: (message, source) => {
                        if (source === "marker") {
                            console.error(
                                `[translationStore] Stream returned error marker endpoint=${endpointPath}`,
                            );
                        }

                        markStreamError(message);
                    },
                },
            );

            if (!isActiveRequest()) {
                return;
            }

            switch (result.type) {
                case "auth-error":
                    console.error(
                        "[translationStore] Failed to get Convex auth token for stream request",
                    );
                    markStreamError(authErrorMessage);
                    return;
                case "http-error": {
                    const httpError = getHttpStreamError({
                        status: result.status,
                        errorCode: result.errorCode,
                        message: result.message,
                        action,
                        actionLabel,
                        authErrorMessage,
                        endpointPath,
                    });
                    markStreamError(httpError.message, httpError.subscriptionRequired);
                    return;
                }
                case "protocol-error":
                    console.error("Failed to parse streamed token:", result.error);
                    markStreamError();
                    return;
                case "timeout":
                    console.error(
                        `[translationStore] Stream request timed out reason=${result.reason} endpoint=${endpointPath}`,
                    );
                    markStreamError("The request timed out. Please try again.");
                    return;
                case "transport-error":
                    console.error("SSE stream request failed:", result.error);
                    markStreamError();
                    return;
            }
        } finally {
            if (isActiveRequest()) {
                set(IDLE_STREAM_HANDLES);
            }

            if (activeSendMessageId === args.streamId) {
                clearActiveSendMessage();
            }
        }
    };

    return {
        displayText: "",
        translationPreview: "",
        isCombinedResponse: false,
        mouthTriggerVersion: 0,
        streamStartVersion: 0,
        hasReceivedStreamToken: false,
        streamError: null,
        ...IDLE_STREAM_HANDLES,
        lastInput: null,

        disconnectStream: () => {
            const streamSnapshot = getActiveStreamSnapshot();

            clearActiveSendMessage();
            setIdleTranslateButtonState();
            set(IDLE_STREAM_HANDLES);
            abortActiveStream(streamSnapshot);
        },

        reset: () => {
            const streamSnapshot = getActiveStreamSnapshot();

            clearActiveSendMessage();
            setTranslateButtonState("next");
            set({
                displayText: "",
                translationPreview: "",
                isCombinedResponse: false,
                hasReceivedStreamToken: false,
                streamError: null,
                ...IDLE_STREAM_HANDLES,
                lastInput: null,
            });
            abortActiveStream(streamSnapshot);
        },

        sendMessage: async (input: string) => {
            if (
                activeSendMessageId !== null ||
                get().isStreaming ||
                get().abortController !== null
            ) {
                return;
            }

            const { inputLanguage, targetLanguage } = resolveSelectedLanguages(
                useLanguageSelectionStore.getState(),
            );
            const { operation, translateThenRespell: isTranslateThenRespellEnabled } =
                useTransformationOperationStore.getState();
            const translateThenRespell = operation === "respell" && isTranslateThenRespellEnabled;
            const streamId = createStreamId();

            activeSendMessageId = streamId;
            setTranslateButtonState("loading");

            if (operation === "translate" && useLocalModelStore.getState().isEnabled) {
                await runLocalTranslationRequest({
                    streamId,
                    input,
                    inputLanguage,
                    targetLanguage,
                    isLatestSendMessage: () => activeSendMessageId === streamId,
                });
                return;
            }

            await runRemoteTranslationRequest({
                streamId,
                input,
                inputLanguage,
                targetLanguage,
                operation,
                translateThenRespell,
            });
        },

        stopStream: () => {
            const streamSnapshot = getActiveStreamSnapshot();

            clearActiveSendMessage();
            setIdleTranslateButtonState();
            set({
                streamError: null,
                ...IDLE_STREAM_HANDLES,
            });
            abortActiveStream(streamSnapshot);
        },
    };
});

export function resetSessionTranslationState() {
    useTranslationStore.getState().reset();
    useTranslationInputStore.getState().reset();
    usePagerStore.getState().setPos(0);
}

export default useTranslationStore;
