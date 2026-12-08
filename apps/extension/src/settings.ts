import {
    DEFAULT_LOCAL_PREFERENCES,
    normalizeServerUrl,
    parseLocalPreferences,
    type LocalModelPreferences,
} from "@sapo/browser-ai/config";
import { languages } from "@sapo/client-core/constants/languages";
import type { LanguagePreferences, SelectionDefaults } from "./messages";

declare const SAPO_WEBSITE_ORIGIN: string;
declare const SAPO_CONVEX_SITE_ORIGIN: string | null;
declare const SAPO_CONVEX_ORIGIN: string | null;

export const website = SAPO_WEBSITE_ORIGIN;
export const convexSite = SAPO_CONVEX_SITE_ORIGIN;
export const convexOrigin = SAPO_CONVEX_ORIGIN;
export const cloudConfigured = Boolean(convexSite && convexOrigin);
export const outputLanguages = Object.values(languages);
export const combinedRespellLanguages = ["Source", ...outputLanguages];
export type Theme = "system" | "light" | "dark";

export interface Preferences extends SelectionDefaults {
    theme: Theme;
    local: LocalModelPreferences;
}

function readLanguage(value: unknown, choices: readonly string[], fallback: string) {
    return typeof value === "string" && choices.includes(value) ? value : fallback;
}

export function readLanguages(
    values: Partial<LanguagePreferences> | undefined,
    defaults: SelectionDefaults,
    translateThenRespell: boolean,
): LanguagePreferences {
    return {
        targetLanguage: readLanguage(
            values?.targetLanguage,
            outputLanguages,
            translateThenRespell ? defaults.respellTargetLanguage : defaults.targetLanguage,
        ),
        respellLanguage: readLanguage(
            values?.respellLanguage,
            translateThenRespell ? combinedRespellLanguages : outputLanguages,
            translateThenRespell ? defaults.combinedRespellLanguage : defaults.respellLanguage,
        ),
    };
}

export function readSelectionDefaults(values?: Partial<SelectionDefaults>): SelectionDefaults {
    const targetLanguage = readLanguage(values?.targetLanguage, outputLanguages, languages[1]);
    return {
        targetLanguage,
        respellLanguage: readLanguage(values?.respellLanguage, outputLanguages, languages[1]),
        respellTargetLanguage: readLanguage(
            values?.respellTargetLanguage,
            outputLanguages,
            targetLanguage,
        ),
        combinedRespellLanguage: readLanguage(
            values?.combinedRespellLanguage ?? values?.respellLanguage,
            combinedRespellLanguages,
            "Source",
        ),
        translateThenRespell: values?.translateThenRespell === true,
    };
}

export async function getPreferences(): Promise<Preferences> {
    const { preferences } = await chrome.storage.local.get<{ preferences?: Partial<Preferences> }>(
        "preferences",
    );
    return {
        ...readSelectionDefaults(preferences),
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
