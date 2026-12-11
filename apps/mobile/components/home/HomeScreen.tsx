import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    StyleSheet,
    Text,
    type TextInputInstance,
    TouchableWithoutFeedback,
    useWindowDimensions,
    View,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useSharedValue } from "react-native-reanimated";

import SidebarIcon from "@/assets/icons/sidebar.svg";
import HomePager, { type HomePagerHandle } from "@/components/home/HomePager";
import LanguageSelectorBottomSheet from "@/components/home/LanguageSelectorBottomSheet";
import LocalModelSelectorBottomSheet from "@/components/home/LocalModelSelectorBottomSheet";
import TextToTranslateInput from "@/components/home/TextToTranslateInput";
import Translate from "@/components/home/Translate";
import TranslateButton from "@/components/home/TranslateButton";
import Sidebar from "@/components/sidebar/Sidebar";
import Header from "@/components/ui/Header";
import type { AppTheme } from "@/constants/theme";
import useSidebarDrawer from "@/hooks/useSidebarDrawer";
import useThemeStyles from "@/hooks/useThemeStyles";
import useLocalModelStore from "@/stores/localModelStore";
import usePagerStore from "@/stores/pagerStore";
import useTransformationOperationStore from "@/stores/transformationOperationStore";
import useTranslationStore from "@/stores/translationStore";

function dismissInputSelection(input: TextInputInstance | null) {
    // Blurring alone can leave the selected range highlighted in a read-only UITextView.
    input?.setSelection(0, 0);
    input?.blur();
}

function HomeOperationLabel({ styles }: { styles: ReturnType<typeof createStyles> }) {
    const operation = useTransformationOperationStore((state) => state.operation);
    const translateThenRespell = useTransformationOperationStore(
        (state) => state.translateThenRespell,
    );
    const isLocalModelEnabled = useLocalModelStore((state) => state.isEnabled);
    const operationText = operation.charAt(0).toUpperCase() + operation.slice(1);
    const operationLabel =
        operation === "respell"
            ? translateThenRespell
                ? "Translate & Respell :)"
                : "Respell :)"
            : isLocalModelEnabled
              ? `${operationText} | local :)`
              : `${operationText} :)`;

    return (
        <View style={styles.operationLabel}>
            <Text style={styles.operationText}>{operationLabel}</Text>
        </View>
    );
}

