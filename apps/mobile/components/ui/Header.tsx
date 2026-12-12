import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TINOS } from "@/constants/fonts";
import type { AppTheme } from "@/constants/theme";
import useThemeStyles from "@/hooks/useThemeStyles";

type HeaderProps = {
    title: string;
    leftComponent: ReactNode;
    rightComponent: ReactNode;
};

export default function Header({ title, leftComponent, rightComponent }: HeaderProps) {
    const { styles } = useThemeStyles(createStyles);
    const insets = useSafeAreaInsets();

    return (
        <View style={[styles.header, { height: 60 + insets.top, paddingTop: insets.top }]}>
            <View style={[styles.sideContainer, styles.leftSide, { top: insets.top }]}>
                {leftComponent}
            </View>

            <View style={styles.titleContainer}>
                <Text style={styles.titleText}>{title}</Text>
            </View>

            <View style={[styles.sideContainer, styles.rightSide, { top: insets.top }]}>
                {rightComponent}
            </View>
        </View>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        header: {
            width: "100%",
            justifyContent: "center",
            alignItems: "center",
        },
        sideContainer: {
            position: "absolute",
            height: "100%",
            justifyContent: "center",
        },
        leftSide: {
            left: 18,
        },
        rightSide: {
            right: 18,
            alignItems: "flex-end",
        },
        titleContainer: {
            alignItems: "center",
        },
        titleText: {
            color: colors.text,
            fontFamily: TINOS.bold,
            fontSize: 20,
        },
    });
