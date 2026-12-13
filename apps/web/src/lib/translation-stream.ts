import {
    runTranslationStream,
    type TranslationStreamToken,
} from "@sapo/client-core/translation-stream";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { getAuthClient, getConvexAccessToken, isSessionRejectedError } from "./auth-client";

export async function streamTranslation(
    request: TranslationRequest,
    controller: AbortController,
    onToken: (token: TranslationStreamToken) => void,
    expectedUserId: string,
) {
    const convexSiteUrl = import.meta.env.VITE_CONVEX_SITE_URL;
    if (!convexSiteUrl) throw new Error("Couldn’t connect. Check your connection and try again.");
    const streamController = new AbortController();
    const cancel = () => streamController.abort(controller.signal.reason);
    if (controller.signal.aborted) cancel();
    else controller.signal.addEventListener("abort", cancel, { once: true });
    try {
        let streamError: string | null = null;
        const result = await runTranslationStream(
            {
                ...request,
                convexSiteUrl,
                streamId: crypto.randomUUID(),
                abortController: streamController,
            },
            {
                isActive: () => !streamController.signal.aborted,
                onToken: (token) => {
                    onToken(token);
                    return "continue";
                },
                onDone: () => undefined,
                onStreamError: (message) => {
                    streamError = message;
                },
            },
            {
                fetch: globalThis.fetch.bind(globalThis),
                getAuthContext: async () => {
                    const client = getAuthClient();
                    const fetchOptions = { signal: streamController.signal };
                    const beforeSession = await client.getSession({ fetchOptions });
                    if (streamController.signal.aborted) return null;
                    if (beforeSession.error && !isSessionRejectedError(beforeSession.error))
                        throw beforeSession.error;
                    const before = beforeSession.data?.user.id;
                    if (!before || before !== expectedUserId) return null;
                    let token: string;
                    try {
                        token = await getConvexAccessToken();
                    } catch (error) {
                        if (streamController.signal.aborted || isSessionRejectedError(error))
                            return null;
                        throw error;
                    }
                    if (streamController.signal.aborted) return null;
                    const afterSession = await client.getSession({ fetchOptions });
                    if (streamController.signal.aborted) return null;
                    if (afterSession.error && !isSessionRejectedError(afterSession.error))
                        throw afterSession.error;
                    const after = afterSession.data?.user.id;
                    return before === after ? { token, userId: before } : null;
                },
            },
        );
        if (controller.signal.aborted) return;
        // Internal deadlines can also return inactive/stopped after aborting. Only
        // the caller's controller represents an intentional cancellation.
        if (streamController.signal.aborted || result.type === "timeout")
            throw new Error("The request timed out. Please try again.");
        if (streamError) throw new Error(streamError);
        if (result.type === "http-error") {
            if (result.status === 401)
                throw new Error("Your session has expired. Please sign in again.");
            throw new Error(result.message);
        }
        if (result.type === "auth-error")
            throw new Error("Your session has expired. Please sign in again.");
        if (
            result.type === "protocol-error" ||
            result.type === "cancelled" ||
            result.type === "inactive"
        )
            throw new Error("The response was interrupted. Please try again.");
        if (result.type === "transport-error")
            throw new Error("Couldn’t connect. Check your connection and try again.");
    } finally {
        controller.signal.removeEventListener("abort", cancel);
    }
}
