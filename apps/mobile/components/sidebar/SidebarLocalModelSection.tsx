import { useCallback } from "react";
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNetworkState } from "expo-network";
import { useRouter } from "expo-router";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";

import ChevronRightIcon from "@/assets/icons/chevron-right.svg";
import { HOME_BOTTOM_SHEET_KEYS } from "@/constants/bottomSheets";
import { LOCAL_TRANSLATION_MODELS } from "@/constants/localModels";
import { APP_ROUTES } from "@/constants/routes";
import type { AppTheme } from "@/constants/theme";
import { UI_DISABLED_OPACITY } from "@/constants/ui";
import useThemeStyles from "@/hooks/useThemeStyles";
import {
    triggerErrorHaptic,
    triggerLightImpactHaptic,
    triggerSelectionHaptic,
} from "@/lib/haptics";
import useLocalModelStore from "@/stores/localModelStore";
import type { HomeBottomSheetKey } from "@/types/bottomSheets";

const FADE_IN = FadeIn.duration(180);
const FADE_OUT = FadeOut.duration(120);
const LAYOUT_TRANSITION = LinearTransition.duration(220);

type SidebarLocalModelSectionProps = {
    canUseOnlineFeatures: boolean;
    onRequestBottomSheet: (sheet: HomeBottomSheetKey) => void;
};

