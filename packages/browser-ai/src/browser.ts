import { Wllama, WllamaRuntimeError } from "@wllama/wllama/esm/index.js";
import { LOCAL_OUTPUT_TOKENS } from "./config";
import type { LocalGenerate } from "./transform";

const WORKER_STOPPED_MESSAGE =
    "The browser model worker stopped. Load the model again or try a smaller model.";

interface LoadedModel {
    engine: Wllama;
    failure: AbortController;
}

async function raceWithAbort<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    let onAbort!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        return await Promise.race([run(), aborted]);
    } finally {
        signal.removeEventListener("abort", onAbort);
    }
}

export function createBrowserModel(
    wasmUrl: string,
    loadCompat?: () => Promise<{ wasm: string; worker: { code: string } }>,
) {
    let model: LoadedModel | null = null;
    let queue = Promise.resolve();
    // A stopped generation must release its slot before another load or inference.
    function exclusive<T>(operation: () => Promise<T>): Promise<T> {
        const pending = queue.then(operation);
        queue = pending.then(
            () => undefined,
            () => undefined,
        );
        return pending;
    }

    async function release() {
        const previous = model;
        model = null;
        await previous?.engine.exit();
    }

    function load(files: File[], acceleration: "auto" | "cpu", signal: AbortSignal) {
        return exclusive(async () => {
            signal.throwIfAborted();
            await release();
            signal.throwIfAborted();
            const failure = new AbortController();
            const engine = new Wllama(
                { default: wasmUrl },
                {
                    suppressNativeLog: true,
                    logger: {
                        debug() {},
                        log() {},
                        warn() {},
                        error(value: unknown) {
                            const isErrorEvent =
                                typeof ErrorEvent !== "undefined" && value instanceof ErrorEvent;
                            if (value instanceof Error || isErrorEvent) {
                                failure.abort(
                                    new Error(WORKER_STOPPED_MESSAGE, {
                                        cause: isErrorEvent ? value.error : value,
                                    }),
                                );
                            }
                        },
                    },
                },
            );
            const deadline = AbortSignal.timeout(5 * 60_000);
            const combined = AbortSignal.any([signal, deadline, failure.signal]);
            try {
                await raceWithAbort(combined, async () => {
                    // Import raw glue only for browsers that need it. Vite's transformed JS
                    // cannot be embedded verbatim inside wllama's worker function.
                    if (engine.getWorkerResources().compat) {
                        if (!loadCompat)
                            throw new Error("This browser requires the compatibility runtime.");
                        const compat = await loadCompat();
                        combined.throwIfAborted();
                        engine.setCompat(compat);
                    }
                    await engine.loadModel(files, {
                        n_ctx: 8192,
                        n_batch: 256,
                        n_ubatch: 128,
                        n_parallel: 1,
                        n_threads: 1, // No cross-origin isolation requirement for auth or the public website.
                        ...(acceleration === "cpu" ? { n_gpu_layers: 0 } : {}),
                        ctx_shift: false,
                    });
                });
                combined.throwIfAborted();
                model = { engine, failure };
            } catch (error) {
                await engine.exit().catch(() => undefined);
                signal.throwIfAborted();
                throw new Error(
                    "Couldn’t load this GGUF model. Check browser memory and model support, or try CPU mode or a smaller model.",
                    { cause: error },
                );
            }
        });
    }

    const generate: LocalGenerate = ({ instructions, input }, signal, onText) =>
        exclusive(async () => {
            signal.throwIfAborted();
            if (!model) throw new Error("Load the selected browser model first.");
            const { engine, failure } = model;
            const deadline = AbortSignal.timeout(10 * 60_000);
            const interrupt = AbortSignal.any([deadline, failure.signal]);
            // A user stop asks wllama to cancel and waits for it to release the inference slot.
            const combined = AbortSignal.any([signal, interrupt]);
            let output = "";
            let finished = false;
            try {
                await raceWithAbort(interrupt, () =>
                    engine.createChatCompletion({
                        messages: [
                            { role: "system", content: instructions },
                            { role: "user", content: input },
                        ],
                        temperature: 0,
                        max_tokens: LOCAL_OUTPUT_TOKENS,
                        stream: true,
                        abortSignal: combined,
                        cache_prompt: false,
                        chat_template_kwargs: { enable_thinking: false },
                        onData: (chunk) => {
                            combined.throwIfAborted();
                            const choice = chunk.choices[0];
                            if (!choice) return;
                            if (choice.finish_reason === "length")
                                throw new Error(
                                    "The local output was cut short. Try shorter text.",
                                );
                            if (choice.finish_reason && choice.finish_reason !== "stop")
                                throw new Error("The browser model could not finish this request.");
                            if (choice.finish_reason === "stop") finished = true;
                            if (choice.delta.content) {
                                output += choice.delta.content;
                                onText?.(choice.delta.content);
                                combined.throwIfAborted();
                            }
                        },
                    }),
                );
                combined.throwIfAborted();
                if (!finished || !output.trim())
                    throw new Error(
                        "The browser model returned no complete output. Try another model or shorter text.",
                    );
                return output;
            } catch (error) {
                if (error instanceof WllamaRuntimeError)
                    failure.abort(new Error(WORKER_STOPPED_MESSAGE, { cause: error }));
                if (failure.signal.aborted || deadline.aborted)
                    await release().catch(() => undefined);
                signal.throwIfAborted();
                if (deadline.aborted)
                    throw new Error(
                        "The browser model timed out. Try a smaller model or shorter text.",
                        { cause: error },
                    );
                failure.signal.throwIfAborted();
                throw error;
            }
        });

    return {
        isLoaded: () => model !== null && !model.failure.signal.aborted,
        unload: () => exclusive(release),
        load,
        generate,
    };
}
