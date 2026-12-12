import { HStack, Picker, RNHostView, Text } from "@expo/ui/swift-ui";
import {
    foregroundStyle,
    listRowBackground,
    pickerStyle,
    tag,
    tint,
} from "@expo/ui/swift-ui/modifiers";

import SettingsIcon from "@/components/settings/ui/SettingsIcon";
import { THEME_ICONS, THEME_OPTIONS } from "@/constants/theme";
import { useAppTheme, useThemePreference } from "@/providers/AppThemeProvider";

const labelTextModifiers = [foregroundStyle("primary")];
const menuPickerStyle = pickerStyle("menu");

export default function SettingsAppearanceSection() {
    const { settingsColors } = useAppTheme();
    const { preference, setPreference } = useThemePreference();

    return (
        <Picker
            label={
                <HStack spacing={12}>
                    <RNHostView matchContents>
                        <SettingsIcon
                            icon={THEME_ICONS[preference]}
                            color={settingsColors.primaryText}
                        />
                    </RNHostView>
                    <Text modifiers={labelTextModifiers}>Appearance</Text>
                </HStack>
            }
            selection={preference}
            onSelectionChange={setPreference}
            modifiers={[
                menuPickerStyle,
                tint(settingsColors.mutedText),
                listRowBackground(settingsColors.surface),
            ]}
        >
            {THEME_OPTIONS.map((option) => (
                <Text key={option.value} modifiers={[tag(option.value)]}>
                    {option.label}
                </Text>
            ))}
        </Picker>
    );
}
