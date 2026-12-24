export function createManifest(browser: "chrome" | "firefox", name: string, endpoints: URL[]) {
    const common = {
        name,
        version: "0.1.0",
        description: "Translate or respell selected text on a webpage with SAPO.",
        icons: { 128: "sapo-icon.png" },
        options_ui: { page: "models.html", open_in_tab: true },
    };
    const action = {
        default_popup: "popup.html",
        default_title: name,
        default_icon: "sapo-icon.png",
    };
    const permissions = ["activeTab", "contextMenus", "scripting", "storage"];
    const hosts = [...new Set(endpoints.map((url) => `${url.protocol}//${url.hostname}/*`))];
    const optionalHosts = ["http://*/*", "https://*/*"];
    const policy = "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none';";

    if (browser === "firefox") {
        // A persistent MV2 page keeps the GGUF worker alive after the manager closes.
        return {
            ...common,
            manifest_version: 2 as const,
            browser_specific_settings: {
                gecko: { id: "selection@sapo.surf", strict_min_version: "140.0" },
            },
            browser_action: action,
            background: { scripts: ["background.js"], persistent: true },
            permissions: [...permissions, ...hosts],
            optional_permissions: optionalHosts,
            content_security_policy: policy,
        };
    }

    return {
        ...common,
        manifest_version: 3 as const,
        minimum_chrome_version: "137",
        action,
        background: { service_worker: "background.js" },
        permissions: [...permissions, "offscreen"],
        host_permissions: hosts,
        optional_host_permissions: optionalHosts,
        content_security_policy: { extension_pages: policy },
    };
}
