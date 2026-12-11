import { useCallback, useRef, useState, type Ref } from "react";
import {
    Platform,
    StyleSheet,
    Text,
    TextInput,
    type TextInputInstance,
    type TextProps,
    View,
} from "react-native";

import type { AppTheme } from "@/constants/theme";
import useThemeStyles from "@/hooks/useThemeStyles";

type SelectableTextProps = Pick<TextProps, "style" | "onTextLayout" | "accessibilityLabel"> & {
    text: string;
    inputRef?: Ref<TextInputInstance>;
    onDismissSelection?: () => void;
    onInteractionStart?: () => void;
};

export default function SelectableText({
    text,
    inputRef,
    style,
    onTextLayout,
    accessibilityLabel,
    onDismissSelection,
    onInteractionStart,
}: SelectableTextProps) {
    const { styles } = useThemeStyles(createStyles);
    const hasSelection = useRef(false);
    const tap = useRef<{ x: number; y: number; startedAt: number; selected: boolean } | null>(null);
    const [nativeContentHeight, setNativeContentHeight] = useState(0);
    const [measurementReady, setMeasurementReady] = useState(false);
    const [measurementOffset, setMeasurementOffset] = useState(0);
    const handleMeasurementLayout = useCallback(() => {
        setMeasurementReady(true);
    }, []);
    const handleTextLayout = useCallback<NonNullable<TextProps["onTextLayout"]>>(
        (event) => {
            // Fabric emits TextInput contentSize only during updateLayoutMetrics, not
            // for every controlled text update. Recheck after Text lays out the new
            // content. Moving this invisible field by one point forces a native pass
            // without changing its measuring width or moving the visible text.
            // Events batched before the next render must request the same offset;
            // functional toggles could cancel each other and skip that native pass.
            setMeasurementOffset(measurementOffset === 0 ? 1 : 0);
            onTextLayout?.(event);
        },
        [measurementOffset, onTextLayout],
    );

    if (Platform.OS !== "ios") {
        return (
            <Text
                selectable
                style={[styles.color, style]}
                onTextLayout={onTextLayout}
                accessibilityLabel={accessibilityLabel}
            >
                {text || "\u200B"}
            </Text>
        );
    }

    return (
        <View>
            {/* Measure line positions and request a fresh native content-size measurement. */}
            <Text
                accessible={false}
                pointerEvents="none"
                onTextLayout={handleTextLayout}
                style={[style, styles.measurement]}
            >
                {text || "\u200B"}
            </Text>
            {/* UITextView includes font leading that RN's intrinsic height calculation omits.
                A non-scrolling field reports its constrained frame as contentSize, so measure
                in a separate scrolling field whose height is independent of the visible one. */}
            <TextInput
                // Fabric can recycle a field without resetting its last reported content size.
                // Lay out an empty field first so remounting an unchanged response still
                // reports its full native height instead of falling back to intrinsic sizing.
                value={measurementReady ? text : ""}
                onLayout={measurementReady ? undefined : handleMeasurementLayout}
                multiline
                editable={false}
                scrollEnabled
                pointerEvents="none"
                accessible={false}
                accessibilityElementsHidden
                showSoftInputOnFocus={false}
                caretHidden
                onContentSizeChange={({ nativeEvent: { contentSize } }) => {
                    setNativeContentHeight(Math.ceil(contentSize.height));
                }}
                style={[style, styles.input, styles.measurement, { top: measurementOffset }]}
            />
            <TextInput
                ref={inputRef}
                accessibilityLabel={accessibilityLabel}
                value={text}
                multiline
                editable={false}
                scrollEnabled={false}
                showSoftInputOnFocus={false}
                caretHidden
                onSelectionChange={({ nativeEvent: { selection } }) => {
                    hasSelection.current = selection.start !== selection.end;
                    // Preserve native selection creation and handle dragging.
                    if (hasSelection.current) {
                        tap.current = null;
                    }
                }}
                onTouchStart={(event) => {
                    event.stopPropagation();
                    onInteractionStart?.();
                    const { pageX, pageY, touches } = event.nativeEvent;
                    tap.current =
                        touches.length === 1
                            ? {
                                  x: pageX,
                                  y: pageY,
                                  startedAt: event.timeStamp,
                                  selected: hasSelection.current,
                              }
                            : null;
                }}
                onTouchMove={(event) => {
                    const start = tap.current;
                    if (
                        start &&
                        Math.hypot(
                            event.nativeEvent.pageX - start.x,
                            event.nativeEvent.pageY - start.y,
                        ) > 8
                    ) {
                        tap.current = null;
                    }
                }}
                onTouchEnd={(event) => {
                    const start = tap.current;
                    tap.current = null;
                    if (
                        !start ||
                        event.timeStamp - start.startedAt >= 200 ||
                        Math.hypot(
                            event.nativeEvent.pageX - start.x,
                            event.nativeEvent.pageY - start.y,
                        ) > 8
                    ) {
                        return;
                    }
                    if (start.selected) {
                        hasSelection.current = false;
                        onDismissSelection?.();
                    }
                }}
                onTouchCancel={() => {
                    tap.current = null;
                }}
                style={[styles.color, style, styles.input, { minHeight: nativeContentHeight }]}
            />
        </View>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        color: { color: colors.text },
        measurement: { position: "absolute", top: 0, right: 0, left: 0, opacity: 0 },
        input: { padding: 0, margin: 0, flexShrink: 0 },
    });
