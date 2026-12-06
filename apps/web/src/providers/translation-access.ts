import { createEffect } from "solid-js";
import type { createAuthStore } from "@/stores/authStore";
import type { createTranslationStore } from "@/stores/translationStore";

export function requiresLocalTranslation(
    auth: Pick<ReturnType<typeof createAuthStore>["state"], "status" | "hasActiveSubscription">,
) {
    return (
        auth.status === "signed_out" ||
        (auth.status === "authenticated" && auth.hasActiveSubscription === false)
    );
}

export function watchRespellAccess(
    localOnly: () => boolean,
    translation: Pick<ReturnType<typeof createTranslationStore>, "state" | "setPreferences">,
) {
    createEffect(
        () => translation.state.operation === "respell" && localOnly(),
        (unavailable) => {
            if (unavailable) translation.setPreferences({ operation: "translate" });
        },
    );
}
