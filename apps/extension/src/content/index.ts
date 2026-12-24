import { send } from "@/lib/runtime";
import type {
    ContentMessage,
    Operation,
    SelectionAction,
    SelectionContext,
    SelectionDefaults,
    TransformMessage,
    TransformReply,
} from "@/types/messages";
import {
    createPassage,
    paintPassage,
    releasePassage,
    resultKey,
    type Mode,
    type Passage,
} from "@/content/passage";
import { createPopover } from "@/content/popover";
import { readCandidate, type Candidate } from "@/content/selection";

function start() {
    if (!document.body) return false;

    const passages = new Set<Passage>();
    const owners = new WeakMap<HTMLElement, Passage>();
    const pendingPassages = new Set<Passage>();
    let progressFrame: number | undefined;
    let observingDocument = false;

    let active: { passage: Passage; anchor: HTMLElement } | undefined;
    let quickActionsEnabled = false;
    let selected: Candidate | undefined;
    let pressedSelection: { candidate: Candidate; x: number; y: number } | undefined;
    let selectionPointer: number | undefined;
    let shiftHeld = false;
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    let restoreSelectionTimer: ReturnType<typeof setTimeout> | undefined;
    let page = location.pathname + location.search;
    let pageHash = location.hash;
    let provider: string | undefined;
    let contextRequest = 0;
    let contextReady: Promise<void> | undefined;

    function syncObserver() {
        const shouldObserve = passages.size > 0 || selected !== undefined;
        if (shouldObserve && !observingDocument) {
            removalObserver.observe(document, { childList: true, subtree: true });
            observingDocument = true;
        } else if (!shouldObserve && observingDocument) {
            removalObserver.disconnect();
            observingDocument = false;
        }
    }

    function pruneDisconnectedPassages() {
        for (const passage of passages) {
            if (passage.marks.some(({ element }) => !element.isConnected)) {
                release(passage);
                if (active?.passage === passage) close();
            }
        }
    }

    function collectRemovedPassages(nodes: NodeList, affected: Set<Passage>) {
        for (const node of nodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const element = node as HTMLElement;
            const direct = owners.get(element);
            if (direct) {
                affected.add(direct);
                continue;
            }
            if (!element.firstElementChild) continue;
            for (const mark of element.querySelectorAll<HTMLElement>("[data-sapo-passage]")) {
                const passage = owners.get(mark);
                if (passage) affected.add(passage);
            }
        }
    }

    const removalObserver = new MutationObserver((records) => {
        if (
            selected &&
            (!selected.range.commonAncestorContainer.isConnected || selected.range.collapsed)
        ) {
            close();
        }
        if (passages.size === 0) return;
        const affected = new Set<Passage>();
        for (const record of records) {
            if (record.removedNodes.length > 0) {
                collectRemovedPassages(record.removedNodes, affected);
            }
        }
        for (const passage of affected) {
            if (passage.marks.some(({ element }) => !element.isConnected)) {
                release(passage);
                if (active?.passage === passage) close();
            }
        }
    });

    const popover = createPopover({
        onOpen: refreshContext,
        onClose: close,
        getAnchorNode: () => selected?.range.commonAncestorContainer ?? active?.anchor,
        getAnchorRect: () => (selected?.range ?? active?.anchor)?.getBoundingClientRect(),
        onSelectMode: showMode,
        onRun: operate,
        onStop: (passage) => finish(passage),
        onLanguageChange: (passage) => showMode(passage, passage.mode),
        onTranslateFirstChange: showMode,
        onSelectionAction: (action, moveFocus) => {
            if (selected) applySelection(selected, action, moveFocus);
        },
    });

    function refreshContext() {
        const request = ++contextRequest;
        contextReady = send<SelectionContext>("selection:context").then(
            ({ theme, provider: nextProvider }) => {
                if (request !== contextRequest) return;
                popover.setTheme(theme);
                if (provider === nextProvider) return;
                provider = nextProvider;
                if (active) popover.updateSubmit(active.passage, provider);
            },
            () => {
                if (request !== contextRequest) return;
                popover.setTheme(undefined);
                if (provider === undefined) return;
                provider = undefined;
                if (active) popover.updateSubmit(active.passage, provider);
            },
        );
    }

    function close() {
        clearTimeout(selectionTimer);
        clearTimeout(restoreSelectionTimer);
        active = undefined;
        selected = undefined;
        popover.hide();
        syncObserver();
    }

    function renderActive() {
        if (!active) return;
        popover.renderPassage(active.passage, provider);
    }

    function closeRequest(passage: Passage) {
        const { port } = passage;
        passage.port = undefined;
        if (!SAPO_FIREFOX) {
            clearInterval(passage.heartbeat);
            passage.heartbeat = undefined;
        }
        port?.disconnect();
    }

    function release(passage: Passage) {
        pendingPassages.delete(passage);
        releasePassage(passage, passages, owners, closeRequest);
        syncObserver();
    }

    function updateMarks(passage: Passage) {
        if (!paintPassage(passage)) {
            release(passage);
            if (active?.passage === passage) close();
            return false;
        }
        if (active?.passage === passage && active.anchor.hidden)
            active.anchor = passage.resultAnchor;
        return true;
    }

    function scheduleProgress(passage: Passage) {
        pendingPassages.add(passage);
        if (progressFrame !== undefined) return;
        progressFrame = requestAnimationFrame(() => {
            progressFrame = undefined;
            const batch = Array.from(pendingPassages);
            pendingPassages.clear();
            for (const pending of batch) {
                if (!passages.has(pending) || !pending.working || pending.working !== pending.mode)
                    continue;
                if (pending.streamedOutput !== undefined && !updateMarks(pending)) continue;
                if (active?.passage === pending) {
                    popover.updatePreview(pending.preview);
                    popover.position();
                }
            }
        });
    }

    function showMode(passage: Passage, mode: Mode) {
        if (passage.mode !== mode) passage.error = undefined;
        passage.mode = mode;
        if (mode !== "original") loadDefaults(passage);
        if (updateMarks(passage) && active?.passage === passage) renderActive();
    }

    function finish(passage: Passage, error?: string) {
        closeRequest(passage);
        const modeCompleted = passage.mode === passage.working;
        passage.working = undefined;
        passage.requestPhase = undefined;
        passage.preview = undefined;
        passage.streamedOutput = undefined;
        if (modeCompleted) {
            passage.error = error;
            showMode(passage, passage.mode);
        } else if (active?.passage === passage) {
            renderActive();
        }
    }

    function operate(passage: Passage, operation: Operation, renderImmediately = true) {
        const { defaults } = passage;
        if (!defaults || passage.working) return;
        const translateThenRespell = operation === "respell" && defaults.translateThenRespell;
        const key = resultKey(operation, defaults);
        passage.working = operation;
        try {
            const port = chrome.runtime.connect({ name: "sapo:transform" });
            passage.port = port;
            passage.error = undefined;
            // Only Chrome needs traffic to keep the service worker alive during inference.
            if (!SAPO_FIREFOX) {
                passage.heartbeat = setInterval(() => {
                    try {
                        port.postMessage({ type: "heartbeat" });
                    } catch {
                        clearInterval(passage.heartbeat);
                    }
                }, 15_000);
            }
            port.onMessage.addListener((reply: TransformReply) => {
                if (passage.port !== port) return;
                if (reply.type === "checking-access" || reply.type === "running") {
                    passage.requestPhase = reply.type;
                    if (reply.type === "running") {
                        passage.lastRequest = { key, provider: reply.provider };
                        if (active?.passage === passage) {
                            ++contextRequest;
                            provider = reply.provider;
                        }
                    }
                    if (active?.passage === passage) renderActive();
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
            if (renderImmediately && active?.passage === passage) renderActive();
        } catch {
            finish(passage, "The SAPO connection closed. Try again.");
        }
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
                if (run && passage.mode === run) operate(passage, run, false);
            })
            .catch(() => {
                passage.error = "Couldn’t load languages. Try again.";
            })
            .finally(() => {
                passage.loadingDefaults = false;
                if (active?.passage === passage) renderActive();
            });
    }

    function applySelection(candidate: Candidate, action: SelectionAction, moveFocus = false) {
        close();
        pruneDisconnectedPassages();
        const passage = createPassage(candidate, passages, owners);
        if (!passage) return;
        syncObserver();
        if (action === "highlight") {
            if (moveFocus) passage.resultAnchor.focus({ preventScroll: true });
            return;
        }
        active = { passage, anchor: passage.resultAnchor };
        passage.mode = action;
        loadDefaults(passage, action);
        renderActive();
        if (moveFocus) popover.focusAction(action);
    }

    function showSelectionActions() {
        if (!quickActionsEnabled) return;
        const candidate = readCandidate();
        if (!candidate) {
            if (selected && !popover.hasFocus()) close();
            return;
        }
        if (
            selected?.range.commonAncestorContainer.isConnected &&
            selected.range.compareBoundaryPoints(Range.START_TO_START, candidate.range) === 0 &&
            selected.range.compareBoundaryPoints(Range.END_TO_END, candidate.range) === 0 &&
            selected.snapshot === candidate.snapshot
        )
            return;
        active = undefined;
        selected = candidate;
        syncObserver();
        popover.renderSelectionChoices();
    }

    function scheduleSelectionActions() {
        clearTimeout(selectionTimer);
        if (quickActionsEnabled && selectionPointer === undefined && !shiftHeld) {
            selectionTimer = setTimeout(showSelectionActions, 150);
        }
    }

    function reset() {
        selectionPointer = undefined;
        pressedSelection = undefined;
        shiftHeld = false;
        if (progressFrame !== undefined) {
            cancelAnimationFrame(progressFrame);
            progressFrame = undefined;
        }
        pendingPassages.clear();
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
        const { passage, mark } = match;
        selected = undefined;
        active = { passage, anchor: mark };
        if (passage.mode !== "original") loadDefaults(passage);
        renderActive();
        if (moveFocus) popover.focusAction();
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
            if (!event.isTrusted || event.target === popover.host) return;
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
                clearTimeout(restoreSelectionTimer);
                restoreSelectionTimer = setTimeout(() => {
                    restoreSelectionTimer = undefined;
                    if (
                        !quickActionsEnabled ||
                        selectionPointer !== undefined ||
                        !range.commonAncestorContainer.isConnected ||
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
            if (event.target === popover.host) return;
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
    document.addEventListener(
        "keydown",
        (event) => {
            if (!event.isTrusted || event.key !== "Escape" || (!active && !selected)) return;
            event.preventDefault();
            event.stopPropagation();
            if (active && popover.hasFocus())
                active.passage.resultAnchor.focus({ preventScroll: true });
            close();
        },
        true,
    );
    document.addEventListener("keydown", (event) => {
        if (!event.isTrusted) return;
        if (event.key === "Shift") {
            shiftHeld = true;
            clearTimeout(selectionTimer);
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
        clearTimeout(restoreSelectionTimer);
    });
    window.addEventListener("scroll", popover.schedulePosition, { capture: true, passive: true });
    window.addEventListener("resize", popover.schedulePosition, { passive: true });
    window.addEventListener("focus", () => {
        if (active || selected) refreshContext();
    });
    function isHashRoute(hash: string) {
        return hash.startsWith("#/") || hash.startsWith("#!/") || hash.startsWith("#?");
    }

    function handleLocationChange() {
        const nextPage = location.pathname + location.search;
        const nextHash = location.hash;
        if (
            nextPage !== page ||
            (nextHash !== pageHash && (isHashRoute(pageHash) || isHashRoute(nextHash)))
        ) {
            reset();
        }
        page = nextPage;
        pageHash = nextHash;
    }

    window.addEventListener("pagehide", reset);
    window.navigation?.addEventListener("currententrychange", handleLocationChange);
    window.addEventListener("hashchange", handleLocationChange);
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
                clearTimeout(restoreSelectionTimer);
                if (selected) close();
            }
            respond(true);
        } else if (message?.type === "selection:status") {
            respond(quickActionsEnabled);
        }
    });

    return true;
}

const pageState = globalThis as typeof globalThis & { sapoSelectionActive?: boolean };
if (!pageState.sapoSelectionActive && start()) {
    pageState.sapoSelectionActive = true;
}