export default function HomeScreen() {
    const { styles, colors } = useThemeStyles(createStyles);
    const { width: windowWidth } = useWindowDimensions();
    const sidebarWidth = windowWidth * 0.7;
    const pagerRef = useRef<HomePagerHandle>(null);
    const responseInputRef = useRef<TextInputInstance>(null);
    const previewInputRef = useRef<TextInputInstance>(null);
    const pos = useRef(0);
    const pagerProgress = useSharedValue(0);
    const [inputKeyboardOffset, setInputKeyboardOffset] = useState(0);
    const pagerNativeGesture = useMemo(() => Gesture.Native(), []);
    const singleScreen = usePagerStore((state) => state.singleScreen);

    const dismissResponseSelection = useCallback(() => {
        dismissInputSelection(responseInputRef.current);
    }, []);
    const dismissPreviewSelection = useCallback(() => {
        dismissInputSelection(previewInputRef.current);
    }, []);
    const dismissTextSelections = useCallback(() => {
        dismissInputSelection(responseInputRef.current);
        dismissInputSelection(previewInputRef.current);
    }, []);

    const {
        sideBarTranslationX,
        isSidebarOverlayMounted,
        panGesture,
        overlayTapGesture,
        mainContentAnimatedStyle,
        openSidebar,
        handleSidebarPressIn,
        handleSidebarPressOut,
    } = useSidebarDrawer(sidebarWidth, singleScreen, pagerNativeGesture);

    useEffect(() => () => useTranslationStore.getState().disconnectStream(), []);

    useEffect(() => {
        pos.current = 0;
        usePagerStore.getState().setPos(0);
        pagerProgress.set(0);
    }, [pagerProgress, singleScreen]);

    useEffect(() => {
        return usePagerStore.subscribe(({ newPos }, { newPos: prevNewPos }) => {
            if (newPos !== prevNewPos) {
                pagerRef.current?.setPage(newPos);
            }
        });
    }, []);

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
            <GestureHandlerRootView style={styles.flex}>
                <GestureDetector gesture={panGesture}>
                    <View style={styles.flex}>
                        <Sidebar translationX={sideBarTranslationX} width={sidebarWidth} />

                        <Animated.View style={[styles.mainContent, mainContentAnimatedStyle]}>
                            {/* Includes the safe-area header and the operation label. */}
                            <View
                                onLayout={(event) =>
                                    setInputKeyboardOffset(event.nativeEvent.layout.height)
                                }
                            >
                                <Header
                                    title="S A P O"
                                    leftComponent={
                                        <TouchableWithoutFeedback
                                            accessibilityRole="button"
                                            accessibilityLabel="Translation options"
                                            onPressIn={handleSidebarPressIn}
                                            onPress={openSidebar}
                                            onPressOut={handleSidebarPressOut}
                                        >
                                            <View style={styles.sidebarButton}>
                                                <SidebarIcon
                                                    width={40}
                                                    height={32}
                                                    stroke={colors.text}
                                                />
                                            </View>
                                        </TouchableWithoutFeedback>
                                    }
                                    rightComponent={
                                        <TranslateButton pagerProgress={pagerProgress} />
                                    }
                                />
                                <HomeOperationLabel styles={styles} />
                            </View>
                            {singleScreen ? (
                                <View style={styles.pagerView}>
                                    <View style={styles.singleScreenPane}>{input}</View>
                                    <View style={[styles.singleScreenPane, styles.responsePane]}>
                                        {response}
                                    </View>
                                </View>
                            ) : (
                                <GestureDetector gesture={pagerNativeGesture}>
                                    <HomePager
                                        ref={pagerRef}
                                        progress={pagerProgress}
                                        style={styles.pagerView}
                                        initialPage={0}
                                        onPageScrollStateChanged={(event) => {
                                            if (event.nativeEvent.pageScrollState === "idle") {
                                                const pagerStore = usePagerStore.getState();
                                                if (pagerStore.pos !== pos.current) {
                                                    pagerStore.setPos(pos.current);
                                                }
                                            }
                                        }}
                                        overScrollMode="never"
                                        keyboardDismissMode="on-drag"
                                        orientation="horizontal"
                                        onPageSelected={(event) => {
                                            pos.current = event.nativeEvent.position;
                                        }}
                                    >
                                        <View key="1" style={styles.page}>
                                            {input}
                                        </View>
                                        <View key="2" style={styles.page}>
                                            {response}
                                        </View>
                                    </HomePager>
                                </GestureDetector>
                            )}
                            {isSidebarOverlayMounted ? (
                                <GestureDetector gesture={overlayTapGesture}>
                                    <Animated.View style={styles.mainContentOverlay} />
                                </GestureDetector>
                            ) : null}
                        </Animated.View>
                    </View>
                </GestureDetector>
                <LanguageSelectorBottomSheet kind="target" />
                <LanguageSelectorBottomSheet kind="respell" />
                <LanguageSelectorBottomSheet kind="source" />
                <LocalModelSelectorBottomSheet />
            </GestureHandlerRootView>
        </View>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        flex: {
            flex: 1,
        },
        container: {
            flex: 1,
            backgroundColor: colors.background,
        },
        mainContent: {
            flex: 1,
            backgroundColor: colors.background,
            flexDirection: "column",
        },
        mainContentOverlay: {
            position: "absolute",
            zIndex: 2,
            width: "100%",
            height: "100%",
            backgroundColor: "rgba(0,0,0,0)",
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
        },
    });
