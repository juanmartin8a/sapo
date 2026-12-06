import type { AppTheme } from '@/constants/theme';
import useThemeStyles from '@/hooks/useThemeStyles';
/* eslint-disable react-hooks/immutability -- Reanimated shared values are intentionally mutated in worklets. */
import { useRef, useState, useEffect, useCallback, useMemo } from "react";
import { Platform, StyleSheet, View, Keyboard, Text, TouchableWithoutFeedback, useWindowDimensions } from "react-native";
import { GestureHandlerRootView, GestureDetector, Gesture } from "react-native-gesture-handler";
import Animated, {
    cancelAnimation,
    useSharedValue,
    useAnimatedStyle,
    useAnimatedReaction,
    withTiming,
    withSpring,
    Easing,
} from 'react-native-reanimated';
import { runOnJS } from 'react-native-worklets';
import Sidebar from "@/components/sidebar/Sidebar";
import Translate from "@/components/home/Translate";
import useSidebarStore from "@/stores/sidebarStore";
import useTransformationOperationStore from "@/stores/transformationOperationStore";
import Header from "@/components/ui/Header";
import TranslateButton from "@/components/home/TranslateButton";
import SidebarIcon from "@/assets/icons/sidebar.svg";
import TextToTranslateInput from "@/components/home/TextToTranslateInput";
import useTranslationStore from "@/stores/translationStore";
import usePagerStore from "@/stores/pagerStore";
import useLocalModelStore from "@/stores/localModelStore";
import SourceLanguageSelectorBottomSheet from "@/components/home/SourceLanguageSelectorBottomSheet";
import RespellLanguageSelectorBottomSheet from "./RespellLanguageSelectorBottomSheet";
import TargetLanguageSelectorBottomSheet from "@/components/home/TargetLanguageSelectorBottomSheet";
import LocalModelSelectorBottomSheet from "@/components/home/LocalModelSelectorBottomSheet";
import { triggerLightImpactHaptic } from "@/lib/haptics";
import useTextSelection from "@/hooks/useTextSelection";
import HomePager, { type HomePagerHandle } from "@/components/home/HomePager";

