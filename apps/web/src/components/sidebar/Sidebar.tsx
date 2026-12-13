import { Link } from "@tanstack/solid-router";
import LocalModelControls from "@/components/local-models/LocalModelControls";
import LocalModelDropdown from "@/components/local-models/LocalModelDropdown";
import { createSignal, createUniqueId, Show } from "solid-js";
import { useAppState } from "@/providers/AppProvider";
import {
    respellLanguageOptions,
    sourceLanguageOptions,
    targetLanguageOptions,
} from "@/constants/translation";
import LanguageSelector from "@/components/ui/LanguageSelector";
import Toggle from "@/components/ui/Toggle";
import AccountControl from "@/components/auth/AccountControl";
import TranslateButton from "@/components/home/TranslateButton";

export default function Sidebar(props: { onNavigate?: () => void; layout?: "panel" }) {
    const { translation, auth, preferencesReady, isPwa } = useAppState();
    const captionedSelector = () => props.layout === "panel" && !isPwa;
    const canRespell = () =>
        translation.usesLocalModel() ||
        (auth.state.status === "authenticated" && auth.state.hasActiveSubscription === true);
    const [animateOptions, setAnimateOptions] = createSignal(false);
    const sourceId = createUniqueId();
    const targetId = createUniqueId();
    const respellId = createUniqueId();
    const { busy } = translation;
    return (
        <div class={["sidebar-inner", { "options-panel": props.layout === "panel" }]}>
            <div
                class={["sidebar-options", { "animate-options": animateOptions() }]}
                aria-busy={preferencesReady() ? "false" : "true"}
            >
                <div class="operation-mode-row">
                    <div class="mode-switch" role="group" aria-label="Operation">
                        <button
                            type="button"
                            aria-pressed={
                                translation.state.operation === "translate" ? "true" : "false"
                            }
                            onClick={() => {
                                setAnimateOptions(true);
                                translation.setPreferences({
                                    operation: "translate",
                                });
                            }}
                        >
                            Translate
                        </button>
                        <button
                            type="button"
                            aria-pressed={
                                translation.state.operation === "respell" ? "true" : "false"
                            }
                            disabled={!canRespell()}
                            title={
                                canRespell()
                                    ? undefined
                                    : "Use Local AI or sign in with Polyglot to respell."
                            }
                            onClick={() => {
                                if (!canRespell()) return;
                                setAnimateOptions(true);
                                translation.setPreferences({ operation: "respell" });
                            }}
                        >
                            Respell
                        </button>
                    </div>
                    <Show when={!isPwa}>
                        <LocalModelDropdown />
                    </Show>
                    {/* Keep the button under this owner for matching SSR and hydration keys. */}
                    <Show when={props.layout === "panel"}>
                        <TranslateButton />
                    </Show>
                </div>
                <Show when={props.layout !== "panel" || translation.state.operation === "respell"}>
                    <div class="operation-options">
                        <div class="operation-option-fields">
                            <Show when={isPwa}>
                                <div class="sidebar-layout">
                                    <Toggle
                                        label="Single screen"
                                        description="Keep input and output together"
                                        checked={translation.state.singleScreen}
                                        onChange={(singleScreen) => {
                                            setAnimateOptions(true);
                                            translation.setPreferences({ singleScreen });
                                        }}
                                    />
                                </div>
                            </Show>
                            <Show when={translation.state.operation === "respell"}>
                                <Toggle
                                    class="respell-option"
                                    label="Translate first"
                                    checked={translation.state.translateThenRespell}
                                    onChange={(value) => {
                                        setAnimateOptions(true);
                                        translation.setPreferences({
                                            translateThenRespell: value,
                                        });
                                    }}
                                />
                            </Show>
                            <Show when={isPwa}>
                                <div class="sidebar-field source-language-field">
                                    <label for={sourceId}>Source:</label>
                                    <LanguageSelector
                                        id={sourceId}
                                        label="Source"
                                        options={sourceLanguageOptions}
                                        value={translation.state.sourceLanguage}
                                        onChange={(sourceLanguage) =>
                                            translation.setPreferences({ sourceLanguage })
                                        }
                                        disabled={busy()}
                                    />
                                </div>
                                <div class="sidebar-field">
                                    <label for={targetId}>Target:</label>
                                    <LanguageSelector
                                        id={targetId}
                                        label="Target"
                                        options={targetLanguageOptions}
                                        value={translation.state.targetLanguage}
                                        onChange={(targetLanguage) =>
                                            translation.setPreferences({ targetLanguage })
                                        }
                                        disabled={busy()}
                                    />
                                </div>
                            </Show>
                            <Show
                                when={
                                    translation.state.operation === "respell" &&
                                    (translation.state.translateThenRespell || captionedSelector())
                                }
                            >
                                <div
                                    class={[
                                        "sidebar-field respell-option respell-language-field",
                                        { "sidebar-field-captioned": captionedSelector() },
                                    ]}
                                    aria-hidden={
                                        translation.state.translateThenRespell ? undefined : "true"
                                    }
                                    inert={!translation.state.translateThenRespell}
                                >
                                    <Show when={!captionedSelector()}>
                                        <label for={respellId}>Respell:</label>
                                    </Show>
                                    <LanguageSelector
                                        id={captionedSelector() ? undefined : respellId}
                                        label={isPwa ? "Respell" : "Respell language"}
                                        caption={captionedSelector() ? "Respell" : undefined}
                                        options={respellLanguageOptions}
                                        value={translation.state.respellLanguage}
                                        onChange={(respellLanguage) =>
                                            translation.setPreferences({ respellLanguage })
                                        }
                                        disabled={busy()}
                                    />
                                </div>
                            </Show>
                        </div>
                    </div>
                </Show>
                <Show when={isPwa}>
                    <LocalModelControls onNavigate={props.onNavigate} />
                </Show>
            </div>
            <Show when={props.layout !== "panel"}>
                <SidebarAccountActions onNavigate={props.onNavigate} />
            </Show>
        </div>
    );
}

function SidebarAccountActions(props: { onNavigate?: () => void }) {
    const { pwa, basePath } = useAppState();
    return (
        <footer class="sidebar-footer">
            <Show when={pwa.state.installable && !pwa.state.installed}>
                <button
                    type="button"
                    class="sidebar-link"
                    onClick={() => {
                        void pwa.install();
                        props.onNavigate?.();
                    }}
                >
                    <span aria-hidden="true">↓</span>
                    Install SAPO
                </button>
            </Show>
            <Link
                class="sidebar-link"
                to={`${basePath}/settings/`}
                onClick={() => props.onNavigate?.()}
            >
                Settings
            </Link>
            <AccountControl class="sidebar-account" onNavigate={props.onNavigate} />
        </footer>
    );
}
