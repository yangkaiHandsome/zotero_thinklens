# Changelog

## 1.0.3 (2026-12-22)

- Update the plugin name and description to highlight PDF translation and bilingual reading. No changes to permissions or translation behavior.

## 1.0.2 (2026-12-21)

- Try three PDF page translations without signing in, then register or sign in to continue.

- Ask before duplicate checks and PDF uploads. Use a generic filename and make metadata and folder sharing optional.
- Encrypt cached translations per service and account. Offer to remove legacy plaintext caches on startup.

## 1.0.1 (2026-12-20)

- Wait for the PDF reader to finish loading before extracting text. This prevents a newly opened PDF from being mistaken for a scanned page.
- Allow cancellation while waiting for the document and clarify the retry message.

## 1.0.0 (2026-12-20)

Tested on macOS. The manifest allows Zotero 7.0–10.0.x. Windows, Linux and individual major versions have not all been verified.

- Translate PDF pages side by side in the Zotero reader, with layout and text modes, local caching and selected-text explanations.
- Connect through browser authorization or a personal access token. Remote API servers require HTTPS. Local development supports HTTP on loopback addresses.
- Send one paper at a time to ThinkLens Web, check for duplicates and optionally mirror collection paths.
- Pull knowledge cards and annotations into child notes with local edit protection.
- Package the client with privacy information, dependency notices and a SHA-256 verified Zotero update manifest.
