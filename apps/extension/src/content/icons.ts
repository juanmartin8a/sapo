const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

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
} as const;

type ActionIconState = keyof typeof actionIcons;

export function actionIcon(state: ActionIconState) {
    const { size, path } = actionIcons[state];
    const icon = document.createElementNS(SVG_NAMESPACE, "svg");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", String(size));
    icon.setAttribute("height", String(size));
    icon.setAttribute("fill", state === "stop" ? "currentColor" : "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", state === "loading" ? "4" : "2");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    const shape = document.createElementNS(SVG_NAMESPACE, "path");
    shape.setAttribute("d", path);
    icon.append(shape);
    return icon;
}
