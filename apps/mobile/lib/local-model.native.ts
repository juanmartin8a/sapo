import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { ABORT_ERROR_NAME } from "@sapo/client-core/constants/errors";
import {
    DEFAULT_LOCAL_TRANSLATION_MODEL_ID,
    getLocalTranslationModelById,
    LOCAL_MODELS_MOBILE_ONLY_ERROR,
} from "@/constants/localModels";
import type {
    LocalModelDownloadProgress,
    LocalModelDownloadRecord,
    LocalModelStatus,
    LocalTranslationModel,
    LocalTranslationModelId,
    SelectedLocalTranslationModelId,
} from "@/types/localModels";
import { formatBytes } from "@/utils/formatBytes";

const MODEL_DIRECTORY_NAME = "local-models";
const PARTIAL_DOWNLOAD_SUFFIX = ".download";
const VERIFICATION_FILE_SUFFIX = ".verified.json";
const LOW_STORAGE_BUFFER_BYTES = 512 * 1024 * 1024;

let selectedLocalModelId: SelectedLocalTranslationModelId = DEFAULT_LOCAL_TRANSLATION_MODEL_ID;

export const getSelectedLocalTranslationModel = () => {
    return selectedLocalModelId ? getLocalTranslationModelById(selectedLocalModelId) : null;
};

export const setSelectedLocalTranslationModelId = (modelId: SelectedLocalTranslationModelId) => {
    selectedLocalModelId = modelId;
};

const createAbortError = (message: string) => {
    const error = new Error(message);
    error.name = ABORT_ERROR_NAME;
    return error;
};

const toNumber = (value: number | bigint) => {
    return typeof value === "bigint" ? Number(value) : value;
};

const getFileSize = (file: File) => {
    return file.exists && file.size != null ? toNumber(file.size) : 0;
};

const getFileModificationTime = (file: File) => {
    if (!file.exists || file.lastModified == null) {
        return null;
    }

    return toNumber(file.lastModified);
};