export default function HomeScreen() {
    const { styles, colors } = useThemeStyles(createStyles);
    const { width: windowWidth } = useWindowDimensions();
    const sidebarWidth = windowWidth * 0.7;
    const pagerRef = useRef<HomePagerHandle>(null);
    const { inputRef: responseInputRef, dismissSelection: dismissResponseSelection } = useTextSelection();
    const { inputRef: previewInputRef, dismissSelection: dismissPreviewSelection } = useTextSelection();
    const dismissTextSelections = useCallback(() => {
        dismissResponseSelection();
        dismissPreviewSelection();
    }, [dismissResponseSelection, dismissPreviewSelection]);
    const pagerProgress = useSharedValue(0);
    const sideBarTranslationX = useSharedValue(0);
    const isAnimating = useSharedValue(false);
    const animationTargetX = useSharedValue(0);
    const overlayCloseTapLocked = useSharedValue(false);
    const gestureStartX = useSharedValue(0);
    const gestureStartIsOpen = useSharedValue(false);
    const gestureAnimationTargetX = useSharedValue(0);
    const gesturePreviousTranslationX = useSharedValue(0);
    const hasCapturedSidebarGesture = useSharedValue(false);

    const pos = useRef<number>(0);
    const sidebarPressCompletedRef = useRef(false);
    const sidebarPressFrameRef = useRef<number | null>(null);

    const [inputKeyboardOffset, setInputKeyboardOffset] = useState(0);
    const [isSidebarOverlayMounted, setIsSidebarOverlayMounted] = useState(false);
    const pagerNativeGesture = useMemo(() => Gesture.Native(), []);

    const isSidebarOpen = useSidebarStore(state => state.isOpen);
    const isSidebarOpenOrClosed = useSidebarStore(state => state.isSidebarOpenOrClosed);
    const singleScreen = usePagerStore(state => state.singleScreen);
    const disconnectStream = useTranslationStore(state => state.disconnectStream);
    const setPos = usePagerStore(state => state.setPos);

    const operation = useTransformationOperationStore((state) => state.operation);
    const translateThenRespell = useTransformationOperationStore((state) => state.translateThenRespell);
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled);
    const operationText = operation.charAt(0).toUpperCase() + operation.slice(1);
    const operationLabel = operation === 'respell'
        ? translateThenRespell ? 'Translate & Respell :)' : 'Respell :)'
        : isLocalModelEnabled
            ? `${operationText} | local :)`
            : `${operationText} :)`;

    const setSidebarStateJS = useCallback(
        (isOpen: boolean) => {
            isSidebarOpenOrClosed(isOpen);
        },
        [isSidebarOpenOrClosed]
    );

    const setSidebarOverlayMountedJS = useCallback((isMounted: boolean) => {
        setIsSidebarOverlayMounted(isMounted);
    }, []);

    const triggerSidebarHapticJS = useCallback(() => {
        triggerLightImpactHaptic();
    }, []);

    useAnimatedReaction(
        () => sideBarTranslationX.value > 0,
        (isOnScreen, wasOnScreen) => {
            if (wasOnScreen === null || isOnScreen === wasOnScreen) return;

            runOnJS(setSidebarOverlayMountedJS)(isOnScreen);
        }
    );

    const animateToTarget = useCallback((target: number, releaseVelocityX?: number) => {
        'worklet';
        if (sideBarTranslationX.value === target) {
            isAnimating.value = false;
            animationTargetX.value = target;
            overlayCloseTapLocked.value = false;
            runOnJS(setSidebarStateJS)(target === sidebarWidth);
            return
        }

        isAnimating.value = true;
        animationTargetX.value = target;

        const onAnimationFinished = (isFinished?: boolean) => {
            if (!isFinished) return
            isAnimating.value = false;

            const isOpen = target === sidebarWidth
            runOnJS(setSidebarStateJS)(isOpen)
            overlayCloseTapLocked.value = false;
        };

        if (releaseVelocityX === undefined) {
            sideBarTranslationX.value = withTiming(
                target,
                { duration: 300, easing: Easing.bezier(0.4, 0, 0.2, 1) },
                onAnimationFinished
            );
            return;
        }

        sideBarTranslationX.value = withSpring(
            target,
            {
                damping: 34,
                mass: 1,
                overshootClamping: true,
                stiffness: 300,
                velocity: releaseVelocityX,
            },
            onAnimationFinished
        );
    }, [animationTargetX, isAnimating, overlayCloseTapLocked, setSidebarStateJS, sideBarTranslationX, sidebarWidth]);

    const openSidebar = useCallback(() => {
        if (isAnimating.value) return;
        sidebarPressCompletedRef.current = true;
        triggerSidebarHapticJS();
        Keyboard.dismiss();
        animateToTarget(sidebarWidth)
    }, [animateToTarget, isAnimating, sidebarWidth, triggerSidebarHapticJS]);

    const handleSidebarPressIn = useCallback(() => {
        if (sidebarPressFrameRef.current !== null) {
            cancelAnimationFrame(sidebarPressFrameRef.current);
            sidebarPressFrameRef.current = null;
        }
        sidebarPressCompletedRef.current = false;
        setSidebarOverlayMountedJS(true);
    }, [setSidebarOverlayMountedJS]);

    const handleSidebarPressOut = useCallback(() => {
        sidebarPressFrameRef.current = requestAnimationFrame(() => {
            sidebarPressFrameRef.current = null;
            if (sidebarPressCompletedRef.current || isAnimating.value || sideBarTranslationX.value > 0) return;

            setSidebarOverlayMountedJS(false);
        });
    }, [isAnimating, setSidebarOverlayMountedJS, sideBarTranslationX]);

    const panGesture = useMemo(() => {
        const gesture = Gesture.Pan()
            .activeOffsetX([-8, 8])
            .failOffsetY([-12, 12]);

        if (Platform.OS !== "web" && !singleScreen) {
            gesture.requireExternalGestureToFail(pagerNativeGesture);
        }

        // This chain starts from a variable, so callbacks need explicit worklet directives.
        return gesture
            .onBegin(() => {
                'worklet';
                gestureStartX.value = sideBarTranslationX.value;
                gestureStartIsOpen.value = sideBarTranslationX.value >= sidebarWidth / 2;
                gestureAnimationTargetX.value = animationTargetX.value;
                gesturePreviousTranslationX.value = 0;
                hasCapturedSidebarGesture.value = !isAnimating.value;
            })
            .onUpdate((event) => {
                'worklet';
                const dragDeltaX = event.translationX - gesturePreviousTranslationX.value;
                gesturePreviousTranslationX.value = event.translationX;

                if (!hasCapturedSidebarGesture.value) {
                    const isDraggingAgainstAnimation = gestureAnimationTargetX.value === sidebarWidth
                        ? dragDeltaX < 0
                        : dragDeltaX > 0;

                    if (!isDraggingAgainstAnimation) return;

                    if (isAnimating.value) {
                        cancelAnimation(sideBarTranslationX);
                        isAnimating.value = false;
                    }

                    hasCapturedSidebarGesture.value = true;
                    gestureStartX.value = sideBarTranslationX.value - event.translationX;
                }

                const proposedPosition = gestureStartX.value + event.translationX;

                const clamped = Math.max(0, Math.min(sidebarWidth, proposedPosition))

                sideBarTranslationX.value = clamped;
            })
            .onEnd((event) => {
                'worklet';
                if (!hasCapturedSidebarGesture.value) return;
                if (isAnimating.value) return;

                const currentX = sideBarTranslationX.value;
                const flingVelocity = 400;

                let shouldOpen = currentX > sidebarWidth / 2;

                if (event.velocityX > flingVelocity) {
                    shouldOpen = true;
                } else if (event.velocityX < -flingVelocity) {
                    shouldOpen = false;
                }

                const didSidebarStateChange = shouldOpen !== gestureStartIsOpen.value;

                if (didSidebarStateChange) {
                    runOnJS(triggerSidebarHapticJS)();
                }
                animateToTarget(shouldOpen ? sidebarWidth : 0, event.velocityX);
            })
            .onFinalize((_event, successful) => {
                'worklet';
                const shouldSettle = hasCapturedSidebarGesture.value && !successful && !isAnimating.value;
                hasCapturedSidebarGesture.value = false;

                if (shouldSettle) {
                    animateToTarget(gestureStartIsOpen.value ? sidebarWidth : 0);
                }
            });
    }, [animateToTarget, animationTargetX, gestureAnimationTargetX, gesturePreviousTranslationX, gestureStartIsOpen, gestureStartX, hasCapturedSidebarGesture, isAnimating, pagerNativeGesture, singleScreen, sideBarTranslationX, sidebarWidth, triggerSidebarHapticJS]);

    const overlayTapGesture = useMemo(() => {
        return Gesture.Tap()
            .maxDuration(2000)
            .shouldCancelWhenOutside(false)
            .onEnd((_event, successful) => {
                if (!successful) return;
                if (overlayCloseTapLocked.value) return;

                overlayCloseTapLocked.value = true;
                runOnJS(triggerSidebarHapticJS)();
                animateToTarget(0);
            });
    }, [animateToTarget, overlayCloseTapLocked, triggerSidebarHapticJS]);

    useEffect(() => () => disconnectStream(), [disconnectStream]);

    useEffect(() => {
        pos.current = 0;
        setPos(0);
        pagerProgress.set(0);
    }, [singleScreen, pagerProgress, setPos]);

    useEffect(() => {
        const unsubscribe = usePagerStore.subscribe(
            ({ newPos }, { newPos: prevNewPos }) => {
                if (newPos !== prevNewPos) {
                    pagerRef.current?.setPage(newPos);
                }
            }
        );
        return () => unsubscribe();
    }, []);

    useEffect(() => {
        cancelAnimation(sideBarTranslationX);
        sideBarTranslationX.set(isSidebarOpen ? sidebarWidth : 0);
        animationTargetX.set(isSidebarOpen ? sidebarWidth : 0);
        isAnimating.set(false);
        overlayCloseTapLocked.set(false);
    }, [animationTargetX, isAnimating, isSidebarOpen, overlayCloseTapLocked, sideBarTranslationX, sidebarWidth]);

    useEffect(() => () => {
        if (sidebarPressFrameRef.current !== null) {
            cancelAnimationFrame(sidebarPressFrameRef.current);
        }
    }, []);

    const mainContentAnimatedStyle = useAnimatedStyle(() => {
        return {
            transform: [{ translateX: sideBarTranslationX.value }],
        };
    });

    const input = <TextToTranslateInput keyboardVerticalOffset={inputKeyboardOffset} />;
    const response = (
        <Translate
            responseInputRef={responseInputRef}
            previewInputRef={previewInputRef}
            onDismissSelection={dismissResponseSelection}
            onDismissPreviewSelection={dismissPreviewSelection}
        />
    );

    return (
        <View style={styles.container} onTouchStart={dismissTextSelections}>
            <GestureHandlerRootView style={{ flex: 1 }}>
                <GestureDetector gesture={panGesture}>
                    <View style={{ flex: 1 }}>
                        <Sidebar translationX={sideBarTranslationX} width={sidebarWidth} />

                        <Animated.View style={[styles.mainContent, mainContentAnimatedStyle]}>
                            {/* Includes the safe-area header and the operation label. */}
                            <View onLayout={(event) => setInputKeyboardOffset(event.nativeEvent.layout.height)}>
                                <Header
                                    title={"S A P O"}
                                    leftComponent={(
                                        <TouchableWithoutFeedback
                                            accessibilityRole="button"
                                            accessibilityLabel="Translation options"
                                            onPressIn={handleSidebarPressIn}
                                            onPress={openSidebar}
                                            onPressOut={handleSidebarPressOut}
                                        >
                                            <View style={styles.sidebarButton}>
                                                <SidebarIcon width={40} height={32} stroke={colors.text} />
                                            </View>
                                        </TouchableWithoutFeedback>
                                    )}
                                    rightComponent={<TranslateButton pagerProgress={pagerProgress} />}
                                />
                                <View style={styles.operationLabel}>
                                    <Text style={styles.operationText}>{operationLabel}</Text>
                                </View>
                            </View>
                            {singleScreen ? (
                                <View style={styles.pagerView}>
                                    <View style={styles.singleScreenPane}>{input}</View>
                                    <View style={[styles.singleScreenPane, styles.responsePane]}>{response}</View>
                                </View>
                            ) : (
                                <GestureDetector gesture={pagerNativeGesture}>
                                    <HomePager
                                        ref={pagerRef}
                                        progress={pagerProgress}
                                        style={styles.pagerView}
                                        initialPage={0}
                                        onPageScrollStateChanged={(e) => {
                                            if (e.nativeEvent.pageScrollState === 'idle') {
                                                if (usePagerStore.getState().pos !== pos.current) {
                                                    setPos(pos.current)
                                                }
                                            }
                                        }}
                                        scrollEnabled={true}
                                        overScrollMode="never"
                                        keyboardDismissMode="on-drag"
                                        orientation="horizontal"
                                        onPageSelected={
                                            (e) => {
                                                pos.current = e.nativeEvent.position
                                            }
                                        }
                                    >
                                        <View key="1" style={styles.page}>{input}</View>
                                        <View key="2" style={styles.page}>{response}</View>
                                    </HomePager>
                                </GestureDetector>
                            )}
                            {isSidebarOverlayMounted && (
                                <GestureDetector gesture={overlayTapGesture}>
                                    <Animated.View style={styles.mainContentOverlay} />
                                </GestureDetector>
                            )}
                        </Animated.View>
                    </View>
                </GestureDetector>
                <TargetLanguageSelectorBottomSheet />
                <RespellLanguageSelectorBottomSheet />
                <SourceLanguageSelectorBottomSheet />
                <LocalModelSelectorBottomSheet />
            </GestureHandlerRootView>
        </View>
    );
}

const createStyles = ({ colors }: AppTheme) => StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: colors.background,
    },
    mainContent: {
        flex: 1,
        backgroundColor: colors.background,
        flexDirection: "column"
    },
    mainContentOverlay: {
        position: "absolute",
        zIndex: 2,
        width: "100%",
        height: "100%",
        backgroundColor: "rgba(0,0,0,0)"
    },
    page: {
        width: "100%",
        height: "100%",
    },
    singleScreenPane: {
        flex: 1,
        minHeight: 0,
    },
    responsePane: {
        borderTopWidth: 1,
        borderTopColor: colors.strongBorder,
    },
    pagerView: {
        flex: 1,
    },
    sidebarButton: {
        padding: 6,
    },
    operationLabel: {
        paddingHorizontal: 24,
        paddingBottom: 3,
    },
    operationText: {
        fontSize: 13,
        lineHeight: 13,
        color: colors.subtle,
        fontWeight: "500",
    }
});
