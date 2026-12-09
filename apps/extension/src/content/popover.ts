import {
    SELECTION_ACTIONS,
    combinedRespellLanguages,
    outputLanguages,
} from "@/constants/extension";
import { options } from "@/lib/dom";
import type { Operation, SelectionAction, SelectionDefaults, Theme } from "@/types/messages";
import { actionIcon } from "@/content/icons";
import { resultKey, type Mode, type Passage } from "@/content/passage";
import tokensCss from "@/styles/tokens.css";
import popoverCss from "@/styles/popover.css";

const modes = [
    ["original", "Original"],
    ["translate", "Translate"],
    ["respell", "Respell"],
] as const;

interface PopoverHandlers {
    onOpen: () => void;
    onClose: () => void;
    getAnchorNode: () => Node | undefined;
    getAnchorRect: () => DOMRect | undefined;
    onSelectMode: (passage: Passage, mode: Mode) => void;
    onRun: (passage: Passage, operation: Operation) => void;
    onStop: (passage: Passage) => void;
    onLanguageChange: (passage: Passage) => void;
    onTranslateFirstChange: (passage: Passage, operation: Operation) => void;
    onSelectionAction: (action: SelectionAction, moveFocus: boolean) => void;
}

function control(label: string, action: () => void, pressed?: boolean, disabled = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.disabled = disabled;
    if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
    button.addEventListener("click", (event) => {
        if (event.isTrusted) action();
    });
    return button;
}

