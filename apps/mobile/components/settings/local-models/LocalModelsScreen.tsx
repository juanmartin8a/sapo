import { useAppTheme } from "@/providers/AppThemeProvider";
import { useCallback, useEffect, useRef, useState } from "react";
import { Column, FieldGroup, Text } from "@expo/ui";
import { font } from "@expo/ui/swift-ui/modifiers";
import { Alert, Platform } from "react-native";

import LocalModelRow from "@/components/settings/local-models/LocalModelRow";
import SettingsForm from "@/components/settings/ui/SettingsForm";
import { getLocalModelStatus, isLocalModelAbortError } from "@/lib/local-model";
import { LOCAL_TRANSLATION_MODELS } from "@/constants/localModels";
import type {
    LocalModelStatus,
    LocalTranslationModel,
    LocalTranslationModelId,
} from "@/types/localModels";
import { formatBytes } from "@/utils/formatBytes";
import { SETTINGS_ANDROID_FOOTNOTE_FONT_SIZE } from "@/constants/settings";
import useLocalModelStore from "@/stores/localModelStore";
import { triggerErrorHaptic, triggerLightImpactHaptic } from "@/lib/haptics";

type ModelStatusById = Partial<Record<LocalTranslationModelId, LocalModelStatus>>;

const isIOS = Platform.OS === "ios";
const footnoteFontModifiers = isIOS
    ? [font({ textStyle: "footnote", weight: "regular" })]
    : undefined;

