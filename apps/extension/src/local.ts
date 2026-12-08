import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { runLocalTransformation, type LocalGenerate } from "@sapo/browser-ai/transform";
import type { TransformOutput } from "./messages";

export async function transformLocal(
    request: TranslationRequest,
    generate: LocalGenerate,
    signal: AbortSignal,
    onPreview: (value: string) => void,
): Promise<TransformOutput> {
    let output = "";
    let preview = "";
    await runLocalTransformation(request, generate, signal, (token) => {
        if (!token.value) return;
        if (token.type === "translation_preview") {
            preview += token.value;
            onPreview(token.value);
        } else {
            output += token.value;
        }
    });
    return { output, ...(preview && { preview }) };
}