export default function SidebarLocalModelSection({
    canUseOnlineFeatures,
    onRequestBottomSheet,
}: SidebarLocalModelSectionProps) {
    const { styles, colors } = useThemeStyles(createStyles);
    const router = useRouter();
    const networkState = useNetworkState();
    const isLocalModelDownloaded = useLocalModelStore((state) => state.isDownloaded);
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled);
    const isLocalModelLoaded = useLocalModelStore((state) => state.isLoaded);
    const isLocalModelLoading = useLocalModelStore((state) => state.isLoading);
    const loadingLocalModelId = useLocalModelStore((state) => state.loadingModelId);
    const deletingLocalModelId = useLocalModelStore((state) => state.deletingModelId);
    const isLocalModelRefreshing = useLocalModelStore((state) => state.isRefreshing);
    const selectedLocalModelId = useLocalModelStore((state) => state.selectedModelId);
    const downloadedLocalModelCount = useLocalModelStore(
        (state) => state.downloadedModelIds.length,
    );

    const selectedLocalModel =
        LOCAL_TRANSLATION_MODELS.find((model) => model.id === selectedLocalModelId) ?? null;
    const hasSingleDownloadedLocalModel = downloadedLocalModelCount === 1;
    const hasInternetConnection =
        networkState.isInternetReachable ?? networkState.isConnected ?? false;
    const isSelectedLocalModelLoading =
        isLocalModelLoading && loadingLocalModelId === selectedLocalModelId;
    const isLocalModelBusy =
        isSelectedLocalModelLoading || isLocalModelRefreshing || deletingLocalModelId !== null;
    const shouldShowLoadModelButton = isLocalModelDownloaded && !isLocalModelLoaded;

    const handleSelectOnlineMode = useCallback(() => {
        if (!isLocalModelEnabled) {
            return;
        }
        triggerSelectionHaptic();
        useLocalModelStore.getState().setEnabled(false);
    }, [isLocalModelEnabled]);

    const handleSelectLocalMode = useCallback(() => {
        if (isLocalModelEnabled) {
            return;
        }
        triggerSelectionHaptic();
        useLocalModelStore.getState().setEnabled(true);
    }, [isLocalModelEnabled]);

    const handleLocalModelAction = useCallback(async () => {
        if (!isLocalModelDownloaded || isLocalModelLoaded || isLocalModelBusy) {
            return;
        }

        triggerLightImpactHaptic();

        try {
            await useLocalModelStore.getState().loadModel();
        } catch (error) {
            if (__DEV__) {
                console.warn("Unable to load local model", error);
            }

            triggerErrorHaptic();
            Alert.alert(
                "Unable to load local model",
                "Unable to load the local model. Please try again.",
            );
        }
    }, [isLocalModelBusy, isLocalModelDownloaded, isLocalModelLoaded]);

    const handleManageModelsPress = useCallback(() => {
        router.push(APP_ROUTES.LOCAL_MODELS);
    }, [router]);

    const handleLocalModelSelectorPress = useCallback(() => {
        if (downloadedLocalModelCount === 0) {
            handleManageModelsPress();
        } else if (downloadedLocalModelCount > 1) {
            onRequestBottomSheet(HOME_BOTTOM_SHEET_KEYS.LOCAL_MODEL);
        }
    }, [downloadedLocalModelCount, handleManageModelsPress, onRequestBottomSheet]);

    return (
        <Animated.View
            entering={FADE_IN}
            exiting={FADE_OUT}
            layout={LAYOUT_TRANSITION}
            style={styles.localModelContainer}
        >
            {canUseOnlineFeatures ? (
                <View style={styles.localModeToggleContainer}>
                    <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityState={{ selected: !isLocalModelEnabled }}
                        onPress={handleSelectOnlineMode}
                        activeOpacity={0.7}
                        style={[
                            styles.localModeOption,
                            !isLocalModelEnabled && styles.localModeOptionActive,
                        ]}
                    >
                        <View style={styles.localModeOnlineLabel}>
                            <Text
                                style={[
                                    styles.localModeOptionText,
                                    !isLocalModelEnabled && styles.localModeOptionTextActive,
                                ]}
                            >
                                Online
                            </Text>
                            <View
                                style={[
                                    styles.statusDot,
                                    hasInternetConnection
                                        ? styles.statusDotPositive
                                        : styles.statusDotOffline,
                                ]}
                            />
                        </View>
                    </TouchableOpacity>
                    <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityState={{ selected: isLocalModelEnabled }}
                        onPress={handleSelectLocalMode}
                        activeOpacity={0.7}
                        style={[
                            styles.localModeOption,
                            isLocalModelEnabled && styles.localModeOptionActive,
                        ]}
                    >
                        <Text
                            style={[
                                styles.localModeOptionText,
                                isLocalModelEnabled && styles.localModeOptionTextActive,
                            ]}
                        >
                            Local
                        </Text>
                    </TouchableOpacity>
                </View>
            ) : null}
            <View
                style={[
                    styles.localModelSelectorContainer,
                    !canUseOnlineFeatures && styles.localModelSelectorContainerNoToggle,
                ]}
            >
                <Text style={styles.localModelSelectorLabel}>Local model:</Text>
                <TouchableOpacity
                    accessibilityRole="button"
                    onPress={handleLocalModelSelectorPress}
                    disabled={hasSingleDownloadedLocalModel}
                    activeOpacity={0.7}
                >
                    <View style={styles.localModelSelectorField}>
                        <View style={styles.localModelNameContainer}>
                            <Text style={styles.localModelSelectorText} numberOfLines={1}>
                                {selectedLocalModel?.displayName ?? "None"}
                            </Text>
                            {selectedLocalModel ? (
                                <View
                                    style={[
                                        styles.statusDot,
                                        isSelectedLocalModelLoading
                                            ? styles.statusDotLoading
                                            : isLocalModelLoaded
                                              ? styles.statusDotPositive
                                              : styles.statusDotIdle,
                                    ]}
                                />
                            ) : null}
                        </View>
                        {!hasSingleDownloadedLocalModel ? (
                            <ChevronRightIcon width={22} height={22} stroke={colors.text} />
                        ) : null}
                    </View>
                </TouchableOpacity>
            </View>
            {shouldShowLoadModelButton ? (
                <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
                    <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityState={{
                            disabled: isLocalModelBusy,
                            busy: isSelectedLocalModelLoading,
                        }}
                        onPress={handleLocalModelAction}
                        disabled={isLocalModelBusy}
                        activeOpacity={0.78}
                        style={[
                            styles.localModelActionButton,
                            isLocalModelBusy && styles.localModelActionButtonDisabled,
                        ]}
                    >
                        <View style={styles.localModelActionButtonContent}>
                            <Text style={styles.localModelActionButtonText}>Load model</Text>
                            {isSelectedLocalModelLoading ? (
                                <View style={styles.localModelActionSpinner} pointerEvents="none">
                                    <ActivityIndicator color={colors.onPrimary} size="small" />
                                </View>
                            ) : null}
                        </View>
                    </TouchableOpacity>
                </Animated.View>
            ) : null}
            <Animated.View layout={LAYOUT_TRANSITION}>
                <TouchableOpacity
                    accessibilityRole="button"
                    onPress={handleManageModelsPress}
                    activeOpacity={0.78}
                    style={[styles.localModelActionButton, styles.manageModelsButton]}
                >
                    <View style={styles.localModelActionButtonContent}>
                        <Text
                            style={[
                                styles.localModelActionButtonText,
                                styles.manageModelsButtonText,
                            ]}
                        >
                            Manage models
                        </Text>
                    </View>
                </TouchableOpacity>
            </Animated.View>
        </Animated.View>
    );
}

