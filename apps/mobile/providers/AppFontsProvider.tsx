import { useEffect, type ReactNode } from "react";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";

import { TINOS } from "@/constants/fonts";

const fonts = {
    [TINOS.regular]: require("@/assets/fonts/tinos/Tinos-Regular.ttf"),
    [TINOS.bold]: require("@/assets/fonts/tinos/Tinos-Bold.ttf"),
};

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function AppFontsProvider({ children }: { children: ReactNode }) {
    const [loaded, error] = useFonts(fonts);

    useEffect(() => {
        if (loaded || error) {
            void SplashScreen.hideAsync().catch(() => undefined);
        }
        if (error) {
            throw error;
        }
    }, [loaded, error]);

    if (!loaded) {
        return null;
    }

    return children;
}
