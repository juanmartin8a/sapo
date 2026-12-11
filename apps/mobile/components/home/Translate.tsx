import { useCallback, useEffect, useLayoutEffect, useRef, type Ref } from "react";
import {
    Image,
    type LayoutChangeEvent,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    ScrollView,
    type ScrollViewInstance,
    StyleSheet,
    Text,
    type TextInputInstance,
    type TextLayoutEvent,
    useWindowDimensions,
    View,
} from "react-native";
import { Link } from "expo-router";
import Animated, {
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withDelay,
    withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import SelectableText from "@/components/home/SelectableText";
import TranslationPreview from "@/components/home/TranslationPreview";
import { TINOS } from "@/constants/fonts";
import { APP_ROUTES } from "@/constants/routes";
import type { AppTheme } from "@/constants/theme";
import { TRANSLATION_TEXT_TYPOGRAPHY } from "@/constants/ui";
import useThemeStyles from "@/hooks/useThemeStyles";
import { triggerLightImpactHaptic } from "@/lib/haptics";
import useTranslationStore from "@/stores/translationStore";
import { getTranslationFrogDimensions } from "@/utils/translationLayout";

const FROG_TOP_OFFSET = 10;

type TranslateProps = {
    responseInputRef?: Ref<TextInputInstance>;
    previewInputRef?: Ref<TextInputInstance>;
    onDismissPreviewSelection?: () => void;
    onDismissSelection?: () => void;
};

export default function Translate({
    responseInputRef,
    previewInputRef,
    onDismissSelection,
    onDismissPreviewSelection,
}: TranslateProps) {
    const { styles, frogs } = useThemeStyles(createStyles);
    const insets = useSafeAreaInsets();
    const { width: screenWidth } = useWindowDimensions();
    const translationPreview = useTranslationStore((state) => state.translationPreview);
    const isCombinedResponse = useTranslationStore((state) => state.isCombinedResponse);
    const displayText = useTranslationStore((state) => state.displayText);
    const streamError = useTranslationStore((state) => state.streamError);
    const activeStreamId = useTranslationStore((state) => state.activeStreamId);

    const {
        width: sapoWidth,
        closedMouthHeight: sapoHeight,
        openMouthHeight: sapoBocaAbiertaHeight,
    } = getTranslationFrogDimensions(screenWidth);
    const cursorY = useSharedValue(0);
    const mouthOpen = useSharedValue(0);
    const scrollViewRef = useRef<ScrollViewInstance>(null);
    const shouldStickToBottomRef = useRef(true);
    const textContainerHeightRef = useRef(0);
    const lastLineRef = useRef<TextLayoutEvent["nativeEvent"]["lines"][number] | null>(null);
    const previousStreamIdRef = useRef(activeStreamId);

    useEffect(() => {
        const unsubscribe = useTranslationStore.subscribe((state, previousState) => {
            if (state.mouthTriggerVersion !== previousState.mouthTriggerVersion) {
                mouthOpen.set(1);
                mouthOpen.set(withDelay(100, withTiming(0, { duration: 0 })));
            }
            if (previousState.isStreaming && !state.isStreaming) {
                triggerLightImpactHaptic();
            }
            if (state.streamStartVersion !== previousState.streamStartVersion) {
                triggerLightImpactHaptic();
            }
        });

        return () => {
            unsubscribe();
            cancelAnimation(mouthOpen);
        };
    }, [mouthOpen]);

    const frogAnimatedStyle = useAnimatedStyle(() => ({
        transform: [
            { translateX: screenWidth - 24 - (sapoWidth - sapoWidth * 0.23) },
            { translateY: cursorY.get() },
            { scaleX: -1 },
        ],
    }));
    const closedMouthAnimatedStyle = useAnimatedStyle(() => ({
        opacity: 1 - mouthOpen.get(),
    }));
    const openMouthAnimatedStyle = useAnimatedStyle(() => ({
        opacity: mouthOpen.get(),
    }));

    useLayoutEffect(() => {
        const isNewRequest =
            activeStreamId !== null && previousStreamIdRef.current !== activeStreamId;
        previousStreamIdRef.current = activeStreamId;
        if (!displayText || isNewRequest) {
            cursorY.set(0);
            shouldStickToBottomRef.current = true;
            textContainerHeightRef.current = 0;
            lastLineRef.current = null;
            scrollViewRef.current?.scrollTo({ y: 0, animated: false });
        }
    }, [activeStreamId, displayText, cursorY]);

    const updateFrogPosition = useCallback(() => {
        const last = lastLineRef.current;
        if (!last) {
            return;
        }

        // iOS renders selectable text with UITextView, whose font leading can make
        // it taller than the hidden Text measurement. Anchor both cases to the
        // visible container so that drift does not accumulate over long responses.
        const textBottom = Math.max(last.y + last.height, textContainerHeightRef.current);
        if (last.width < screenWidth - sapoWidth) {
            cursorY.set(textBottom - last.height);
        } else {
            cursorY.set(textBottom - FROG_TOP_OFFSET);
        }
    }, [cursorY, sapoWidth, screenWidth]);

    const onTextLayout = useCallback(
        (event: TextLayoutEvent) => {
            if (!useTranslationStore.getState().displayText) {
                return;
            }

            const lines = event.nativeEvent.lines;
            lastLineRef.current = lines[lines.length - 1] ?? null;
            updateFrogPosition();
        },
        [updateFrogPosition],
    );

    const onTextContainerLayout = useCallback(
        (event: LayoutChangeEvent) => {
            textContainerHeightRef.current = event.nativeEvent.layout.height;
            updateFrogPosition();
        },
        [updateFrogPosition],
    );

    const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        // Ignore offsets from the previous response while the cleared layout settles.
        const state = useTranslationStore.getState();
        if (!state.displayText && !state.translationPreview) {
            return;
        }
        const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
        shouldStickToBottomRef.current =
            contentOffset.y + layoutMeasurement.height >= contentSize.height - 2;
    }, []);

    const onContentSizeChange = useCallback(() => {
        const state = useTranslationStore.getState();
        if (!state.displayText && !state.translationPreview) {
            scrollViewRef.current?.scrollTo({ y: 0, animated: false });
        } else if (shouldStickToBottomRef.current) {
            scrollViewRef.current?.scrollToEnd({ animated: false });
        }
    }, []);

    const responsePaddingBottom =
        FROG_TOP_OFFSET + 24 + insets.bottom + (streamError ? 0 : sapoBocaAbiertaHeight);

    return (
        <ScrollView
            ref={scrollViewRef}
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            onScroll={onScroll}
            onContentSizeChange={onContentSizeChange}
            scrollEventThrottle={16}
        >
            <View style={[styles.container, { paddingBottom: responsePaddingBottom }]}>
                {isCombinedResponse && translationPreview.length > 0 ? (
                    <TranslationPreview
                        text={translationPreview}
                        inputRef={previewInputRef}
                        onDismissSelection={onDismissPreviewSelection}
                        onInteractionStart={onDismissSelection}
                    />
                ) : null}
                <View>
                    <View style={styles.textContainer} onLayout={onTextContainerLayout}>
                        {streamError ? (
                            <>
                                <Text style={styles.errorText}>{streamError.message}</Text>
                                {streamError.subscriptionRequired ? (
                                    <Link
                                        href={APP_ROUTES.SUBSCRIPTION}
                                        style={styles.subscriptionLink}
                                    >
                                        View Polyglot
                                    </Link>
                                ) : null}
                            </>
                        ) : (
                            <SelectableText
                                text={displayText}
                                inputRef={responseInputRef}
                                accessibilityLabel="Response"
                                onTextLayout={onTextLayout}
                                onDismissSelection={onDismissSelection}
                                onInteractionStart={onDismissPreviewSelection}
                                style={styles.translatedText}
                            />
                        )}
                    </View>
                    {streamError ? (
                        <Image
                            source={frogs.closed}
                            resizeMode="contain"
                            accessible={false}
                            style={[styles.errorFrog, { width: sapoWidth, height: sapoHeight }]}
                        />
                    ) : (
                        <Animated.View
                            pointerEvents="none"
                            style={[
                                styles.frog,
                                { width: sapoWidth, height: sapoBocaAbiertaHeight },
                                frogAnimatedStyle,
                            ]}
                        >
                            <Animated.Image
                                source={frogs.closed}
                                resizeMode="contain"
                                style={[
                                    styles.frogImage,
                                    { width: sapoWidth, height: sapoHeight },
                                    closedMouthAnimatedStyle,
                                ]}
                            />
                            <Animated.Image
                                source={frogs.open}
                                resizeMode="contain"
                                style={[
                                    styles.frogImage,
                                    { width: sapoWidth, height: sapoBocaAbiertaHeight },
                                    openMouthAnimatedStyle,
                                ]}
                            />
                        </Animated.View>
                    )}
                </View>
            </View>
        </ScrollView>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        scrollView: {
            flex: 1,
        },
        scrollContent: {
            flexGrow: 1,
        },
        container: {
            flexGrow: 1,
            paddingHorizontal: 24,
            paddingVertical: 10,
            width: "100%",
            borderTopRightRadius: 20,
            borderBottomRightRadius: 20,
            backgroundColor: colors.background,
        },
        textContainer: {
            width: "100%",
            backgroundColor: colors.background,
        },
        frog: {
            position: "absolute",
            top: FROG_TOP_OFFSET,
        },
        errorFrog: {
            alignSelf: "flex-end",
            marginTop: FROG_TOP_OFFSET,
            transform: [{ scaleX: -1 }],
        },
        frogImage: {
            // Both poses share the same baseline despite their different heights.
            position: "absolute",
            bottom: 0,
            left: 0,
        },
        translatedText: {
            color: colors.text,
            ...TRANSLATION_TEXT_TYPOGRAPHY,
            textAlign: "left",
            textAlignVertical: "top",
            width: "100%",
            backgroundColor: colors.background,
            fontFamily: TINOS.regular,
            fontWeight: "400",
        },
        subscriptionLink: {
            marginTop: 12,
            color: colors.text,
            textDecorationLine: "underline",
        },
        errorText: {
            color: colors.error,
            fontSize: 16,
        },
    });