export default function LocalModelsScreen() {
    const { settingsColors } = useAppTheme();
    const [statusByModelId, setStatusByModelId] = useState<ModelStatusById>({});
    const [isRefreshing, setIsRefreshing] = useState(true);
    const [didStatusCheckFail, setDidStatusCheckFail] = useState(false);
    const mountedRef = useRef(true);
    const refreshRequestIdRef = useRef(0);
    const isStartingDownloadRef = useRef(false);
    const isCancellingDownloadRef = useRef(false);
    const isDeleteAlertOpenRef = useRef(false);
    const downloadedModelIds = useLocalModelStore((state) => state.downloadedModelIds);
    const downloadingModelId = useLocalModelStore((state) => state.downloadingModelId);
    const deletingModelId = useLocalModelStore((state) => state.deletingModelId);
    const selectedModelId = useLocalModelStore((state) => state.selectedModelId);
    const isLocalModelLoading = useLocalModelStore((state) => state.isLoading);

    const refreshStatus = useCallback(async () => {
        const requestId = ++refreshRequestIdRef.current;

        if (mountedRef.current) {
            setIsRefreshing(true);
        }

        try {
            const nextStatuses = await Promise.all(
                LOCAL_TRANSLATION_MODELS.map(
                    async (model) => [model.id, await getLocalModelStatus(model.id)] as const,
                ),
            );
            if (requestId !== refreshRequestIdRef.current) {
                return;
            }

            const nextStatusByModelId = Object.fromEntries(nextStatuses) as ModelStatusById;

            if (mountedRef.current) {
                setStatusByModelId(nextStatusByModelId);
                setDidStatusCheckFail(false);
            }

            await useLocalModelStore
                .getState()
                .setDownloadedModelIds(
                    LOCAL_TRANSLATION_MODELS.filter(
                        (model) => nextStatusByModelId[model.id]?.isDownloaded,
                    ).map((model) => model.id),
                );
        } catch {
            if (requestId === refreshRequestIdRef.current && mountedRef.current) {
                setDidStatusCheckFail(true);
                triggerErrorHaptic();
                Alert.alert("Unable to check model", "Please try again.");
            }
        } finally {
            if (requestId === refreshRequestIdRef.current && mountedRef.current) {
                setIsRefreshing(false);
            }
        }
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        const refreshTimeout = setTimeout(() => {
            void refreshStatus();
        }, 0);

        return () => {
            clearTimeout(refreshTimeout);
            refreshRequestIdRef.current += 1;
            isDeleteAlertOpenRef.current = false;
            mountedRef.current = false;
        };
    }, [refreshStatus]);

    const selectedStatus = selectedModelId ? statusByModelId[selectedModelId] : undefined;
    const firstStatus = LOCAL_TRANSLATION_MODELS.map((model) => statusByModelId[model.id]).find(
        Boolean,
    );
    const availableBytes = selectedStatus?.availableBytes ?? firstStatus?.availableBytes;
    const localModelsSupported = Object.values(statusByModelId).some((status) => status?.supported);
    const isModelDownloaded = useCallback(
        (modelId: LocalTranslationModelId) => {
            return (
                statusByModelId[modelId]?.isDownloaded === true ||
                downloadedModelIds.includes(modelId)
            );
        },
        [downloadedModelIds, statusByModelId],
    );
    const downloadedModels = LOCAL_TRANSLATION_MODELS.filter((model) =>
        isModelDownloaded(model.id),
    );
    const availableModels = LOCAL_TRANSLATION_MODELS.filter(
        (model) => !isModelDownloaded(model.id),
    );
    const hasStatuses = Object.keys(statusByModelId).length > 0;
    const deviceNote =
        isRefreshing && !hasStatuses
            ? "Checking model compatibility..."
            : didStatusCheckFail
              ? "Unable to determine local model support right now."
              : !localModelsSupported
                ? "Local models are available in the iOS and Android apps."
                : "Local translations run without network requests. Other SAPO features continue to use the online service.";

    const handleDownload = useCallback(
        async (model: LocalTranslationModel) => {
            const storeState = useLocalModelStore.getState();
            if (
                isStartingDownloadRef.current ||
                storeState.downloadingModelId ||
                storeState.deletingModelId === model.id ||
                storeState.isLoading
            ) {
                return;
            }

            isStartingDownloadRef.current = true;
            triggerLightImpactHaptic();

            try {
                const nextStatus = await storeState.startDownload(model.id);

                if (!nextStatus) {
                    return;
                }

                if (mountedRef.current) {
                    setStatusByModelId((current) => ({
                        ...current,
                        [model.id]: nextStatus,
                    }));
                }

                await refreshStatus();

                Alert.alert(
                    "Model downloaded",
                    `${model.displayName} is ready for offline translations`,
                );
            } catch (error) {
                if (mountedRef.current && !isLocalModelAbortError(error)) {
                    if (__DEV__) {
                        console.warn("Local model download failed", error);
                    }

                    triggerErrorHaptic();
                    Alert.alert(
                        "Download failed",
                        "Unable to download the local model. Please try again.",
                    );
                }

                await refreshStatus();
            } finally {
                isStartingDownloadRef.current = false;
            }
        },
        [refreshStatus],
    );

    const handleCancelDownload = useCallback(async () => {
        if (isCancellingDownloadRef.current) {
            return;
        }

        isCancellingDownloadRef.current = true;
        try {
            await useLocalModelStore.getState().cancelDownload();
            await refreshStatus();
        } finally {
            isCancellingDownloadRef.current = false;
        }
    }, [refreshStatus]);

    const handleDeleteModel = useCallback(
        (model: LocalTranslationModel) => {
            const storeState = useLocalModelStore.getState();
            if (
                isDeleteAlertOpenRef.current ||
                storeState.deletingModelId ||
                storeState.downloadingModelId === model.id ||
                storeState.isLoading ||
                !isModelDownloaded(model.id)
            ) {
                return;
            }

            isDeleteAlertOpenRef.current = true;
            const clearDeleteAlert = () => {
                isDeleteAlertOpenRef.current = false;
            };

            Alert.alert(
                "Delete local model?",
                "Offline translations will stop working until you download the model again.",
                [
                    { text: "Cancel", style: "cancel", onPress: clearDeleteAlert },
                    {
                        text: "Delete",
                        style: "destructive",
                        onPress: async () => {
                            clearDeleteAlert();
                            const latestState = useLocalModelStore.getState();
                            if (
                                latestState.deletingModelId ||
                                latestState.downloadingModelId === model.id ||
                                latestState.isLoading
                            ) {
                                return;
                            }

                            try {
                                triggerLightImpactHaptic();
                                await latestState.deleteModel(model.id);

                                if (mountedRef.current) {
                                    setStatusByModelId((current) => {
                                        const currentStatus = current[model.id];

                                        return currentStatus
                                            ? {
                                                  ...current,
                                                  [model.id]: {
                                                      ...currentStatus,
                                                      isDownloaded: false,
                                                      downloadedBytes: 0,
                                                  },
                                              }
                                            : current;
                                    });
                                }

                                await refreshStatus();
                            } catch {
                                if (mountedRef.current) {
                                    triggerErrorHaptic();
                                    Alert.alert("Unable to delete model", "Please try again.");
                                }
                            }
                        },
                    },
                ],
                { onDismiss: clearDeleteAlert },
            );
        },
        [isModelDownloaded, refreshStatus],
    );

    const renderModelRow = (model: LocalTranslationModel) => {
        const status = statusByModelId[model.id];
        const isDownloaded = isModelDownloaded(model.id);
        const isDownloading = downloadingModelId === model.id;
        const isDeleting = deletingModelId === model.id;
        const hasConflictingOperation = isDownloading
            ? false
            : isDownloaded
              ? !!deletingModelId
              : !!downloadingModelId || deletingModelId === model.id;
        const isModelActionDisabled =
            isRefreshing || !status?.supported || isLocalModelLoading || hasConflictingOperation;

        return (
            <LocalModelRow
                key={model.id}
                model={model}
                status={status}
                isDownloaded={isDownloaded}
                isDownloading={isDownloading}
                isDeleting={isDeleting}
                disabled={isModelActionDisabled}
                onDownload={() => {
                    void handleDownload(model);
                }}
                onCancelDownload={() => {
                    void handleCancelDownload();
                }}
                onDelete={() => {
                    handleDeleteModel(model);
                }}
            />
        );
    };

    const sectionFooter = (
        <Column spacing={12}>
            {availableBytes !== null && availableBytes !== undefined ? (
                <Text
                    modifiers={footnoteFontModifiers}
                    textStyle={{
                        color: settingsColors.mutedText,
                        fontSize: isIOS ? undefined : SETTINGS_ANDROID_FOOTNOTE_FONT_SIZE,
                    }}
                >
                    {`${formatBytes(availableBytes)} available on this device`}
                </Text>
            ) : null}
            <Text
                modifiers={footnoteFontModifiers}
                textStyle={{
                    color: settingsColors.mutedText,
                    fontSize: isIOS ? undefined : SETTINGS_ANDROID_FOOTNOTE_FONT_SIZE,
                    lineHeight: isIOS ? undefined : 18,
                }}
            >
                {deviceNote}
            </Text>
        </Column>
    );

    return (
        <SettingsForm>
            {downloadedModels.length > 0 ? (
                <FieldGroup.Section title="Downloaded">
                    {downloadedModels.map(renderModelRow)}
                    {availableModels.length === 0 ? (
                        <FieldGroup.SectionFooter>{sectionFooter}</FieldGroup.SectionFooter>
                    ) : null}
                </FieldGroup.Section>
            ) : null}

            {availableModels.length > 0 ? (
                <FieldGroup.Section title="Available">
                    {availableModels.map(renderModelRow)}
                    <FieldGroup.SectionFooter>{sectionFooter}</FieldGroup.SectionFooter>
                </FieldGroup.Section>
            ) : null}
        </SettingsForm>
    );
}
