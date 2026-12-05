import {
    DEFAULT_LOCAL_PREFERENCES,
    normalizeServerUrl,
    parseLocalPreferences,
    type LocalModelPreferences,
} from "@sapo/browser-ai/config";
import {
    AUTO_DETECT_LANGUAGE_LABEL,
    languages,
    languagesPlusAutoDetect,
} from "@sapo/client-core/constants/languages";

declare const SAPO_WEBSITE_ORIGIN: string;
declare const SAPO_CONVEX_SITE_ORIGIN: string;

export const website = SAPO_WEBSITE_ORIGIN;
export const convexSite = SAPO_CONVEX_SITE_ORIGIN;
export const cloudConfigured = new URL(convexSite).hostname !== "convex.invalid";
export const inputLanguages = Object.values(languagesPlusAutoDetect);
export const outputLanguages = Object.values(languages);
export type Theme = "system" | "light" | "dark";

export interface Preferences {
    inputLanguage: string;
    targetLanguage: string;
    respellLanguage: string;
    theme: Theme;
    local: LocalModelPreferences;
}

function readLanguage(value: unknown, choices: readonly string[], fallback: string) {
    return typeof value === "string" && choices.includes(value) ? value : fallback;
}

export async function getPreferences(): Promise<Preferences> {
    const { preferences } = await chrome.storage.local.get<{ preferences?: Partial<Preferences> }>(
        "preferences",
    );
    return {
        inputLanguage: readLanguage(
            preferences?.inputLanguage,
            inputLanguages,
            AUTO_DETECT_LANGUAGE_LABEL,
        ),
        targetLanguage: readLanguage(preferences?.targetLanguage, outputLanguages, languages[1]),
        respellLanguage: readLanguage(preferences?.respellLanguage, outputLanguages, languages[1]),
        theme:
            preferences?.theme === "light" || preferences?.theme === "dark"
                ? preferences.theme
                : "system",
        local: parseLocalPreferences(preferences?.local ?? DEFAULT_LOCAL_PREFERENCES),
    };
}

export function serverPermission(value: string) {
    const url = new URL(normalizeServerUrl(value));
    return `${url.protocol}//${url.hostname}/*`;
}

export async function getServerKey(baseUrl: string): Promise<string> {
    const { serverKey } = await chrome.storage.session.get<{
        serverKey?: { baseUrl?: string; apiKey?: string };
    }>("serverKey");
    return serverKey?.baseUrl === baseUrl && typeof serverKey.apiKey === "string"
        ? serverKey.apiKey
        : "";
}

export async function serverConnection(baseUrl: string) {
    if (!(await chrome.permissions.contains({ origins: [serverPermission(baseUrl)] }))) {
        throw new Error("Allow access to your server in SAPO → Settings → Local AI.");
    }
    return { baseUrl, apiKey: await getServerKey(baseUrl) };
}
