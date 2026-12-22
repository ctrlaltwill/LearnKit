# Privacy & Disclosures

LearnKit is local-first: no account is required, and nothing leaves your machine unless you enable an AI provider, TTS or an online image source.

- **Vault access.** LearnKit can read any vault file. It writes only what a feature needs: card blocks and anchors in notes you card, generated images, audio cache files and backups.
- **External requests** — made only at your request. Hosts LearnKit can contact:
  - **AI providers** (once configured, for Companion): `generativelanguage.googleapis.com`, `openrouter.ai`, `api.anthropic.com`, `api.openai.com`, `api.deepseek.com`, `api.x.ai`, `api.perplexity.ai`, or a custom OpenAI-compatible base URL you enter.
  - **Text to speech** (when you play audio): `texttospeech.googleapis.com`, `api.elevenlabs.io`.
  - **Circle flag images** in card text: `hatscripts.github.io` (cached in plugin data; a bundled fallback keeps cards working offline).
  - **Release notes and About page:** `api.github.com`, `raw.githubusercontent.com`, `cdn.jsdelivr.net`. The About page links to `github.com`, `buymeacoffee.com` and `linkedin.com` but does not fetch them.
- **Clipboard.** Read only on paste (Image Occlusion editor / card creator) and by the About page copy button. Never in the background.
- **Storage.** Settings, caches and preferences live in `data.json` via Obsidian's plugin data API — no `localStorage` / `sessionStorage`.
- **Embedded WASM.** Anki import/export uses SQLite compiled to WebAssembly (`sql.js`). Plugins may ship only `main.js`, `manifest.json` and `styles.css`, so the module and WASM are embedded in `main.js` and decoded at runtime (base64 + zlib). This is not obfuscation: the source is in this repository and CI builds the bundle.
- **AI content.** Companion sends only what a workflow needs (the note in question plus documented context). API keys are stored in `data.json`.
- **No telemetry, analytics, ads or tracking.**

## Accepted review warning

**"Plugin assembles domain names at runtime — split/join domain assembly."** LearnKit never imports Redux; the matching string comes from Redux Toolkit inside Recharts — Redux's random action-token generator (`Math.random().toString(36).substring(7).split("").join(".")`), which dots a random word, not a domain. No endpoint is assembled at runtime: every host above is a literal string in the source, except the custom base URL you enter yourself. Patching vendored code was deliberately avoided, since it would break on the next Recharts or Redux bump.
