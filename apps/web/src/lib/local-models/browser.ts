import { createBrowserModel as createModel } from "@sapo/browser-ai/browser";
import wasmUrl from "@wllama/wllama/esm/wasm/wllama.wasm?url";
import compatWasmUrl from "@wllama/wllama-compat/wasm/wllama.wasm?url";

export function createBrowserModel() {
    return createModel(wasmUrl, async () => {
        const { default: code } = await import("@wllama/wllama-compat/wasm/wllama.js?raw");
        return { wasm: compatWasmUrl, worker: { code } };
    });
}
