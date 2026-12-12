import { useCallback } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { Pressable } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import ArrowRightIcon from "@/assets/icons/arrow-right.svg";
import MoreHorizontalIcon from "@/assets/icons/more-horizontal.svg";
import RepeatIcon from "@/assets/icons/repeat.svg";
import SquareIcon from "@/assets/icons/square.svg";
import { getOnlineAction } from "@/constants/subscription";
import useSubscriptionAccess from "@/hooks/useSubscriptionAccess";
import useSubscriptionPrompt from "@/hooks/useSubscriptionPrompt";
import { triggerErrorHaptic, triggerMediumImpactHaptic } from "@/lib/haptics";
import { useAppTheme } from "@/providers/AppThemeProvider";
import useLocalModelStore from "@/stores/localModelStore";
import usePagerStore from "@/stores/pagerStore";
import useTransformationOperationStore from "@/stores/transformationOperationStore";
import useTranslateButtonStore from "@/stores/translateButtonStore";
import useTranslationInputStore from "@/stores/translationInputStore";
import useTranslationStore from "@/stores/translationStore";
import { getCharacterCount, getInputLimit } from "@/utils/inputLimits";

type TranslateButtonProps = {
    pagerProgress: SharedValue<number>;
};

export default function TranslateButton({ pagerProgress }: TranslateButtonProps) {
    const { colors, scheme } = useAppTheme();
    const translateButtonState = useTranslateButtonStore((state) => state.state);
    const lastInput = useTranslationStore((state) => state.lastInput);
    const singleScreen = usePagerStore((state) => state.singleScreen);
    const inputMatchesLastTranslation = useTranslationInputStore(
        (state) => singleScreen && lastInput !== null && state.text === lastInput,
    );
    const hasText = useTranslationInputStore((state) => state.hasText);
    const { hasActiveSubscription, onlineAccessBlockReason } = useSubscriptionAccess();
    const showSubscriptionPrompt = useSubscriptionPrompt();

    const operation = useTransformationOperationStore((state) => state.operation);
    const translateThenRespell = useTransformationOperationStore(
        (state) => state.translateThenRespell,
    );
    const onlineAction = getOnlineAction(operation, translateThenRespell);
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled);
    const isLocalTranslation = operation === "translate" && isLocalModelEnabled;

    const arrowAnimatedStyle = useAnimatedStyle(() => ({
        opacity: singleScreen ? (inputMatchesLastTranslation ? 0 : 1) : 1 - pagerProgress.get(),
    }));
    const repeatAnimatedStyle = useAnimatedStyle(() => ({
        opacity: singleScreen ? (inputMatchesLastTranslation ? 1 : 0) : pagerProgress.get(),
    }));

    const handlePress = useCallback(() => {
        if (translateButtonState === "loading") {
            return;
        }

        if (translateButtonState === "stop") {
            useTranslationStore.getState().stopStream();
            usePagerStore.getState().goToPage(1);
            return;
        }

        if (translateButtonState !== "repeat" && !hasText) {
            return;
        }

        const input =
            translateButtonState === "repeat"
                ? lastInput
                : useTranslationInputStore.getState().text;
        if (!input) {
            return;
        }

        if (!isLocalTranslation && onlineAccessBlockReason) {
            triggerErrorHaptic();
            showSubscriptionPrompt(onlineAction, onlineAccessBlockReason);
            return;
        }

        const inputLimit = getInputLimit(operation, hasActiveSubscription, isLocalTranslation);
        if (inputLimit !== null && getCharacterCount(input) > inputLimit) {
            Alert.alert(
                "Input limit exceeded",
                `Shorten the input to ${inputLimit} characters before continuing.`,
            );
            return;
        }

        triggerMediumImpactHaptic();
        void useTranslationStore.getState().sendMessage(input);
    }, [
        hasActiveSubscription,
        hasText,
        isLocalTranslation,
        lastInput,
        onlineAccessBlockReason,
        onlineAction,
        operation,
        showSubscriptionPrompt,
        translateButtonState,
    ]);

    const actionLabel =
        operation === "translate"
            ? "Translate"
            : translateThenRespell
              ? "translate & respell"
              : "Respell";
    const isRepeat = translateButtonState === "repeat" || inputMatchesLastTranslation;
    const repeatLabel =
        operation === "translate"
            ? "Repeat translation"
            : translateThenRespell
              ? "Repeat translate & respell"
              : "Repeat respelling";

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={
                translateButtonState === "stop"
                    ? "Stop request"
                    : isRepeat
                      ? repeatLabel
                      : actionLabel
            }
            onPress={handlePress}
            disabled={
                translateButtonState === "loading" ||
                (translateButtonState === "next" && !hasText) ||
                (translateButtonState === "repeat" && lastInput === null)
            }
        >
            <View style={styles.buttonContent}>
                {translateButtonState === "next" || translateButtonState === "repeat" ? (
                    <View style={styles.iconStack}>
                        <Animated.View style={[styles.iconLayer, arrowAnimatedStyle]}>
                            <ArrowRightIcon
                                style={{
                                    opacity: hasText ? 1.0 : scheme === "dark" ? 0.55 : 0.35,
                                }}
                                width={32}
                                height={32}
                                stroke={colors.text}
                            />
                        </Animated.View>
                        {lastInput !== null ? (
                            <Animated.View style={[styles.iconLayer, repeatAnimatedStyle]}>
                                <RepeatIcon width={32} height={32} stroke={colors.text} />
                            </Animated.View>
                        ) : null}
                    </View>
                ) : null}
                {translateButtonState === "loading" ? (
                    <MoreHorizontalIcon width={24} height={24} stroke={colors.text} />
                ) : null}
                {translateButtonState === "stop" ? (
                    <SquareIcon width={18} height={18} stroke={colors.text} fill={colors.text} />
                ) : null}
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    buttonContent: {
        padding: 6,
    },
    iconStack: {
        position: "relative",
        width: 32,
        height: 32,
    },
    iconLayer: {
        position: "absolute",
    },
});
