import { Link, useLocation } from "@tanstack/solid-router";
import { Match, Show, Switch } from "solid-js";
import { translatorBase } from "@/lib/translator-paths";
import { useAuthState } from "@/providers/AuthProvider";
import Icon from "@/components/ui/Icon";
import PlanStatus from "./PlanStatus";

function avatarInitial(name: string | null | undefined) {
    return name?.trim().slice(0, 1).toUpperCase() || ":)";
}

export default function AccountControl(props: {
    class?: string;
    onNavigate?: () => void;
    showSubscription?: boolean;
}) {
    const auth = useAuthState();
    const location = useLocation();
    const basePath = () => translatorBase(location().pathname);
    return (
        <Switch
            fallback={
                <div class={["account-control", props.class]} role="status">
                    <span
                        class={[
                            "account-avatar",
                            { "account-avatar-pending": !auth.state.accountPreview },
                        ]}
                        aria-hidden="true"
                    >
                        {auth.state.accountPreview
                            ? avatarInitial(auth.state.accountPreview.name)
                            : ""}
                    </span>
                    <span class="account-details">
                        <Show
                            when={auth.state.accountPreview || auth.state.error}
                            fallback={<span class="account-placeholder" aria-hidden="true" />}
                        >
                            {auth.state.accountPreview
                                ? auth.state.accountPreview.name || "Your account"
                                : "Account unavailable"}
                        </Show>
                        <Show
                            when={
                                (props.showSubscription !== false && !auth.state.error) ||
                                Boolean(auth.state.accountPreview && auth.state.error)
                            }
                        >
                            <span class="account-subtitle">
                                <Show
                                    when={auth.state.error}
                                    fallback={
                                        <span class="account-placeholder" aria-hidden="true" />
                                    }
                                >
                                    Account unavailable
                                </Show>
                            </span>
                        </Show>
                        <Show when={!auth.state.error}>
                            <span class="sr-only">Loading account</span>
                        </Show>
                        <Show when={auth.state.error}>
                            <button
                                type="button"
                                class="text-button"
                                onClick={() => void auth.refreshSession()}
                            >
                                Try again
                            </button>
                        </Show>
                    </span>
                </div>
            }
        >
            <Match when={auth.state.status === "authenticated"}>
                <Link
                    class={["account-control", props.class].filter(Boolean).join(" ")}
                    to={`${basePath()}/settings/`}
                    onClick={() => props.onNavigate?.()}
                >
                    <span class="account-avatar" aria-hidden="true">
                        {avatarInitial(auth.state.name)}
                    </span>
                    <span class="account-details">
                        {auth.state.name || "Your account"}
                        <Show when={props.showSubscription !== false}>
                            <span class="account-subtitle">
                                <PlanStatus />
                            </span>
                        </Show>
                    </span>
                </Link>
            </Match>
            <Match when={auth.state.status === "signed_out"}>
                <Link
                    class={["account-control account-signin", props.class]
                        .filter(Boolean)
                        .join(" ")}
                    to={`${basePath()}/auth/`}
                    onClick={() => props.onNavigate?.()}
                >
                    <Icon name="log-in" size={20} />
                    <span>Sign in</span>
                </Link>
            </Match>
        </Switch>
    );
}
