import type { Preferences } from "./settings";

export function element<T extends HTMLElement>(id: string) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing extension control: ${id}`);
    return node as T;
}

export function options(select: HTMLSelectElement, choices: readonly string[]) {
    select.replaceChildren(...choices.map((value) => new Option(value, value)));
}

export async function send<T = void>(
    type: string,
    fields: Record<string, unknown> = {},
): Promise<T> {
    const response = await chrome.runtime.sendMessage({ type, ...fields });
    if (!response?.ok) throw new Error(response?.error ?? "SAPO is unavailable. Try again.");
    return response.value;
}

export function savePreferences(
    patch: Partial<Omit<Preferences, "local">> & { local?: Partial<Preferences["local"]> },
) {
    return send<Preferences>("settings:save", { patch });
}

export function setTheme(theme: Preferences["theme"]) {
    document.documentElement.dataset.theme = theme;
}