const normalizeHeaderValue = (value: string | undefined) => {
    return value?.trim().replace(/^W\//, "").replace(/^"|"$/g, "").toLowerCase();
};

const hasExpectedDownloadIntegrityHeader = (model: LocalTranslationModel, headers: Headers) => {
    const linkedEtag = normalizeHeaderValue(headers.get("x-linked-etag") ?? undefined);
    const xetHash = normalizeHeaderValue(headers.get("x-xet-hash") ?? undefined);
    const etag = normalizeHeaderValue(headers.get("etag") ?? undefined);

    return linkedEtag === model.sha256 || xetHash === model.xetHash || etag === model.xetHash;
};

const assertDownloadResponseMatchesModel = (model: LocalTranslationModel, headers: Headers) => {
    if (!hasExpectedDownloadIntegrityHeader(model, headers)) {
        throw new Error("The model download response did not match the pinned model artifact.");
    }
};

const validateDownloadResponse = async (model: LocalTranslationModel, signal: AbortSignal) => {
    const response = await fetch(model.downloadUrl, { method: "HEAD", signal });

    if (!response.ok) {
        throw new Error(`Unable to validate the model download (status ${response.status}).`);
    }

    assertDownloadResponseMatchesModel(model, response.headers);
};

export const isLocalModelSupported = () => {
    return Platform.OS === "ios" || Platform.OS === "android";
};

export const isLocalModelAbortError = (error: unknown) => {
    return error instanceof Error && error.name === ABORT_ERROR_NAME;
};

const getLocalModelDirectory = () => {
    return new Directory(Paths.cache, MODEL_DIRECTORY_NAME);
};

const getLocalModelFile = (modelId: LocalTranslationModelId) => {
    return new File(getLocalModelDirectory(), getLocalTranslationModelById(modelId).fileName);
};

export const getLocalModelFileUri = (
    modelId: SelectedLocalTranslationModelId = selectedLocalModelId,
) => {
    if (!modelId) {
        return null;
    }

    return getLocalModelFile(modelId).uri;
};

const getPartialLocalModelFile = (modelId: LocalTranslationModelId) => {
    const model = getLocalTranslationModelById(modelId);
    return new File(getLocalModelDirectory(), `${model.fileName}${PARTIAL_DOWNLOAD_SUFFIX}`);
};

const getLocalModelDownloadRecordFile = (modelId: LocalTranslationModelId) => {
    const model = getLocalTranslationModelById(modelId);
    return new File(getLocalModelDirectory(), `${model.fileName}${VERIFICATION_FILE_SUFFIX}`);
};

function deleteFileIfExists(file: File) {
    if (file.exists) {
        file.delete();
    }
}

function safeDeleteFileIfExists(file: File) {
    try {
        deleteFileIfExists(file);
    } catch (error) {
        if (__DEV__) {
            console.warn("Failed to delete local model file", error);
        }
    }
}

function getFreeDiskStorage(): number | null {
    try {
        const availableDiskSpace = Paths.availableDiskSpace;
        return availableDiskSpace == null ? null : toNumber(availableDiskSpace);
    } catch {
        return null;
    }
}

const readLocalModelDownloadRecord = async (
    model: LocalTranslationModel,
): Promise<LocalModelDownloadRecord | null> => {
    const verificationFile = getLocalModelDownloadRecordFile(model.id);

    try {
        const verificationText = await verificationFile.text();
        const parsedRecord = JSON.parse(verificationText) as Partial<LocalModelDownloadRecord>;

        if (
            parsedRecord.modelId === model.id &&
            parsedRecord.fileName === model.fileName &&
            parsedRecord.revision === model.revision &&
            parsedRecord.sizeBytes === model.sizeBytes &&
            parsedRecord.sha256 === model.sha256 &&
            parsedRecord.xetHash === model.xetHash
        ) {
            return parsedRecord as LocalModelDownloadRecord;
        }
    } catch {
        return null;
    }

    return null;
};

const hasTrustedLocalModelFile = async (model: LocalTranslationModel, modelFile?: File) => {
    const resolvedModelFile = modelFile ?? getLocalModelFile(model.id);
    if (getFileSize(resolvedModelFile) !== model.sizeBytes) {
        return false;
    }

    const downloadRecord = await readLocalModelDownloadRecord(model);
    const fileModificationTime = getFileModificationTime(resolvedModelFile);

    if (!downloadRecord || fileModificationTime === null) {
        return false;
    }

    return Math.abs(downloadRecord.fileModificationTime - fileModificationTime) <= 1;
};

const writeLocalModelDownloadRecord = async (model: LocalTranslationModel, modelFile: File) => {
    const verificationFile = getLocalModelDownloadRecordFile(model.id);
    const fileModificationTime = getFileModificationTime(modelFile);

    if (fileModificationTime === null) {
        throw new Error("Unable to write local model download record.");
    }

    const downloadRecord: LocalModelDownloadRecord = {
        modelId: model.id,
        fileName: model.fileName,
        revision: model.revision,
        sizeBytes: model.sizeBytes,
        sha256: model.sha256,
        xetHash: model.xetHash,
        fileModificationTime,
        verifiedAtMs: Date.now(),
    };

    await verificationFile.write(JSON.stringify(downloadRecord));
};

const ensureLocalModelDirectory = () => {
    if (!isLocalModelSupported()) {
        throw new Error(LOCAL_MODELS_MOBILE_ONLY_ERROR);
    }

    const modelDirectory = getLocalModelDirectory();

    try {
        modelDirectory.create({ idempotent: true, intermediates: true });
    } catch (error) {
        if (!modelDirectory.exists) {
            throw new Error("Unable to create the local model folder.");
        }
        throw error;
    }

    return modelDirectory;
};

const finalizeLocalModelDownload = async (
    model: LocalTranslationModel,
    partialModelFile: File,
    modelFile: File,
) => {
    if (getFileSize(partialModelFile) !== model.sizeBytes) {
        deleteFileIfExists(partialModelFile);
        throw new Error("The downloaded model file was incomplete. Please try again.");
    }

    const verificationFile = getLocalModelDownloadRecordFile(model.id);

    deleteFileIfExists(modelFile);
    deleteFileIfExists(verificationFile);
    await partialModelFile.move(modelFile);

    try {
        await writeLocalModelDownloadRecord(model, new File(modelFile.uri));
    } catch (error) {
        safeDeleteFileIfExists(modelFile);
        safeDeleteFileIfExists(verificationFile);
        throw error;
    }
};

export const getLocalModelStatus = async (
    modelId: LocalTranslationModelId,
): Promise<LocalModelStatus> => {
    const model = getLocalTranslationModelById(modelId);
    const supported = isLocalModelSupported();

    if (!supported) {
        return {
            supported,
            isDownloaded: false,
            downloadedBytes: 0,
            expectedBytes: model.sizeBytes,
            availableBytes: null,
        };
    }

    const modelFile = getLocalModelFile(model.id);
    const partialModelFile = getPartialLocalModelFile(model.id);
    const availableBytes = getFreeDiskStorage();
    const modelBytes = getFileSize(modelFile);
    const partialBytes = getFileSize(partialModelFile);
    const isDownloaded = await hasTrustedLocalModelFile(model, modelFile);

    const downloadedBytes = isDownloaded ? modelBytes : partialBytes;

    return {
        supported,
        isDownloaded,
        downloadedBytes,
        expectedBytes: model.sizeBytes,
        availableBytes,
    };
};

export const isLocalModelDownloaded = async (
    modelId: SelectedLocalTranslationModelId = selectedLocalModelId,
) => {
    if (!modelId) {
        return false;
    }

    const model = getLocalTranslationModelById(modelId);

    if (!isLocalModelSupported()) {
        return false;
    }

    return hasTrustedLocalModelFile(model);
};

export const deleteLocalModel = async (
    modelId: SelectedLocalTranslationModelId = selectedLocalModelId,
) => {
    if (!modelId) {
        return;
    }

    deleteFileIfExists(getLocalModelFile(modelId));
    deleteFileIfExists(getPartialLocalModelFile(modelId));
    deleteFileIfExists(getLocalModelDownloadRecordFile(modelId));
};

export const createLocalModelDownload = (
    onProgress: (progress: LocalModelDownloadProgress) => void,
    modelId: LocalTranslationModelId,
) => {
    const model = getLocalTranslationModelById(modelId);
    const abortController = new AbortController();
    let downloadPromise: Promise<File | null> | null = null;
    let finalizePromise: Promise<void> | null = null;
    let isCancelled = false;

    const cancel = async () => {
        isCancelled = true;
        abortController.abort();

        if (downloadPromise) {
            await downloadPromise.catch(() => undefined);
        }

        if (finalizePromise) {
            await finalizePromise.catch(() => undefined);
        }

        safeDeleteFileIfExists(getPartialLocalModelFile(model.id));
    };

    const start = async () => {
        if (!isLocalModelSupported()) {
            throw new Error(LOCAL_MODELS_MOBILE_ONLY_ERROR);
        }

        ensureLocalModelDirectory();
        const existingStatus = await getLocalModelStatus(model.id);

        if (existingStatus.isDownloaded) {
            return existingStatus;
        }

        await deleteLocalModel(model.id);

        const availableBytes = getFreeDiskStorage();
        const requiredBytes = model.sizeBytes + LOW_STORAGE_BUFFER_BYTES;

        if (availableBytes !== null && availableBytes < requiredBytes) {
            throw new Error(
                `Not enough free storage. SAPO needs about ${formatBytes(requiredBytes)} available to download this model.`,
            );
        }

        await validateDownloadResponse(model, abortController.signal);

        if (isCancelled) {
            throw createAbortError("Local model download cancelled.");
        }

        const modelFile = getLocalModelFile(model.id);
        const partialModelFile = getPartialLocalModelFile(model.id);

        const downloadTask = File.createDownloadTask(model.downloadUrl, partialModelFile, {
            signal: abortController.signal,
            onProgress: (downloadProgress) => {
                if (isCancelled) {
                    return;
                }

                const downloadedBytes = toNumber(downloadProgress.bytesWritten);
                const totalBytes = toNumber(downloadProgress.totalBytes);
                const expectedBytes = totalBytes > 0 ? totalBytes : model.sizeBytes;
                const progress = Math.min(1, downloadedBytes / expectedBytes);

                onProgress({
                    downloadedBytes,
                    expectedBytes,
                    phase: progress >= 1 ? "finalizing" : "downloading",
                });
            },
        });

        downloadPromise = downloadTask.downloadAsync();
        let downloadedFile: File | null;

        try {
            downloadedFile = await downloadPromise;
        } catch (error) {
            safeDeleteFileIfExists(partialModelFile);
            throw error;
        } finally {
            downloadPromise = null;
            downloadTask.release();
        }

        if (isCancelled || !downloadedFile) {
            safeDeleteFileIfExists(partialModelFile);
            throw createAbortError("Local model download cancelled.");
        }

        onProgress({
            downloadedBytes: model.sizeBytes,
            expectedBytes: model.sizeBytes,
            phase: "finalizing",
        });

        finalizePromise = (async () => {
            await finalizeLocalModelDownload(model, downloadedFile, modelFile);

            if (isCancelled) {
                await deleteLocalModel(model.id);
                throw createAbortError("Local model download cancelled.");
            }
        })();

        try {
            await finalizePromise;
        } finally {
            finalizePromise = null;
        }

        return {
            supported: true,
            isDownloaded: true,
            downloadedBytes: model.sizeBytes,
            expectedBytes: model.sizeBytes,
            availableBytes: getFreeDiskStorage(),
        };
    };

    return { start, cancel };
};
