import {
    MAX_INPUT_CHARACTERS,
    SELECTION_ACTIONS,
    type ContentMessage,
    type Operation,
    type SelectionAction,
    type SelectionContext,
    type SelectionDefaults,
    type TransformMessage,
    type TransformOutput,
    type TransformReply,
} from "./messages";
import { characters, replaceCharacters } from "./highlight-output";
import { combinedRespellLanguages, outputLanguages } from "./settings";
import { options, send } from "./ui";

interface SelectionPiece {
    node: Text;
    start: number;
    end: number;
}

interface Candidate {
    range: Range;
    input: string;
    snapshot: string;
    pieces: SelectionPiece[];
}

interface Mark {
    element: HTMLElement;
    original: string;
    leading: string;
    trailing: string;
    source: string[];
}

type Mode = "original" | Operation;

interface Passage {
    input: string;
    marks: Mark[];
    resultAnchor: HTMLElement;
    results: Map<string, TransformOutput>;
    mode: Mode;
    defaults?: SelectionDefaults;
    loadingDefaults?: boolean;
    port?: chrome.runtime.Port;
    working?: Operation;
    checkingAccess?: boolean;
    preview?: string;
    streamedOutput?: string;
    stoppable?: boolean;
    lastRequest?: { key: string; provider: string | undefined };
    error?: string;
}

const ignored =
    "input, textarea, select, button, script, style, noscript, svg, [contenteditable]:not([contenteditable='false']), [role='textbox']";
const modes = [
    ["original", "Original"],
    ["translate", "Translate"],
    ["respell", "Respell"],
] as const;
const actionIcons = {
    next: { size: 20, path: "M5 12h14m-7-7 7 7-7 7" },
    repeat: {
        size: 20,
        path: "M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5m-5 4a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16m-5 0h5v5",
    },
    loading: { size: 18, path: "M5 12h.01m6.99 0h.01m6.99 0h.01" },
    stop: {
        size: 14,
        path: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
    },
};

function actionIcon(state: keyof typeof actionIcons) {
    const namespace = "http://www.w3.org/2000/svg";
    const { size, path } = actionIcons[state];
    const icon = document.createElementNS(namespace, "svg");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", String(size));
    icon.setAttribute("height", String(size));
    icon.setAttribute("fill", state === "stop" ? "currentColor" : "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", state === "loading" ? "4" : "2");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    const shape = document.createElementNS(namespace, "path");
    shape.setAttribute("d", path);
    icon.append(shape);
    return icon;
}

function resultKey(operation: Operation, defaults: SelectionDefaults) {
    if (operation === "translate") return JSON.stringify([operation, defaults.targetLanguage]);
    return JSON.stringify([
        operation,
        defaults.translateThenRespell ? defaults.respellTargetLanguage : null,
        defaults.translateThenRespell ? defaults.combinedRespellLanguage : defaults.respellLanguage,
    ]);
}

