# LearnKit

![GitHub Release](https://img.shields.io/github/v/release/ctrlaltwill/LearnKit)
[![GitHub issues](https://img.shields.io/github/issues/ctrlaltwill/LearnKit)](https://github.com/ctrlaltwill/LearnKit/issues)
![GitHub Downloads (all assets, all releases)](https://img.shields.io/github/downloads/ctrlaltwill/LearnKit/total)
[![CI](https://github.com/ctrlaltwill/LearnKit/actions/workflows/ci.yml/badge.svg)](https://github.com/ctrlaltwill/LearnKit/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-astro%2Fstarlight-blue)](https://ctrlaltwill.github.io/LearnKit/)

![LearnKit Banner One - Welcome](site/branding/Banner%20One%20-%20Welcome.png)

LearnKit helps you remember what you write. Flashcards, note review, tests and AI study tools live inside Obsidian, so your vault is somewhere you actively learn — not just store information.

Obsidian is great for capturing knowledge. LearnKit is built for retaining it: one workflow for notes, review and long-term retention, without leaving your vault.

## Install

- **Community Plugins:** Obsidian → Settings → Community Plugins → Browse → search **LearnKit** → Install → Enable.
- **Manual:** download `main.js`, `styles.css` and `manifest.json` from [Releases](https://github.com/ctrlaltwill/LearnKit/releases) into `<Vault folder>/.obsidian/plugins/learnkit/`, then enable LearnKit in Settings → Community Plugins.

[Documentation](https://ctrlaltwill.github.io/LearnKit/) · [Discussions](https://github.com/ctrlaltwill/LearnKit/discussions) · [Contributing](CONTRIBUTING.md) · Built-in guide inside Obsidian

## Features

- **FSRS scheduling** — adaptive spaced repetition so every review counts.
- **Rich flashcard types** — cloze, basic, reversed, multiple choice, image occlusion and more.
- **Text-to-speech & audio** — built-in playback for language learning and listening practice.
- **Study analytics** — charts, heatmaps and retention trends at a glance.
- **Markdown-first** — flashcards live inside your notes, linked to the knowledge they came from.
- **Reading view customisation** — clean, distraction-free notes while studying.
- **Note review mode** — spaced repetition for your notes, not just flashcards.
- **Study coach** — personalised study plans and coaching for your exams.
- **Test mode** — AI-generated quizzes straight from your notes.

### Companion — AI learning assistant

Companion works directly with the notes you already have:

- **Ask anything** — answers grounded in the note you're reading.
- **Generate flashcards and tests** — turn any note into study-ready material.
- **Review and improve** — targeted feedback that makes notes clearer and more complete.
- **Edit with AI** — rewrite, restructure and refine notes in place.

## Feature highlights

![LearnKit Banner Two - Rich Flashcard Types](site/branding/Banner%20Two%20-%20Rich%20Card%20Types.png)
![LearnKit Banner Three - FSRS Algorithm](site/branding/Banner%20Three%20-%20FSRS%20Algorithm.png)
![LearnKit Banner Four - Meet Companion](site/branding/Banner%20Four%20-%20Meet%20Companion.png)
![LearnKit Banner Six - Reminders & Gatekeeper](site/branding/Banner%20Six%20-%20Reminders%20%26%20Gatekeeper.png)
![LearnKit Banner Seven - Card Creation](site/branding/Banner%20Seven%20-%20Card%20Creation.png)
![LearnKit Banner Five - Audio Functionality](site/branding/Banner%20Five%20-%20Audio%20Functionality.png)
![LearnKit Banner Eight - Data Analysis](site/branding/Banner%20Eight%20-%20Data%20Analysis.png)
![LearnKit Banner Nine - Anki Compatibility](site/branding/Banner%20Nine%20-%20Anki%20Compatibility.png)

## FAQ

- **Does it work with my existing notes?** Yes — point it at notes you already have and turn them into flashcards, reviews and tests.
- **Anki compatibility?** Import and export are supported (decks, media and scheduling data where supported). Image Occlusion cards are skipped on import and not exported.
- **Mobile?** Yes, not desktop-only, though some workflows are better on larger screens.
- **Is AI required?** No — AI is optional; the core study workflow works without any model provider.
- **Is it free?** Yes, free and open source. Companion has no subscription, but external model providers may charge for their API.
- **How does Companion work?** Bring your own API key — no markups. Supports Google, OpenRouter, Anthropic, OpenAI, DeepSeek, xAI, Perplexity and custom OpenAI-compatible endpoints.
- **Can Companion read my whole vault?** No. It receives only the note content a workflow sends (plus documented context such as linked notes or attachments, depending on feature and settings).
- **Do all models support every feature?** No — capability varies. Free models are a good start; premium models handle demanding tasks such as attachments better. See the [Companion Model Compatibility](https://ctrlaltwill.github.io/LearnKit/Companion-Model-Compatibility/) table (PRs to update it welcome).
- **Planned for Companion?** Agentic note editing already ships alongside chat, flashcard and test generation; custom skills are planned.
- **Found a Companion issue?** [File an AI issue report](https://github.com/ctrlaltwill/LearnKit/issues/new?template=ai_issue.yml) so problematic models and providers can be tracked.

## Privacy

LearnKit works offline. It has no accounts, analytics or telemetry, and only connects to the internet if you turn on AI, text-to-speech or flag images.

It can read any file in the vault. It writes flashcard blocks into notes you add cards to, plus generated images, audio cache files and backups. Settings are stored in the plugin's `data.json`.

Full declarations are in [PRIVACY.md](PRIVACY.md).

## License & Credits

MIT — see [LICENSE.md](LICENSE.md). Third-party attributions in [NOTICES.md](NOTICES.md).

FSRS scheduling uses FSRS-6 via [open-spaced-repetition/ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs). Circle Flags assets from [HatScripts/circle-flags](https://github.com/HatScripts/circle-flags) (MIT). Thanks to all contributors, especially [sevenRevy](https://github.com/sevenRevy).

LearnKit is open source and always free. Your notes, your data, your control — no paywalls, no lock-in.
