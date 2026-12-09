interface BunPluginBuilder {
    onLoad(
        options: { filter: RegExp },
        callback: () => { contents: string; loader: "js" | "ts" | "text" },
    ): void;
}

interface BunPlugin {
    name: string;
    setup(build: BunPluginBuilder): void;
}

interface BunBuildOptions {
    entrypoints: string[];
    outdir: string;
    naming?: string;
    format?: "esm" | "cjs" | "iife";
    target?: "browser" | "bun" | "node";
    env?: "inline" | "disable" | `${string}*`;
    minify?: boolean | { whitespace?: boolean; identifiers?: boolean; syntax?: boolean };
    define?: Record<string, string>;
    loader?: Record<string, "js" | "ts" | "text" | "file">;
    plugins?: BunPlugin[];
}

declare const Bun: {
    build(options: BunBuildOptions): Promise<{ success: boolean; logs: unknown[] }>;
    resolveSync(specifier: string, parent: string): string;
};

interface ImportMeta {
    dir: string;
}
