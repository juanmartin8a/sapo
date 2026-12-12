import { isLocalModelDownloaded } from "@/lib/local-model";
import { LOCAL_TRANSLATION_MODELS } from "@/constants/localModels";
import type { LocalTranslationModelId } from "@/types/localModels";
import { HOME_BOTTOM_SHEET_KEYS } from "@/constants/bottomSheets";
import { APP_ROUTES } from "@/constants/routes";
import useLocalModelStore from "@/stores/localModelStore";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef } from "react";
import OptionSelectorSheet from "./OptionSelectorSheet";
import { triggerErrorHaptic, triggerSelectionHaptic } from "@/lib/haptics";
import useHomeBottomSheetController from "@/hooks/useHomeBottomSheetController";
import { Alert } from "react-native";

export default function LocalModelSelectorBottomSheet() {
    const router = useRouter();
    const { sheetRef, handleSheetClose, handleSheetChange } = useHomeBottomSheetController(
        HOME_BOTTOM_SHEET_KEYS.LOCAL_MODEL,
    );
    const selectionRequestIdRef = useRef(0);

    useEffect(() => {
        return () => {
            selectionRequestIdRef.current += 1;
        };
    }, []);
    const selectedModelId = useLocalModelStore((state) => state.selectedModelId);
    const downloadedModelIds = useLocalModelStore((state) => state.downloadedModelIds);
    const downloadedModelData = useMemo(
        () =>
            LOCAL_TRANSLATION_MODELS.filter((model) => downloadedModelIds.includes(model.id)).map(
                (model): [string, string] => [model.id, model.displayName],
            ),
        [downloadedModelIds],
    );

    const handleModelSelect = useCallback(
        async (key: string) => {
            const modelId = key as LocalTranslationModelId;
            const requestId = ++selectionRequestIdRef.current;

            try {
                const isDownloaded = await isLocalModelDownloaded(modelId);

                if (requestId !== selectionRequestIdRef.current) {
                    return;
                }

                if (!isDownloaded) {
                    sheetRef.current?.close();
                    router.push(APP_ROUTES.LOCAL_MODELS);
                    return;
                }

                const { selectedModelId, selectModel } = useLocalModelStore.getState();
                if (modelId === selectedModelId) {
                    return;
                }

                triggerSelectionHaptic();
                await selectModel(modelId);
            } catch (error) {
                if (requestId !== selectionRequestIdRef.current) {
                    return;
                }

                if (__DEV__) {
                    console.warn("Unable to select local model", error);
                }

                triggerErrorHaptic();
                Alert.alert("Unable to select model", "Please try again.");
            }
        },
        [router, sheetRef],
    );

    return (
        <OptionSelectorSheet
            selectedKey={selectedModelId ?? ""}
            ref={sheetRef}
            onItemSelected={handleModelSelect}
            onClose={handleSheetClose}
            onChange={handleSheetChange}
            data={downloadedModelData}
        />
    );
}
