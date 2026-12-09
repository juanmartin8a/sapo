import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { runLocalTransformation, type LocalGenerate } from "@sapo/browser-ai/transform";
import type { TransformOutput, TransformProgress } from "@/types/messages";

export async function transformLocal(
    request: TranslationRequest,
    generate: LocalGenerate,
    signal: AbortSignal,
    onProgress: (progress: TransformProgress) => void,
): Promise<TransformOutput> {
    let output = "";
    let preview = "";
    await runLocalTransformation(request, generate, signal, (token) => {
        if (!token.value) return;
        if (token.type === "translation_preview") {
            preview += token.value;
            onProgress({ type: "preview", value: token.value });
        } else {
            output += token.value;
            onProgress({ type: "output", value: token.value });
        }
    });
    return { output, ...(preview && { preview }) };
}
