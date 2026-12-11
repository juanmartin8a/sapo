import { Linking, StyleSheet, Text } from "react-native";

import { PRIVACY_POLICY_URL, TERMS_OF_USE_URL } from "@sapo/client-core/constants/legal";
import type { AppTheme } from "@/constants/theme";
import useThemeStyles from "@/hooks/useThemeStyles";

function openLegalUrl(url: string) {
    void Linking.openURL(url).catch((error) => {
        if (__DEV__) {
            console.warn("Unable to open legal URL", url, error);
        }
    });
}

export default function AuthLegalNotice() {
    const { styles } = useThemeStyles(createStyles);
    return (
        <Text style={styles.notice}>
            {"By continuing, you agree to our "}
            <Text
                accessibilityRole="link"
                onPress={() => openLegalUrl(TERMS_OF_USE_URL)}
                style={styles.link}
            >
                Terms of Use
            </Text>
            {" and acknowledge our "}
            <Text
                accessibilityRole="link"
                onPress={() => openLegalUrl(PRIVACY_POLICY_URL)}
                style={styles.link}
            >
                Privacy Policy
            </Text>
            .
        </Text>
    );
}

const createStyles = ({ colors }: AppTheme) =>
    StyleSheet.create({
        notice: {
            color: colors.muted,
            fontSize: 12,
            lineHeight: 17,
            marginTop: 4,
            textAlign: "center",
        },
        link: {
            color: colors.link,
            fontSize: 12,
            fontWeight: "600",
            lineHeight: 17,
        },
    });
