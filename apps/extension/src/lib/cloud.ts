import { SUBSCRIPTION_QUOTA_ERROR_CODES } from "@sapo/backend/constants/subscriptions";
import { runTranslationStream } from "@sapo/client-core/translation-stream";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { forgetOnlineAccess, type OnlineAuth } from "@/lib/access";
import { convexSite } from "@/lib/settings";
import type { TransformOutput, TransformProgress } from "@/types/messages";

export async function transformOnline(
    request: TranslationRequest,
    controller: AbortController,
    auth: OnlineAuth,
    onProgress?: (progress: TransformProgress) => void,
): Promise<TransformOutput> {
    if (!convexSite) throw new Error("Online needs a Convex deployment in this build.");
    let output = "";
    let preview = "";
    let streamError = "";
    let done = false;
    const signal = controller.signal;
    const streamController = new AbortController();
    const cancel = () => streamController.abort(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    let result;
    try {
        result = await runTranslationStream(
            {
                ...request,
                convexSiteUrl: convexSite,
                streamId: crypto.randomUUID(),
                abortController: streamController,
            },
            {
                isActive: () => !streamController.signal.aborted,
                onToken: (token) => {
                    if (token.type === "translation_preview") {
                        if (!token.value) return "continue";
                        preview += token.value;
                        onProgress?.({ type: "preview", value: token.value });
                        return "continue";
                    }
                    const value = token.type === "word" ? token.output : token.value;
                    if (
                        value &&
                        (token.type === "word" ||
                            token.type === "translate" ||
                            token.type === "whitespace" ||
                            token.type === "punctuation")
                    ) {
                        output += value;
                        onProgress?.({ type: "output", value });
                    }
                    return "continue";
                },
                onDone() {
                    done = true;
                },
                onStreamError: (message) => {
                    streamError = message;
                },
            },
            {
                fetch: globalThis.fetch.bind(globalThis),
                getAuthContext: async () => auth,
            },
        );
    } finally {
        signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    if (result.type === "timeout" || streamController.signal.aborted)
        throw new Error("SAPO timed out. Try the selection again.");
    if (streamError) throw new Error(streamError);
    if (result.type === "http-error") {
        if (result.status === 401) {
            forgetOnlineAccess(auth.userId);
            throw new Error("Sign in from the SAPO toolbar popup to use Online.");
        }
        if (result.errorCode === SUBSCRIPTION_QUOTA_ERROR_CODES.SUBSCRIPTION_REQUIRED)
            forgetOnlineAccess(auth.userId);
        throw new Error(result.message);
    }
    if (result.type === "auth-error") {
        forgetOnlineAccess(auth.userId);
        throw new Error("Sign in from the SAPO toolbar popup to use Online.");
    }
    if (result.type === "transport-error")
        throw new Error("Couldn’t connect. Check your connection and try again.");
    if (result.type === "protocol-error")
        throw new Error("The response was interrupted. Try again.");
    if (!done || !output.trim()) {
        throw new Error("SAPO couldn’t finish the request. Try again.");
    }
    return { output, ...(preview && { preview }) };
}
