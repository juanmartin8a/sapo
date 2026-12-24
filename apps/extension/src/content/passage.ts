import { replaceCharacters, splitPieceWhitespace } from "@/lib/highlight-output";
import type { Operation, SelectionDefaults, TransformOutput } from "@/types/messages";
import type { Candidate } from "@/content/selection";

interface Mark {
    element: HTMLElement;
    textNode: Text;
    original: string;
    renderedText: string;
    leading: string;
    trailing: string;
    source: string[];
}

export type Mode = "original" | Operation;

export interface Passage {
    input: string;
    marks: Mark[];
    resultAnchor: HTMLElement;
    results: Map<string, TransformOutput>;
    mode: Mode;
    defaults?: SelectionDefaults;
    loadingDefaults?: boolean;
    port?: chrome.runtime.Port;
    heartbeat?: ReturnType<typeof setInterval>;
    working?: Operation;
    requestPhase?: "checking-access" | "running";
    preview?: string;
    streamedOutput?: string;
    lastRequest?: { key: string; provider: string };
    error?: string;
}

export function resultKey(operation: Operation, defaults: SelectionDefaults) {
    if (operation === "translate") return JSON.stringify([operation, defaults.targetLanguage]);
    return JSON.stringify([
        operation,
        defaults.translateThenRespell ? defaults.respellTargetLanguage : null,
        defaults.translateThenRespell ? defaults.combinedRespellLanguage : defaults.respellLanguage,
    ]);
}

function isHostModified(mark: Mark) {
    return (
        mark.element.childNodes.length !== 1 ||
        mark.element.firstChild !== mark.textNode ||
        mark.textNode.data !== mark.renderedText
    );
}

export function createPassage(
    candidate: Candidate,
    passages: Set<Passage>,
    owners: WeakMap<HTMLElement, Passage>,
) {
    if (
        candidate.range.toString() !== candidate.snapshot ||
        candidate.pieces.some(({ node, end }) => !node.isConnected || end > node.length)
    ) {
        return;
    }

    window.getSelection()?.removeAllRanges();
    const parts = splitPieceWhitespace(
        candidate.pieces.map(({ node, start, end }) => node.data.slice(start, end)),
    );
    const marks = candidate.pieces.map(({ node, start, end }, index): Mark => {
        if (end < node.length) node.splitText(end);
        const textNode = start === 0 ? node : node.splitText(start);
        const element = document.createElement("mark");
        element.dataset.sapoPassage = "";
        textNode.before(element);
        element.append(textNode);
        const { original, leading, trailing, source } = parts[index];
        return {
            element,
            textNode,
            original,
            renderedText: original,
            leading,
            trailing,
            source,
        };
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

export function paintPassage(passage: Passage) {
    if (passage.marks.some(({ element }) => !element.isConnected)) return false;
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

    passage.marks.forEach((mark, index) => {
        if (isHostModified(mark)) return;
        const replacement = replacements ? replacements[index] : undefined;
        const text = replacement ? mark.leading + replacement.text + mark.trailing : mark.original;
        if (mark.textNode.data !== text) mark.textNode.data = text;
        mark.renderedText = text;
        const hidden = text.length === 0;
        if (mark.element.hidden !== hidden) mark.element.hidden = hidden;
        const hasResult = Boolean(replacement?.hasOutput);
        if (mark.element.hasAttribute("data-sapo-result") !== hasResult) {
            mark.element.toggleAttribute("data-sapo-result", hasResult);
        }
    });
    return true;
}

export function releasePassage(
    passage: Passage,
    passages: Set<Passage>,
    owners: WeakMap<HTMLElement, Passage>,
    onRelease: (passage: Passage) => void,
) {
    passages.delete(passage);
    onRelease(passage);
    for (const mark of passage.marks) {
        owners.delete(mark.element);
        if (!mark.element.isConnected || isHostModified(mark)) continue;
        mark.textNode.data = mark.original;
        mark.element.replaceWith(mark.textNode);
    }
}
