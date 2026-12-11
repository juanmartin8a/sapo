import { Column, Picker, RNHostView, Row, Text } from "@expo/ui";

import SettingsIcon from "@/components/settings/ui/SettingsIcon";
import { THEME_ICONS, THEME_OPTIONS } from "@/constants/theme";
import { useAppTheme, useThemePreference } from "@/providers/AppThemeProvider";

export default function SettingsAppearanceSection() {
    const { settingsColors } = useAppTheme();
    const { preference, setPreference } = useThemePreference();

    return (
        <Column spacing={8}>
            <Row alignment="center" spacing={12}>
                <RNHostView matchContents>
                    <SettingsIcon
                        icon={THEME_ICONS[preference]}
                        color={settingsColors.primaryText}
                    />
                </RNHostView>
                <Text textStyle={{ color: settingsColors.primaryText }}>Appearance</Text>
            </Row>
            <Picker
                selectedValue={preference}
                onValueChange={setPreference}
                appearance="menu"
                accessibilityLabel="Appearance"
            >
                {THEME_OPTIONS.map((option) => (
                    <Picker.Item key={option.value} label={option.label} value={option.value} />
                ))}
            </Picker>
        </Column>
    );
}
