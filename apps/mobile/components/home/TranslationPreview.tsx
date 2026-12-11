import type { AppTheme } from "@/constants/theme";
import useThemeStyles from "@/hooks/useThemeStyles";
import SelectableText from "./SelectableText";
import { TRANSLATION_TEXT_TYPOGRAPHY } from "@/constants/ui";
import { useState, type Ref } from "react";
import { Pressable, Text, type TextInputInstance, View, StyleSheet } from "react-native";

interface TranslationPreviewProps {
    text: string;
    inputRef?: Ref<TextInputInstance>;
    onDismissSelection?: () => void;
    onInteractionStart?: () => void;
}

export default function TranslationPreview({
    text,
    inputRef,
    onDismissSelection,
    onInteractionStart,
}: TranslationPreviewProps) {
    const { styles } = useThemeStyles(createStyles);
    const [expanded, setExpanded] = useState(true);
    const [measurement, setMeasurement] = useState({ text: "", exceedsTwoLines: false });
    const isSameOrGrowingText =
        measurement.text.length > 0 &&
        (measurement.text === text ||
            (measurement.exceedsTwoLines && text.startsWith(measurement.text)));
    const canCollapse = isSameOrGrowingText && measurement.exceedsTwoLines;
    const toggleExpanded = () => {
        onDismissSelection?.();
        onInteractionStart?.();
        setExpanded((value) => !value);
    };

    return (
        <View style={styles.container}>
            <Text
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                pointerEvents="none"
                style={[styles.text, styles.measurement]}
                onTextLayout={({ nativeEvent: { lines } }) => {
                    const nextExceeds = lines.length > 2;
                    setMeasurement((current) => {
                        if (
                            current.exceedsTwoLines === nextExceeds &&
                            (current.text === text ||
                                (nextExceeds &&
                                    current.text.length > 0 &&
                                    text.startsWith(current.text)))
                        ) {
                            return current;
                        }
                        return { text, exceedsTwoLines: nextExceeds };
                    });
                }}
            >
                {text}
            </Text>
            {expanded || !canCollapse ? (
                <SelectableText
                    text={text}
                    inputRef={inputRef}
                    accessibilityLabel="Translation"
                    style={styles.text}
                    onDismissSelection={onDismissSelection}
                    onInteractionStart={onInteractionStart}
                />
            ) : (
                <Text
                    selectable
                    numberOfLines={2}
                    ellipsizeMode="tail"
                    accessibilityLabel="Translation preview"
                    onPressIn={onInteractionStart}
                    style={styles.text}
                >
                    {text}
                </Text>
            )}
            {canCollapse ? (
                <Pressable
                    onPress={toggleExpanded}
                    accessibilityRole="button"
                    accessibilityLabel={
                        expanded ? "Show less translation" : "Show full translation"
                    }
                    accessibilityState={{ expanded }}
                    hitSlop={10}
                    style={styles.toggle}
                >
                    <Text style={styles.toggleText}>
                        {expanded ? "Show less" : "Show translation"}
                    </Text>
                    <View
                        accessible={false}
                        style={[styles.chevron, expanded && styles.chevronExpanded]}
                    />
                </Pressable>
            ) : null}
        </View>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        container: { marginBottom: 8 },
        text: { ...TRANSLATION_TEXT_TYPOGRAPHY, color: colors.subtle },
        measurement: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
        toggle: {
            paddingTop: 4,
            flexDirection: "row",
            alignItems: "flex-start",
            alignSelf: "flex-start",
            gap: 8,
        },
        toggleText: {
            fontSize: 14,
            lineHeight: 20,
            color: colors.subtle,
            textDecorationLine: "underline",
        },
        chevron: {
            width: 7,
            height: 7,
            borderRightWidth: 1.5,
            borderBottomWidth: 1.5,
            borderColor: colors.subtle,
            transform: [{ rotate: "45deg" }],
            marginTop: 5,
        },
        chevronExpanded: { transform: [{ rotate: "225deg" }], marginTop: 8 },
    });
