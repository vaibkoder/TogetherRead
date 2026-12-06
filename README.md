# TogetherRead

A private reading room for two people. Upload DRM-free EPUBs, read the same book together with synchronised page turns, or read alone and see where the other person is up to. Look up words in a built-in offline dictionary, save passages with notes, and leave each other voice notes.

It runs as a single Cloudflare Worker with one R2 bucket, protected by a shared password. There are no third-party APIs, no accounts and no tracking.

## Features

- **Together or solo.** Choose a book together and either reader can turn the shared page. Simultaneous turns are reconciled so the page never jumps twice. Solo reading keeps separate bookmarks, and each reader can see the other's latest position.
- **Comfortable reading.** Tap the right or left third of the screen to turn the page, or the centre to show the controls. Arrow keys and Page Up/Down work too. Text is split into stable passages, so different font sizes never skip text.
- **Search and contents.** Exact word or phrase search, with optional case matching, jumps to highlighted results. Back and Forward history works across jumps.
- **Dictionary.** Right-click a word, or select it on mobile, to define it. Definitions come from the bundled WordNet 3.0 dataset (about 151,000 entries) stored in your own bucket. Saved words show dotted underlines where they were found.
- **Saved passages and notes.** Select text to save a passage with an optional note. Both readers can open the highlights.
- **Voice notes.** Record, label and replay audio on saved words and phrases (up to 3 minutes, or upload M4A/MP3/WAV/WebM/Ogg up to 10 MB). "Add *language* word" records a word in your own voice straight from the page. The language is configurable (see below).
- **Presence.** See whether the other reader is away, around the app, or in the same book.
- **Reading sessions.** Ending a session shows a small celebration card with reading time, page turns and words read. You can share it, copy it as text or download it as a PNG.

## Requirements

- Node.js 22 or newer
- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account with R2 enabled (only needed to deploy, not for local development)

## Run it locally

```sh
npm ci
cp .dev.vars.example .dev.vars        # then edit APP_PASSWORD
npm run build
node scripts/install-dictionary.mjs --local
npm run dev
```

Open the local URL Wrangler prints, sign in with your password, choose a reader, and upload an EPUB from the shelf.

## Deploy your own copy

1. Sign in to Cloudflare:
   ```sh
   npx wrangler@4 login
   ```
2. In `wrangler.jsonc`, set your own Worker `name` and R2 `bucket_name`.
3. Create the bucket and upload the dictionary:
   ```sh
   npx wrangler@4 r2 bucket create <your-bucket-name>
   node scripts/install-dictionary.mjs --remote
   ```
4. Deploy, then set the shared password at the secure prompt:
   ```sh
   npm run deploy
   npx wrangler@4 secret put APP_PASSWORD
   ```
5. Open the `*.workers.dev` URL, sign in, and add your books.

Share the URL and password only with the person you read with. The password is checked on the server and never included in the browser bundle.

## Customise

| What | Where |
|---|---|
| Reader names | In the app: each reader sets their own name from the profile link in the footer. The defaults are "Reader 1" and "Reader 2". |
| Voice-note language | `src/voice-language.js`: set `name` (the on-screen label) and `code` (the BCP 47 tag), then rebuild. |
| Bookshelf categories | `src/library.js` (`BOOK_CATEGORIES`) |
| Look and feel | `src/styles.css` |

## How it works

- React, bundled with esbuild into a single Cloudflare Worker ES module (`dist/server/index.js`). The Worker serves the app and the authenticated API.
- One R2 bucket, bound as `BUCKET`, stores the EPUBs, parsed passages, shared room data, presence and voice recordings. Room updates use conditional ETag writes so neither reader's changes overwrite the other's.
- Logins use a signed, HttpOnly cookie (renewed during use, lasting up to the browser's 400-day limit), and password attempts are rate limited. "Lock" clears the login on that browser.
- Book contents are rendered as text, never as executed HTML. Illustrations, embedded fonts and publisher layouts are not reproduced.
- Dictation uses the browser's SpeechRecognition where available, and the browser or device speech service may process that audio. Recorded voice notes are never transcribed.

## Development

```sh
npm run build
npm test
```

The tests cover authentication, simultaneous navigation, solo progress, concurrent notes, the dictionary, presence, EPUB parsing, annotations, reading sessions, and voice-note storage and playback.

To regenerate the dictionary, download the archive from the URL in `scripts/prepare-dictionary.py`, then run `python3 scripts/prepare-dictionary.py <archive.zip>`. The script checks the archive's checksum first.

## Licences

- App code: MIT. See [LICENSE](LICENSE).
- Dictionary data: WordNet 3.0 © Princeton University, used under the WordNet licence. The licence ships in `src/wordnet-license.txt`, is embedded in every dictionary section, and is served at `/dictionary-license`.
- Books are not included. Only upload EPUBs you have the right to read. Public-domain sources such as [Standard Ebooks](https://standardebooks.org) and [Project Gutenberg](https://www.gutenberg.org) work well.
