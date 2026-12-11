/* eslint-disable react-hooks/immutability -- Reanimated shared values are intentionally mutated in worklets. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { Gesture } from "react-native-gesture-handler";
import {
    cancelAnimation,
    Easing,
    useAnimatedReaction,
    useAnimatedStyle,
    useSharedValue,
    withSpring,
    withTiming,
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";

import { triggerLightImpactHaptic } from "@/lib/haptics";
import useSidebarStore from "@/stores/sidebarStore";

function setSidebarOpenJS(isOpen: boolean) {
    useSidebarStore.getState().setIsOpen(isOpen);
}

export default function useSidebarDrawer(
    sidebarWidth: number,
    singleScreen: boolean,
    pagerNativeGesture: ReturnType<typeof Gesture.Native>,
) {
    const sideBarTranslationX = useSharedValue(0);
    const isAnimating = useSharedValue(false);
    const animationTargetX = useSharedValue(0);
    const overlayCloseTapLocked = useSharedValue(false);
    const gestureStartX = useSharedValue(0);
    const gestureStartIsOpen = useSharedValue(false);
    const gestureAnimationTargetX = useSharedValue(0);
    const gesturePreviousTranslationX = useSharedValue(0);
    const hasCapturedSidebarGesture = useSharedValue(false);

    const sidebarPressCompletedRef = useRef(false);
    const sidebarPressFrameRef = useRef<number | null>(null);
    const [isSidebarOverlayMounted, setIsSidebarOverlayMounted] = useState(
        () => useSidebarStore.getState().isOpen,
    );

    useAnimatedReaction(
        () => sideBarTranslationX.value > 0,
        (isOnScreen, wasOnScreen) => {
            if (wasOnScreen === null || isOnScreen === wasOnScreen) {
                return;
            }
            runOnJS(setIsSidebarOverlayMounted)(isOnScreen);
        },
    );

    const animateToTarget = useCallback(
        (target: number, releaseVelocityX?: number) => {
            "worklet";
            if (sideBarTranslationX.value === target) {
                isAnimating.value = false;
                animationTargetX.value = target;
                overlayCloseTapLocked.value = false;
                runOnJS(setSidebarOpenJS)(target === sidebarWidth);
                return;
            }

            isAnimating.value = true;
            animationTargetX.value = target;

            const onAnimationFinished = (isFinished?: boolean) => {
                if (!isFinished) {
                    return;
                }
                isAnimating.value = false;
                runOnJS(setSidebarOpenJS)(target === sidebarWidth);
                overlayCloseTapLocked.value = false;
            };

            if (releaseVelocityX === undefined) {
                sideBarTranslationX.value = withTiming(
                    target,
                    { duration: 300, easing: Easing.bezier(0.4, 0, 0.2, 1) },
                    onAnimationFinished,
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
                onAnimationFinished,
            );
        },
        [animationTargetX, isAnimating, overlayCloseTapLocked, sideBarTranslationX, sidebarWidth],
    );

    const openSidebar = useCallback(() => {
        if (isAnimating.get()) {
            return;
        }
        sidebarPressCompletedRef.current = true;
        triggerLightImpactHaptic();
        Keyboard.dismiss();
        animateToTarget(sidebarWidth);
    }, [animateToTarget, isAnimating, sidebarWidth]);

    const handleSidebarPressIn = useCallback(() => {
        if (sidebarPressFrameRef.current !== null) {
            cancelAnimationFrame(sidebarPressFrameRef.current);
            sidebarPressFrameRef.current = null;
        }
        sidebarPressCompletedRef.current = false;
        setIsSidebarOverlayMounted(true);
    }, []);

    const handleSidebarPressOut = useCallback(() => {
        sidebarPressFrameRef.current = requestAnimationFrame(() => {
            sidebarPressFrameRef.current = null;
            if (
                sidebarPressCompletedRef.current ||
                isAnimating.get() ||
                sideBarTranslationX.get() > 0
            ) {
                return;
            }
            setIsSidebarOverlayMounted(false);
        });
    }, [isAnimating, sideBarTranslationX]);

    const panGesture = useMemo(() => {
        const gesture = Gesture.Pan().activeOffsetX([-8, 8]).failOffsetY([-12, 12]);

        if (Platform.OS !== "web" && !singleScreen) {
            gesture.requireExternalGestureToFail(pagerNativeGesture);
        }

        // This chain starts from a variable, so callbacks need explicit worklet directives.
        return gesture
            .onBegin(() => {
                "worklet";
                gestureStartX.value = sideBarTranslationX.value;
                gestureStartIsOpen.value = sideBarTranslationX.value >= sidebarWidth / 2;
                gestureAnimationTargetX.value = animationTargetX.value;
                gesturePreviousTranslationX.value = 0;
                hasCapturedSidebarGesture.value = !isAnimating.value;
            })
            .onUpdate((event) => {
                "worklet";
                const dragDeltaX = event.translationX - gesturePreviousTranslationX.value;
                gesturePreviousTranslationX.value = event.translationX;

                if (!hasCapturedSidebarGesture.value) {
                    const isDraggingAgainstAnimation =
                        gestureAnimationTargetX.value === sidebarWidth
                            ? dragDeltaX < 0
                            : dragDeltaX > 0;

                    if (!isDraggingAgainstAnimation) {
                        return;
                    }

                    if (isAnimating.value) {
                        cancelAnimation(sideBarTranslationX);
                        isAnimating.value = false;
                    }

                    hasCapturedSidebarGesture.value = true;
                    gestureStartX.value = sideBarTranslationX.value - event.translationX;
                }

                const proposedPosition = gestureStartX.value + event.translationX;
                sideBarTranslationX.value = Math.max(0, Math.min(sidebarWidth, proposedPosition));
            })
            .onEnd((event) => {
                "worklet";
                if (!hasCapturedSidebarGesture.value || isAnimating.value) {
                    return;
                }

                const currentX = sideBarTranslationX.value;
                const flingVelocity = 400;

                let shouldOpen = currentX > sidebarWidth / 2;
                if (event.velocityX > flingVelocity) {
                    shouldOpen = true;
                } else if (event.velocityX < -flingVelocity) {
                    shouldOpen = false;
                }

                if (shouldOpen !== gestureStartIsOpen.value) {
                    runOnJS(triggerLightImpactHaptic)();
                }
                animateToTarget(shouldOpen ? sidebarWidth : 0, event.velocityX);
            })
            .onFinalize((_event, successful) => {
                "worklet";
                const shouldSettle =
                    hasCapturedSidebarGesture.value && !successful && !isAnimating.value;
                hasCapturedSidebarGesture.value = false;

                if (shouldSettle) {
                    animateToTarget(gestureStartIsOpen.value ? sidebarWidth : 0);
                }
            });
    }, [
        animateToTarget,
        animationTargetX,
        gestureAnimationTargetX,
        gesturePreviousTranslationX,
        gestureStartIsOpen,
        gestureStartX,
        hasCapturedSidebarGesture,
        isAnimating,
        pagerNativeGesture,
        sideBarTranslationX,
        sidebarWidth,
        singleScreen,
    ]);

    const overlayTapGesture = useMemo(
        () =>
            Gesture.Tap()
                .maxDuration(2000)
                .shouldCancelWhenOutside(false)
                .onEnd((_event, successful) => {
                    if (!successful || overlayCloseTapLocked.value) {
                        return;
                    }

                    overlayCloseTapLocked.value = true;
                    runOnJS(triggerLightImpactHaptic)();
                    animateToTarget(0);
                }),
        [animateToTarget, overlayCloseTapLocked],
    );

    useEffect(() => {
        const targetX = useSidebarStore.getState().isOpen ? sidebarWidth : 0;
        cancelAnimation(sideBarTranslationX);
        sideBarTranslationX.set(targetX);
        animationTargetX.set(targetX);
        isAnimating.set(false);
        overlayCloseTapLocked.set(false);
    }, [animationTargetX, isAnimating, overlayCloseTapLocked, sideBarTranslationX, sidebarWidth]);

    useEffect(
        () => () => {
            if (sidebarPressFrameRef.current !== null) {
                cancelAnimationFrame(sidebarPressFrameRef.current);
            }
        },
        [],
    );

    const mainContentAnimatedStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: sideBarTranslationX.value }],
    }));

    return {
        sideBarTranslationX,
        isSidebarOverlayMounted,
        panGesture,
        overlayTapGesture,
        mainContentAnimatedStyle,
        openSidebar,
        handleSidebarPressIn,
        handleSidebarPressOut,
    };
}
