import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import Translate from "@/components/home/Translate";
import useTranslationStore from "@/stores/translationStore";

const mockScrollTo = jest.fn();
const mockScrollToEnd = jest.fn();

jest.mock("react-native", () => {
    const actual = jest.requireActual<typeof import("react-native")>("react-native");
    const ReactModule = jest.requireActual<typeof import("react")>("react");
    const mocked = Object.defineProperties({}, Object.getOwnPropertyDescriptors(actual));
    Object.defineProperty(mocked, "ScrollView", {
        value: ReactModule.forwardRef(function MockScrollView(
            props: Record<string, unknown>,
            ref: React.Ref<unknown>,
        ) {
            ReactModule.useImperativeHandle(ref, () => ({
                scrollTo: mockScrollTo,
                scrollToEnd: mockScrollToEnd,
            }));
            return <actual.View {...props} testID="response-scroll" />;
        }),
    });
    return mocked;
});
jest.mock("@/components/home/SelectableText", () => "SelectableText");
jest.mock("@/components/home/TranslationPreview", () => "TranslationPreview");
jest.mock("@/lib/haptics", () => ({ triggerLightImpactHaptic: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ bottom: 0 }),
}));
jest.mock("react-native-reanimated", () => ({
    __esModule: true,
    default: {
        View: jest.requireActual<typeof import("react-native")>("react-native").View,
        Image: jest.requireActual<typeof import("react-native")>("react-native").Image,
    },
    useSharedValue: <T,>(initial: T) =>
        jest
            .requireActual<typeof import("react")>("react")
            .useRef({ get: () => initial, set: jest.fn() }).current,
    useAnimatedStyle: (callback: () => unknown) => callback(),
    cancelAnimation: jest.fn(),
    withDelay: jest.fn(),
    withTiming: jest.fn(),
}));
jest.mock("@/stores/translationStore", () => ({
    __esModule: true,
    default: jest.requireActual<typeof import("zustand")>("zustand").create(() => ({})),
}));

let renderer: ReactTestRenderer | undefined;
const scroll = () => renderer!.root.findByProps({ testID: "response-scroll" });
const scrollUp = () =>
    scroll().props.onScroll({
        nativeEvent: {
            contentOffset: { y: 100 },
            contentSize: { height: 1500 },
            layoutMeasurement: { height: 500 },
        },
    });

beforeEach(() => {
    useTranslationStore.setState({
        displayText: "Previous long response",
        translationPreview: "",
        isCombinedResponse: false,
        activeStreamId: null,
        isStreaming: false,
        mouthTriggerVersion: 0,
        streamStartVersion: 0,
        streamError: null,
    });
    act(() => {
        renderer = create(<Translate />);
    });
    jest.clearAllMocks();
});

afterEach(() => {
    if (renderer) {
        const mounted = renderer;
        renderer = undefined;
        act(() => mounted.unmount());
    }
});

it("resets before tokens arrive and resumes following after stale scroll events", () => {
    act(scrollUp);
    act(() =>
        useTranslationStore.setState({
            displayText: "",
            activeStreamId: "next",
            isStreaming: true,
        }),
    );
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    act(scrollUp);
    act(() => scroll().props.onContentSizeChange());
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    act(() => useTranslationStore.setState({ displayText: "New response" }));
    act(() => scroll().props.onContentSizeChange());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    act(scrollUp);
    act(() => useTranslationStore.setState({ displayText: "New response continued" }));
    act(() => scroll().props.onContentSizeChange());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
});

it("resets a new request even when an empty response was already displayed", () => {
    act(() =>
        useTranslationStore.setState({
            displayText: "",
            translationPreview: "Long preview",
            isCombinedResponse: true,
        }),
    );
    act(scrollUp);
    mockScrollTo.mockClear();
    act(() => useTranslationStore.setState({ translationPreview: "", activeStreamId: "retry" }));
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    act(() => useTranslationStore.setState({ translationPreview: "Next preview" }));
    act(() => scroll().props.onContentSizeChange());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
});

it("resets when request start and its first token are batched, but not at completion", () => {
    act(scrollUp);
    act(() => useTranslationStore.setState({ displayText: "First token", activeStreamId: "fast" }));
    expect(mockScrollTo).toHaveBeenCalledTimes(1);
    act(() => useTranslationStore.setState({ activeStreamId: null }));
    expect(mockScrollTo).toHaveBeenCalledTimes(1);
});
