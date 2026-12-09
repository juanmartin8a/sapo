import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

function dependencyLiteral(source: string, name: string) {
    // The pinned distribution stores the generated worker and glue as JS string literals.
    const pattern = new RegExp(`^var ${name} = ((?:"[^\\n]*"|'[^\\n]*'|\`[\\s\\S]*?\`));$`, "m");
    const match = source.match(pattern);
    if (!match) throw new Error(`The pinned wllama distribution changed: missing ${name}.`);
    const value: unknown = runInNewContext(match[1], {}, { timeout: 1000 });
    if (typeof value !== "string") {
        throw new Error(`Invalid wllama distribution constant: ${name}.`);
    }
    return { pattern, value };
}

export async function packageWllamaWorker() {
    const dependency = Bun.resolveSync("@wllama/wllama/esm/index.js", import.meta.dir);
    const source = await readFile(dependency, "utf8");
    const start = source.indexOf(
        "      let moduleCode = JSPI_STUB + (yield this.getModuleCode());",
    );
    const end = source.indexOf("      const nativeFiles = [];", start);
    if (start < 0 || end < 0) throw new Error("The pinned wllama initialization changed.");

    const emscripten = dependencyLiteral(source, "WLLAMA_EMSCRIPTEN_CODE");
    const jspiStub = dependencyLiteral(source, "JSPI_STUB");
    const workerCode = dependencyLiteral(source, "LLAMA_CPP_WORKER_CODE");

    // Local File loads are single-threaded. Supply the same initialization
    // options by message so the extension only executes bundled worker code,
    // and strip the extracted string literals so offscreen.js does not bundle them twice.
    const adapted = (
        source.slice(0, start) +
        `
      const runOptions = {
        pathConfig: { "wllama.wasm": this.resources.wasmPath },
        nbThread: this.nbThread,
        compat: false,
        noWebGPU: this.resources.noWebGPU
      };
      this.worker = new Worker(new URL("wllama-worker.js", globalThis.location.href), { type: "module" });
      this.worker.onmessage = this.onRecvMsg.bind(this);
      this.worker.onerror = this.logger.error;
      const res = yield this.pushTask({
        verb: "module.init",
        args: [null, this.useAsyncFile, runOptions],
        callbackId: this.taskId++
      });
` +
        source.slice(end)
    )
        .replace(emscripten.pattern, 'var WLLAMA_EMSCRIPTEN_CODE = "";')
        .replace(jspiStub.pattern, 'var JSPI_STUB = "";')
        .replace(workerCode.pattern, 'var LLAMA_CPP_WORKER_CODE = "";');

    const module = emscripten.value.replace("var Module", "var ___Module");
    const worker = `
let RUN_OPTIONS;
self.addEventListener("message", (event) => {
    if (event.data?.verb === "module.init") RUN_OPTIONS = event.data.args[2];
});
function wModuleInit() {
    if (RUN_OPTIONS.noWebGPU) {
        try {
            Object.defineProperty(WorkerNavigator.prototype, "gpu", { get: () => ({ requestAdapter: async () => null }) });
        } catch {}
    }
    ${jspiStub.value}
    ${module}
    return Module;
}
${workerCode.value}
`;

    return {
        worker,
        plugin: {
            name: "sapo-packaged-wllama-worker",
            setup(build: Parameters<BunPlugin["setup"]>[0]) {
                build.onLoad({ filter: /@wllama\/wllama\/esm\/index\.js$/ }, () => ({
                    contents: adapted,
                    loader: "js",
                }));
            },
        },
    };
}
