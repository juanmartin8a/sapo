import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createTestServer } from "../helpers/vite.ts";
import { localTranslationPrompt, localRespellPrompt } from "@sapo/browser-ai/prompt";

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

class WorkerError extends Event {
    error = new Error("Worker crashed");
}
Object.assign(globalThis, { ErrorEvent: WorkerError });
class FakeWllamaRuntimeError extends Error {}

class FakeWllama {
    static instances: FakeWllama[] = [];
    exited = false;
    constructor(
        _paths: unknown,
        readonly config: { logger: { error: (error: unknown) => void } },
    ) {
        FakeWllama.instances.push(this);
    }
    getWorkerResources() {
        return { compat: false };
    }
    async loadModel() {}
    async exit() {
        this.exited = true;
    }
    async createChatCompletion(): Promise<void> {}
    crash(error: unknown) {
        this.config.logger.error(error);
    }
}
Object.assign(globalThis, {
    __sapoBrowserModelTest: {
        Wllama: FakeWllama,
        WllamaRuntimeError: FakeWllamaRuntimeError,
    },
});
const server = await createTestServer({
    ssr: { noExternal: ["@wllama/wllama"] },
    resolve: { alias: { "@": new URL("../../src", import.meta.url).pathname } },
    plugins: [
        {
            name: "browser-model-test-runtime",
            enforce: "pre",
            resolveId(id) {
                if (id === "@wllama/wllama/esm/index.js") return "\0wllama";
                if (id.endsWith(".wasm?url")) return "\0wasm";
            },
            load(id) {
                if (id === "\0wllama")
                    return "export const { Wllama, WllamaRuntimeError } = globalThis.__sapoBrowserModelTest;";
                if (id === "\0wasm") return 'export default "/test.wasm";';
            },
        },
    ],
});
after(() => server.close());
const { createBrowserModel } = (await server.ssrLoadModule(
    "/src/lib/local-models/browser.ts",
)) as typeof import("../../src/lib/local-models/browser.ts");
const prompt = localTranslationPrompt({
    input: "Hello",
    operation: "translate",
    inputLanguage: "English",
    targetLanguage: "Spanish",
    respellLanguage: "Source",
    translateThenRespell: false,
});
const files = [new File(["GGUF1234"], "model.gguf")];

for (const failure of ["worker", "wasm", "runtime", "deadline"] as const) {
    test(`${failure} during generation releases the runtime and allows loading again`, async (context) => {
        const started = deferred<void>();
        const finish = deferred<void>();
        context.mock.method(FakeWllama.prototype, "createChatCompletion", async () => {
            started.resolve();
            await finish.promise;
            throw new FakeWllamaRuntimeError("(ABORT)");
        });
        const deadline = new AbortController();
        const model = createBrowserModel();
        await model.load(files, "cpu", new AbortController().signal);
        const engine = FakeWllama.instances.at(-1)!;
        context.mock.method(AbortSignal, "timeout", () => deadline.signal);
        const pending = model.generate(prompt, new AbortController().signal, () => {});
        const rejected = assert.rejects(
            pending,
            failure === "deadline" ? /timed out/ : /worker stopped/,
        );
        await started.promise;
        if (failure === "deadline") deadline.abort(new DOMException("Timed out", "TimeoutError"));
        else if (failure === "wasm") engine.crash(new WebAssembly.RuntimeError("unreachable"));
        else if (failure === "runtime") finish.resolve();
        else engine.crash(new WorkerError("error"));
        await rejected;
        assert.equal(model.isLoaded(), false);
        assert.equal(engine.exited, true);
        context.mock.restoreAll();
        await model.load(files, "cpu", new AbortController().signal);
        assert.equal(model.isLoaded(), true);
        await model.unload();
    });
}

test("unloading waits for generation to release its slot", async (context) => {
    const started = deferred<void>();
    const stopped = deferred<void>();
    context.mock.method(FakeWllama.prototype, "createChatCompletion", async () => {
        started.resolve();
        await stopped.promise;
    });
    const model = createBrowserModel();
    await model.load(files, "cpu", new AbortController().signal);
    const engine = FakeWllama.instances.at(-1)!;
    const controller = new AbortController();
    const pending = model.generate(prompt, controller.signal, () => {});
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await started.promise;
    controller.abort();
    const unloading = model.unload();
    assert.equal(engine.exited, false);
    stopped.resolve();
    await rejected;
    await unloading;
    assert.equal(engine.exited, true);
    assert.equal(model.isLoaded(), false);
});

