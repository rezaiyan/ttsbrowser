# TTS Browser

A minimal web app that fetches any article by URL and reads it aloud using on-device text-to-speech. No cloud APIs, no tracking — everything runs locally or on your own server.

**Live demo:** https://ttsbrowser.alirezaiyan.com

![TTS Browser screenshot](docs/screenshot.png)

## Features

- Paste any article URL → article text is extracted server-side via [Readability](https://github.com/mozilla/readability)
- On-device TTS via [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (KittenTTS nano, 8 voices, ~25 MB model)
- Chunk-based playback with 2-chunk prefetch — audio starts in seconds, not minutes
- Seekable progress bar — click or drag to jump anywhere in the article
- Real-time speed control (0.75× – 1.5×) without restarting playback
- Paragraph highlighting scrolls with the current position
- No framework, no build step — single `index.html` + `server.js`

## Requirements

- **Node.js 18+**
- **Linux x64** or **macOS** (sherpa-onnx ships pre-built binaries for both)

## Quick start

```bash
git clone https://github.com/rezaiyan/ttsbrowser
cd ttsbrowser
npm install

# Download the TTS model (~25 MB)
mkdir -p models && cd models
wget https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kitten-nano-en-v0_1-fp16.tar.bz2
tar xf kitten-nano-en-v0_1-fp16.tar.bz2
rm kitten-nano-en-v0_1-fp16.tar.bz2
cd ..

# Start the server
npm start
# Open http://localhost:3000
```

## Deployment (VPS + Nginx)

A deploy script is included that rsyncs files, installs deps, downloads the model if missing, and (re)starts the process with PM2.

```bash
# One-time: set VPS_HOST in ~/ali.sh, or pass directly
./scripts/deploy.sh user@your-server

# Check logs
ssh user@your-server 'pm2 logs ttsbrowser'
```

Then point Nginx at port 3000 and issue a TLS cert:

```bash
# Copy nginx.conf to /etc/nginx/sites-available/ttsbrowser
sudo certbot --nginx -d yourdomain.com
```

See [`nginx.conf`](nginx.conf) for the full config.

## API

### `POST /api/fetch`

Extract article from a URL.

```json
// Request
{ "url": "https://example.com/article" }

// Response
{
  "title": "Article Title",
  "author": "Author Name",
  "textContent": "Clean article text...",
  "wordCount": 1234,
  "readingTimeSecs": 370
}
```

### `POST /api/tts`

Synthesise a short text segment. Returns `audio/wav`.

```json
// Request
{ "text": "Hello world.", "speed": 1.0, "voice": 0 }
```

`voice` is 0–7 (KittenTTS has 8 voices). `speed` is 0.5–2.0.

## Project structure

```
ttsbrowser/
├── server.js          # Express API + static file server
├── public/
│   └── index.html     # Single-page UI (vanilla JS, no build step)
├── models/            # TTS model files — downloaded at setup, not in repo
├── scripts/
│   └── deploy.sh      # VPS deploy helper
├── nginx.conf         # Nginx reverse-proxy config
└── package.json
```

## Tech stack

| Layer | Library |
|---|---|
| Server | [Express 4](https://expressjs.com) |
| Article extraction | [@mozilla/readability](https://github.com/mozilla/readability) + [jsdom](https://github.com/jsdom/jsdom) |
| HTTP fetch (TLS-tolerant) | [undici](https://github.com/nodejs/undici) |
| TTS engine | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) |
| TTS model | [KittenTTS nano en v0.1 fp16](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) |

## License

MIT — see [LICENSE](LICENSE).
