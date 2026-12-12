import { StyleSheet, Text, View } from "react-native";
import { OtpInput } from "react-native-otp-entry";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppTheme } from "@/constants/theme";
import useDemoSignIn from "@/hooks/useDemoSignIn";
import useThemeStyles from "@/hooks/useThemeStyles";

const OTP_TEXT_INPUT_PROPS = {
    accessibilityLabel: "Six-digit demo access code",
    autoComplete: "off",
    caretHidden: true,
} as const;

export default function DemoAccessScreen() {
    const { styles, colors } = useThemeStyles(createStyles);
    const insets = useSafeAreaInsets();
    const { disabled, handleSubmit } = useDemoSignIn();

    return (
        <View style={[styles.container, { paddingBottom: Math.max(insets.bottom, 24) }]}>
            <Text style={styles.description}>Enter your six-digit access code:</Text>
            <View style={styles.panel}>
                <OtpInput
                    numberOfDigits={6}
                    type="numeric"
                    autoFocus={false}
                    blurOnFilled
                    disabled={disabled}
                    focusColor={colors.muted}
                    hideStick
                    onFilled={(code) => {
                        void handleSubmit(code);
                    }}
                    textInputProps={OTP_TEXT_INPUT_PROPS}
                    theme={{
                        containerStyle: styles.otp,
                        pinCodeContainerStyle: styles.digit,
                        focusedPinCodeContainerStyle: styles.focusedDigit,
                        pinCodeTextStyle: styles.digitText,
                    }}
                />
            </View>
        </View>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        container: {
            paddingTop: 32,
            paddingHorizontal: 28,
            backgroundColor: colors.background,
            gap: 20,
        },
        description: {
            fontSize: 15,
            lineHeight: 22,
            color: colors.muted,
        },
        panel: {
            paddingBottom: 8,
        },
        otp: {
            width: 264,
            maxWidth: "100%",
            alignSelf: "center",
        },
        digit: {
            flex: 1,
            maxWidth: 38,
            height: 46,
            marginHorizontal: 2,
            borderRadius: 8,
            borderColor: colors.border,
            borderWidth: 1,
        },
        focusedDigit: {
            borderColor: colors.text,
            borderWidth: 1.5,
        },
        digitText: {
            fontSize: 21,
            color: colors.text,
        },
    });
