import type { AppTheme } from '@/constants/theme';
import { TINOS } from '@/constants/fonts';
import useThemeStyles from '@/hooks/useThemeStyles';
import TranslationPreview from './TranslationPreview';
import { TRANSLATION_TEXT_TYPOGRAPHY } from '@/constants/ui';
import SelectableText from './SelectableText';
import { useEffect, useLayoutEffect, useRef, type Ref } from 'react';
import { View, Text, Image, type TextInputInstance, StyleSheet, ScrollView, type ScrollViewInstance, NativeSyntheticEvent, NativeScrollEvent, TextLayoutEvent, LayoutChangeEvent, useWindowDimensions } from 'react-native';
import Animated, {
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withDelay,
    withTiming,
} from 'react-native-reanimated';
import useTranslationStore from '@/stores/translationStore';
import { triggerLightImpactHaptic } from '@/lib/haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Link } from 'expo-router';
import { APP_ROUTES } from '@/constants/routes';

import { getTranslationFrogDimensions } from "@/utils/translationLayout";

const frogTopOffset = 10;

interface TranslateProps {
    responseInputRef?: Ref<TextInputInstance>;
    previewInputRef?: Ref<TextInputInstance>;
    onDismissPreviewSelection?: () => void;
    onDismissSelection?: () => void;
}

export default function Translate({
    responseInputRef,
    previewInputRef,
    onDismissSelection,
    onDismissPreviewSelection,
}: TranslateProps) {
    const { styles, frogs } = useThemeStyles(createStyles);
    const insets = useSafeAreaInsets();
    const { width: screenWidth } = useWindowDimensions();
    const translationPreview = useTranslationStore(state => state.translationPreview);
    const isCombinedResponse = useTranslationStore(state => state.isCombinedResponse);
    const displayText = useTranslationStore((state) => state.displayText);
    const mouthTriggerVersion = useTranslationStore((state) => state.mouthTriggerVersion);
    const streamStartVersion = useTranslationStore((state) => state.streamStartVersion);
    const streamError = useTranslationStore((state) => state.streamError);
    const isStreaming = useTranslationStore((state) => state.isStreaming);
    const activeStreamId = useTranslationStore((state) => state.activeStreamId);

    const {
        width: sapoWidth,
        closedMouthHeight: sapoHeight,
        openMouthHeight: sapoBocaAbiertaHeight,
    } = getTranslationFrogDimensions(screenWidth);
    const cursorY = useSharedValue(0);
    const mouthOpen = useSharedValue(0);
    const hasMountedRef = useRef(false);
    const wasStreamingRef = useRef(isStreaming);
    const streamStartVersionRef = useRef(streamStartVersion);
    const scrollViewRef = useRef<ScrollViewInstance>(null);
    const shouldStickToBottomRef = useRef(true);
    const textContainerHeightRef = useRef(0);
    const lastLineRef = useRef<TextLayoutEvent["nativeEvent"]["lines"][number] | null>(null);
    const previousStreamIdRef = useRef(activeStreamId);

    useEffect(() => {
        if (!hasMountedRef.current) {
            hasMountedRef.current = true;
            return;
        }

        mouthOpen.set(1);
        mouthOpen.set(withDelay(100, withTiming(0, { duration: 0 })));

        return () => {
            cancelAnimation(mouthOpen);
        };
    }, [mouthOpen, mouthTriggerVersion]);

    useEffect(() => {
        if (wasStreamingRef.current && !isStreaming) {
            triggerLightImpactHaptic();
        }
        wasStreamingRef.current = isStreaming;
    }, [isStreaming]);

    useEffect(() => {
        if (streamStartVersionRef.current !== streamStartVersion) {
            triggerLightImpactHaptic();
            streamStartVersionRef.current = streamStartVersion;
        }
    }, [streamStartVersion]);

    const frogAnimatedStyle = useAnimatedStyle(() => ({
        transform: [
            { translateX: screenWidth - 24 - (sapoWidth - (sapoWidth * 0.23)) },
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
        const isNewRequest = activeStreamId !== null && previousStreamIdRef.current !== activeStreamId;
        previousStreamIdRef.current = activeStreamId;
        if (!displayText || isNewRequest) {
            cursorY.set(0);
            shouldStickToBottomRef.current = true;
            textContainerHeightRef.current = 0;
            lastLineRef.current = null;
            scrollViewRef.current?.scrollTo({ y: 0, animated: false });
        }
    }, [activeStreamId, displayText, cursorY]);

    const updateFrogPosition = () => {
        const last = lastLineRef.current;
        if (!last) return;

        // iOS renders selectable text with UITextView, whose font leading can make
        // it taller than the hidden Text measurement. Anchor both cases to the
        // visible container so that drift does not accumulate over long responses.
        const textBottom = Math.max(last.y + last.height, textContainerHeightRef.current);
        if (last.width < (screenWidth - sapoWidth)) {
            cursorY.set(textBottom - last.height);
        } else {
            cursorY.set(textBottom - frogTopOffset);
        }
    };

    const onTextLayout = (e: TextLayoutEvent) => {
        if (!displayText) return;

        const lines = e.nativeEvent.lines;
        lastLineRef.current = lines[lines.length - 1] ?? null;
        updateFrogPosition();
    };

    const onTextContainerLayout = (e: LayoutChangeEvent) => {
        textContainerHeightRef.current = e.nativeEvent.layout.height;
        updateFrogPosition();
    };

    const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        // Ignore offsets from the previous response while the cleared layout settles.
        if (!displayText && !translationPreview) return;
        const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
        shouldStickToBottomRef.current =
            contentOffset.y + layoutMeasurement.height >= contentSize.height - 2;
    };

    const onContentSizeChange = () => {
        if (!displayText && !translationPreview) {
            scrollViewRef.current?.scrollTo({ y: 0, animated: false });
        } else if (shouldStickToBottomRef.current) {
            scrollViewRef.current?.scrollToEnd({ animated: false });
        }
    };

    const responsePaddingBottom = frogTopOffset + 24 + insets.bottom
        + (streamError ? 0 : sapoBocaAbiertaHeight);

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
                {isCombinedResponse && translationPreview.length > 0 && (
                    <TranslationPreview
                        text={translationPreview}
                        inputRef={previewInputRef}
                        onDismissSelection={onDismissPreviewSelection}
                        onInteractionStart={onDismissSelection}
                    />
                )}
                <View style={{ position: 'relative' }}>
                    <View style={styles.textContainer} onLayout={onTextContainerLayout}>
                        {streamError ? (
                            <>
                                <Text style={styles.errorText}>{streamError.message}</Text>
                                {streamError.subscriptionRequired && (
                                    <Link href={APP_ROUTES.SUBSCRIPTION} style={styles.subscriptionLink}>
                                        View Polyglot
                                    </Link>
                                )}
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
};

const createStyles = ({ colors }: AppTheme) => StyleSheet.create({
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
        top: frogTopOffset,
    },
    errorFrog: {
        alignSelf: "flex-end",
        marginTop: frogTopOffset,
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
        textDecorationLine: 'underline',
    },
    errorText: {
        color: colors.error,
        fontSize: 16,
    },
});