const createStyles = ({ colors, scheme }: AppTheme) =>
    StyleSheet.create({
        localModelContainer: {
            paddingVertical: 12,
            marginTop: 32,
        },
        localModelSelectorContainer: {
            paddingTop: 32,
        },
        localModelSelectorContainerNoToggle: {
            paddingTop: 0,
        },
        manageModelsButton: {
            marginTop: 32,
            backgroundColor: colors.raised,
        },
        manageModelsButtonText: {
            color: colors.text,
        },
        localModelSelectorLabel: {
            color: colors.subtle,
            fontSize: 15,
            fontWeight: "500",
            marginBottom: 2,
        },
        localModelSelectorField: {
            width: "100%",
            minHeight: 34,
            alignItems: "center",
            flexDirection: "row",
            justifyContent: "space-between",
        },
        localModelNameContainer: {
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
        },
        localModelSelectorText: {
            flexShrink: 1,
            fontSize: 16,
            lineHeight: 18,
            color: colors.text,
            fontWeight: "500",
        },
        statusDot: {
            width: 5,
            height: 5,
            borderRadius: 3,
        },
        statusDotIdle: {
            backgroundColor: colors.subtle,
        },
        statusDotLoading: {
            backgroundColor: "#FFCC00",
        },
        statusDotPositive: {
            backgroundColor: "#34C759",
        },
        statusDotOffline: {
            backgroundColor: "#FF3B30",
        },
        localModelActionButton: {
            width: "100%",
            minHeight: 42,
            marginTop: 8,
            borderRadius: 12,
            backgroundColor: colors.primary,
            alignItems: "stretch",
            justifyContent: "center",
            paddingVertical: 12,
            paddingHorizontal: 16,
        },
        localModelActionButtonDisabled: {
            opacity: UI_DISABLED_OPACITY,
        },
        localModelActionButtonText: {
            color: colors.onPrimary,
            fontSize: 14,
            fontWeight: "600",
        },
        localModelActionButtonContent: {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            position: "relative",
        },
        localModelActionSpinner: {
            position: "absolute",
            right: 0,
            top: 0,
            bottom: 0,
            justifyContent: "center",
        },
        localModeToggleContainer: {
            width: "100%",
            flexDirection: "row",
            gap: 8,
        },
        localModeOption: {
            flex: 1,
            minHeight: 42,
            paddingVertical: 12,
            paddingHorizontal: 12,
            backgroundColor: "transparent",
            borderRadius: 12,
            alignItems: "flex-start",
            justifyContent: "center",
        },
        localModeOptionActive: {
            backgroundColor: scheme === "dark" ? "#ffffff" : colors.primary,
        },
        localModeOptionText: {
            fontSize: 14,
            fontWeight: "600",
            color: colors.text,
        },
        localModeOptionTextActive: {
            color: colors.onPrimary,
        },
        localModeOnlineLabel: {
            width: "100%",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-start",
            gap: 6,
        },
    });
