# Local translation and respelling

The website and `/pwa/` use the same settings and model controls. Configure a
server or import a GGUF under **Settings → Local AI**, then select **Local** in the
translator. Local mode supports **Translate**, **Respell**, and **Translate & Respell**
without a SAPO account. Guests and signed-in users without an active subscription
use Local. Online mode requires an active Polyglot subscription.

On the website, open the Online/Local dropdown beside Translate and Respell to
switch providers, select a model, and refresh or load it. These controls appear
in a compact panel with separate rows. The PWA keeps them in its sidebar.

Local model configuration has its own page at `/settings/local-ai/` on the
website and `/pwa/settings/local-ai/` in the PWA. Both Settings → Local AI
and the translator’s Manage Local AI (website) or Manage models (PWA) link open it.
Returning to Settings or the translator keeps session-only API keys and imported
models available.

## Local servers

The browser calls the configured server directly. There is no backend proxy.
Presets cover Ollama, LM Studio, llama.app, and llama.cpp; Custom accepts another
HTTP(S) API base URL. The base URL includes `/v1` (or the equivalent API prefix).

- Model discovery uses `GET /models`. Only the server's advertised models appear;
  a manual model ID is available for servers that do not enumerate every model.
- Local operations use stateless, streaming `POST /responses` with `store: false`.
  The site displays answer text from the configured server. A failed request
  surfaces an error in the translator.
- Start the server, allow the SAPO website's exact origin in its CORS settings,
  and grant browser local-network permission when prompted. Ollama uses
  `OLLAMA_ORIGINS`; LM Studio exposes an Enable CORS setting.
- An optional bearer token stays in memory. Changing the server clears it.
- `localhost` means the device running the browser. Connecting a phone to a
  computer's server requires a reachable address and browser-compatible server
  configuration. HTTP LAN endpoints may be blocked by HTTPS browser policies.
- Local servers can expose cloud-backed models. Users must select a downloaded
  model to keep inference on their device; SAPO does not infer locality from a
  server's model ID.

## Browser models

wllama 3.13.0 is dynamically imported only when loading a model. Its pinned WASM
and compatibility-worker assets are bundled and served by SAPO, without CDN
requests. Inference runs in wllama's worker. Its JavaScript chat binding receives
the same prompts as the server's Responses request.

Import one instruction-tuned GGUF, or all standard numbered GGUF shards of one
model. Each file must be smaller than 2 GiB. Validate file signatures and shard
completeness before starting the runtime. Users can import several models and
select among them, but only one is loaded at a time. Unsupported architectures,
quantizations, or memory requirements can still prevent loading.

Automatic acceleration uses WebGPU when available; CPU can be selected explicitly.
The WASM CPU path uses one thread, so these pages do not require COOP/COEP headers
that would change the site's auth and popup behavior. Safari/Firefox use wllama's
compatibility runtime when necessary. Performance and output quality vary by
hardware and model.

Local input is limited to 2,000 Unicode characters. Both paths request at most
4,096 output tokens. The browser runtime uses an 8,192-token context and disables
context shifting. A cut-short output is reported as an error. Each inference
stage has a 10-minute deadline.

Loading, generation, and unloading are serialized. Stop aborts generation;
changes of provider/model cancel the active request and discard stale output.
Cancellation during model initialization terminates the candidate worker.
Initialization failures and a five-minute loading deadline release its resources.
A worker crash or generation deadline unloads the failed runtime so the model can
be loaded again. Leaving the translator layout disposes the runtime. Settings
navigation within that layout preserves the loaded model.

## Respelling prompts and language selection

The local prompt treats the user message as source text and asks for a plain-text
pronunciation guide in the target language’s writing system. It uses examples of
sound mapping, stress, and script conventions. Plain text lets both runtimes
stream the guide through their standard output interfaces.

**Translate first** displays the translation preview, then respells the completed
translation in the selected **Respell language**. **Source** chooses the original
input language. With **Auto-detect** and **Source** together, the first stage
returns JSON with the translation and original language. SAPO validates that
result before displaying the preview and starting respelling. Select a source or
respelling language if the model cannot identify a supported source language.

## Storage and offline behavior

Only validated settings are persisted in `sapo.local-models.v1`, shared by the web
and PWA on the same origin. API keys, file handles/bytes, input, and output are
never persisted. Imported files must be selected again after a page reload.

Once a browser model is loaded, translation and respelling can run offline
while the page stays open. Server mode works while the configured server remains
reachable. The PWA retains its existing static offline landing page; this feature
does not cache authenticated HTML or make a fresh offline launch load the full
translator.

## Verification

`bun run --filter @sapo/web test` covers SSE framing, Unicode, errors, cancellation,
no-account routing, model discovery races, validated persistence, file validation,
and late browser model loads. `bun run build:web` and `verify:build` check deployed
assets, SSR, route namespaces, and existing public content.

With Ollama's downloaded `gemma4:e4b`, an English-to-Spanish Respell check
produced “Jelóu, mai frend!” for “Hello, my friend!” In Translate & Respell with
Auto-detect, English, and Source, “Nos vemos mañana.” produced the preview
“See you tomorrow.” and the guide “Sí yu tumóro.”

For manual checks, exercise both `/` and `/pwa/` while signed out: discover/select a
server model, use Respell with and without Translate first, stop and repeat,
change providers, and import and load a GGUF. Return from Settings, run the
browser model with the network disabled, unload it, and reload the page. Confirm
that reload retains settings and clears keys and imported models.
