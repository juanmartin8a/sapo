import type { ContentMessage, Operation, TransformReply } from "./messages";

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
}

interface Passage {
    input: string;
    marks: Mark[];
    resultAnchor: HTMLElement;
    results: Map<Operation, string>;
    view: "original" | Operation;
    port?: chrome.runtime.Port;
    working?: Operation;
    viewPendingResult?: boolean;
    error?: string;
}

const ignored =
    "input, textarea, select, button, script, style, noscript, svg, [contenteditable]:not([contenteditable='false']), [role='textbox']";
const actions = {
    translate: ["Translate", "Translation"],
    respell: ["Respell", "Respelling"],
} as const;

function start() {
    if (!document.body) return;
    const passages = new Set<Passage>();
    const owners = new WeakMap<HTMLElement, Passage>();
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const stylesheet = new CSSStyleSheet();
    stylesheet.replaceSync(`
        :host { all: initial; color-scheme: light dark; }
        [popover] {
            position: fixed; inset: auto; margin: 0; max-width: calc(100vw - 16px);
            box-sizing: border-box; padding: 5px; border: 1px solid light-dark(#e5e8e3, #515151);
            border-radius: 10px; background: light-dark(#fff, #191919);
            color: light-dark(#202320, #e8e8e8); box-shadow: 0 5px 22px #0003;
            font: 13px/1.4 system-ui, sans-serif;
        }
        .actions { display: flex; align-items: center; gap: 3px; flex-wrap: wrap; }
        .brand { padding-inline: 7px; font-size: 11px; font-weight: 700; letter-spacing: .14em; }
        button {
            color: inherit; font: inherit; background: transparent; border: 1px solid transparent;
            border-radius: 6px; padding: 6px 8px; cursor: pointer;
        }
        button:hover, button[aria-pressed=true] { background: light-dark(#f3f3f1, #333); }
        button[aria-pressed=true] { border-color: light-dark(#d4d9d1, #666); }
        button:focus-visible { outline: 2px solid light-dark(#66834e, #d4d4d4); }
        button:disabled { color: inherit; opacity: .55; cursor: default; }
        .message { max-width: 290px; padding: 4px 7px; overflow-wrap: anywhere; }
        .message:empty { display: none; }
    `);
    root.adoptedStyleSheets = [stylesheet];
    const menu = document.createElement("div");
    menu.popover = "manual";
    menu.setAttribute("aria-label", "SAPO selection actions");
    menu.setAttribute("role", "group");
    root.append(menu);
    document.documentElement.append(host);

    let active: { candidate: Candidate } | { passage: Passage; anchor: HTMLElement } | undefined;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    let page = location.pathname + location.search;

    function close() {
        active = undefined;
        menu.hidePopover();
    }

    function position() {
        if (!active || !menu.matches(":popover-open")) return;
        const anchor =
            "candidate" in active
                ? active.candidate.range.getBoundingClientRect()
                : active.anchor.getBoundingClientRect();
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
        const previousFocus = root.activeElement?.getAttribute("data-action");
        menu.replaceChildren();
        const row = document.createElement("div");
        row.className = "actions";
        const brand = document.createElement("span");
        brand.className = "brand";
        brand.textContent = "SAPO";
        row.append(brand);
        const passage = "passage" in active ? active.passage : undefined;
        if (passage) {
            const original = control(
                "Original",
                () => showVersion(passage, "original"),
                passage.view === "original",
            );
            original.dataset.action = "original";
            row.append(original);
        }
        for (const operation of ["translate", "respell"] as const) {
            const cached = passage?.results.get(operation);
            const label = cached ? actions[operation][1] : actions[operation][0];
            const button = control(
                label,
                () => operate(operation),
                cached ? passage?.view === operation : undefined,
                Boolean(passage?.working) && !cached,
            );
            button.dataset.action = operation;
            row.append(button);
        }
        if (passage?.port)
            row.append(
                control("Stop", () => {
                    passage.port?.disconnect();
                    finish(passage);
                }),
            );
        menu.append(row);
        const message = document.createElement("div");
        message.className = "message";
        message.setAttribute("role", "status");
        message.textContent = passage?.working
            ? passage.working === "translate"
                ? "Translating…"
                : "Respelling…"
            : (passage?.error ?? "");
        menu.append(message);
        if (!menu.matches(":popover-open")) menu.showPopover();
        if (previousFocus) {
            row.querySelector<HTMLElement>(
                `[data-action="${previousFocus}"]:not(:disabled)`,
            )?.focus({ preventScroll: true });
        }
        position();
    }

    function readCandidate(): Candidate | undefined {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
        const input = selection.toString().trim();
        if (!input) return;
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

    function showSelection() {
        const candidate = readCandidate();
        if (!candidate) {
            if (active && "candidate" in active) close();
            return;
        }
        if (
            active &&
            "candidate" in active &&
            active.candidate.range.compareBoundaryPoints(Range.START_TO_START, candidate.range) ===
                0 &&
            active.candidate.range.compareBoundaryPoints(Range.END_TO_END, candidate.range) === 0
        )
            return;
        active = { candidate };
        render();
    }

    function createPassage(candidate: Candidate) {
        if (Array.from(candidate.input).length > 10_000) {
            const message = menu.querySelector(".message");
            if (message) message.textContent = "Select up to 10,000 characters.";
            position();
            return;
        }
        if (
            candidate.range.toString() !== candidate.snapshot ||
            candidate.pieces.some(({ node, end }) => !node.isConnected || end > node.length)
        ) {
            close();
            return;
        }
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
            return { element, original, leading, trailing };
        });
        const resultAnchor =
            marks.find(
                ({ original, leading, trailing }) =>
                    original.length > leading.length + trailing.length,
            )?.element ?? marks[0].element;
        const passage: Passage = {
            input: candidate.input,
            marks,
            resultAnchor,
            view: "original",
            results: new Map(),
        };
        for (const mark of marks) owners.set(mark.element, passage);
        resultAnchor.tabIndex = 0;
        passages.add(passage);
        active = { passage, anchor: resultAnchor };
        return passage;
    }

    function showVersion(passage: Passage, view: Passage["view"]) {
        const result = view === "original" ? undefined : passage.results.get(view);
        if (view !== "original" && !result) return;
        if (passage.marks.some(({ element }) => !element.isConnected)) {
            release(passage);
            close();
            return;
        }
        passage.view = view;
        passage.viewPendingResult = false;
        for (const { element, original, leading, trailing } of passage.marks) {
            const text =
                result === undefined
                    ? original
                    : leading + (element === passage.resultAnchor ? result : "") + trailing;
            element.textContent = text;
            element.hidden = text.length === 0;
        }
        if (active && "passage" in active && active.passage === passage) {
            if (active.anchor.hidden) active.anchor = passage.resultAnchor;
            render();
        }
    }

    function finish(passage: Passage, error?: string) {
        clearInterval(heartbeats.get(passage));
        heartbeats.delete(passage);
        passage.port = undefined;
        passage.working = undefined;
        passage.viewPendingResult = false;
        passage.error = error;
        if (active && "passage" in active && active.passage === passage) render();
    }

    const heartbeats = new WeakMap<Passage, ReturnType<typeof setInterval>>();

    function operate(operation: Operation) {
        if (!active) return;
        const passage = "passage" in active ? active.passage : createPassage(active.candidate);
        if (!passage) return;
        if (passage.results.has(operation)) {
            showVersion(passage, operation);
            return;
        }
        if (passage.working) return;
        try {
            const port = chrome.runtime.connect({ name: "sapo:transform" });
            passage.port = port;
            passage.working = operation;
            passage.viewPendingResult = true;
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
                port.disconnect();
                if (reply.type === "error") {
                    finish(passage, reply.message);
                    return;
                }
                const output = reply.output.trim();
                if (!output) {
                    finish(passage, "SAPO returned no text. Try again.");
                    return;
                }
                passage.results.set(operation, output);
                const showResult = passage.viewPendingResult;
                finish(passage);
                if (showResult) showVersion(passage, operation);
            });
            port.onDisconnect.addListener(() => {
                void chrome.runtime.lastError;
                if (passage.port === port)
                    finish(passage, "The SAPO connection closed. Try again.");
            });
            port.postMessage({ type: "start", operation, input: passage.input });
            render();
        } catch {
            passage.port?.disconnect();
            finish(passage, "The SAPO connection closed. Try again.");
        }
    }

    function release(passage: Passage) {
        passage.port?.disconnect();
        clearInterval(heartbeats.get(passage));
        passage.port = undefined;
        for (const { element, original } of passage.marks) {
            const text = element.ownerDocument.createTextNode(original);
            element.replaceWith(text);
        }
        passage.results.clear();
        passages.delete(passage);
    }

    function reset() {
        for (const passage of passages) release(passage);
        close();
    }

    function markFor(target: EventTarget | null) {
        if (!(target instanceof HTMLElement)) return;
        const mark = target.closest<HTMLElement>("[data-sapo-passage]");
        if (mark) return { mark, passage: owners.get(mark) };
    }

    function openPassage(target: EventTarget | null, moveFocus = false) {
        const match = markFor(target);
        if (!match?.passage) return;
        clearTimeout(hoverTimer);
        active = { passage: match.passage, anchor: match.mark };
        render();
        if (moveFocus) menu.querySelector("button")?.focus();
    }

    function scheduleClose() {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
            if (active && "passage" in active && !root.activeElement) close();
        }, 260);
    }

    menu.addEventListener("pointerenter", () => clearTimeout(hoverTimer));
    menu.addEventListener("pointerleave", scheduleClose);
    menu.addEventListener("pointerdown", (event) => {
        if (active && "candidate" in active) event.preventDefault();
    });
    document.addEventListener("pointerover", (event) => {
        if (
            event.isTrusted &&
            event.pointerType === "mouse" &&
            !event.buttons &&
            window.getSelection()?.isCollapsed
        ) {
            openPassage(event.target);
        }
    });
    document.addEventListener("pointerout", (event) => {
        if (markFor(event.target)?.passage) scheduleClose();
    });
    document.addEventListener(
        "click",
        (event) => {
            if (
                event.isTrusted &&
                window.getSelection()?.isCollapsed &&
                markFor(event.target)?.passage
            ) {
                event.preventDefault();
                openPassage(event.target);
            }
        },
        true,
    );
    document.addEventListener(
        "pointerdown",
        (event) => {
            if (event.target !== host && !markFor(event.target)?.passage) close();
        },
        true,
    );
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            if (active && "passage" in active && root.activeElement) active.anchor.focus();
            close();
        } else if (
            event.isTrusted &&
            (event.key === "Enter" || event.key === " ") &&
            markFor(event.target)?.passage
        ) {
            event.preventDefault();
            openPassage(event.target, true);
        }
    });
    document.addEventListener("selectionchange", () => {
        clearTimeout(selectionTimer);
        selectionTimer = setTimeout(showSelection, 150);
    });
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    window.addEventListener("pagehide", reset);
    window.navigation?.addEventListener("currententrychange", () => {
        const next = location.pathname + location.search;
        if (next !== page) reset();
        page = next;
    });
    chrome.runtime.onMessage.addListener((message: ContentMessage, sender, respond) => {
        if (sender.id !== chrome.runtime.id) return;
        if (message?.type === "selection:show" || message?.type === "selection:operate") {
            showSelection();
            if (message.type === "selection:operate" && active && "candidate" in active)
                operate(message.operation);
            respond(true);
        }
    });
}

const pageState = globalThis as typeof globalThis & { sapoSelectionActive?: boolean };
if (!pageState.sapoSelectionActive) {
    pageState.sapoSelectionActive = true;
    start();
}
