import type { Theme } from "@/types/messages";

export function element<T extends HTMLElement>(id: string) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing extension control: ${id}`);
    return node as T;
}

export function options(select: HTMLSelectElement, choices: readonly string[]) {
    select.replaceChildren(...choices.map((value) => new Option(value, value)));
}

export function setTheme(theme: Theme) {
    document.documentElement.dataset.theme = theme;
}
