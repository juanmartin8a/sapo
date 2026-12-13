import { Link } from "@tanstack/solid-router";
import { Show } from "solid-js";
import { useAppState } from "@/providers/AppProvider";
import ModelSelector from "./ModelSelector";

export default function LocalModelControls(props: {
    onNavigate?: () => void;
    managementLabel?: string;
    animateControls?: boolean;
}) {
    const { localModels, translation, basePath, pwa, localOnly } = useAppState();
    const { state } = localModels;
    const localEnabled = translation.usesLocalModel;
    function setEnabled(enabled: boolean) {
        if (localOnly() || enabled === state.enabled) return;
        translation.setError(null);
        localModels.configure({ enabled });
        if (enabled && state.source === "server" && !state.models.length)
            void localModels.refreshModels();
    }
    return (
        <div class="local-model-controls">
            <Show when={!localOnly()}>
                <div class="mode-switch local-mode-switch" role="group" aria-label="Model provider">
                    <button
                        type="button"
                        aria-pressed={!localEnabled() ? "true" : "false"}
                        onClick={() => setEnabled(false)}
                    >
                        Online{" "}
                        <span
                            class={["connection-dot", { "is-online": pwa.state.online }]}
                            aria-hidden="true"
                        />
                        <span class="sr-only">{pwa.state.online ? "Connected" : "Offline"}</span>
                    </button>
                    <button
                        type="button"
                        aria-pressed={localEnabled() ? "true" : "false"}
                        onClick={() => setEnabled(true)}
                    >
                        Local
                    </button>
                </div>
            </Show>
            <Show when={localEnabled() || props.animateControls}>
                <div class="local-model-details" data-expanded={localEnabled() ? "true" : "false"}>
                    <div class="local-model-details-content">
                        <fieldset
                            class="local-model-fields"
                            disabled={!localEnabled()}
                            inert={!localEnabled()}
                        >
                            <legend class="sr-only">Local model controls</legend>
                            <ModelSelector />
                            <div class="local-model-actions">
                                <Show
                                    when={state.source === "server"}
                                    fallback={
                                        <button
                                            type="button"
                                            class="button-primary"
                                            disabled={
                                                state.loading ||
                                                !state.browserModel ||
                                                state.loadedModel === state.browserModel
                                            }
                                            onClick={() => void localModels.loadModel()}
                                        >
                                            {state.loading
                                                ? "Loading…"
                                                : state.loadedModel &&
                                                    state.loadedModel === state.browserModel
                                                  ? "Loaded"
                                                  : "Load model"}
                                        </button>
                                    }
                                >
                                    <button
                                        type="button"
                                        class="button-secondary"
                                        disabled={state.discovering}
                                        onClick={() => void localModels.refreshModels()}
                                    >
                                        {state.discovering ? "Connecting…" : "Refresh models"}
                                    </button>
                                </Show>
                                <Link
                                    class="button-secondary"
                                    to={`${basePath}/settings/local-ai/`}
                                    onClick={() => props.onNavigate?.()}
                                >
                                    {props.managementLabel ?? "Manage models"}
                                </Link>
                            </div>
                        </fieldset>
                    </div>
                </div>
            </Show>
        </div>
    );
}
