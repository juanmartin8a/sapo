import { ABORT_ERROR_NAME } from "@sapo/client-core/constants/errors";
import {
    getLocalTranslationModelById,
    LOCAL_MODELS_MOBILE_ONLY_ERROR,
} from "@/constants/localModels";
import type {
    LocalModelDownloadProgress,
    LocalModelStatus,
    LocalTranslationModelId,
    SelectedLocalTranslationModelId,
} from "@/types/localModels";

export function setSelectedLocalTranslationModelId(_modelId: SelectedLocalTranslationModelId) {}

function getUnsupportedStatus(modelId: LocalTranslationModelId): LocalModelStatus {
    return {
        supported: false,
        isDownloaded: false,
        downloadedBytes: 0,
        expectedBytes: getLocalTranslationModelById(modelId).sizeBytes,
        availableBytes: null,
    };
}

export function isLocalModelAbortError(error: unknown) {
    return error instanceof Error && error.name === ABORT_ERROR_NAME;
}

export async function getLocalModelStatus(
    modelId: LocalTranslationModelId,
): Promise<LocalModelStatus> {
    return getUnsupportedStatus(modelId);
}

export async function isLocalModelDownloaded(
    _modelId?: SelectedLocalTranslationModelId,
): Promise<boolean> {
    return false;
}

export async function deleteLocalModel(_modelId?: SelectedLocalTranslationModelId): Promise<void> {}

export function createLocalModelDownload(
    _onProgress: (progress: LocalModelDownloadProgress) => void,
    _modelId: LocalTranslationModelId,
) {
    const start = async (): Promise<LocalModelStatus> => {
        throw new Error(LOCAL_MODELS_MOBILE_ONLY_ERROR);
    };

    const cancel = async () => undefined;

    return { start, cancel };
}
