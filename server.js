import express from 'express';
import { createRequire } from 'module';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { tmpdir } from 'os';
import { join } from 'path';
import { unlink } from 'fs/promises';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { Agent, fetch as undiciFetch } from 'undici';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Set LD_LIBRARY_PATH for sherpa-onnx native binaries (Linux)
if (process.platform === 'linux') {
  const sherpaLib = join(__dirname, 'node_modules', 'sherpa-onnx-linux-x64');
  process.env.LD_LIBRARY_PATH = [sherpaLib, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
}

const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx');

// Undici agent that tolerates incomplete TLS certificate chains (common on many sites)
const fetchAgent = new Agent({ connect: { rejectUnauthorized: false } });

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(join(__dirname, 'public')));

// ---------------------------------------------------------------------------
// TTS initialisation (lazy — only on first request)
// ---------------------------------------------------------------------------
let tts = null;

function getTts() {
  if (tts) return tts;

  const modelDir = join(__dirname, 'models', 'kitten-nano-en-v0_1-fp16');
  if (!existsSync(modelDir)) {
    throw new Error(`TTS model not found at ${modelDir}. Run the setup script first.`);
  }

  const config = {
    offlineTtsModelConfig: {
      offlineTtsKittenModelConfig: {
        model: join(modelDir, 'model.fp16.onnx'),
        voices: join(modelDir, 'voices.bin'),
        tokens: join(modelDir, 'tokens.txt'),
        dataDir: join(modelDir, 'espeak-ng-data'),
      },
      numThreads: 1,
      debug: false,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  };

  tts = sherpa.createOfflineTts(config);
  console.log('TTS engine initialised — sample rate:', tts.sampleRate);
  return tts;
}

// ---------------------------------------------------------------------------
// Text cleaning
// ---------------------------------------------------------------------------
/**
 * Extract clean readable text from Readability's content HTML.
 * Works paragraph-by-paragraph so filters are precise instead of
 * operating on one collapsed blob.
 */
function extractCleanText(contentHtml) {
  const dom = new JSDOM(contentHtml);
  const doc = dom.window.document;

  // Collect block-level text nodes in reading order
  const blocks = Array.from(
    doc.querySelectorAll('p, h1, h2, h3, h4, h5, blockquote')
  );

  return blocks
    .map(el => el.textContent.replace(/\s+/g, ' ').trim())
    .filter(text => {
      if (!text) return false;
      // Drop short fragments — buttons, labels, breadcrumbs
      if (text.length < 40) return false;
      // Drop lines with no spaces (concatenated tokens / code without whitespace)
      if (!text.includes(' ')) return false;
      // Drop mostly-non-alphabetic (code, symbol-heavy lines)
      const alpha = (text.match(/[a-zA-Z]/g) || []).length;
      if (alpha / text.length < 0.5) return false;
      // Drop code-like lines: high density of programming symbols
      const symbols = (text.match(/[{}[\]();=<>|&]/g) || []).length;
      if (symbols / text.length > 0.08) return false;
      // Drop lines starting with code comment markers or language keywords
      if (/^\s*(\/\/|\/\*|\*\s|#!|import |export |const |let |var |function |class |def |return )/.test(text)) return false;
      // Drop bare URLs
      if (/^https?:\/\/\S+$/.test(text)) return false;
      // Drop UI / paywall / newsletter noise
      if (/\b(in your inbox|sign in|log in|sign up|for free to|join \w+ for free|newsletter|follow us|share this|read more|click here|press enter|cookie policy|privacy policy|terms of service|accept all)\b/i.test(text)) return false;
      return true;
    })
    // Deduplicate adjacent identical paragraphs
    .filter((text, i, arr) => i === 0 || text !== arr[i - 1])
    .join('\n\n');
}

// ---------------------------------------------------------------------------
// POST /api/fetch — extract article from URL
// ---------------------------------------------------------------------------
app.post('/api/fetch', async (req, res) => {
  const { url } = req.body;
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'url is required' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  try {
    const response = await undiciFetch(parsedUrl.href, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(15_000),
      dispatcher: fetchAgent,
    });

    if (!response.ok) {
      return res.status(502).json({ error: `Upstream returned ${response.status}` });
    }

    const html = await response.text();
    const dom = new JSDOM(html, { url: parsedUrl.href });
    const doc = dom.window.document;

    // Strip elements that are never article content before Readability sees them
    const noiseSelectors = [
      'script', 'style', 'noscript', 'iframe', 'svg', 'canvas',
      'nav', 'footer', 'aside',
      'header nav', 'header menu',
      '[role="navigation"]', '[role="banner"]', '[role="complementary"]',
      '[role="contentinfo"]', '[role="dialog"]', '[role="alert"]',
      '[aria-hidden="true"]',
      '[class*="sidebar"]', '[class*="cookie"]', '[class*="popup"]',
      '[class*="modal"]', '[class*="newsletter"]', '[class*="subscribe"]',
      '[class*="social"]', '[class*="share"]', '[class*="related"]',
      '[class*="comment"]', '[class*="advertisement"]', '[class*=" ad-"]',
      '[id*="sidebar"]', '[id*="cookie"]', '[id*="popup"]',
      '[id*="modal"]', '[id*="newsletter"]', '[id*="comment"]',
    ].join(',');
    doc.querySelectorAll(noiseSelectors).forEach(el => el.remove());

    const reader = new Readability(doc);
    const article = reader.parse();

    if (!article) {
      return res.status(422).json({ error: 'Could not extract article content from this URL' });
    }

    const textContent = extractCleanText(article.content);
    const wordCount = textContent.split(/\s+/).filter(Boolean).length;
    const readingTimeSecs = Math.round((wordCount / 200) * 60);

    return res.json({
      title: article.title || '',
      author: article.byline || '',
      content: article.content || '',
      textContent,
      wordCount,
      isArticle: true,
      readingTimeSecs,
    });
  } catch (err) {
    console.error('/api/fetch error:', err.message);
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return res.status(504).json({ error: 'Request timed out' });
    }
    return res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /api/tts — synthesise speech
// ---------------------------------------------------------------------------
app.post('/api/tts', async (req, res) => {
  const { text, speed = 1.0, voice = 0 } = req.body;
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return res.status(400).json({ error: 'text is required' });
  }

  let engine;
  try {
    engine = getTts();
  } catch (err) {
    console.error('/api/tts getTts error:', err);
    return res.status(503).json({ error: String(err?.message || err) });
  }

  const tmp = join(tmpdir(), `tts-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);

  try {
    const audio = engine.generate({
      text: text.trim(),
      sid: Math.max(0, Math.min(7, Math.round(voice))), // kitten has 8 voices (0-7)
      speed: Math.max(0.5, Math.min(2.0, speed)),
    });

    sherpa.writeWave(tmp, { samples: audio.samples, sampleRate: audio.sampleRate });

    res.setHeader('Content-Type', 'audio/wav');
    res.sendFile(tmp, async (err) => {
      try { await unlink(tmp); } catch {}
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Failed to send audio' });
      }
    });
  } catch (err) {
    try { await unlink(tmp); } catch {}
    console.error('/api/tts error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`ttsbrowser listening on http://localhost:${PORT}`);
});
