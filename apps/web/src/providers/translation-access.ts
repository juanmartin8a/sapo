import type { createAuthStore } from "@/stores/authStore";

export function requiresLocalModel(
    auth: Pick<ReturnType<typeof createAuthStore>["state"], "status" | "hasActiveSubscription">,
) {
    return (
        auth.status === "signed_out" ||
        (auth.status === "authenticated" && auth.hasActiveSubscription === false)
    );
}
