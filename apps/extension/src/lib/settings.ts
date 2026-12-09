import {
    DEFAULT_LOCAL_PREFERENCES,
    normalizeServerUrl,
    parseLocalPreferences,
    type LocalModelPreferences,
} from "@sapo/browser-ai/config";
import { languages } from "@sapo/client-core/constants/languages";
import { combinedRespellLanguages, outputLanguages } from "@/constants/extension";
import type { LanguagePreferences, SelectionDefaults, Theme } from "@/types/messages";

const outputLanguageSet = new Set(outputLanguages);
const combinedRespellLanguageSet = new Set(combinedRespellLanguages);

export const website = typeof SAPO_WEBSITE_ORIGIN === "string" ? SAPO_WEBSITE_ORIGIN : "";
export const convexSite =
    typeof SAPO_CONVEX_SITE_ORIGIN === "string" ? SAPO_CONVEX_SITE_ORIGIN : null;
export const convexOrigin = typeof SAPO_CONVEX_ORIGIN === "string" ? SAPO_CONVEX_ORIGIN : null;
export const cloudConfigured = Boolean(convexSite && convexOrigin);

export interface Preferences extends SelectionDefaults {
    theme: Theme;
    local: LocalModelPreferences;
}

export interface SettingsSnapshot {
    preferences: Preferences;
    serverKey: string;
}

interface StoredServerKey {
    baseUrl?: string;
    apiKey?: string;
}

function readLanguage(value: unknown, choices: ReadonlySet<string>, fallback: string) {
    return typeof value === "string" && choices.has(value) ? value : fallback;
}

export function readLanguages(
    values: Partial<LanguagePreferences> | undefined,
    defaults: SelectionDefaults,
    translateThenRespell: boolean,
): LanguagePreferences {
    return {
        targetLanguage: readLanguage(
            values?.targetLanguage,
            outputLanguageSet,
            translateThenRespell ? defaults.respellTargetLanguage : defaults.targetLanguage,
        ),
        respellLanguage: readLanguage(
            values?.respellLanguage,
            translateThenRespell ? combinedRespellLanguageSet : outputLanguageSet,
            translateThenRespell ? defaults.combinedRespellLanguage : defaults.respellLanguage,
        ),
    };
}

export function readSelectionDefaults(values?: Partial<SelectionDefaults>): SelectionDefaults {
    const targetLanguage = readLanguage(values?.targetLanguage, outputLanguageSet, languages[1]);
    return {
        targetLanguage,
        respellLanguage: readLanguage(values?.respellLanguage, outputLanguageSet, languages[1]),
        respellTargetLanguage: readLanguage(
            values?.respellTargetLanguage,
            outputLanguageSet,
            targetLanguage,
        ),
        combinedRespellLanguage: readLanguage(
            values?.combinedRespellLanguage ?? values?.respellLanguage,
            combinedRespellLanguageSet,
            "Source",
        ),
        translateThenRespell: values?.translateThenRespell === true,
    };
}

export function parsePreferences(value: unknown): Preferences {
    const candidate =
        value && typeof value === "object" ? (value as Partial<Preferences>) : undefined;
    return {
        ...readSelectionDefaults(candidate),
        theme:
            candidate?.theme === "light" || candidate?.theme === "dark"
                ? candidate.theme
                : "system",
        local: parseLocalPreferences(candidate?.local ?? DEFAULT_LOCAL_PREFERENCES),
    };
}

export async function getPreferences(): Promise<Preferences> {
    const { preferences } = await chrome.storage.local.get<{ preferences?: unknown }>(
        "preferences",
    );
    return parsePreferences(preferences);
}

async function getServerKey(baseUrl: string): Promise<string> {
    const { serverKey } = await chrome.storage.session.get<{ serverKey?: StoredServerKey }>(
        "serverKey",
    );
    return serverKey?.baseUrl === baseUrl && typeof serverKey.apiKey === "string"
        ? serverKey.apiKey
        : "";
}

export async function getSettingsSnapshot(): Promise<SettingsSnapshot> {
    const preferences = await getPreferences();
    return {
        preferences,
        serverKey: await getServerKey(preferences.local.baseUrl),
    };
}

export async function saveStoredSettings(
    patch: unknown,
    serverKey?: string,
): Promise<{ previous: Preferences; next: Preferences }> {
    const previous = await getPreferences();
    const patchObject =
        patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
    const patchLocal =
        patchObject.local && typeof patchObject.local === "object"
            ? (patchObject.local as Record<string, unknown>)
            : {};
    const next = parsePreferences({
        ...previous,
        ...patchObject,
        local: {
            ...previous.local,
            ...patchLocal,
        },
    });
    const baseUrlChanged = previous.local.baseUrl !== next.local.baseUrl;
    await chrome.storage.local.set({ preferences: next });
    if (baseUrlChanged || serverKey !== undefined) {
        await chrome.storage.session.set({
            serverKey: {
                baseUrl: next.local.baseUrl,
                apiKey: serverKey !== undefined ? serverKey.trim() : "",
            },
        });
    }
    return { previous, next };
}

export function serverPermission(value: string) {
    const url = new URL(normalizeServerUrl(value));
    return `${url.protocol}//${url.hostname}/*`;
}

export function serverOrigin(value: string): string | null {
    try {
        const url = new URL(value.trim());
        return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
    } catch {
        return null;
    }
}

export function localIdentity(local: Preferences["local"]) {
    if (local.source === "browser") return "browser";
    return JSON.stringify(["server", local.baseUrl, local.serverModel]);
}

export function shouldAbortTransform(
    request: { local: Preferences["local"]; usingLocal?: boolean },
    previous: Preferences["local"],
    next: Preferences["local"],
) {
    if (request.usingLocal === false) return next.enabled;
    if (request.usingLocal === true) {
        return (
            (previous.enabled && !next.enabled) ||
            localIdentity(request.local) !== localIdentity(next)
        );
    }
    return (
        previous.enabled !== next.enabled || localIdentity(request.local) !== localIdentity(next)
    );
}

export async function serverConnection(baseUrl: string) {
    if (!(await chrome.permissions.contains({ origins: [serverPermission(baseUrl)] }))) {
        throw new Error("Allow access to your server in SAPO → Settings → Local AI.");
    }
    return { baseUrl, apiKey: await getServerKey(baseUrl) };
}
