# Twitter to Obsidian

Chrome extension that saves tweets, threads, comments, and images into an Obsidian vault as Markdown.

## Setup

1. Enable Obsidian Local REST API.
2. Turn on the non-crypto HTTP server on port `27123`.
3. Load this folder as an unpacked Chrome extension.
4. Open `popup.html` via the extension popup and save:
   - API key
   - Vault save folder
   - Optional image folder
   - Optional category tags

## How it works

- `content.js` extracts tweet data from the current X/Twitter page.
- `popup.js` handles config, save dialog, and save orchestration.
- `background.js` writes Markdown and media into Obsidian through the Local REST API.

## Notes

- Saved notes include frontmatter, tweet text, media links, and optional comments.
- Thread saves use the first tweet as the note name and include the rest of the thread in the same file.
- Image paths are stored relative to the note path when possible.

## Known limits

- X/Twitter DOM changes can break extraction.
- Comment/thread detection is heuristic, not guaranteed.
- The app depends on Obsidian Local REST API being reachable at `http://127.0.0.1:27123`.
