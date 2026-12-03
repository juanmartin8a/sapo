import { useAppTheme } from '@/providers/AppThemeProvider';
import useTranslationInputStore from "@/stores/translationInputStore"
import useTranslateButtonStore from "@/stores/translateButtonStore"
import { Alert, View } from "react-native"
import ArrowRightIcon from "@/assets/icons/arrow-right.svg";
import RepeatIcon from "@/assets/icons/repeat.svg";
import SquareIcon from "@/assets/icons/square.svg";
import MoreHorizontalIcon from "@/assets/icons/more-horizontal.svg";
import usePagerStore from "@/stores/pagerStore";
import useTranslationStore from "@/stores/translationStore";
import { Pressable } from "react-native-gesture-handler";
import { useCallback } from "react";
import { useAuthState } from "@/providers/AuthStateProvider";
import useTransformationOperationStore from "@/stores/transformationOperationStore";
import useLocalModelStore from "@/stores/localModelStore";
import { triggerErrorHaptic, triggerMediumImpactHaptic } from "@/lib/haptics";
import { getCharacterCount, getInputLimit } from "@/utils/inputLimits";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import useSubscriptionAccess from "@/hooks/useSubscriptionAccess";
import useSubscriptionPrompt from "@/hooks/useSubscriptionPrompt";

type TranslateButtonProps = {
    pagerProgress: SharedValue<number>;
};

const TranslateButton = ({ pagerProgress }: TranslateButtonProps) => {
    const { colors, scheme } = useAppTheme();
    const translateButtonState = useTranslateButtonStore((state) => state.state)
    const lastInput = useTranslationStore((state) => state.lastInput)
    const singleScreen = usePagerStore((state) => state.singleScreen)
    const inputMatchesLastTranslation = useTranslationInputStore((state) =>
        lastInput !== null && state.text === lastInput
    )
    const hasText = useTranslationInputStore((state) => state.hasText)
    const { status: authStatus } = useAuthState()
    const isAuthPending = authStatus === 'checking'
    const isAuthenticatedUser = authStatus === 'authenticated'
    const { hasActiveSubscription, isActivating } = useSubscriptionAccess()
    const showSubscriptionPrompt = useSubscriptionPrompt();

    const goToPage = usePagerStore((state) => state.goToPage)
    const operation = useTransformationOperationStore((state) => state.operation)
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled)

    const sendMessage = useTranslationStore((state) => state.sendMessage)
    const stopStream = useTranslationStore((state) => state.stopStream)
    const repeatLastTranslation = useTranslationStore((state) => state.repeatLastTranslation)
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

        const text = useTranslationInputStore.getState().text;
        const input = translateButtonState === 'repeat' ? lastInput : text;
        if (!input) {
            return;
        }

        const requiresOnlineAuth = operation !== 'translate' || !isLocalModelEnabled;

        if (!isAuthenticatedUser && requiresOnlineAuth) {
            if (isAuthPending) {
                return;
            }

            triggerErrorHaptic();
            Alert.alert(
                "Sign in required",
                "Sign in with a Polyglot subscription to use online translation and respelling."
            );
            return;
        }

        const inputLimit = getInputLimit(operation, hasActiveSubscription, isLocalModelEnabled);

        if (inputLimit === null) {
            if (isActivating || hasActiveSubscription === null) {
                Alert.alert(
                    isActivating ? "Activating subscription" : "Checking subscription",
                    "Please wait a moment and try again."
                );
            } else {
                showSubscriptionPrompt();
            }
            return;
        }

        if (getCharacterCount(input) > inputLimit) {
            Alert.alert(
                "Input limit exceeded",
                `Shorten the input to ${inputLimit} characters before continuing.`
            );
            return;
        }

        triggerMediumImpactHaptic();

        if (translateButtonState === 'repeat') {
            repeatLastTranslation();
        } else {
            sendMessage(text)
        }

        goToPage(1);
    }, [goToPage, hasActiveSubscription, hasText, isActivating, isAuthPending, isAuthenticatedUser, isLocalModelEnabled, lastInput, operation, repeatLastTranslation, sendMessage, showSubscriptionPrompt, stopStream, translateButtonState]);


    return (
        <Pressable
            onPress={next}
            disabled={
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

export default TranslateButton
