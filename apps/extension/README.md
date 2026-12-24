# SAPO for Chrome and Firefox

From the repository root, use Node.js 24 and Bun 1.4.0. Choose the build for
your browser. Both output folders can coexist.

```sh
bun install --frozen-lockfile
bun run build:firefox
bun run build:extension  # Chrome
```

## Firefox

Open `about:debugging#/runtime/this-firefox` in Firefox 140 or later. Click
**Load Temporary Add-on…** and select `apps/extension/dist-firefox/manifest.json`.
Pin **SAPO (Local)** from the Extensions menu. Use **Reload** after rebuilding
and refresh the page you are testing. Load the add-on again after restarting Firefox.
Firefox uses a persistent Manifest V2 background page to host the local model.

## Chrome

Open `chrome://extensions` in Chrome 137 or later, turn on **Developer mode**,
and choose **Load unpacked**. Select the generated `apps/extension/dist` folder.
It appears as **SAPO (Local)**. Reload its card after rebuilding.

## Local smoke test without an account or model

1. Run `bun run demo:extension` and open <http://127.0.0.1:38431/> in the browser.
2. Open SAPO and choose **Set up Local AI**. Under **Settings → Local AI**, choose
   **Local server** and **Custom**. Enter `http://127.0.0.1:38431/v1`, leave the key
   blank, and click **Refresh models**. Grant access if prompted. Choose
   `sapo-demo` and click **Save server**.
3. Return to the popup home, choose **Use Local** if shown, and enable **Use on this tab**.
   The account check may be unavailable while the website is offline.
4. Select each sample sentence separately. **Highlight** keeps the original
   text. **Translate** and **Respell** both show the fixed reply “Local test passed.”
   Refresh to reset the page. Stop the demo with Ctrl+C and switch to a real
   server or GGUF model for actual inference.

## Use SAPO on a page

Open SAPO from the toolbar and turn on **Use on this tab** under **Quick Actions**.
Select readable text to open the selection popup and choose **Highlight**,
**Translate**, or **Respell**. Turn the switch off to hide the selection popup.
Existing highlights stay on the page. All three actions are also available under
**S A P O** in the browser's right-click menu when text is selected.
The extension handles non-overlapping passages in the main document of an
ordinary HTTP(S) page.

**Translate** and **Respell** run using the toolbar's **Defaults**. Use the
toggle under **Defaults** to switch between the two sets of options. In
**Respell**, turn on **Translate first** to choose a translation target
and the language for the respelling. Choose **Source** to respell in the original
language. The selection popup shows the translation preview. Click or tap a
highlight, or focus it and press Enter, to change its options and use the arrow
to run the operation again.
Those changes apply to that highlight. SAPO reuses completed results when
switching modes or options until the page is refreshed, navigated away from,
or closed.

## Account and local models

- **Online** uses the account signed in to the SAPO website in the same browser
  profile. The popup opens the website for sign-in and account management.
  The Online / Local switch appears after SAPO confirms an active Polyglot
  subscription. The existing Convex deployment checks access and quota.
- **Local** supports Translate, Respell, and Translate & Respell up to 2,000
  Unicode characters per request. SAPO uses it for guests and accounts without
  active Polyglot access. The popup shows the local model while access is checked.
- **Local server** uses the selected model's streaming Responses API. Configure
  the server in **Settings → Local AI**, grant the extension access to that origin,
  then choose a model or enter its ID. Optional API keys live in browser-session
  memory.
- **Browser model** uses a GGUF loaded from **Manage GGUF model** in the
  popup. Choose Automatic or CPU, load the model, and select **Use this model**.
  The model remains in memory after closing the settings page.
  Unload it in the manager to release its resources.

For local sign-in, run `bun run dev:web` from the repository root.
The build uses `VITE_CONVEX_SITE_URL` and `VITE_CONVEX_URL` from the environment
or the public values in `apps/web/.env.local`. Either standard Convex URL
supplies the matching companion URL for the same deployment.
Set `SAPO_EXTENSION_WEBSITE_URL` to the origin you want to sign in to.
It defaults to `http://127.0.0.1:3000`. For a hosted build,
set `SAPO_EXTENSION_WEBSITE_URL` to the hosted origin and use the same Convex
deployment URLs as the hosted website.

For Online, deploy the backend with Firefox origin support and add the exact
origin to `SAPO_EXTENSION_ORIGINS` on that Convex deployment. Keep existing
entries in the comma-separated list. Only translation and respelling accept these origins.

- Firefox uses `moz-extension://<Internal UUID>`. Copy the **Internal UUID** shown
  on the add-on card in `about:debugging` for the current profile. Check it again
  after reinstalling. The extension ID is a separate value.
- Chrome uses `chrome-extension://<extension-id>` from `chrome://extensions`.
