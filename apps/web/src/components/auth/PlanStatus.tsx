import { Show } from "solid-js";
import { useAuthState } from "@/providers/AuthProvider";

export default function PlanStatus() {
    const auth = useAuthState();
    return (
        <Show
            when={auth.state.hasActiveSubscription !== null}
            fallback={
                <>
                    <span class="account-placeholder" aria-hidden="true" />
                    <span class="sr-only">Loading plan</span>
                </>
            }
        >
            {auth.state.hasActiveSubscription
                ? "Polyglot"
                : auth.state.isSubscriptionActivating
                  ? "Activating subscription"
                  : "Free"}
        </Show>
    );
}
