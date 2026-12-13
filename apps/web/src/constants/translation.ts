import { languages, languagesPlusAutoDetect } from "@sapo/client-core/constants/languages";

export const sourceLanguageOptions: readonly string[] = Object.values(languagesPlusAutoDetect);
export const targetLanguageOptions: readonly string[] = Object.values(languages);
export const respellLanguageOptions: readonly string[] = ["Source", ...targetLanguageOptions];
export const PREFERENCES_STORAGE_KEY = "sapo.web.preferences.v1";
