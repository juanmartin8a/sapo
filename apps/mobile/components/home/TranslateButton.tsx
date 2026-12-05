import { useCallback } from "react";
import { Alert, View } from "react-native";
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

const TranslateButton = ({ pagerProgress }: TranslateButtonProps) => {
    const { colors, scheme } = useAppTheme();
    const translateButtonState = useTranslateButtonStore((state) => state.state);
    const lastInput = useTranslationStore((state) => state.lastInput);
    const singleScreen = usePagerStore((state) => state.singleScreen);
    const inputMatchesLastTranslation = useTranslationInputStore((state) =>
        lastInput !== null && state.text === lastInput
    );
    const hasText = useTranslationInputStore((state) => state.hasText);
    const { hasActiveSubscription, onlineAccessBlockReason } = useSubscriptionAccess();
    const showSubscriptionPrompt = useSubscriptionPrompt();

    const goToPage = usePagerStore((state) => state.goToPage);
    const operation = useTransformationOperationStore((state) => state.operation);
    const translateThenRespell = useTransformationOperationStore((state) => state.translateThenRespell);
    const onlineAction = getOnlineAction(operation, translateThenRespell);
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled);
    const isLocalTranslation = operation === 'translate' && isLocalModelEnabled;

    const sendMessage = useTranslationStore((state) => state.sendMessage);
    const stopStream = useTranslationStore((state) => state.stopStream);
    const arrowAnimatedStyle = useAnimatedStyle(() => ({
        opacity: singleScreen ? (inputMatchesLastTranslation ? 0 : 1) : 1 - pagerProgress.get(),
    }));
    const repeatAnimatedStyle = useAnimatedStyle(() => ({
        opacity: singleScreen ? (inputMatchesLastTranslation ? 1 : 0) : pagerProgress.get(),
    }));

    const next = useCallback(() => {
        if (translateButtonState === 'loading') {
            return;
        }

        if (translateButtonState === 'stop') {
            stopStream();
            goToPage(1);
            return;
        }

        if (translateButtonState !== 'repeat' && !hasText) {
            return;
        }

        const input = translateButtonState === 'repeat'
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
                `Shorten the input to ${inputLimit} characters before continuing.`
            );
            return;
        }

        triggerMediumImpactHaptic();

        void sendMessage(input);
    }, [
        goToPage, hasActiveSubscription, hasText, isLocalTranslation, lastInput, onlineAccessBlockReason,
        onlineAction, operation, sendMessage, showSubscriptionPrompt, stopStream, translateButtonState,
    ]);

    const actionLabel = operation === 'translate'
        ? "Translate"
        : translateThenRespell ? "translate & respell" : "Respell";
    const isRepeat = translateButtonState === 'repeat' || (singleScreen && inputMatchesLastTranslation);
    const repeatLabel = operation === 'translate'
        ? "Repeat translation"
        : translateThenRespell ? "Repeat translate & respell" : "Repeat respelling";

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={translateButtonState === 'stop'
                ? "Stop request"
                : isRepeat ? repeatLabel : actionLabel}
            onPress={next}
            disabled={
                translateButtonState === 'loading' ||
                (translateButtonState === 'next' && !hasText) ||
                (translateButtonState === 'repeat' && lastInput === null)
            }
        >
            <View style={{ padding: 6 }}>
                {(translateButtonState === 'next' || translateButtonState === 'repeat') && (
                    <View style={{ position: 'relative', width: 32, height: 32 }}>
                        <Animated.View style={[{ position: 'absolute' }, arrowAnimatedStyle]}>
                            <ArrowRightIcon
                                style={{ opacity: hasText ? 1.0 : scheme === 'dark' ? 0.55 : 0.35 }}
                                width={32}
                                height={32}
                                stroke={colors.text}
                            />
                        </Animated.View>
                        {lastInput !== null && (
                            <Animated.View style={[{ position: 'absolute' }, repeatAnimatedStyle]}>
                                <RepeatIcon width={32} height={32} stroke={colors.text} />
                            </Animated.View>
                        )}
                    </View>
                )}
                {translateButtonState === 'loading' && <MoreHorizontalIcon width={24} height={24} stroke={colors.text} />}
                {translateButtonState === 'stop' && <SquareIcon width={18} height={18} stroke={colors.text} fill={colors.text} />}
            </View>
        </Pressable>
    )
}

export default TranslateButton;
