import { decodeJwt } from "jose";
import { runTranslationStream } from "@sapo/client-core/translation-stream";
import type { TranslationRequest } from "@sapo/client-core/translation-request";
import { cloudConfigured, convexSite, website } from "./settings";
import type { Account, TransformOutput, TransformProgress } from "./messages";

type WebsiteSession = { user: { id: string; name?: string; email?: string } };

async function authRequest(path: "get-session" | "convex/token", signal?: AbortSignal) {
    if (!cloudConfigured) throw new Error("Online mode needs a Convex deployment in this build.");
    return fetch(`${website}/app/api/auth/${path}`, {
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(7000)])
            : AbortSignal.timeout(7000),
    });
}

async function websiteSession(signal?: AbortSignal): Promise<WebsiteSession | null> {
    const response = await authRequest("get-session", signal);
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Couldn’t check your SAPO account. Try again.");
    const data = await response.json();
    return typeof data?.user?.id === "string" ? data : null;
}

export async function getAccount(): Promise<Account | null> {
    const session = await websiteSession();
    return session ? { name: session.user.name ?? "", email: session.user.email ?? "" } : null;
}

export async function transformOnline(
    request: TranslationRequest,
    controller: AbortController,
    onProgress?: (progress: TransformProgress) => void,
): Promise<TransformOutput> {
    let output = "";
    let preview = "";
    let streamError = "";
    let done = false;
    const signal = controller.signal;
    const result = await runTranslationStream(
        {
            ...request,
            convexSiteUrl: convexSite,
            streamId: crypto.randomUUID(),
            abortController: controller,
        },
        {
            isActive: () => !signal.aborted,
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
            async getAuthContext() {
                const session = await websiteSession(signal);
                if (!session) return null;
                const response = await authRequest("convex/token", signal);
                if (response.status === 401) return null;
                if (!response.ok) throw new Error("Couldn’t connect to your SAPO account.");
                const { token } = await response.json();
                if (typeof token !== "string" || decodeJwt(token).sub !== session.user.id)
                    return null;
                return { token, userId: session.user.id };
            },
        },
    );
    if (result.type === "timeout") throw new Error("SAPO timed out. Try the selection again.");
    signal.throwIfAborted();
    if (streamError) throw new Error(streamError);
    if (result.type === "auth-error" || (result.type === "http-error" && result.status === 401)) {
        throw new Error("Sign in from the SAPO toolbar popup to use Online.");
    }
    if (result.type === "http-error") throw new Error(result.message);
    if (!done || !output.trim()) {
        throw new Error("SAPO couldn’t finish the request. Try again.");
    }
    return { output, ...(preview && { preview }) };
}
