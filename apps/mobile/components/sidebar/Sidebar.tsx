import { useCallback, useEffect } from "react";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, {
    FadeIn,
    FadeOut,
    LinearTransition,
    type SharedValue,
    useAnimatedStyle,
} from "react-native-reanimated";

import ChevronRightIcon from "@/assets/icons/chevron-right.svg";
import SidebarFooter from "@/components/sidebar/SidebarFooter";
import SidebarLocalModelSection from "@/components/sidebar/SidebarLocalModelSection";
import SidebarToggle from "@/components/sidebar/SidebarToggle";
import { HOME_BOTTOM_SHEET_KEYS } from "@/constants/bottomSheets";
import type { AppTheme } from "@/constants/theme";
import { UI_DISABLED_OPACITY } from "@/constants/ui";
import useSubscriptionAccess from "@/hooks/useSubscriptionAccess";
import useSubscriptionPrompt from "@/hooks/useSubscriptionPrompt";
import useThemeStyles from "@/hooks/useThemeStyles";
import { triggerErrorHaptic, triggerSelectionHaptic } from "@/lib/haptics";
import { useAuthState } from "@/providers/AuthStateProvider";
import useHomeBottomSheetStore from "@/stores/homeBottomSheetStore";
import useLanguageSelectionStore, {
    resolveSelectedLanguages,
} from "@/stores/languageSelectionStore";
import useLocalModelStore from "@/stores/localModelStore";
import usePagerStore from "@/stores/pagerStore";
import useTransformationOperationStore from "@/stores/transformationOperationStore";
import type { HomeBottomSheetKey } from "@/types/bottomSheets";

const FADE_IN = FadeIn.duration(180);
const FADE_OUT = FadeOut.duration(120);
const LAYOUT_TRANSITION = LinearTransition.duration(220);

type SidebarProps = {
    translationX: SharedValue<number>;
    width: number;
};

type SidebarLanguageRowProps = {
    label: string;
    value: string;
    onPress: () => void;
    colors: AppTheme["colors"];
    styles: ReturnType<typeof createStyles>;
    first?: boolean;
    animatedEntry?: boolean;
};

function SidebarLanguageRow({
    label,
    value,
    onPress,
    colors,
    styles,
    first = false,
    animatedEntry = false,
}: SidebarLanguageRowProps) {
    return (
        <Animated.View
            entering={animatedEntry ? FADE_IN : undefined}
            exiting={animatedEntry ? FADE_OUT : undefined}
            layout={animatedEntry ? undefined : LAYOUT_TRANSITION}
            style={[styles.inputContainer, first && styles.sourceInputContainer]}
        >
            <TouchableOpacity accessibilityRole="button" onPress={onPress} activeOpacity={0.7}>
                <View style={styles.field}>
                    <Text style={styles.label}>{label}</Text>
                    <View style={styles.languageValue}>
                        <Text style={styles.languageText} numberOfLines={1}>
                            {value}
                        </Text>
                        <ChevronRightIcon width={22} height={22} stroke={colors.text} />
                    </View>
                </View>
            </TouchableOpacity>
        </Animated.View>
    );
}

