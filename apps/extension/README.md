# SAPO for Chrome

For local development, run `bun run dev:web` from the repository root. In a
second terminal, build the extension with Node.js 24 and Bun 1.4.0.

```sh
bun install --frozen-lockfile
bun run build:extension
```

Open `chrome://extensions` in Chrome 137 or later, turn on **Developer mode**,
and choose **Load unpacked**. Select the generated `apps/extension/dist` folder.
It appears as **SAPO (Local)**. Reload its card after rebuilding.

## Use SAPO on a page

Open SAPO from the toolbar and choose **Use on this tab**. Select readable text
in the main page and choose **Translate** or **Respell**. You can also start
from Chrome's right-click menu after selecting text. The extension handles
non-overlapping passages in the main document of an ordinary HTTP(S) page.

Hover a highlight to see the available versions. You can also click or tap it,
or focus the highlighted text and press Enter. The other operation runs on the
original text. Each completed result is reused for that passage until the page
is refreshed, navigated away from, or closed. Changing languages applies to new
results. Only your preferences are stored across sessions.

## Account and local models

- **Online** uses the account signed in to the SAPO website in the same Chrome
  profile. The popup opens the website for sign-in and account management.
  Online requests use the existing Convex deployment for access and quota.
- **Local server** uses the selected model's streaming Responses API. Configure
  the server in **Settings → Local AI**, grant Chrome access to that origin,
  then choose a model or enter its ID. Optional API keys live in browser-session
  memory. Local translation works while signed out.
- **Browser model** uses a GGUF loaded from **Manage GGUF model** in the
  popup. Choose Automatic or CPU, load the model, and select **Use for
  translation**. The model remains in memory after closing the settings page.
  Unload it in the manager to release its resources.
- Respelling uses **Online**. When **Local** is selected, switch to **Online**
  before requesting a new respelling.

The build uses `VITE_CONVEX_SITE_URL` from the environment or the public value
in `apps/web/.env.local`. Set `SAPO_EXTENSION_WEBSITE_URL` to the origin you
want to sign in to. It defaults to `http://127.0.0.1:3000`. For a hosted build,
set `SAPO_EXTENSION_WEBSITE_URL` to the hosted origin and `VITE_CONVEX_SITE_URL`
to the same Convex deployment the hosted website uses.

On that Convex deployment, include `chrome-extension://<extension-id>` in
`SAPO_EXTENSION_ORIGINS` for Online. Use the ID shown in `chrome://extensions`
and preserve any other entries in the comma-separated list.
