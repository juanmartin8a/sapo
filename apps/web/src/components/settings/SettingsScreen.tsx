import { Link, useNavigate } from "@tanstack/solid-router";
import { createSignal, Match, Show, Switch } from "solid-js";
import { deleteAccountPath } from "@/lib/translator-paths";
import { SUBSCRIPTION_REQUIRED_MESSAGE } from "@sapo/backend/constants/subscriptions";
import { useAppState } from "@/providers/AppProvider";
import { TERMS_OF_USE_URL, PRIVACY_POLICY_URL } from "@sapo/client-core/constants/legal";
import { getAuthClient } from "@/lib/auth-client";
import PlanStatus from "@/components/auth/PlanStatus";
import Icon from "@/components/ui/Icon";
import Dialog from "@/components/ui/Dialog";
import ThemeControl from "./ThemeControl";

export default function SettingsScreen() {
    const { auth, translation, pwa, isPwa, basePath, plan } = useAppState();
    const navigate = useNavigate();
    const [deleting, setDeleting] = createSignal(false);
    const [pending, setPending] = createSignal(false);
    const [message, setMessage] = createSignal<string | null>(null);
    const [error, setError] = createSignal<string | null>(null);
    const [deleteError, setDeleteError] = createSignal<string | null>(null);
    function closeDeleteDialog() {
        if (pending()) return;
        setDeleting(false);
        setDeleteError(null);
    }
    async function signOut() {
        if (pending()) return;
        setPending(true);
        setError(null);
        try {
            translation.clear();
            await auth.signOut();
            await navigate({ to: `${basePath}/` });
        } catch {
            setError("Couldn’t sign out. Please try again.");
        } finally {
            setPending(false);
        }
    }
    async function requestDeletion() {
        if (pending()) return;
        const expectedId = auth.state.userId;
        setPending(true);
        setDeleteError(null);
        try {
            const client = getAuthClient();
            const session = await client.getSession();
            if (!expectedId || session.data?.user.id !== expectedId)
                throw new Error("Your account changed. Please reload and try again.");
            const result = await client.deleteUser({
                callbackURL: `${window.location.origin}${deleteAccountPath(basePath)}`,
            });
            if (result.error)
                throw new Error("Couldn’t request account deletion. Please try again.");
            setDeleting(false);
            setMessage("Check your email to confirm account deletion.");
        } catch (error) {
            setDeleteError(
                error instanceof Error ? error.message : "Couldn’t delete your account.",
            );
        } finally {
            setPending(false);
        }
    }
    return (
        <main class="account-screen settings-screen">
            <div class="account-card settings-card">
                <Show when={isPwa}>
                    <Link class="back-link" to={`${basePath}/`}>
                        <Icon name="arrow-left" size={24} />
                        <span>Back to SAPO</span>
                    </Link>
                </Show>
                <header class="settings-heading">
                    <h1>Settings</h1>
                </header>
                <section class="settings-section">
                    <h2>Appearance</h2>
                    <ThemeControl />
                </section>
                <section class="settings-section">
                    <h2>Translation</h2>
                    <Link class="settings-row" to={`${basePath}/settings/local-ai/`}>
                        <span>
                            Local AI
                            <small>
                                Connect a local server or run a GGUF model in your browser.
                            </small>
                        </span>
                        <Icon name="chevron-right" />
                    </Link>
                </section>
                <section class="settings-section">
                    <h2>Account</h2>
                    <Switch
                        fallback={
                            <div class="settings-row" role="status">
                                <span>
                                    <Show
                                        when={auth.state.accountPreview || auth.state.error}
                                        fallback={
                                            <span class="account-placeholder" aria-hidden="true" />
                                        }
                                    >
                                        {auth.state.accountPreview
                                            ? auth.state.accountPreview.name || "Your account"
                                            : "Account unavailable"}
                                    </Show>
                                    <Show when={auth.state.accountPreview && auth.state.error}>
                                        <small>Account unavailable</small>
                                    </Show>
                                </span>
                                <Show when={!auth.state.error}>
                                    <span class="plan-badge">
                                        <span class="account-placeholder" aria-hidden="true" />
                                        <span class="sr-only">Loading account</span>
                                    </span>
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
                            </div>
                        }
                    >
                        <Match when={auth.state.status === "authenticated"}>
                            <div class="settings-row">
                                <span>
                                    {auth.state.name || "Your account"}
                                    <small>{auth.state.email}</small>
                                </span>
                                <span class="plan-badge">
                                    <PlanStatus />
                                </span>
                            </div>
                            <div class="plan-details">
                                <Show when={auth.state.hasActiveSubscription === false}>
                                    <p class="muted">
                                        {auth.state.isSubscriptionActivating
                                            ? "Your Polyglot subscription is activating. You can use Online once it’s confirmed."
                                            : SUBSCRIPTION_REQUIRED_MESSAGE}
                                    </p>
                                </Show>
                                <Show when={auth.state.hasActiveSubscription === true}>
                                    <p class="muted">
                                        {plan.translate_monthly_char_limit.toLocaleString()}{" "}
                                        translation characters and{" "}
                                        {plan.respell_monthly_char_limit.toLocaleString()}{" "}
                                        respelling characters per month.
                                    </p>
                                </Show>
                                <p class="muted">
                                    Subscribe or manage purchases in the SAPO mobile app.
                                </p>
                                <Show when={auth.state.planRefreshError}>
                                    <p class="error-message" role="alert">
                                        {auth.state.planRefreshError}
                                    </p>
                                </Show>
                                <button
                                    type="button"
                                    class="text-button"
                                    disabled={pending() || auth.state.isRefreshingPlan}
                                    onClick={() => void auth.refreshPlan()}
                                >
                                    {auth.state.isRefreshingPlan
                                        ? "Refreshing plan…"
                                        : "Refresh plan"}
                                </button>
                            </div>
                        </Match>
                        <Match when={auth.state.status === "signed_out"}>
                            <Link class="settings-row" to={`${basePath}/auth/`}>
                                <span>Sign in</span>
                                <Icon name="chevron-right" />
                            </Link>
                        </Match>
                    </Switch>
                </section>
                <Show when={isPwa}>
                    <section class="settings-section">
                        <h2>On your device</h2>
                        <Show
                            when={pwa.state.installable}
                            fallback={
                                <p class="settings-note muted">
                                    {pwa.state.installed
                                        ? "SAPO is installed on this device."
                                        : "Add SAPO to your home screen from your browser’s Share or menu options."}
                                </p>
                            }
                        >
                            <button
                                type="button"
                                class="settings-row"
                                onClick={() => void pwa.install()}
                            >
                                <span>Install SAPO</span>
                                <span aria-hidden="true">↗</span>
                            </button>
                        </Show>
                        <p class="settings-note muted">
                            Online translation and respelling require an internet connection. Local
                            AI can continue while this page is open and the model is available.
                        </p>
                    </section>
                </Show>
                <section class="settings-section settings-privacy-section">
                    <h2>Privacy & data</h2>
                    <p class="settings-note muted">
                        Your language, layout, and local model preferences are saved on this device.
                        API keys and imported model files stay in memory for this page session.
                        Input and output aren’t saved between visits.
                    </p>
                    <a
                        class="settings-row"
                        href={PRIVACY_POLICY_URL}
                        target="_blank"
                        rel="noreferrer"
                    >
                        <span>Privacy policy</span>
                        <span aria-hidden="true">↗</span>
                    </a>
                    <a
                        class="settings-row"
                        href={TERMS_OF_USE_URL}
                        target="_blank"
                        rel="noreferrer"
                    >
                        <span>Terms of use</span>
                        <span aria-hidden="true">↗</span>
                    </a>
                    <Show when={auth.state.status === "authenticated"}>
                        <button
                            type="button"
                            class="settings-row danger"
                            disabled={pending()}
                            onClick={() => {
                                setDeleteError(null);
                                setDeleting(true);
                            }}
                        >
                            <span>Delete account</span>
                            <Icon name="trash" size={18} />
                        </button>
                    </Show>
                </section>
                <Show when={auth.state.status === "authenticated"}>
                    <button
                        type="button"
                        class="settings-row signout-row"
                        disabled={pending()}
                        onClick={() => void signOut()}
                    >
                        <span>{pending() ? "Please wait…" : "Sign out"}</span>
                        <Icon name="log-out" size={18} />
                    </button>
                </Show>
                <Show when={message()}>
                    <p class="status-message" role="status">
                        {message()}
                    </p>
                </Show>
                <Show when={error()}>
                    <p class="error-message" role="alert">
                        {error()}
                    </p>
                </Show>
                <Show when={deleting()}>
                    <Dialog
                        title="Delete your account?"
                        class="delete-account-dialog"
                        onClose={closeDeleteDialog}
                    >
                        <div class="confirmation-content">
                            <p>
                                This permanently deletes your SAPO account and data on all
                                platforms.
                            </p>
                            <p class="muted">
                                Deleting your account does not cancel an App Store or Google Play
                                subscription. Cancel store billing separately.
                            </p>
                            <Show when={deleteError()}>
                                <p class="error-message" role="alert">
                                    {deleteError()}
                                </p>
                            </Show>
                            <div class="confirmation-actions">
                                <button
                                    type="button"
                                    class="button-secondary"
                                    disabled={pending()}
                                    onClick={closeDeleteDialog}
                                >
                                    Keep account
                                </button>
                                <button
                                    type="button"
                                    class="button-danger"
                                    disabled={pending()}
                                    onClick={() => void requestDeletion()}
                                >
                                    {pending() ? "Please wait…" : "Continue"}
                                </button>
                            </div>
                        </div>
                    </Dialog>
                </Show>
            </div>
        </main>
    );
}