export default function Sidebar({ translationX, width }: SidebarProps) {
    const { styles, colors } = useThemeStyles(createStyles);
    const insets = useSafeAreaInsets();
    const { status: authStatus } = useAuthState();
    const { onlineAccessBlockReason, isConfirmedInactive: isSubscriptionInactive } =
        useSubscriptionAccess();
    const showSubscriptionPrompt = useSubscriptionPrompt();
    const singleScreen = usePagerStore((state) => state.singleScreen);
    const setSingleScreen = usePagerStore((state) => state.setSingleScreen);
    const operation = useTransformationOperationStore((state) => state.operation);
    const translateThenRespell = useTransformationOperationStore(
        (state) => state.translateThenRespell,
    );
    const setTranslateThenRespell = useTransformationOperationStore(
        (state) => state.setTranslateThenRespell,
    );
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled);
    const respellLanguage = useLanguageSelectionStore((state) => state.respellLanguage);
    const sourceLanguageId = useLanguageSelectionStore((state) => state.sourceLanguageId);
    const targetLanguageId = useLanguageSelectionStore((state) => state.targetLanguageId);
    const { inputLanguage, targetLanguage } = resolveSelectedLanguages({
        sourceLanguageId,
        targetLanguageId,
    });

    const canUseOnlineFeatures = onlineAccessBlockReason === null;
    const shouldUseLocalOnly = authStatus === "signed_out" || isSubscriptionInactive;

    const requestBottomSheet = useCallback((sheet: HomeBottomSheetKey) => {
        const { bottomSheet, loading, showBottomSheet } = useHomeBottomSheetStore.getState();
        if (!loading && bottomSheet !== sheet) {
            showBottomSheet(sheet);
        }
    }, []);

    const handleTranslatePress = useCallback(() => {
        if (operation === "translate") {
            return;
        }
        triggerSelectionHaptic();
        useTransformationOperationStore.getState().setOperation("translate");
    }, [operation]);

    const handleRespellPress = useCallback(() => {
        if (operation === "respell") {
            return;
        }

        if (onlineAccessBlockReason) {
            triggerErrorHaptic();
            showSubscriptionPrompt("respell", onlineAccessBlockReason);
            return;
        }

        triggerSelectionHaptic();
        useTransformationOperationStore.getState().setOperation("respell");
    }, [onlineAccessBlockReason, operation, showSubscriptionPrompt]);

    const handleInputLanguagePress = useCallback(() => {
        requestBottomSheet(HOME_BOTTOM_SHEET_KEYS.INPUT_LANGUAGE);
    }, [requestBottomSheet]);

    const handleTargetLanguagePress = useCallback(() => {
        requestBottomSheet(HOME_BOTTOM_SHEET_KEYS.TARGET_LANGUAGE);
    }, [requestBottomSheet]);

    const handleRespellLanguagePress = useCallback(() => {
        requestBottomSheet(HOME_BOTTOM_SHEET_KEYS.RESPELL_LANGUAGE);
    }, [requestBottomSheet]);

    useEffect(() => {
        void useLocalModelStore.getState().refreshDownloadedStatus();
    }, []);

    useEffect(() => {
        if (!shouldUseLocalOnly) {
            return;
        }

        if (operation === "respell") {
            useTransformationOperationStore.getState().setOperation("translate");
        }
        if (!isLocalModelEnabled) {
            useLocalModelStore.getState().setEnabled(true);
        }
    }, [isLocalModelEnabled, operation, shouldUseLocalOnly]);

    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: translationX.get() - width }],
    }));

    return (
        <Animated.View
            style={[
                styles.sideBar,
                animatedStyle,
                {
                    width,
                    paddingTop: insets.top,
                    paddingBottom: insets.bottom + 16,
                },
            ]}
        >
            <ScrollView
                style={styles.topContentScroll}
                contentContainerStyle={styles.topContent}
                alwaysBounceVertical={false}
                showsVerticalScrollIndicator={false}
            >
                <View style={styles.operationSection}>
                    <View style={styles.operationToggleContainer}>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityState={{ selected: operation === "translate" }}
                            onPress={handleTranslatePress}
                            activeOpacity={0.7}
                            style={[
                                styles.operationOption,
                                operation === "translate" && styles.operationOptionActive,
                            ]}
                        >
                            <Text
                                style={[
                                    styles.operationOptionText,
                                    operation === "translate" && styles.operationOptionTextActive,
                                ]}
                            >
                                Translate
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityState={{ selected: operation === "respell" }}
                            onPress={handleRespellPress}
                            activeOpacity={0.7}
                            style={[
                                styles.operationOption,
                                operation === "respell" && styles.operationOptionActive,
                                !canUseOnlineFeatures && styles.operationOptionDisabled,
                            ]}
                        >
                            <Text
                                style={[
                                    styles.operationOptionText,
                                    operation === "respell" && styles.operationOptionTextActive,
                                    !canUseOnlineFeatures && styles.operationOptionTextDisabled,
                                ]}
                            >
                                Respell
                            </Text>
                        </TouchableOpacity>
                    </View>
                </View>
                <View style={styles.modeToggleContainer}>
                    <SidebarToggle
                        label="Single screen"
                        value={singleScreen}
                        onValueChange={setSingleScreen}
                        lightThumb
                    />
                </View>
                {operation === "respell" ? (
                    <Animated.View
                        entering={FADE_IN}
                        exiting={FADE_OUT}
                        style={styles.modeToggleContainer}
                    >
                        <SidebarToggle
                            label="Translate first"
                            value={translateThenRespell}
                            onValueChange={setTranslateThenRespell}
                        />
                    </Animated.View>
                ) : null}
                <SidebarLanguageRow
                    label="Source:"
                    value={inputLanguage}
                    onPress={handleInputLanguagePress}
                    colors={colors}
                    styles={styles}
                    first
                />
                <SidebarLanguageRow
                    label="Target:"
                    value={targetLanguage}
                    onPress={handleTargetLanguagePress}
                    colors={colors}
                    styles={styles}
                />
                {operation === "respell" && translateThenRespell ? (
                    <SidebarLanguageRow
                        label="Respell:"
                        value={respellLanguage}
                        onPress={handleRespellLanguagePress}
                        colors={colors}
                        styles={styles}
                        animatedEntry
                    />
                ) : null}
                {operation === "translate" ? (
                    <SidebarLocalModelSection
                        canUseOnlineFeatures={canUseOnlineFeatures}
                        onRequestBottomSheet={requestBottomSheet}
                    />
                ) : null}
            </ScrollView>
            <SidebarFooter />
        </Animated.View>
    );
}

