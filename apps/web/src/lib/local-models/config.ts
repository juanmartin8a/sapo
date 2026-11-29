import {
    DEFAULT_LOCAL_PREFERENCES,
    parseLocalPreferences,
    type LocalModelPreferences,
} from "@sapo/browser-ai/config";

export * from "@sapo/browser-ai/config";

const LOCAL_SETTINGS_KEY = "sapo.local-models.v1";

export function loadLocalPreferences(): LocalModelPreferences {
    try {
        return parseLocalPreferences(
            JSON.parse(localStorage.getItem(LOCAL_SETTINGS_KEY) ?? "null"),
        );
    } catch {
        return { ...DEFAULT_LOCAL_PREFERENCES };
    }
}

export function saveLocalPreferences(preferences: LocalModelPreferences) {
    try {
        localStorage.setItem(
            LOCAL_SETTINGS_KEY,
            JSON.stringify(parseLocalPreferences(preferences)),
        );
    } catch {
        /* Preferences remain usable when storage is unavailable. */
    }
}
