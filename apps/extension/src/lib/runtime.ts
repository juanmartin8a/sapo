import type { Preferences, SettingsSnapshot } from "@/lib/settings";

export function errorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}

export async function send<T = void>(
    type: string,
    fields: Record<string, unknown> = {},
): Promise<T> {
    const response = await chrome.runtime.sendMessage({ type, ...fields });
    if (!response?.ok) {
        throw new Error(response?.error ?? "SAPO is unavailable. Try again.");
    }
    return response.value;
}

export function getSettings() {
    return send<SettingsSnapshot>("settings:get");
}

export function savePreferences(
    patch: Partial<Omit<Preferences, "local">> & { local?: Partial<Preferences["local"]> },
    serverKey?: string,
) {
    const fields: Record<string, unknown> = { patch };
    if (serverKey !== undefined) fields.serverKey = serverKey;
    return send<Preferences>("settings:save", fields);
}