function start() {
    if (!document.body) return;
    const passages = new Set<Passage>();
    const owners = new WeakMap<HTMLElement, Passage>();
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const stylesheet = new CSSStyleSheet();
    stylesheet.replaceSync(`
        :host { all: initial; }
        [popover] {
            color-scheme: light dark;
            --surface: light-dark(#fff, #101010);
            --ink: light-dark(#202320, #e8e8e8);
            --muted: light-dark(#666b66, #adadad);
            --raised: light-dark(#f3f3f1, #222222);
            --line: light-dark(#dededb, #333333);
            --section-spacing: 8px;
            --action-size: 32px;
            position: fixed; inset: auto; margin: 0; width: 320px; max-width: calc(100vw - 16px);
            max-height: calc(100vh - 16px); overflow: auto;
            box-sizing: border-box; padding: var(--section-spacing) 6px;
            border: 1px solid var(--line);
            border-radius: 12px; background: var(--surface);
            color: var(--ink); box-shadow: 0 5px 22px light-dark(#0003, #0009);
            font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        [data-theme="light"] { color-scheme: light; }
        [data-theme="dark"] { color-scheme: dark; }
        .actions {
            display: grid; grid-template-columns: minmax(0, 1fr) var(--action-size);
            align-items: center; gap: 16px;
        }
        .actions:not(:last-child) {
            padding-block-end: var(--section-spacing);
            border-bottom: 1px solid var(--line);
        }
        .modes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
        .modes button {
            min-width: 0; padding-inline: 12px;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        @media (max-width: 335px) {
            .modes button { padding-inline: 8px; }
        }
        @media (max-width: 311px) {
            .actions { column-gap: 12px; }
            .modes button { padding-inline: 4px; }
        }
        .languages { display: grid; margin: var(--section-spacing) 8px 0; }
        .language {
            display: flex; align-items: center; gap: 6px; padding: 3px 0; color: var(--muted);
        }
        .language:first-child { padding-block-start: 0; }
        .language-control {
            position: relative; display: inline-flex; min-width: 0; max-width: 100%;
        }
        .language-control::after {
            content: ""; position: absolute; right: 15px; top: 50%; pointer-events: none;
            width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0;
            transform: translateY(-75%) rotate(45deg);
        }
        select {
            appearance: none; field-sizing: content; min-width: 0; max-width: 100%;
            min-height: 34px; padding: 4px 36px 4px 8px;
            font: inherit; font-weight: 500; color: var(--ink);
            background-color: var(--surface); border: 1px solid transparent;
            border-radius: 10px; cursor: pointer; text-overflow: ellipsis;
        }
        @media (forced-colors: active) {
            select { appearance: auto; padding-inline-end: 8px; }
            .language-control::after { content: none; }
        }
        .toggle {
            display: flex; align-items: center; justify-content: space-between;
            /* Center the label at the same height as the 34px Translate selector. */
            gap: 12px; min-height: 23px; padding-block: 5.5px 8px; cursor: pointer;
        }
        .toggle input {
            appearance: none; position: relative; margin: 0;
            width: 39px; height: 23px; flex: 0 0 39px; border-radius: 20px;
            border: 1px solid light-dark(#dededb, #333333);
            background: light-dark(#dededb, #333333); cursor: pointer;
        }
        .toggle input:checked { background: var(--ink); border-color: var(--ink); }
        .toggle input::before {
            content: ""; position: absolute; top: 2px; left: 2px; border-radius: 50%;
            width: 17px; height: 17px; background: var(--surface); box-shadow: 0 1px 3px #0002;
        }
        .toggle input:checked::before { transform: translateX(16px); }
        @media (forced-colors: active) {
            .toggle input { appearance: auto; width: auto; height: auto; flex: none; }
            .toggle input::before { content: none; }
        }
        button {
            color: inherit; font: inherit; font-weight: 500; background: transparent; border: 0;
            border-radius: 10px; min-height: 36px; padding: 6px 12px; cursor: pointer;
        }
        select:is(:hover, :focus-visible):not(:disabled) {
            background-color: var(--raised);
        }
        .modes button[aria-pressed="true"] {
            background: var(--ink);
            color: var(--surface);
        }
        .selection-choices button:is(:hover, :focus-visible) { background: var(--raised); }
        .submit {
            display: grid; place-items: center;
            width: var(--action-size); height: var(--action-size); min-height: 0;
            padding: 0; border-radius: 0;
        }
        .submit:not(:disabled, [aria-disabled="true"]):is(:hover, :focus-visible) { opacity: 0.65; }
        .submit[aria-disabled="true"] { cursor: default; }
        :is(button, select, input):focus-visible { outline: none; }
        .modes button:focus-visible, .toggle:has(input:focus-visible) {
            text-decoration: underline 2px;
            text-underline-offset: 3px;
        }
        :is(button, select, input):disabled { opacity: 0.55; cursor: default; }
        .message {
            max-width: 290px; margin-top: 6px; padding: 6px 8px 2px;
            color: var(--muted); overflow-wrap: anywhere;
        }
        .actions + .message { margin-top: var(--section-spacing); padding-top: 0; }
        .languages + .message:not([data-error]) { border-top: 1px solid var(--line); }
        .message[data-error] { color: light-dark(#b22c2c, #ffabab); }
        .translation-preview { margin: 6px 8px 0; border-top: 1px solid var(--line); padding-top: 6px; }
        .translation-preview p { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    `);
    root.adoptedStyleSheets = [stylesheet];
    const menu = document.createElement("div");
    menu.popover = "manual";
    menu.setAttribute("aria-label", "SAPO selection actions");
    menu.setAttribute("role", "group");
    root.append(menu);
    document.documentElement.append(host);

    let active: { passage: Passage; anchor: HTMLElement } | undefined;
    let quickActionsEnabled = false;
    let selected: Candidate | undefined;
    let pressedSelection: { candidate: Candidate; x: number; y: number } | undefined;
    let selectionPointer: number | undefined;
    let shiftHeld = false;
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    let page = location.pathname + location.search;
    let provider: string | undefined;
    let contextRequest = 0;
    let contextReady: Promise<void> | undefined;
    const pendingPassages = new Set<Passage>();

    function refreshContext() {
        const request = ++contextRequest;
        contextReady = send<SelectionContext>("selection:context").then(
            ({ theme, provider: nextProvider }) => {
                if (request !== contextRequest) return;
                menu.dataset.theme = theme;
                if (provider === nextProvider) return;
                provider = nextProvider;
                if (active) render();
            },
            () => {
                if (request !== contextRequest) return;
                delete menu.dataset.theme;
                provider = undefined;
                if (active) render();
            },
        );
    }

    function close() {
        clearTimeout(selectionTimer);
        active = undefined;
        selected = undefined;
        menu.hidePopover();
    }

    function position() {
        if (!menu.matches(":popover-open")) return;
        const anchor = (selected?.range ?? active?.anchor)?.getBoundingClientRect();
        if (!anchor) return;
        const width = menu.offsetWidth;
        const height = menu.offsetHeight;
        if ((!anchor.width && !anchor.height) || anchor.bottom < 0 || anchor.top > innerHeight) {
            close();
            return;
        }
        menu.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`;
        const above = anchor.top - height - 5;
        menu.style.top = `${
            anchor.bottom + height + 13 <= innerHeight || above < 8
                ? Math.max(8, Math.min(anchor.bottom + 5, innerHeight - height - 8))
                : above
        }px`;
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

    function render() {
        if (!active) return;
        const { passage } = active;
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
            const button = control(label, () => showMode(passage, mode), passage.mode === mode);
            button.dataset.action = mode;
            modeButtons.append(button);
        }
        row.append(modeButtons, submitButton(passage));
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

    function showMenu() {
        if (!menu.matches(":popover-open")) {
            menu.showPopover();
            refreshContext();
        }
        position();
    }

    function submitButton(passage: Passage) {
        const { mode, defaults, working, stoppable, lastRequest } = passage;
        const key = mode === "original" || !defaults ? undefined : resultKey(mode, defaults);
        const repeat =
            key !== undefined &&
            provider !== undefined &&
            lastRequest?.key === key &&
            lastRequest.provider === provider;
        const state = working ? (stoppable ? "stop" : "loading") : repeat ? "repeat" : "next";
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
                    if (stoppable) finish(passage);
                } else if (mode !== "original") {
                    operate(passage, mode);
                }
            },
            undefined,
            !working && (key === undefined || provider === undefined),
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
        const control = document.createElement("span");
        control.className = "language-control";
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
            showMode(passage, passage.mode);
        });
        control.append(select);
        row.append(caption, control);
        return row;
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
                    showMode(passage, operation);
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
                group.append(languageField(passage, defaults, "combinedRespellLanguage", "Respell:"));
            menu.append(group);
        }
        if (combined) {
            const preview = document.createElement("div");
            preview.className = "translation-preview";
            const label = document.createElement("strong");
            label.textContent = "Translation";
            preview.append(label, document.createElement("p"));
            menu.append(preview);
            updatePreview(
                working
                    ? passage.preview
                    : passage.results.get(resultKey(operation, defaults))?.preview,
            );
        }
        const text = working
            ? (passage.checkingAccess
                ? "Checking Polyglot access…"
                : combined
                  ? "Translating and respelling…"
                  : undefined)
            : (passage.error ?? (passage.loadingDefaults ? "Loading languages…" : undefined));
        if (!text) return;

        const message = document.createElement("div");
        message.className = "message";
        message.setAttribute("role", "status");
        message.toggleAttribute("data-error", Boolean(passage.error));
        message.textContent = text;
        menu.append(message);
    }

    function updatePreview(text?: string) {
        const preview = menu.querySelector<HTMLElement>(".translation-preview");
        if (!preview) return;
        preview.hidden = !text;
        const output = preview.querySelector("p");
        if (output) output.textContent = text ?? "";
    }

    function scheduleProgress(passage: Passage) {
        const framePending = pendingPassages.size > 0;
        pendingPassages.add(passage);
        if (framePending) return;
        requestAnimationFrame(() => {
            for (const pending of pendingPassages) {
                if (!passages.has(pending) || !pending.working || pending.working !== pending.mode)
                    continue;
                if (pending.streamedOutput !== undefined && !paintPassage(pending)) continue;
                if (active?.passage === pending) {
                    updatePreview(pending.preview);
                    position();
                }
            }
            pendingPassages.clear();
        });
    }

    function readCandidate(): Candidate | undefined {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
        const input = selection.toString().trim();
        if (
            !input ||
            (input.length > MAX_INPUT_CHARACTERS && Array.from(input).length > MAX_INPUT_CHARACTERS)
        )
            return;
        const range = selection.getRangeAt(0).cloneRange();
        const ancestor = range.commonAncestorContainer;
        const parent =
            ancestor.nodeType === Node.ELEMENT_NODE
                ? (ancestor as Element)
                : ancestor.parentElement;
        if (!parent?.isConnected || parent.closest(ignored) || !document.body.contains(parent))
            return;
        const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
        const pieces: SelectionPiece[] = [];
        let node = ancestor instanceof Text ? ancestor : walker.nextNode();
        while (node) {
            if (node instanceof Text && range.intersectsNode(node)) {
                const start = node === range.startContainer ? range.startOffset : 0;
                const end = node === range.endContainer ? range.endOffset : node.length;
                if (end > start) {
                    if (node.parentElement?.closest(ignored + ", [data-sapo-passage]")) return;
                    pieces.push({ node, start, end });
                }
            }
            if (ancestor instanceof Text) break;
            node = walker.nextNode();
        }
        if (!pieces.length) return;
        return { input, range, snapshot: range.toString(), pieces };
    }

    function applySelection(candidate: Candidate, action: SelectionAction, moveFocus = false) {
        close();
        const passage = createPassage(candidate);
        if (!passage) return;
        if (action === "highlight") {
            if (moveFocus) passage.resultAnchor.focus({ preventScroll: true });
            return;
        }
        active = { passage, anchor: passage.resultAnchor };
        passage.mode = action;
        loadDefaults(passage, action);
        render();
        if (moveFocus)
            menu.querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus({
                preventScroll: true,
            });
    }

    function showSelectionActions() {
        if (!quickActionsEnabled) return;
        const candidate = readCandidate();
        if (!candidate) {
            if (selected && !root.activeElement) close();
            return;
        }
        if (
            selected?.range.compareBoundaryPoints(Range.START_TO_START, candidate.range) === 0 &&
            selected.range.compareBoundaryPoints(Range.END_TO_END, candidate.range) === 0 &&
            selected.snapshot === candidate.snapshot
        )
            return;
        active = undefined;
        selected = candidate;
        const choices = document.createElement("div");
        choices.className = "modes selection-choices";
        for (const [action, label] of SELECTION_ACTIONS) {
            const button = control(label, () =>
                applySelection(candidate, action, button.matches(":focus-visible")),
            );
            button.dataset.action = action;
            choices.append(button);
        }
        menu.replaceChildren(choices);
        showMenu();
    }

    function scheduleSelectionActions() {
        clearTimeout(selectionTimer);
        if (quickActionsEnabled && selectionPointer === undefined && !shiftHeld) {
            selectionTimer = setTimeout(showSelectionActions, 150);
        }
    }

    function createPassage(candidate: Candidate) {
        if (
            candidate.range.toString() !== candidate.snapshot ||
            candidate.pieces.some(({ node, end }) => !node.isConnected || end > node.length)
        )
            return;
        window.getSelection()?.removeAllRanges();
        const firstContent = candidate.snapshot.length - candidate.snapshot.trimStart().length;
        const endOfContent = candidate.snapshot.trimEnd().length;
        let pieceOffset = 0;
        // Keep the selection's edge whitespace highlighted even when it spans several nodes.
        const marks = candidate.pieces.map(({ node, start, end }): Mark => {
            if (end < node.length) node.splitText(end);
            const text = start === 0 ? node : node.splitText(start);
            const original = text.data;
            const leading = original.slice(0, Math.max(0, firstContent - pieceOffset));
            const trailing = original.slice(Math.max(leading.length, endOfContent - pieceOffset));
            pieceOffset += original.length;
            const element = document.createElement("mark");
            element.dataset.sapoPassage = "";
            text.before(element);
            element.append(text);
            const source = characters(
                original.slice(leading.length, original.length - trailing.length),
            );
            return { element, original, leading, trailing, source };
        });
        const resultAnchor = marks.find(({ source }) => source.length)?.element ?? marks[0].element;
        const passage: Passage = {
            input: candidate.input,
            marks,
            resultAnchor,
            mode: "original",
            results: new Map(),
        };
        for (const mark of marks) owners.set(mark.element, passage);
        resultAnchor.tabIndex = 0;
        passages.add(passage);
        return passage;
    }

    function paintPassage(passage: Passage) {
        if (passage.marks.some(({ element }) => !element.isConnected)) {
            release(passage);
            if (active?.passage === passage) close();
            return false;
        }
        const { mode, defaults, working } = passage;
        const streamed = mode === working ? passage.streamedOutput?.trimStart() : undefined;
        const saved =
            mode !== "original" && defaults
                ? passage.results.get(resultKey(mode, defaults))?.output
                : undefined;
        const output = streamed || saved;
        const replacements = output
            ? replaceCharacters(passage.marks, output, Boolean(streamed))
            : undefined;
        passage.marks.forEach(({ element, original, leading, trailing }, index) => {
            const replacement = replacements ? replacements[index] : undefined;
            const text = replacement ? leading + replacement.text + trailing : original;
            if (element.textContent !== text) element.textContent = text;
            element.hidden = text.length === 0;
            element.toggleAttribute("data-sapo-result", Boolean(replacement?.hasOutput));
        });
        if (active?.passage === passage && active.anchor.hidden) active.anchor = passage.resultAnchor;
        return true;
    }

    function showMode(passage: Passage, mode: Mode) {
        if (passage.mode !== mode) passage.error = undefined;
        passage.mode = mode;
        if (mode !== "original") loadDefaults(passage);
        if (paintPassage(passage) && active?.passage === passage) render();
    }

    function closeRequest(passage: Passage) {
        const { port } = passage;
        passage.port = undefined;
        clearInterval(heartbeats.get(passage));
        heartbeats.delete(passage);
        port?.disconnect();
    }

    function finish(passage: Passage, error?: string) {
        closeRequest(passage);
        const modeCompleted = passage.mode === passage.working;
        passage.working = undefined;
        passage.checkingAccess = false;
        passage.preview = undefined;
        passage.streamedOutput = undefined;
        passage.stoppable = false;
        if (modeCompleted) {
            passage.error = error;
            showMode(passage, passage.mode);
        } else if (active?.passage === passage) {
            render();
        }
    }

    const heartbeats = new WeakMap<Passage, ReturnType<typeof setInterval>>();

    function operate(passage: Passage, operation: Operation) {
        const { defaults } = passage;
        if (!defaults || passage.working) return;
        const translateThenRespell = operation === "respell" && defaults.translateThenRespell;
        const key = resultKey(operation, defaults);
        passage.lastRequest = { key, provider };
        passage.working = operation;
        try {
            const port = chrome.runtime.connect({ name: "sapo:transform" });
            passage.port = port;
            passage.error = undefined;
            const pending = setInterval(() => {
                try {
                    port.postMessage({ type: "heartbeat" });
                } catch {
                    clearInterval(pending);
                }
            }, 15_000);
            heartbeats.set(passage, pending);
            port.onMessage.addListener((reply: TransformReply) => {
                if (passage.port !== port) return;
                if (reply.type === "checking-access" || reply.type === "running") {
                    passage.checkingAccess = reply.type === "checking-access";
                    passage.stoppable = true;
                    if (reply.type === "running") {
                        passage.lastRequest = { key, provider: reply.provider };
                        if (active?.passage === passage) {
                            ++contextRequest;
                            provider = reply.provider;
                        }
                    }
                    if (active?.passage === passage) render();
                    return;
                }
                if (reply.type === "preview" || reply.type === "output") {
                    if (reply.type === "preview")
                        passage.preview = (passage.preview ?? "") + reply.value;
                    else passage.streamedOutput = (passage.streamedOutput ?? "") + reply.value;
                    if (passage.mode === operation) scheduleProgress(passage);
                    return;
                }
                if (reply.type === "error") {
                    finish(passage, reply.message);
                    return;
                }
                const output = reply.output.trim();
                if (!output) {
                    finish(passage, "SAPO returned no text. Try again.");
                    return;
                }
                passage.results.set(key, { output, preview: reply.preview });
                finish(passage);
            });
            port.onDisconnect.addListener(() => {
                void chrome.runtime.lastError;
                if (passage.port === port)
                    finish(passage, "The SAPO connection closed. Try again.");
            });
            const message: TransformMessage = {
                type: "start",
                operation,
                input: passage.input,
                languages: {
                    targetLanguage: translateThenRespell
                        ? defaults.respellTargetLanguage
                        : defaults.targetLanguage,
                    respellLanguage: translateThenRespell
                        ? defaults.combinedRespellLanguage
                        : defaults.respellLanguage,
                },
                translateThenRespell,
            };
            port.postMessage(message);
            if (active?.passage === passage) render();
        } catch {
            finish(passage, "The SAPO connection closed. Try again.");
        }
    }

    function release(passage: Passage) {
        closeRequest(passage);
        for (const { element, original } of passage.marks) {
            const text = element.ownerDocument.createTextNode(original);
            element.replaceWith(text);
        }
        passage.results.clear();
        passages.delete(passage);
    }

    function reset() {
        selectionPointer = undefined;
        pressedSelection = undefined;
        shiftHeld = false;
        for (const passage of passages) release(passage);
        close();
    }

    function markFor(target: EventTarget | null) {
        if (!(target instanceof HTMLElement)) return;
        const mark = target.closest<HTMLElement>("[data-sapo-passage]");
        if (mark) return { mark, passage: owners.get(mark) };
    }

    function loadDefaults(passage: Passage, run?: Operation) {
        if (passage.defaults || passage.loadingDefaults) return;
        passage.loadingDefaults = true;
        passage.error = undefined;
        void send<SelectionDefaults>("selection:defaults")
            .then(async (defaults) => {
                if (run) await contextReady;
                if (!passages.has(passage)) return;
                passage.defaults = defaults;
                if (run && passage.mode === run) operate(passage, run);
            })
            .catch(() => {
                passage.error = "Couldn’t load languages. Try again.";
            })
            .finally(() => {
                passage.loadingDefaults = false;
                if (active?.passage === passage) render();
            });
    }

    function openPassage(target: EventTarget | null, moveFocus = false) {
        const match = markFor(target);
        if (!match?.passage) return;
        const { passage, mark } = match;
        selected = undefined;
        active = { passage, anchor: mark };
        if (passage.mode !== "original") loadDefaults(passage);
        render();
        if (moveFocus) menu.querySelector("button")?.focus();
    }

    function finishPointerSelection(event: PointerEvent) {
        if (selectionPointer !== event.pointerId) return;
        selectionPointer = undefined;
        if (event.type === "pointercancel") pressedSelection = undefined;
        scheduleSelectionActions();
    }

    document.addEventListener(
        "click",
        (event) => {
            if (!event.isTrusted || event.target === host) return;
            const pressed = pressedSelection;
            pressedSelection = undefined;
            if (
                event.detail === 1 &&
                pressed &&
                Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= 4
            ) {
                event.preventDefault();
                // Chrome can collapse a selection after dispatching the click.
                const { range, snapshot } = pressed.candidate;
                setTimeout(() => {
                    if (
                        !quickActionsEnabled ||
                        selectionPointer !== undefined ||
                        range.toString() !== snapshot
                    )
                        return;
                    const selection = window.getSelection();
                    if (selection?.isCollapsed) {
                        selection.removeAllRanges();
                        selection.addRange(range);
                    }
                    showSelectionActions();
                }, 0);
            } else if (window.getSelection()?.isCollapsed && markFor(event.target)?.passage) {
                event.preventDefault();
                openPassage(event.target);
            }
        },
        true,
    );
    document.addEventListener(
        "pointerdown",
        (event) => {
            if (event.target === host) return;
            pressedSelection = undefined;
            if (quickActionsEnabled && event.isTrusted && event.isPrimary && event.button === 0) {
                selectionPointer = event.pointerId;
                clearTimeout(selectionTimer);
                const candidate = !event.shiftKey && readCandidate();
                const { clientX: x, clientY: y } = event;
                if (
                    candidate &&
                    Array.from(candidate.range.getClientRects()).some(
                        (rect) =>
                            x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
                    )
                )
                    pressedSelection = { candidate, x, y };
            }
            if (!markFor(event.target)?.passage) close();
        },
        true,
    );
    window.addEventListener("pointerup", finishPointerSelection, true);
    window.addEventListener("pointercancel", finishPointerSelection, true);
    document.addEventListener("keydown", (event) => {
        if (!event.isTrusted) return;
        if (event.key === "Shift") {
            shiftHeld = true;
            clearTimeout(selectionTimer);
        } else if (event.key === "Escape") {
            if (active && root.activeElement) active.anchor.focus();
            close();
        } else if ((event.key === "Enter" || event.key === " ") && markFor(event.target)?.passage) {
            event.preventDefault();
            openPassage(event.target, true);
        }
    });
    document.addEventListener("keyup", (event) => {
        if (event.key !== "Shift" || event.shiftKey || !event.isTrusted) return;
        shiftHeld = false;
        scheduleSelectionActions();
    });
    document.addEventListener("selectionchange", scheduleSelectionActions);
    window.addEventListener("blur", () => {
        selectionPointer = undefined;
        pressedSelection = undefined;
        shiftHeld = false;
        clearTimeout(selectionTimer);
    });
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    window.addEventListener("focus", () => {
        if (active || selected) refreshContext();
    });
    window.addEventListener("pagehide", reset);
    window.navigation?.addEventListener("currententrychange", () => {
        const next = location.pathname + location.search;
        if (next !== page) reset();
        page = next;
    });
    chrome.runtime.onMessage.addListener((message: ContentMessage, sender, respond) => {
        if (sender.id !== chrome.runtime.id) return;
        if (message?.type === "selection:apply") {
            const candidate = readCandidate();
            if (candidate) applySelection(candidate, message.action);
            respond(true);
        } else if (message?.type === "selection:set-quick-actions") {
            quickActionsEnabled = message.enabled;
            if (quickActionsEnabled) {
                showSelectionActions();
            } else {
                pressedSelection = undefined;
                selectionPointer = undefined;
                clearTimeout(selectionTimer);
                if (selected) close();
            }
            respond(true);
        } else if (message?.type === "selection:status") {
            respond(quickActionsEnabled);
        }
    });
}

const pageState = globalThis as typeof globalThis & { sapoSelectionActive?: boolean };
if (!pageState.sapoSelectionActive) {
    pageState.sapoSelectionActive = true;
    start();
}
