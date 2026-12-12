import { useCallback } from "react";
import { Alert } from "react-native";
import { useRouter } from "expo-router";

import { APP_ROUTES } from "@/constants/routes";
import { ONLINE_ACTION_LABELS, type OnlineAction } from "@/constants/subscription";
import type { OnlineAccessBlockReason } from "@/utils/subscription";

const SUBSCRIPTION_REQUIRED_MESSAGES: Record<OnlineAction, string> = {
    translate:
        "Online translation requires Polyglot. You can translate locally for free with a downloaded model.",
    respell: "Online respelling is included with a Polyglot subscription.",
    "translate-and-respell": "Using translate & respell online requires a Polyglot subscription.",
};

export default function useSubscriptionPrompt() {
    const router = useRouter();
    return useCallback(
        (action: OnlineAction, reason: OnlineAccessBlockReason) => {
            const label = ONLINE_ACTION_LABELS[action];
            switch (reason) {
                case "checking":
                    Alert.alert(
                        "Checking Polyglot access",
                        `SAPO is checking whether your account can use ${label}. Try again in a moment.`,
                    );
                    break;
                case "activating":
                    Alert.alert(
                        "Polyglot is activating",
                        `You can use ${label} once your subscription is active.`,
                    );
                    break;
                case "sign-in":
                    Alert.alert(
                        "Sign in required",
                        `Sign in with an account that has Polyglot to use ${label}.`,
                        [
                            { text: "Cancel", style: "cancel" },
                            { text: "Sign in", onPress: () => router.push(APP_ROUTES.AUTH) },
                        ],
                    );
                    break;
                case "subscription-required":
                    Alert.alert("Subscription required", SUBSCRIPTION_REQUIRED_MESSAGES[action], [
                        { text: "Cancel", style: "cancel" },
                        {
                            text: "View Polyglot",
                            onPress: () => router.push(APP_ROUTES.SUBSCRIPTION),
                        },
                    ]);
                    break;
            }
        },
        [router],
    );
}
