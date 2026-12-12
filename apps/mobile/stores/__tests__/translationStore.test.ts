import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Alert } from "react-native";

import { runTranslationStream, type TranslationStreamCallbacks } from "@/lib/translation-stream";
import useLanguageSelectionStore from "@/stores/languageSelectionStore";
import useLocalModelStore from "@/stores/localModelStore";
import usePagerStore from "@/stores/pagerStore";
import useTransformationOperationStore from "@/stores/transformationOperationStore";
import useTranslationStore from "@/stores/translationStore";

jest.mock("@/lib/client-config", () => ({ CONVEX_SITE_URL: "https://example.test" }));
jest.mock("@/lib/translation-stream", () => ({
    getTranslationStreamEndpointPath: () => "/respell",
    runTranslationStream: jest.fn(),
}));

const initialState = useTranslationStore.getState();
const mockStream = jest.mocked(runTranslationStream);

describe("translationStore", () => {
    let callbacks: TranslationStreamCallbacks;
    let finish: () => void;

    beforeEach(() => {
        useTransformationOperationStore.setState({
            operation: "respell",
            translateThenRespell: true,
        });
        useLanguageSelectionStore.setState({
            sourceLanguageId: 0,
            targetLanguageId: 6,
            respellLanguage: "Source",
        });
        mockStream.mockImplementation((_args, handlers) => {
            callbacks = handlers;
            return new Promise((resolve) => {
                finish = () => resolve({ type: "stopped" });
            });
        });
    });

    afterEach(() => {
        useTranslationStore.getState().reset();
        useTranslationStore.setState(initialState);
        useTransformationOperationStore.setState({
            operation: "translate",
            translateThenRespell: false,
        });
        jest.clearAllMocks();
    });

    it.each(["stopStream", "disconnectStream"] as const)(
        "%s aborts the active remote request without a separate stop request",
        (action) => {
            const abortController = new AbortController();
            useTranslationStore.setState({
                abortController,
                activeStreamId: "stream_1",
                isStreaming: true,
            });

            useTranslationStore.getState()[action]();

            expect(abortController.signal.aborted).toBe(true);
            expect(useTranslationStore.getState().abortController).toBeNull();
        },
    );

    it("reset aborts any active stream and clears output, preview, error, and lastInput", () => {
        const abortController = new AbortController();
        useTranslationStore.setState({
            displayText: "Hola",
            translationPreview: "Hello",
            isCombinedResponse: true,
            streamError: { message: "err", subscriptionRequired: true },
            abortController,
            activeStreamId: "stream_2",
            isStreaming: true,
            lastInput: "Hello",
        });

        useTranslationStore.getState().reset();

        expect(abortController.signal.aborted).toBe(true);
        expect(useTranslationStore.getState()).toMatchObject({
            displayText: "",
            translationPreview: "",
            isCombinedResponse: false,
            streamError: null,
            abortController: null,
            activeStreamId: null,
            isStreaming: false,
            lastInput: null,
        });
    });

    it("keeps the input page visible when local translation needs a model", async () => {
        const localModelState = useLocalModelStore.getState();
        const pagerState = usePagerStore.getState();
        const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
        try {
            useTransformationOperationStore.setState({
                operation: "translate",
                translateThenRespell: false,
            });
            useLocalModelStore.setState({
                isEnabled: true,
                selectedModelId: null,
                isDownloaded: false,
                refreshDownloadedStatus: async () => false,
            });
            usePagerStore.setState({ singleScreen: false, pos: 0, newPos: 0 });

            await useTranslationStore.getState().sendMessage("Hello");

            expect(alert).toHaveBeenCalledWith("Select a local model", expect.any(String));
            expect(usePagerStore.getState().newPos).toBe(0);
        } finally {
            alert.mockRestore();
            useLocalModelStore.setState(localModelState);
            usePagerStore.setState(pagerState);
        }
    });

    it("keeps the mouth still for preview and animates only respell words", async () => {
        const request = useTranslationStore.getState().sendMessage("Hello");
        callbacks.onToken({ type: "translation_preview", value: "こんにちは" });
        expect(useTranslationStore.getState()).toMatchObject({
            translationPreview: "こんにちは",
            displayText: "",
            isCombinedResponse: true,
            mouthTriggerVersion: initialState.mouthTriggerVersion,
        });
        callbacks.onToken({ type: "respell_start" });
        callbacks.onToken({ type: "word", input: "こんにちは", output: "konnichiwa" });
        expect(useTranslationStore.getState()).toMatchObject({
            translationPreview: "こんにちは",
            displayText: "konnichiwa",
            mouthTriggerVersion: initialState.mouthTriggerVersion + 1,
        });
        finish();
        await request;
        expect(useTranslationStore.getState().isStreaming).toBe(false);
    });

    it("shows each response token immediately, including the token before completion", async () => {
        const request = useTranslationStore.getState().sendMessage("Hello");
        const updates: string[] = [];
        const unsubscribe = useTranslationStore.subscribe((state) =>
            updates.push(state.displayText),
        );

        callbacks.onToken({ type: "word", output: "First" });
        callbacks.onToken({ type: "word", output: " line" });
        callbacks.onToken({ type: "word", output: "\nLast line" });
        expect(updates).toEqual(["First", "First line", "First line\nLast line"]);

        callbacks.onDone();
        finish();
        await request;
        expect(useTranslationStore.getState().displayText).toBe("First line\nLast line");
        unsubscribe();
    });

    it("clears old results for a new request and ignores late tokens after cancellation", async () => {
        useTranslationStore.setState({ translationPreview: "old", displayText: "old result" });
        const request = useTranslationStore.getState().sendMessage("New");
        expect(useTranslationStore.getState()).toMatchObject({
            translationPreview: "",
            displayText: "",
        });
        useTranslationStore.getState().stopStream();
        expect(callbacks.onToken({ type: "translation_preview", value: "late" })).toBe("stop");
        finish();
        await request;
        expect(useTranslationStore.getState().translationPreview).toBe("");
    });

    it.each([
        ["translate", false, "online translation"],
        ["respell", false, "online respelling"],
        ["respell", true, "online translate & respell"],
    ] as const)(
        "names the attempted %s action (combined: %s) when the server denies subscription access",
        async (operation, translateThenRespell, label) => {
            useTransformationOperationStore.setState({ operation, translateThenRespell });
            mockStream.mockResolvedValueOnce({
                type: "http-error",
                status: 403,
                errorCode: "subscription_required",
                message: "Generic server message",
            });

            await useTranslationStore.getState().sendMessage("Hello");

            expect(useTranslationStore.getState().streamError).toEqual({
                message:
                    `Couldn’t start ${label} because your account doesn’t have active Polyglot access.` +
                    (operation === "translate"
                        ? " You can translate locally for free with a downloaded model."
                        : ""),
                subscriptionRequired: true,
            });
        },
    );

    it("does not offer a subscription when the service is temporarily unavailable", async () => {
        mockStream.mockResolvedValueOnce({
            type: "http-error",
            status: 503,
            errorCode: null,
            message: "An error occurred",
        });

        await useTranslationStore.getState().sendMessage("Hello");

        expect(useTranslationStore.getState().streamError).toEqual({
            message: "Couldn’t start online translate & respell right now. Try again in a moment.",
        });
    });
});
