import { useCallback } from "react";
import { Alert } from "react-native";
import { useRouter } from "expo-router";

import { APP_ROUTES } from "@/constants/routes";
import { SUBSCRIPTION_REQUIRED_MESSAGE } from "@/constants/subscription";

export default function useSubscriptionPrompt() {
    const router = useRouter();
    return useCallback(() => {
        Alert.alert("Subscription required", SUBSCRIPTION_REQUIRED_MESSAGE, [
            { text: "Cancel", style: "cancel" },
            { text: "View Polyglot", onPress: () => router.push(APP_ROUTES.SUBSCRIPTION) },
        ]);
    }, [router]);
}
