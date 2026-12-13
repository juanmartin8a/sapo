import { createEffect, createSignal, createUniqueId, Show } from "solid-js";
import { useAppState } from "@/providers/AppProvider";
import Icon from "@/components/ui/Icon";
import FrogImage from "@/components/ui/FrogImage";
import TranslationPreview from "./TranslationPreview";

export default function TranslationOutput(props: {
    split: boolean;
    combined: boolean;
    onCopy: (text: string) => void;
}) {
    const { translation } = useAppState();
    const [mouthOpen, setMouthOpen] = createSignal(false);
    const [translationCollapsed, setTranslationCollapsed] = createSignal(false);
    const previewId = createUniqueId();
    const canCopyRespelling = () =>
        translation.state.status === "completed" && translation.state.displayText.trim().length > 0;
    let preview: HTMLDivElement | undefined;
    let output!: HTMLDivElement;
    let previewStickToBottom = true;
    let stickToBottom = true;
    createEffect(
        () => translation.state.mouthTriggerVersion,
        (version) => {
            if (!version) return;
            setMouthOpen(true);
            const timer = setTimeout(() => setMouthOpen(false), 110);
            return () => clearTimeout(timer);
        },
    );
    createEffect(
        () => translation.state.translationPreview,
        () => {
            if (preview && !preview.isConnected) preview = undefined;
            if (preview) {
                if (previewStickToBottom) preview.scrollTop = preview.scrollHeight;
            } else if (output && stickToBottom) {
                output.scrollTop = output.scrollHeight;
            }
        },
    );
    createEffect(
        () => translation.state.displayText,
        () => {
            if (output && stickToBottom) output.scrollTop = output.scrollHeight;
        },
    );
    const Placeholder = (placeholderProps: { label: string }) => (
        <p class={["output-placeholder", { breathing: translation.state.status === "loading" }]}>
            {translation.state.status === "loading" ? "Loading…" : placeholderProps.label}
        </p>
    );
    const RespellingCopyButton = () => (
        <Show when={canCopyRespelling()}>
            <button
                type="button"
                class="icon-button respelling-copy-button"
                aria-label="Copy respelling"
                title="Copy respelling"
                onClick={() => props.onCopy(translation.state.displayText)}
            >
                <Icon name="copy" size={20} />
            </button>
        </Show>
    );
    const OutputText = () => (
        <Show
            when={translation.state.displayText}
            fallback={
                <Placeholder
                    label={translation.state.operation === "respell" ? "Respelling" : "Translation"}
                />
            }
        >
            <p class="translation-text" dir="auto">
                {translation.state.displayText}
                <Show when={translation.state.status === "streaming"}>
                    <span class="stream-cursor" aria-hidden="true" />
                </Show>
            </p>
        </Show>
    );
    const Frog = () => (
        <div class={["frog", { "frog-speaking": mouthOpen() }]} aria-hidden="true">
            <FrogImage class="frog-closed" pose="closed" />
            <FrogImage class="frog-open" pose="open" />
        </div>
    );
    const followOutput = (element: HTMLDivElement) => {
        output = element;
        stickToBottom = true;
    };
    const scrollOutput = () => {
        stickToBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 64;
    };
    const OriginalOutput = () => (
        <div
            class="output-content"
            ref={followOutput}
            onScroll={scrollOutput}
            tabindex={
                translation.state.displayText || translation.state.translationPreview
                    ? 0
                    : undefined
            }
        >
            <Show when={translation.state.translationPreview}>
                <TranslationPreview text={translation.state.translationPreview} />
            </Show>
            <div class={["respelling-output", { "respelling-output-with-copy": props.combined }]}>
                <Show when={props.combined}>
                    <RespellingCopyButton />
                </Show>
                <OutputText />
                <Frog />
            </div>
        </div>
    );
    return (
        <Show when={props.split} fallback={<OriginalOutput />}>
            <div
                class={["output-layout-split", { "translation-collapsed": translationCollapsed() }]}
            >
                <div class="translation-output-row">
                    <div
                        id={previewId}
                        class="output-content"
                        hidden={translationCollapsed()}
                        role="region"
                        aria-label="Translation"
                        tabindex={0}
                        ref={(element) => {
                            preview = element;
                            previewStickToBottom = true;
                        }}
                        onScroll={(event) => {
                            const element = event.currentTarget;
                            previewStickToBottom =
                                element.scrollHeight - element.scrollTop - element.clientHeight <
                                64;
                        }}
                    >
                        <Show
                            when={translation.state.translationPreview}
                            fallback={<Placeholder label="Translation" />}
                        >
                            <p class="translation-text" dir="auto">
                                {translation.state.translationPreview}
                            </p>
                        </Show>
                    </div>
                </div>
                <div class="translation-output-divider">
                    <button
                        type="button"
                        class="desktop-translation-collapse-button"
                        aria-expanded={translationCollapsed() ? "false" : "true"}
                        aria-controls={previewId}
                        onClick={() => setTranslationCollapsed(!translationCollapsed())}
                    >
                        {translationCollapsed() ? "Show translation" : "Hide translation"}
                        <Icon name="chevron-down" size={14} />
                    </button>
                </div>
                <div
                    class="output-content"
                    role="region"
                    aria-label="Respelling"
                    tabindex={0}
                    ref={followOutput}
                    onScroll={scrollOutput}
                >
                    <div class="respelling-output respelling-output-with-copy">
                        <RespellingCopyButton />
                        <OutputText />
                    </div>
                    <Frog />
                </div>
            </div>
        </Show>
    );
}