const createStyles = ({ colors, scheme }: AppTheme) =>
    StyleSheet.create({
        topContentScroll: {
            flex: 1,
        },
        topContent: {
            flexGrow: 1,
            paddingBottom: 20,
        },
        modeToggleContainer: {
            paddingVertical: 12,
        },
        inputContainer: {
            paddingVertical: 6,
        },
        sourceInputContainer: {
            marginTop: 32,
        },
        label: {
            fontSize: 15,
            fontWeight: "500",
            color: colors.subtle,
            marginRight: 12,
        },
        field: {
            width: "100%",
            minHeight: 34,
            justifyContent: "space-between",
            alignItems: "center",
            flexDirection: "row",
        },
        languageValue: {
            flex: 1,
            flexDirection: "row",
            justifyContent: "flex-end",
            alignItems: "center",
        },
        languageText: {
            flexShrink: 1,
            fontSize: 16,
            lineHeight: 18,
            color: colors.text,
            fontWeight: "500",
            textAlign: "right",
        },
        operationSection: {
            width: "100%",
            alignItems: "stretch",
            marginBottom: 32,
            marginTop: 8,
        },
        operationToggleContainer: {
            width: "100%",
            gap: 8,
        },
        operationOption: {
            paddingVertical: 12,
            paddingHorizontal: 16,
            backgroundColor: "transparent",
            borderRadius: 12,
        },
        operationOptionActive: {
            backgroundColor: scheme === "dark" ? "#ffffff" : colors.primary,
        },
        operationOptionDisabled: {
            opacity: UI_DISABLED_OPACITY,
        },
        operationOptionText: {
            fontSize: 14,
            fontWeight: "600",
            color: colors.text,
        },
        operationOptionTextActive: {
            color: colors.onPrimary,
        },
        operationOptionTextDisabled: {
            color: colors.dimmed,
        },
        sideBar: {
            position: "absolute",
            height: "100%",
            backgroundColor: colors.background,
            borderRightWidth: 1,
            borderRightColor: colors.strongBorder,
            zIndex: 1,
            paddingHorizontal: 20,
            justifyContent: "space-between",
        },
    });
