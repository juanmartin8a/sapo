import assert from "node:assert/strict";
import { test } from "node:test";
import { createManifest } from "../scripts/manifest.ts";

const endpoints = [
    new URL("http://127.0.0.1:3000"),
    new URL("http://127.0.0.1:3210"),
    new URL("https://example.convex.site"),
];
const hosts = ["http://127.0.0.1/*", "https://example.convex.site/*"];
const optionalHosts = ["http://*/*", "https://*/*"];

test("Firefox runs a persistent page and requests additional server hosts on demand", () => {
    const manifest = createManifest("firefox", "SAPO", endpoints);
    assert.equal(manifest.manifest_version, 2);
    assert.deepEqual(manifest.background, { scripts: ["background.js"], persistent: true });
    assert.equal(manifest.browser_action.default_popup, "popup.html");
    assert.ok(!("action" in manifest));
    assert.ok(!("host_permissions" in manifest));
    assert.deepEqual(manifest.permissions, [
        "activeTab",
        "contextMenus",
        "scripting",
        "storage",
        ...hosts,
    ]);
    assert.deepEqual(manifest.optional_permissions, optionalHosts);
    assert.equal(typeof manifest.content_security_policy, "string");
});

test("Chrome keeps the MV3 worker, offscreen permission and separate host grants", () => {
    const manifest = createManifest("chrome", "SAPO", endpoints);
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.background, { service_worker: "background.js" });
    assert.equal(manifest.action.default_popup, "popup.html");
    assert.ok(!("browser_action" in manifest));
    assert.ok(manifest.permissions.includes("offscreen"));
    assert.deepEqual(manifest.host_permissions, hosts);
    assert.deepEqual(manifest.optional_host_permissions, optionalHosts);
    assert.equal(typeof manifest.content_security_policy, "object");
});