test("browser respelling keeps source text in the user role and streams only answer content", async (context) => {
    const input = "Good night, moon!";
    const prompt = localRespellPrompt(input, "English", "Japanese");
    context.mock.method(
        FakeWllama.prototype,
        "createChatCompletion",
        async (args: {
            messages: unknown[];
            chat_template_kwargs?: { enable_thinking?: boolean };
            onData: (chunk: {
                choices: Array<{
                    delta: { content?: string; reasoning_content?: string };
                    finish_reason?: string;
                }>;
            }) => void;
        }) => {
            assert.deepEqual(args.messages, [
                { role: "system", content: prompt.instructions },
                { role: "user", content: input },
            ]);
            assert.match(prompt.instructions, /katakana/);
            assert.equal(args.chat_template_kwargs?.enable_thinking, false);
            args.onData({ choices: [{ delta: { reasoning_content: "reasoning" } }] });
            args.onData({ choices: [{ delta: { content: "グッドナイト、" } }] });
            args.onData({ choices: [{ delta: { content: "ムーン！" }, finish_reason: "stop" }] });
        },
    );
    const model = createBrowserModel();
    await model.load(files, "cpu", new AbortController().signal);
    try {
        const chunks: string[] = [];
        const output = await model.generate(prompt, new AbortController().signal, (text) =>
            chunks.push(text),
        );
        assert.deepEqual(chunks, ["グッドナイト、", "ムーン！"]);
        assert.equal(output, "グッドナイト、ムーン！");
    } finally {
        await model.unload();
    }
});

test("stopping during browser output callback immediately halts further chunks", async (context) => {
    const controller = new AbortController();
    let chunksDelivered = 0;
    context.mock.method(
        FakeWllama.prototype,
        "createChatCompletion",
        async (args: {
            onData: (chunk: {
                choices: Array<{ delta: { content?: string }; finish_reason?: string }>;
            }) => void;
        }) => {
            chunksDelivered++;
            args.onData({ choices: [{ delta: { content: "Hola " } }] });
            chunksDelivered++;
            args.onData({ choices: [{ delta: { content: "mundo" }, finish_reason: "stop" }] });
        },
    );
    const model = createBrowserModel();
    await model.load(files, "cpu", new AbortController().signal);
    try {
        const chunks: string[] = [];
        await assert.rejects(
            model.generate(prompt, controller.signal, (text) => {
                chunks.push(text);
                controller.abort();
            }),
            { name: "AbortError" },
        );
        assert.deepEqual(chunks, ["Hola "]);
        assert.equal(chunksDelivered, 1);
    } finally {
        await model.unload();
    }
});

for (const operation of ["unload", "replace"] as const) {
    test(`${operation} reports a browser model shutdown failure`, async (context) => {
        const model = createBrowserModel();
        const signal = new AbortController().signal;
        await model.load(files, "cpu", signal);
        const instances = FakeWllama.instances.length;
        const shutdownError = new Error("worker shutdown failed");
        context.mock.method(FakeWllama.prototype, "exit", async () => {
            throw shutdownError;
        });

        await assert.rejects(
            operation === "unload" ? model.unload() : model.load(files, "cpu", signal),
            (error) => error === shutdownError,
        );
        assert.equal(FakeWllama.instances.length, instances);
        assert.equal(model.isLoaded(), false);
    });
}

test("a failing exit during worker recovery clears the loaded model and reports the crash", async (context) => {
    context.mock.method(FakeWllama.prototype, "exit", async () => {
        throw new Error("worker already dead");
    });
    context.mock.method(FakeWllama.prototype, "createChatCompletion", async () => {
        throw new FakeWllamaRuntimeError("(ABORT)");
    });
    const model = createBrowserModel();
    await model.load(files, "cpu", new AbortController().signal);
    await assert.rejects(
        model.generate(prompt, new AbortController().signal, () => {}),
        /worker stopped/,
    );
    assert.equal(model.isLoaded(), false);
    context.mock.restoreAll();
    await model.load(files, "cpu", new AbortController().signal);
    assert.equal(model.isLoaded(), true);
    await model.unload();
});
