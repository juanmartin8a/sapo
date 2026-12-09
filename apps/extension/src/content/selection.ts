import { exceedsMaxInput } from "@/lib/input";

interface SelectionPiece {
    node: Text;
    start: number;
    end: number;
}

export interface Candidate {
    range: Range;
    input: string;
    snapshot: string;
    pieces: SelectionPiece[];
}

const ignored =
    "input, textarea, select, button, script, style, noscript, svg, template, [contenteditable]:not([contenteditable='false']), [role='textbox']";
const blockedNode = `${ignored}, [data-sapo-passage]`;

function getStyle(element: Element, styles: Map<Element, CSSStyleDeclaration>) {
    let style = styles.get(element);
    if (!style) {
        style = getComputedStyle(element);
        styles.set(element, style);
    }
    return style;
}

function isSubtreeHidden(element: Element, styles: Map<Element, CSSStyleDeclaration>) {
    const style = getStyle(element, styles);
    return style.display === "none" || style.contentVisibility === "hidden";
}

function isElementVisible(
    element: Element,
    cache: Map<Element, boolean>,
    styles: Map<Element, CSSStyleDeclaration>,
): boolean {
    const cached = cache.get(element);
    if (cached !== undefined) return cached;
    const style = getStyle(element, styles);
    let visible =
        style.display !== "none" &&
        style.visibility === "visible" &&
        style.contentVisibility !== "hidden";
    if (visible) {
        let box: Element | null = element;
        let boxStyle = style;
        while (box && boxStyle.display === "contents") {
            box = box.parentElement;
            boxStyle = box ? getStyle(box, styles) : boxStyle;
        }
        visible = Boolean(
            box &&
            boxStyle.display !== "none" &&
            boxStyle.contentVisibility !== "hidden" &&
            (typeof box.checkVisibility !== "function" || box.checkVisibility()),
        );
    }
    cache.set(element, visible);
    return visible;
}

function isElementSelectable(
    element: Element,
    cache: Map<Element, boolean>,
    styles: Map<Element, CSSStyleDeclaration>,
): boolean {
    const cached = cache.get(element);
    if (cached !== undefined) return cached;
    const style = getStyle(element, styles);
    const value = style.userSelect || style.webkitUserSelect;
    const selectable =
        value === "none"
            ? false
            : value === "text" || value === "all" || value === "contain"
              ? true
              : element.parentElement
                ? isElementSelectable(element.parentElement, cache, styles)
                : true;
    cache.set(element, selectable);
    return selectable;
}

function hasVisibleText(pieces: readonly SelectionPiece[]) {
    return pieces.some(({ node, start, end }) => node.data.slice(start, end).trim().length > 0);
}

function collectRangePieces(range: Range): SelectionPiece[] | undefined {
    if (range.collapsed) return;
    const ancestor = range.commonAncestorContainer;
    const parent =
        ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
    if (!parent?.isConnected || parent.closest(ignored) || !document.body?.contains(parent)) return;

    const styles = new Map<Element, CSSStyleDeclaration>();
    const visibility = new Map<Element, boolean>();
    const selectability = new Map<Element, boolean>();
    const pieces: SelectionPiece[] = [];

    const includeText = (text: Text): boolean => {
        const start = text === range.startContainer ? range.startOffset : 0;
        const end = text === range.endContainer ? range.endOffset : text.length;
        if (end <= start) return true;
        const owner = text.parentElement;
        if (
            !owner ||
            !isElementVisible(owner, visibility, styles) ||
            !isElementSelectable(owner, selectability, styles)
        ) {
            return true;
        }
        if (owner.closest(blockedNode)) return false;
        pieces.push({ node: text, start, end });
        return true;
    };

    if (ancestor.nodeType === Node.TEXT_NODE) {
        if (!includeText(ancestor as Text)) return;
        return hasVisibleText(pieces) ? pieces : undefined;
    }

    const walker = document.createTreeWalker(
        parent,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        (node) => {
            if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
            if (node.nodeType === Node.ELEMENT_NODE) {
                return isSubtreeHidden(node as Element, styles)
                    ? NodeFilter.FILTER_REJECT
                    : NodeFilter.FILTER_SKIP;
            }
            return NodeFilter.FILTER_ACCEPT;
        },
    );

    let node = walker.nextNode();
    while (node) {
        if (!includeText(node as Text)) return;
        if (node === range.endContainer) break;
        node = walker.nextNode();
    }

    return hasVisibleText(pieces) ? pieces : undefined;
}

export function readCandidate(): Candidate | undefined {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
    const input = selection.toString().trim();
    if (!input || exceedsMaxInput(input)) return;

    const range = selection.getRangeAt(0).cloneRange();
    const pieces = collectRangePieces(range);
    if (!pieces) return;
    return {
        input,
        range,
        snapshot: range.toString(),
        pieces,
    };
}
