import { Link } from "@tanstack/solid-router";
import { createMemo, createSignal, onSettled, Show } from "solid-js";
import { SUBSCRIPTION_REQUIRED_MESSAGE } from "@sapo/backend/constants/subscriptions";
import { useAppState } from "@/providers/AppProvider";
import { sourceLanguageOptions, targetLanguageOptions } from "@/constants/translation";
import Sidebar from "@/components/sidebar/Sidebar";
import Dialog from "@/components/ui/Dialog";
import Icon from "@/components/ui/Icon";
import LanguageSelector from "@/components/ui/LanguageSelector";
import TranslationOutput from "./TranslationOutput";
import HomePager from "./HomePager";
import TranslateButton from "./TranslateButton";
import TranslationInput from "./TranslationInput";

export default function HomeScreen() {
    const { translation, localModels, auth, pwa, isPwa, basePath, inputLimit } = useAppState();
    const { busy, characterCount, operationLabel } = translation;
    const [drawerOpen, setDrawerOpen] = createSignal(false);
    const [wideScreen, setWideScreen] = createSignal(false);
    const [notice, setNotice] = createSignal<string | null>(null);
    const combinedMode = createMemo(
        () => translation.state.operation === "respell" && translation.state.translateThenRespell,
    );
    const hasTranslationPreview = createMemo(
        () => combinedMode() || Boolean(translation.state.translationPreview),
    );
    const desktopOutput = createMemo(() => wideScreen() && !isPwa);
    const splitOutput = createMemo(() => desktopOutput() && hasTranslationPreview());
    const copyText = createMemo(() =>
        hasTranslationPreview()
            ? translation.state.translationPreview
            : translation.state.displayText,
    );
    const canCopy = createMemo(
        () => translation.state.status === "completed" && copyText().trim().length > 0,
    );
    const inputOverLimit = () => {
        const limit = inputLimit();
        return limit !== null && characterCount() > limit;
    };
    const footerError = () => {
        const error = translation.state.error;
        if (translation.usesLocalModel())
            return (
                (error === SUBSCRIPTION_REQUIRED_MESSAGE ? null : error) || localModels.state.error
            );
        return error || auth.state.error;
    };

    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    onSettled(() => {
        if (isPwa) {
            return () => {
                disposed = true;
                clearTimeout(noticeTimer);
            };
        }
        const media = window.matchMedia("(min-width: 900px)");
        const resize = () => {
            setWideScreen(media.matches);
        };
        resize();
        media.addEventListener("change", resize);
        return () => {
            disposed = true;
            media.removeEventListener("change", resize);
            clearTimeout(noticeTimer);
        };
    });

    async function copyOutput(text: string) {
        let message: string;
        try {
            await navigator.clipboard.writeText(text);
            message = "Copied to clipboard.";
        } catch {
            message = "Couldn’t copy. You can select the text and copy it manually.";
        }
        if (disposed) return;
        setNotice(message);
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => setNotice(null), 3000);
    }

    return (
        <div class="app-shell">
            <a class="skip-link" href="#translation-input">
                Skip to input
            </a>
            <Show when={isPwa}>
                <header class="app-header">
                    <div class="header-left">
                        <button
                            type="button"
                            class="icon-button sidebar-button"
                            aria-label="Toggle sidebar"
                            aria-expanded={drawerOpen() ? "true" : "false"}
                            onClick={() => setDrawerOpen(true)}
                        >
                            <Icon name="sidebar" size={40} />
                        </button>
                    </div>
                    <Link class="wordmark" to={`${basePath}/`} aria-label="SAPO home">
                        S A P O
                    </Link>
                    <div class="header-right">
                        <TranslateButton />
                    </div>
                </header>
            </Show>
            <Show when={!pwa.state.online && !translation.usesLocalModel()}>
                <div class="connection-banner" role="status">
                    You’re offline. Translation needs an internet connection.
                </div>
            </Show>
            <Show when={pwa.state.updateAvailable}>
                <div class="connection-banner">
                    An update is available.
                    <button type="button" class="text-button" onClick={() => pwa.update()}>
                        Update now
                    </button>
                </div>
            </Show>
            <div class="app-body">
                <Show when={!isPwa}>
                    <div class="desktop-options">
                        <div class="desktop-toolbar">
                            <nav aria-label="Translation options">
                                <Sidebar layout="panel" />
                            </nav>
                        </div>
                    </div>
                </Show>
                <main
                    class={[
                        "workspace",
                        {
                            "mobile-single-screen": isPwa && translation.state.singleScreen,
                            "show-output": translation.state.mobilePane === "output",
                            "show-input": translation.state.mobilePane !== "output",
                        },
                    ]}
                >
                    <header class="workspace-header">
                        <h1>{operationLabel()}</h1>
                    </header>
                    <Show when={isPwa}>
                        <div class="mobile-tabs" role="group" aria-label="Workspace view">
                            <button
                                type="button"
                                title="Input"
                                aria-pressed={
                                    translation.state.mobilePane === "input" ? "true" : "false"
                                }
                                onClick={() => translation.setMobilePane("input")}
                            >
                                Input
                            </button>
                            <button
                                type="button"
                                title="Output"
                                aria-pressed={
                                    translation.state.mobilePane === "output" ? "true" : "false"
                                }
                                onClick={() => translation.setMobilePane("output")}
                            >
                                Output
                            </button>
                        </div>
                    </Show>
                    <HomePager>
                        <section
                            class="input-pane"
                            aria-label="Input"
                            inert={
                                isPwa &&
                                !translation.state.singleScreen &&
                                translation.state.mobilePane !== "input"
                            }
                        >
                            <Show when={!isPwa}>
                                <div class="pane-toolbar">
                                    <LanguageSelector
                                        label="Source language"
                                        caption={desktopOutput() ? "Source" : undefined}
                                        options={sourceLanguageOptions}
                                        value={translation.state.sourceLanguage}
                                        onChange={(sourceLanguage) =>
                                            translation.setPreferences({
                                                sourceLanguage,
                                            })
                                        }
                                        disabled={busy()}
                                    />
                                </div>
                            </Show>
                            <label class="sr-only" for="translation-input">
                                Text to {translation.state.operation}
                            </label>
                            <TranslationInput />
                            <div class="pane-bottom">
                                <span
                                    class={["character-count", { "over-limit": inputOverLimit() }]}
                                >
                                    {characterCount().toLocaleString()}
                                    <Show when={inputLimit()}>
                                        {(limit) => <> / {limit().toLocaleString()}</>}
                                    </Show>
                                    <span class="character-unit"> characters</span>
                                </span>
                                <Show when={!isPwa}>
                                    <span class="keyboard-hint">⌘ / Ctrl + Enter</span>
                                </Show>
                            </div>
                        </section>
                        <Show when={!desktopOutput() || !combinedMode()}>
                            <button
                                type="button"
                                class="swap-button"
                                aria-label="Swap source and target languages"
                                disabled={
                                    busy() ||
                                    (!desktopOutput() &&
                                        translation.state.operation === "respell" &&
                                        !translation.state.translateThenRespell)
                                }
                                onClick={() => translation.swapLanguages()}
                            >
                                <Icon name="arrow-right-left" size={20} />
                            </button>
                        </Show>
                        <section
                            class={["output-pane", { "has-copy": canCopy() }]}
                            aria-label="Output"
                            inert={
                                isPwa &&
                                !translation.state.singleScreen &&
                                translation.state.mobilePane !== "output"
                            }
                            aria-busy={busy() ? "true" : "false"}
                        >
                            <Show when={!isPwa || canCopy()}>
                                <div class="pane-toolbar">
                                    <Show when={!isPwa}>
                                        <LanguageSelector
                                            label="Target language"
                                            caption={desktopOutput() ? "Target" : undefined}
                                            options={targetLanguageOptions}
                                            value={translation.state.targetLanguage}
                                            onChange={(targetLanguage) =>
                                                translation.setPreferences({
                                                    targetLanguage,
                                                })
                                            }
                                            disabled={busy()}
                                        />
                                    </Show>
                                    <Show when={canCopy()}>
                                        <button
                                            type="button"
                                            class="icon-button copy-button"
                                            aria-label={
                                                hasTranslationPreview()
                                                    ? "Copy translation"
                                                    : "Copy output"
                                            }
                                            onClick={() => void copyOutput(copyText())}
                                        >
                                            <Icon name="copy" size={20} />
                                        </button>
                                    </Show>
                                </div>
                            </Show>
                            <TranslationOutput
                                split={splitOutput()}
                                combined={hasTranslationPreview()}
                                onCopy={(text) => void copyOutput(text)}
                            />
                            <Show when={busy() || translation.state.status === "stopped"}>
                                <div class="pane-bottom">
                                    <span role="status">
                                        {busy()
                                            ? translation.state.operation === "respell"
                                                ? "Respelling…"
                                                : "Translating…"
                                            : "Stopped"}
                                    </span>
                                </div>
                            </Show>
                        </section>
                    </HomePager>
                    <div class="workspace-footer">
                        <div class="footer-message">
                            <Show when={footerError()}>
                                {(error) => (
                                    <p class="error-message">
                                        <span role="alert">{error()}</span>
                                        <Show when={error() === SUBSCRIPTION_REQUIRED_MESSAGE}>
                                            {" "}
                                            <Link to={`${basePath}/settings/`}>View your plan</Link>
                                        </Show>
                                    </p>
                                )}
                            </Show>
                            <Show when={notice()}>
                                <span role="status">{notice()}</span>
                            </Show>
                        </div>
                    </div>
                </main>
            </div>
            <Show when={isPwa && drawerOpen()}>
                <Dialog
                    title="Translation options"
                    hideHeader
                    onClose={() => setDrawerOpen(false)}
                    class="sidebar-dialog"
                >
                    <Sidebar onNavigate={() => setDrawerOpen(false)} />
                </Dialog>
            </Show>
        </div>
    );
}
