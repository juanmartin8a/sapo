import { createMemo, createSignal, For, Show } from "solid-js";
import Dialog from "./Dialog";
import Icon from "./Icon";
import { useAppState } from "@/providers/AppProvider";

export default function LanguageSelector(props: {
    id?: string;
    label: string;
    caption?: string;
    value: string;
    options: readonly string[];
    onChange: (value: string) => void;
    disabled?: boolean;
}) {
    const { isPwa } = useAppState();
    const [open, setOpen] = createSignal(false);
    const [search, setSearch] = createSignal("");
    let trigger!: HTMLButtonElement;
    const filtered = createMemo(() => {
        const query = search().trim().toLowerCase();
        return query
            ? props.options.filter((language) => language.toLowerCase().includes(query))
            : props.options;
    });
    return (
        <>
            <div class={props.caption ? "language-selector-captioned" : "language-selector"}>
                <Show when={props.caption}>
                    <span class="language-caption" aria-hidden="true">
                        {props.caption}
                    </span>
                </Show>
                <button
                    id={props.id}
                    type="button"
                    ref={(element) => {
                        trigger = element;
                    }}
                    class={[
                        "language-button",
                        { "language-button-captioned": Boolean(props.caption) },
                    ]}
                    aria-label={`${props.label}: ${props.value}`}
                    aria-haspopup="dialog"
                    aria-expanded={open() ? "true" : "false"}
                    disabled={props.disabled}
                    onClick={() => {
                        setSearch("");
                        setOpen(!open());
                    }}
                >
                    <span class="language-value">{props.value}</span>
                    <Icon name={isPwa ? "chevron-right" : "chevron-down"} size={isPwa ? 22 : 16} />
                </button>
            </div>
            <Show when={open()}>
                <Dialog
                    title={props.label}
                    hideHeader
                    focusContainer
                    onClose={() => setOpen(false)}
                    class="language-dialog"
                    anchor={isPwa ? undefined : trigger}
                >
                    <input
                        class="search-input"
                        aria-label="Search languages"
                        placeholder="Search languages…"
                        value={search()}
                        onInput={(event) => setSearch(event.currentTarget.value)}
                    />
                    <div class="language-list" role="group" aria-label={props.label}>
                        <For each={filtered()}>
                            {(language) => (
                                <button
                                    type="button"
                                    class="language-option"
                                    aria-pressed={props.value === language ? "true" : "false"}
                                    onClick={() => props.onChange(language)}
                                >
                                    <span>{language}</span>
                                    <Show when={props.value === language}>
                                        <Icon name="check" size={18} />
                                    </Show>
                                </button>
                            )}
                        </For>
                        <Show when={filtered().length === 0}>
                            <p class="muted empty-search">No languages found.</p>
                        </Show>
                    </div>
                </Dialog>
            </Show>
        </>
    );
}
