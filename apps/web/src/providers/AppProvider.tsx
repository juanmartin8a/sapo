import {
    createContext,
    createEffect,
    createSignal,
    onSettled,
    untrack,
    useContext,
} from "solid-js";
import type { JSX } from "@solidjs/web";
import { SUBSCRIPTION_REQUIRED_MESSAGE } from "@sapo/backend/constants/subscriptions";
import { createLocalModelStore } from "@/stores/localModelStore";
import { LOCAL_INPUT_LIMIT } from "@/lib/local-models/config";
import { createTranslationStore } from "@/stores/translationStore";
import { useAuthState } from "./AuthProvider";
import { loadPreferences, savePreferences } from "@/lib/preferences";
import { watchPwaThemeColor } from "@/lib/site-theme";
import { createPwaStore } from "@/stores/pwaStore";
import { DEFAULT_SUBSCRIPTION_PLAN_LIMITS } from "@/constants/translation";
import { requiresLocalTranslation, watchRespellAccess } from "./translation-access";

function createAppState(pwa: boolean) {
    const auth = useAuthState();
    const localOnly = () => requiresLocalTranslation(auth.state);
    const localModels = createLocalModelStore(() => translation.stopStream());
    const translation = createTranslationStore({
        enabled: () => localOnly() || localModels.state.enabled,
        identity: localModels.identity,
        translate: localModels.translate,
    });
    const plan = DEFAULT_SUBSCRIPTION_PLAN_LIMITS.polyglot;
    return {
        translation,
        localModels,
        localOnly,
        auth,
        plan,
        inputLimit: () =>
            translation.usesLocalModel()
                ? LOCAL_INPUT_LIMIT
                : auth.state.hasActiveSubscription === true
                  ? translation.state.operation === "respell"
                      ? plan.respell_input_char_limit
                      : plan.translate_input_char_limit
                  : null,
        isPwa: pwa,
        basePath: pwa ? ("/pwa" as const) : ("" as const),
        pwa: createPwaStore(pwa),
    };
}
const AppContext = createContext<
    ReturnType<typeof createAppState> & { preferencesReady: () => boolean }
>();

export default function AppProvider(props: { children: JSX.Element; pwa?: boolean }) {
    const [preferencesReady, setPreferencesReady] = createSignal(false);
    const app = { ...createAppState(Boolean(props.pwa)), preferencesReady };

    watchRespellAccess(app.localOnly, app.translation);

    onSettled(() => {
        app.translation.setPreferences(loadPreferences());
        app.localModels.initialize();
        setPreferencesReady(true);
        const disposePwa = app.pwa.initialize();
        const disposeThemeColor = app.isPwa ? watchPwaThemeColor() : undefined;
        return () => {
            app.translation.stopStream();
            app.localModels.dispose();
            disposePwa();
            disposeThemeColor?.();
        };
    });
    createEffect(
        () => ({ userId: app.auth.state.userId, local: app.translation.usesLocalModel() }),
        ({ userId, local }, previous) => {
            if (previous?.userId && userId !== previous.userId && !previous.local) {
                app.translation.clear();
            } else if (previous && local !== previous.local) {
                app.translation.stopStream();
            }
        },
    );
    createEffect(
        () => app.auth.state.hasActiveSubscription,
        (hasActiveSubscription) => {
            if (
                hasActiveSubscription === true &&
                untrack(() => app.translation.state.error) === SUBSCRIPTION_REQUIRED_MESSAGE
            ) {
                app.translation.setError(null);
            }
        },
    );
    createEffect(
        () => ({
            ready: preferencesReady(),
            operation: app.translation.state.operation,
            sourceLanguage: app.translation.state.sourceLanguage,
            targetLanguage: app.translation.state.targetLanguage,
            respellLanguage: app.translation.state.respellLanguage,
            translateThenRespell: app.translation.state.translateThenRespell,
            singleScreen: app.translation.state.singleScreen,
        }),
        ({ ready, ...preferences }) => {
            if (ready) savePreferences(preferences);
        },
    );

    return <AppContext value={app}>{props.children}</AppContext>;
}

export function useAppState() {
    const app = useContext(AppContext);
    if (!app) throw new Error("useAppState must be used within AppProvider");
    return app;
}
