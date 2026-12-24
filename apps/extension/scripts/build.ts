import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { packageWllamaWorker } from "./wllama-build";

const root = new URL("../", import.meta.url);
const web = new URL("../../web/", import.meta.url);
const firefox = process.argv.includes("--firefox");
const output = new URL(firefox ? "./dist-firefox/" : "./dist/", root);
const webEnvironment = await readFile(new URL(".env.local", web), "utf8").catch(() => "");
const website = new URL(process.env.SAPO_EXTENSION_WEBSITE_URL ?? "http://127.0.0.1:3000");
const useEnvironment = process.env.VITE_CONVEX_SITE_URL || process.env.VITE_CONVEX_URL;

function convexSetting(name: "VITE_CONVEX_SITE_URL" | "VITE_CONVEX_URL") {
    const value = useEnvironment
        ? process.env[name]
        : webEnvironment.match(new RegExp(`^${name}\\s*=\\s*["']?([^\\s"'#]+)`, "m"))?.[1];
    return value ? new URL(value) : undefined;
}

function pairedConvexUrl(url: URL | undefined, kind: "cloud" | "site") {
    const suffix = `.convex.${kind}`;
    if (!url?.hostname.endsWith(suffix)) return undefined;
    const deployment = url.hostname.slice(0, -suffix.length);
    return new URL(`https://${deployment}.convex.${kind === "site" ? "cloud" : "site"}`);
}

const configuredSite = convexSetting("VITE_CONVEX_SITE_URL");
const configuredApi = convexSetting("VITE_CONVEX_URL");
const expectedApi = pairedConvexUrl(configuredSite, "site");
if (
    expectedApi &&
    configuredApi?.hostname.endsWith(".convex.cloud") &&
    configuredApi.hostname !== expectedApi.hostname
) {
    throw new Error(
        "VITE_CONVEX_URL and VITE_CONVEX_SITE_URL must use the same Convex deployment.",
    );
}
const convexSite = configuredSite ?? pairedConvexUrl(configuredApi, "cloud");
const convex = configuredApi ?? expectedApi;

function isLoopback(url: URL) {
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

function webOrigin(url: URL) {
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url))) {
        throw new Error("Extension endpoints require HTTPS or a loopback address.");
    }
    return url.origin;
}

const websiteOrigin = webOrigin(website);
const convexSiteOrigin = convexSite ? webOrigin(convexSite) : null;
const convexOrigin = convex ? webOrigin(convex) : null;
const extensionName = isLoopback(website) ? "SAPO (Local)" : "SAPO";
const hostPermission = (url: URL) => `${url.protocol}//${url.hostname}/*`;
const action = {
    default_popup: "popup.html",
    default_title: extensionName,
    default_icon: "sapo-icon.png",
};
const permissions = ["activeTab", "contextMenus", "scripting", "storage"];
const hosts = [
    ...new Set(
        [website, ...(convexSite && convex ? [convexSite, convex] : [])].map(hostPermission),
    ),
];
const optionalHosts = ["http://*/*", "https://*/*"];
const policy = "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none';";
const manifest = {
    name: extensionName,
    version: "0.1.0",
    description: "Translate or respell selected text on a webpage with SAPO.",
    icons: { 128: "sapo-icon.png" },
    options_ui: { page: "models.html", open_in_tab: true },
    ...(firefox
        ? {
              // Firefox MV2 supports a persistent page for the in-memory GGUF worker.
              manifest_version: 2,
              browser_specific_settings: {
                  gecko: { id: "selection@sapo.surf", strict_min_version: "140.0" },
              },
              browser_action: action,
              background: { scripts: ["background.js"], persistent: true },
              permissions: [...permissions, ...hosts],
              optional_permissions: optionalHosts,
              content_security_policy: policy,
          }
        : {
              manifest_version: 3,
              minimum_chrome_version: "137",
              action,
              background: { service_worker: "background.js" },
              permissions: [...permissions, "offscreen"],
              host_permissions: hosts,
              optional_host_permissions: optionalHosts,
              content_security_policy: { extension_pages: policy },
          }),
};

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const localWorker = await packageWllamaWorker();
const build = await Bun.build({
    plugins: [localWorker.plugin],
    entrypoints: ["background", "content", "popup", "models", "offscreen"].map((name) =>
        fileURLToPath(new URL(`./src/${name}/index.ts`, root)),
    ),
    outdir: fileURLToPath(output),
    naming: "[dir].js",
    format: "iife",
    target: "browser",
    env: "disable",
    loader: { ".css": "text" },
    minify: { syntax: true, whitespace: true },
    define: {
        ...(firefox ? { chrome: "browser", "globalThis.chrome": "globalThis.browser" } : {}),
        SAPO_FIREFOX: JSON.stringify(firefox),
        SAPO_WEBSITE_ORIGIN: JSON.stringify(websiteOrigin),
        SAPO_CONVEX_SITE_ORIGIN: JSON.stringify(convexSiteOrigin),
        SAPO_CONVEX_ORIGIN: JSON.stringify(convexOrigin),
    },
});
if (!build.success) throw new Error(build.logs.join("\n"));

const staticAssets: [source: string, destination: string][] = [
    ["./src/popup/popup.html", "popup.html"],
    ["./src/models/models.html", "models.html"],
    ["./src/offscreen/offscreen.html", "offscreen.html"],
    ["./src/styles/tokens.css", "tokens.css"],
    ["./src/styles/ui.css", "ui.css"],
    ["./src/styles/content.css", "content.css"],
];

await Promise.all([
    writeFile(new URL("manifest.json", output), JSON.stringify(manifest, null, 4) + "\n"),
    ...staticAssets.map(([source, destination]) =>
        cp(new URL(source, root), new URL(destination, output)),
    ),
    writeFile(new URL("wllama-worker.js", output), localWorker.worker),
    cp(new URL("public/pwa/icons/app-192.png", web), new URL("sapo-icon.png", output)),
    cp(new URL("public/fonts/tinos/Tinos-Regular.woff2", web), new URL("Tinos.woff2", output)),
    cp(new URL("public/fonts/tinos/Tinos-Bold.woff2", web), new URL("Tinos-Bold.woff2", output)),
    cp(new URL("public/fonts/tinos/LICENSE.txt", web), new URL("Tinos-LICENSE.txt", output)),
    cp(
        Bun.resolveSync("@wllama/wllama/esm/wasm/wllama.wasm", import.meta.dir),
        new URL("wllama.wasm", output),
    ),
    cp(
        Bun.resolveSync("@wllama/wllama/LICENCE", import.meta.dir),
        new URL("wllama-LICENCE.txt", output),
    ),
]);
console.log(`Built ${firefox ? "Firefox" : "Chrome"} extension at ${fileURLToPath(output)}`);
console.log(`Sign-in website: ${websiteOrigin}`);
if (!convexSiteOrigin || !convexOrigin)
    console.log("Set VITE_CONVEX_SITE_URL and VITE_CONVEX_URL to enable online mode.");
