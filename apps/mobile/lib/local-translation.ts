import { ABORT_ERROR_NAME } from "@sapo/client-core/constants/errors";
import { LOCAL_TRANSLATIONS_MOBILE_ONLY_ERROR } from "@/constants/localModels";
import type { LocalTranslationModelId } from "@/types/localModels";
import type { LocalTranslationArgs, LocalTranslationOptions } from "@/types/localTranslation";

export function isLocalTranslationAbortError(error: unknown) {
    return error instanceof Error && error.name === ABORT_ERROR_NAME;
}

export async function stopActiveLocalTranslation(): Promise<void> {}

export async function runWithLocalTranslationModelReleased<Result>(
    _modelId: LocalTranslationModelId,
    operation: () => Promise<Result>,
): Promise<Result> {
    return operation();
}

export function getLoadedLocalTranslationModelId(): LocalTranslationModelId | null {
    return null;
}

export async function ensureLocalTranslationModelLoaded(
    _modelId?: LocalTranslationModelId | null,
): Promise<void> {}

export async function translateWithLocalModel(
    _args: LocalTranslationArgs,
    _options: LocalTranslationOptions = {},
): Promise<string> {
    throw new Error(LOCAL_TRANSLATIONS_MOBILE_ONLY_ERROR);
}
