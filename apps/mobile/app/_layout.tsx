import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { ConvexReactClient } from "convex/react";
import { Stack } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { APP_ROUTE_NAMES } from "@/constants/routes";
import { authClient } from "@/lib/auth-client";
import AppFontsProvider from "@/providers/AppFontsProvider";
import AppThemeProvider, { useAppTheme } from "@/providers/AppThemeProvider";
import AuthGate from "@/providers/AuthGate";
import AuthStateProvider from "@/providers/AuthStateProvider";
import RevenueCatIdentitySync from "@/providers/RevenueCatIdentitySync";

WebBrowser.maybeCompleteAuthSession();

const convex = new ConvexReactClient(process.env.EXPO_PUBLIC_CONVEX_URL as string, {
    unsavedChangesWarning: false,
});

function AppStack() {
    const { colors } = useAppTheme();
    return (
        <Stack
            screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: colors.background },
            }}
        >
            <Stack.Screen
                name={APP_ROUTE_NAMES.DEMO_ACCESS}
                options={{
                    presentation: "formSheet",
                    sheetAllowedDetents: "fitToContents",
                    sheetGrabberVisible: true,
                    sheetCornerRadius: 28,
                }}
            />
        </Stack>
    );
}

export default function RootLayout() {
    return (
        <AppFontsProvider>
            <AppThemeProvider>
                <ConvexBetterAuthProvider client={convex} authClient={authClient}>
                    <AuthStateProvider>
                        <KeyboardProvider>
                            <AuthGate />
                            <RevenueCatIdentitySync />
                            <AppStack />
                        </KeyboardProvider>
                    </AuthStateProvider>
                </ConvexBetterAuthProvider>
            </AppThemeProvider>
        </AppFontsProvider>
    );
}