export function createPopover(handlers: PopoverHandlers) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const stylesheet = new CSSStyleSheet();
    stylesheet.replaceSync(`${popoverCss}\n${tokensCss}`);
    root.adoptedStyleSheets = [stylesheet];

    const menu = document.createElement("div");
    menu.popover = "manual";
    menu.setAttribute("aria-label", "SAPO selection actions");
    menu.setAttribute("role", "group");
    root.append(menu);
    document.documentElement.append(host);

    let open = false;
    let positionFrame: number | undefined;
    let previewBox: HTMLElement | undefined;
    let previewTextNode: Text | undefined;
    let renderedPreview = "";

    function mountContainer(anchor?: Node): Element | null {
        const element = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
        if (element) {
            try {
                const modal = element.closest("dialog:modal");
                if (modal?.isConnected) return modal;
            } catch {
                // Ignore unsupported pseudo-classes in non-browser DOM mocks.
            }
        }
        return document.documentElement;
    }

    function ensureMounted() {
        const target = mountContainer(handlers.getAnchorNode());
        if (!target) return false;
        if (host.parentNode !== target || !host.isConnected) {
            if (host.isConnected && menu.matches(":popover-open")) {
                try {
                    menu.hidePopover();
                } catch {
                    // Ignore if already closed.
                }
            }
            open = false;
            target.append(host);
        }
        return host.isConnected;
    }

    function cancelPosition() {
        if (positionFrame !== undefined) {
            cancelAnimationFrame(positionFrame);
            positionFrame = undefined;
        }
    }

    function position() {
        cancelPosition();
        if (!open || !menu.matches(":popover-open")) return;
        const anchor = handlers.getAnchorRect();
        if (!anchor) return;
        const width = menu.offsetWidth;
        const height = menu.offsetHeight;
        if ((!anchor.width && !anchor.height) || anchor.bottom < 0 || anchor.top > innerHeight) {
            handlers.onClose();
            return;
        }
        const nextLeft = `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`;
        const above = anchor.top - height - 5;
        const nextTop = `${
            anchor.bottom + height + 13 <= innerHeight || above < 8
                ? Math.max(8, Math.min(anchor.bottom + 5, innerHeight - height - 8))
                : above
        }px`;
        if (menu.style.left !== nextLeft) menu.style.left = nextLeft;
        if (menu.style.top !== nextTop) menu.style.top = nextTop;
    }

    function schedulePosition() {
        if (!open || positionFrame !== undefined) return;
        positionFrame = requestAnimationFrame(position);
    }

    function showMenu() {
        if (!ensureMounted()) return;
        if (!open || !menu.matches(":popover-open")) {
            open = true;
            menu.showPopover();
            handlers.onOpen();
        }
        position();
    }

    function hide() {
        cancelPosition();
        open = false;
        if (host.isConnected && menu.matches(":popover-open")) {
            try {
                menu.hidePopover();
            } catch {
                // Ignore if already detached.
            }
        }
        const rootElement = document.documentElement;
        if (rootElement && host.parentNode && host.parentNode !== rootElement) {
            rootElement.append(host);
        }
    }

    function submitButton(passage: Passage, provider: string | undefined) {
        const { mode, defaults, working, requestPhase, lastRequest } = passage;
        const key = mode === "original" || !defaults ? undefined : resultKey(mode, defaults);
        const repeat =
            key !== undefined &&
            provider !== undefined &&
            lastRequest?.key === key &&
            lastRequest.provider === provider;
        const state = working ? (requestPhase ? "stop" : "loading") : repeat ? "repeat" : "next";
        const operation =
            mode === "respell"
                ? defaults?.translateThenRespell
                    ? "Translate & Respell"
                    : "Respell"
                : "Translate";
        const labels = { next: operation, repeat: "Repeat", loading: "Loading", stop: "Stop" };
        const button = control(
            "",
            () => {
                if (working) {
                    if (requestPhase) handlers.onStop(passage);
                } else if (mode !== "original") {
                    handlers.onRun(passage, mode);
                }
            },
            undefined,
            !working && key === undefined,
        );
        button.className = "submit";
        button.dataset.action = "run";
        button.setAttribute("aria-label", labels[state]);
        if (state === "loading") button.setAttribute("aria-disabled", "true");
        button.append(actionIcon(state));
        return button;
    }

    function languageField(
        passage: Passage,
        defaults: SelectionDefaults,
        field: Exclude<keyof SelectionDefaults, "translateThenRespell">,
        label: string,
    ) {
        const row = document.createElement("div");
        row.className = "language";
        const caption = document.createElement("span");
        caption.textContent = label;
        const wrapper = document.createElement("span");
        wrapper.className = "language-control";
        const select = document.createElement("select");
        select.setAttribute("aria-label", label);
        select.dataset.action = field;
        options(
            select,
            field === "combinedRespellLanguage" ? combinedRespellLanguages : outputLanguages,
        );
        select.value = defaults[field];
        select.disabled = Boolean(passage.working);
        select.addEventListener("change", (event) => {
            if (!event.isTrusted || passage.working || select.value === defaults[field]) return;
            defaults[field] = select.value;
            passage.error = undefined;
            handlers.onLanguageChange(passage);
        });
        wrapper.append(select);
        row.append(caption, wrapper);
        return row;
    }

    function updatePreview(text?: string) {
        if (!previewBox || !previewTextNode) return;
        const hidden = !text;
        if (previewBox.hidden !== hidden) previewBox.hidden = hidden;
        const next = text ?? "";
        if (next === renderedPreview) return;
        if (renderedPreview && next.startsWith(renderedPreview)) {
            previewTextNode.appendData(next.slice(renderedPreview.length));
        } else {
            previewTextNode.data = next;
        }
        renderedPreview = next;
    }

    function renderOperation(passage: Passage, operation: Operation) {
        const { defaults } = passage;
        const working = passage.working === operation;
        const combined = operation === "respell" && defaults?.translateThenRespell;
        if (defaults) {
            const group = document.createElement("div");
            group.className = "languages";
            if (operation === "respell") {
                const label = document.createElement("label");
                label.className = "toggle";
                const toggle = document.createElement("input");
                toggle.type = "checkbox";
                toggle.setAttribute("role", "switch");
                toggle.dataset.action = "translate-first";
                toggle.checked = defaults.translateThenRespell;
                toggle.disabled = Boolean(passage.working);
                toggle.addEventListener("change", (event) => {
                    if (!event.isTrusted || passage.working) return;
                    defaults.translateThenRespell = toggle.checked;
                    passage.error = undefined;
                    handlers.onTranslateFirstChange(passage, operation);
                });
                label.append("Translate first", toggle);
                group.append(label);
            }
            group.append(
                languageField(
                    passage,
                    defaults,
                    operation === "translate"
                        ? "targetLanguage"
                        : combined
                          ? "respellTargetLanguage"
                          : "respellLanguage",
                    "Target:",
                ),
            );
            if (combined)
                group.append(
                    languageField(passage, defaults, "combinedRespellLanguage", "Respell:"),
                );
            menu.append(group);
        }
        if (combined) {
            const preview = document.createElement("div");
            preview.className = "translation-preview";
            const label = document.createElement("strong");
            label.textContent = "Translation";
            const output = document.createElement("p");
            const textNode = document.createTextNode("");
            output.append(textNode);
            preview.append(label, output);
            previewBox = preview;
            previewTextNode = textNode;
            renderedPreview = "";
            menu.append(preview);
            updatePreview(
                working
                    ? passage.preview
                    : passage.results.get(resultKey(operation, defaults))?.preview,
            );
        }
        const text = working
            ? passage.requestPhase === "checking-access"
                ? "Checking Polyglot access…"
                : combined
                  ? "Translating and respelling…"
                  : undefined
            : (passage.error ?? (passage.loadingDefaults ? "Loading languages…" : undefined));
        if (!text) return;

        const message = document.createElement("div");
        message.className = "message";
        message.setAttribute("role", "status");
        message.toggleAttribute("data-error", Boolean(passage.error));
        message.textContent = text;
        menu.append(message);
    }

    function renderPassage(passage: Passage, provider: string | undefined) {
        const focused = root.activeElement;
        const previousFocus = focused?.matches(":focus-visible")
            ? focused.getAttribute("data-action")
            : null;
        const row = document.createElement("div");
        row.className = "actions";
        const modeButtons = document.createElement("div");
        modeButtons.className = "modes";
        modeButtons.setAttribute("role", "group");
        modeButtons.setAttribute("aria-label", "Operation");
        for (const [mode, label] of modes) {
            const button = control(
                label,
                () => handlers.onSelectMode(passage, mode),
                passage.mode === mode,
            );
            button.dataset.action = mode;
            modeButtons.append(button);
        }
        previewBox = undefined;
        previewTextNode = undefined;
        renderedPreview = "";
        row.append(modeButtons, submitButton(passage, provider));
        menu.replaceChildren(row);
        if (passage.mode !== "original") renderOperation(passage, passage.mode);
        showMenu();
        if (previousFocus) {
            const focus =
                menu.querySelector<HTMLElement>(
                    `[data-action="${previousFocus}"]:not(:disabled)`,
                ) ?? row.querySelector<HTMLElement>('button[aria-pressed="true"]');
            focus?.focus({ preventScroll: true });
        }
    }

    function updateSubmit(passage: Passage, provider: string | undefined) {
        const existing = menu.querySelector<HTMLButtonElement>('button[data-action="run"]');
        if (!existing) return;
        const wasFocused = root.activeElement === existing;
        const next = submitButton(passage, provider);
        existing.replaceWith(next);
        if (wasFocused && !next.disabled) next.focus({ preventScroll: true });
    }

    function renderSelectionChoices() {
        const choices = document.createElement("div");
        choices.className = "modes selection-choices";
        for (const [action, label] of SELECTION_ACTIONS) {
            const button = control(label, () =>
                handlers.onSelectionAction(action, button.matches(":focus-visible")),
            );
            button.dataset.action = action;
            choices.append(button);
        }
        previewBox = undefined;
        previewTextNode = undefined;
        renderedPreview = "";
        menu.replaceChildren(choices);
        showMenu();
    }

    return {
        host,
        hasFocus: () => Boolean(root.activeElement),
        setTheme: (theme?: Theme) => {
            if (theme) menu.dataset.theme = theme;
            else delete menu.dataset.theme;
        },
        focusAction: (action?: string) => {
            const selector = action ? `[data-action="${action}"]` : "button";
            menu.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
        },
        position,
        schedulePosition,
        hide,
        updatePreview,
        renderPassage,
        updateSubmit,
        renderSelectionChoices,
    };
}
