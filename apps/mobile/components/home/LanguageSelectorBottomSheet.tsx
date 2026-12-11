import { languages, languagesPlusAutoDetect } from "@sapo/client-core/constants/languages";
import OptionSelectorSheet from "@/components/home/OptionSelectorSheet";
import { HOME_BOTTOM_SHEET_KEYS } from "@/constants/bottomSheets";
import useHomeBottomSheetController from "@/hooks/useHomeBottomSheetController";
import { triggerSelectionHaptic } from "@/lib/haptics";
import useLanguageSelectionStore from "@/stores/languageSelectionStore";
import type { HomeBottomSheetKey } from "@/types/bottomSheets";

type LanguageSelectorKind = "source" | "target" | "respell";

type LanguageSelectorConfig = {
    sheetKey: HomeBottomSheetKey;
    options: [string, string][];
    selectCurrentKey: (state: ReturnType<typeof useLanguageSelectionStore.getState>) => string;
    onSelect: (key: string) => void;
};

const LANGUAGE_SELECTOR_CONFIGS: Record<LanguageSelectorKind, LanguageSelectorConfig> = {
    source: {
        sheetKey: HOME_BOTTOM_SHEET_KEYS.INPUT_LANGUAGE,
        options: Object.entries(languagesPlusAutoDetect),
        selectCurrentKey: (state) => String(state.sourceLanguageId),
        onSelect: (key) => {
            const id = Number(key);
            const { sourceLanguageId, selectSourceLanguage } = useLanguageSelectionStore.getState();
            if (id === sourceLanguageId) {
                return;
            }
            triggerSelectionHaptic();
            selectSourceLanguage(id);
        },
    },
    target: {
        sheetKey: HOME_BOTTOM_SHEET_KEYS.TARGET_LANGUAGE,
        options: Object.entries(languages),
        selectCurrentKey: (state) => String(state.targetLanguageId),
        onSelect: (key) => {
            const id = Number(key);
            const { targetLanguageId, selectTargetLanguage } = useLanguageSelectionStore.getState();
            if (id === targetLanguageId) {
                return;
            }
            triggerSelectionHaptic();
            selectTargetLanguage(id);
        },
    },
    respell: {
        sheetKey: HOME_BOTTOM_SHEET_KEYS.RESPELL_LANGUAGE,
        options: ["Source", ...Object.values(languages)].map((language) => [language, language]),
        selectCurrentKey: (state) => state.respellLanguage,
        onSelect: (language) => {
            const { respellLanguage, selectRespellLanguage } = useLanguageSelectionStore.getState();
            if (language === respellLanguage) {
                return;
            }
            triggerSelectionHaptic();
            selectRespellLanguage(language);
        },
    },
};

type LanguageSelectorBottomSheetProps = {
    kind: LanguageSelectorKind;
};

export default function LanguageSelectorBottomSheet({ kind }: LanguageSelectorBottomSheetProps) {
    const config = LANGUAGE_SELECTOR_CONFIGS[kind];
    const { sheetRef, handleSheetClose, handleSheetChange } = useHomeBottomSheetController(
        config.sheetKey,
    );
    const selectedKey = useLanguageSelectionStore(config.selectCurrentKey);

    return (
        <OptionSelectorSheet
            ref={sheetRef}
            selectedKey={selectedKey}
            data={config.options}
            onItemSelected={config.onSelect}
            onClose={handleSheetClose}
            onChange={handleSheetChange}
        />
    );
}
