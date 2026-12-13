export function positionAnchoredPopover(
    panel: HTMLElement,
    anchor: HTMLElement,
    options: {
        maxWidth: number;
        rightBound?: number;
        setWidth?: boolean;
    },
) {
    const bounds = anchor.getBoundingClientRect();
    const right = Math.min(window.innerWidth - 16, options.rightBound ?? window.innerWidth - 16);
    const width = Math.max(0, Math.min(options.maxWidth, right - 16));
    const top = bounds.bottom + 8;
    panel.style.left = `${Math.max(16, Math.min(bounds.left, right - width))}px`;
    panel.style.top = `${top}px`;
    if (options.setWidth !== false) panel.style.width = `${width}px`;
    panel.style.maxHeight = `${Math.max(0, window.innerHeight - top - 16)}px`;
}
