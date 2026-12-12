import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

function reportHapticError(error: unknown) {
    if (__DEV__) {
        console.warn("Unable to trigger haptic feedback", error);
    }
}

function trigger(haptic: () => Promise<void>) {
    try {
        void haptic().catch(reportHapticError);
    } catch (error) {
        reportHapticError(error);
    }
}

function triggerPlatformHaptic(
    androidHaptic: Haptics.AndroidHaptics,
    iosHaptic: () => Promise<void>,
) {
    if (Platform.OS === "web") {
        return;
    }

    if (Platform.OS === "android") {
        trigger(() => Haptics.performAndroidHapticsAsync(androidHaptic));
        return;
    }

    trigger(iosHaptic);
}

export function triggerSelectionHaptic() {
    triggerPlatformHaptic(Haptics.AndroidHaptics.Context_Click, () =>
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
    );
}

export function triggerLightImpactHaptic() {
    triggerPlatformHaptic(Haptics.AndroidHaptics.Long_Press, () =>
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
    );
}

export function triggerMediumImpactHaptic() {
    triggerPlatformHaptic(Haptics.AndroidHaptics.Long_Press, () =>
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy),
    );
}

export function triggerStrongImpactHaptic() {
    triggerPlatformHaptic(Haptics.AndroidHaptics.Confirm, () =>
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy),
    );
}

export function triggerWarningHaptic() {
    triggerPlatformHaptic(Haptics.AndroidHaptics.Reject, () =>
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
    );
}

export function triggerErrorHaptic() {
    triggerPlatformHaptic(Haptics.AndroidHaptics.Reject, () =>
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
    );
}
