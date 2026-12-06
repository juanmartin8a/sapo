import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Alert } from "react-native";
import useLocalModelStore from "../localModelStore";
import usePagerStore from "../pagerStore";
import useTranslationStore from "../translationStore";

jest.mock("@/lib/auth-client", () => ({
    getConvexAccessTokenWithUserId: jest.fn(),
}));

const initialState = {
    displayText: "",
    streamError: null,
    abortController: null,
    activeStreamId: null,
    activeLocalStop: null,
    isStreaming: false,
    lastInput: null,
};

describe("remote stream cancellation", () => {
    afterEach(() => {
        useTranslationStore.setState(initialState);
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
        }
    );
});

it("keeps the input page visible when local translation needs a model", async () => {
    const localModelState = useLocalModelStore.getState();
    const pagerState = usePagerStore.getState();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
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
        useTranslationStore.setState(initialState);
    }
});
