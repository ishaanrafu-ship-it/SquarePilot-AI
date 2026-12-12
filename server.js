import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import cron from 'node-cron';
import pg from 'pg';
import Parser from 'rss-parser';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const app = express();
const port = Number(process.env.PORT || 3000);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false } });
const rss = new Parser({ timeout: 12000, headers: { 'User-Agent': 'SquarePilotAI/1.0' } });

const DEFAULTS = {
  geminiModel: 'gemini-2.5-flash',
  imageModel: 'gemini-2.5-flash-image',
  dailyTarget: '3',
  dailyMax: '4',
  imageEnabled: 'false',
  autoPosting: 'false',
  affiliateUrl: '',
  newsFeeds: 'https://www.coindesk.com/arc/outboundfeeds/rss/,https://cointelegraph.com/rss',
  postTimes: '0 9 * * *,0 14 * * *,0 20 * * *'
};

function encryptionKey() {
  const raw = process.env.APP_ENCRYPTION_KEY || '';
  if (!/^[a-fA-F0-9]{64}$/.test(raw)) throw new Error('APP_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  return Buffer.from(raw, 'hex');
}
function encrypt(value) {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
function decrypt(value) {
  if (!value) return '';
  const [iv, tag, data] = value.split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, encrypted BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS posts (
      id BIGSERIAL PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      coin TEXT, pair TEXT, status TEXT NOT NULL, binance_post_id TEXT, post_url TEXT,
      source_url TEXT, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), published_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS seen_news (url TEXT PRIMARY KEY, title TEXT NOT NULL, seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
  `);
  for (const [key, value] of Object.entries(DEFAULTS)) {
    await pool.query('INSERT INTO settings(key,value,encrypted) VALUES($1,$2,false) ON CONFLICT(key) DO NOTHING', [key, value]);
  }
}
async function getSetting(key) {
  const r = await pool.query('SELECT value,encrypted FROM settings WHERE key=$1', [key]);
  if (!r.rowCount) return DEFAULTS[key] ?? '';
  return r.rows[0].encrypted ? decrypt(r.rows[0].value) : r.rows[0].value;
}
async function setSetting(key, value, secret = false) {
  const stored = secret ? encrypt(value) : String(value ?? '');
  await pool.query(`INSERT INTO settings(key,value,encrypted) VALUES($1,$2,$3)
    ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, encrypted=EXCLUDED.encrypted, updated_at=NOW()`, [key, stored, secret]);
}
async function allSettings() {
  const keys = [...Object.keys(DEFAULTS), 'binanceSquareKey', 'geminiApiKey'];
  const out = {};
  for (const k of keys) out[k] = await getSetting(k);
  return out;
}
function mask(s) { return s ? `${s.slice(0, 4)}••••••${s.slice(-3)}` : ''; }

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: 'draft-7', legacyHeaders: false }));

function auth(req, res, next) {
  const token = req.cookies.sp_session;
  if (!token) return res.status(401).json({ error: 'Please log in.' });
  try {
    req.user = jwt.verify(token, process.env.SESSION_SECRET);
    next();
  } catch { return res.status(401).json({ error: 'Session expired. Please log in again.' }); }
}
app.post('/api/login', rateLimit({ windowMs: 15 * 60_000, limit: 8 }), async (req, res) => {
  const password = String(req.body?.password || '');
  const hash = process.env.ADMIN_PASSWORD_HASH || '';
  if (!hash || !(await bcrypt.compare(password, hash))) return res.status(401).json({ error: 'Incorrect password.' });
  const token = jwt.sign({ role: 'admin' }, process.env.SESSION_SECRET, { expiresIn: '7d' });
  res.cookie('sp_session', token, { httpOnly: true, secure: process.env.COOKIE_SECURE !== 'false', sameSite: 'strict', maxAge: 7 * 86400000 });
  res.json({ ok: true });
});
app.post('/api/logout', auth, (req, res) => { res.clearCookie('sp_session'); res.json({ ok: true }); });
app.get('/api/health', (req, res) => res.json({ ok: true, service: 'SquarePilot AI', time: new Date().toISOString() }));

app.get('/api/settings', auth, async (req, res) => {
  const s = await allSettings();
  res.json({
    geminiApiKey: mask(s.geminiApiKey), binanceSquareKey: mask(s.binanceSquareKey),
    geminiConnected: !!s.geminiApiKey, binanceConnected: !!s.binanceSquareKey,
    geminiModel: s.geminiModel, imageModel: s.imageModel, dailyTarget: s.dailyTarget,
    dailyMax: s.dailyMax, imageEnabled: s.imageEnabled === 'true', autoPosting: s.autoPosting === 'true',
    affiliateUrl: s.affiliateUrl, postTimes: s.postTimes
  });
});
app.post('/api/settings', auth, async (req, res) => {
  const allowed = ['geminiApiKey','binanceSquareKey','geminiModel','imageModel','dailyTarget','dailyMax','imageEnabled','autoPosting','affiliateUrl','postTimes','newsFeeds'];
  for (const key of allowed) {
    if (req.body[key] === undefined) continue;
    const secret = ['geminiApiKey','binanceSquareKey'].includes(key);
    const val = String(req.body[key]);
    if (secret && val.startsWith('••')) continue;
    await setSetting(key, val, secret);
  }
  res.json({ ok: true });
});

app.get('/api/posts', auth, async (req, res) => {
  const limit = Math.min(Number(req.query.limit || 50), 100);
  const r = await pool.query('SELECT * FROM posts ORDER BY created_at DESC LIMIT $1', [limit]);
  res.json(r.rows);
});
app.get('/api/stats', auth, async (req, res) => {
  const r = await pool.query(`SELECT
    COUNT(*) FILTER (WHERE status='published' AND (published_at AT TIME ZONE 'Asia/Dhaka')::date=(NOW() AT TIME ZONE 'Asia/Dhaka')::date) AS today,
    COUNT(*) FILTER (WHERE status='published') AS published,
    COUNT(*) FILTER (WHERE status='failed') AS failed,
    COUNT(*) FILTER (WHERE status='scheduled') AS scheduled
    FROM posts`);
  const latest = await pool.query('SELECT title,status,created_at,post_url FROM posts ORDER BY created_at DESC LIMIT 1');
  res.json({ ...(r.rows[0] || {}), latest: latest.rows[0] || null, automation: await getSetting('autoPosting') === 'true' });
});

async function gemini(parts, modelOverride) {
  const key = await getSetting('geminiApiKey');
  if (!key) throw new Error('Add your Google Gemini API key in Settings first.');
  const model = modelOverride || await getSetting('geminiModel') || DEFAULTS.geminiModel;
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.75, responseMimeType: 'application/json' } })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `Gemini API error ${response.status}`);
  return data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
}
async function getMarketData() {
  const response = await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr');
  if (!response.ok) throw new Error(`Binance Futures market data unavailable (${response.status})`);
  const rows = await response.json();
  return rows.filter(x => x.symbol.endsWith('USDT')).sort((a,b) => Number(b.quoteVolume)-Number(a.quoteVolume)).slice(0, 18).map(x => ({
    symbol: x.symbol, lastPrice: x.lastPrice, change24h: x.priceChangePercent, quoteVolume: x.quoteVolume, high: x.highPrice, low: x.lowPrice
  }));
}
function parseJson(raw) {
  const cleaned = raw.replace(/^```json/i, '').replace(/^```/,'').replace(/```$/,'').trim();
  return JSON.parse(cleaned);
}
async function generateDraft(category, context = {}) {
  const market = await getMarketData();
  const affiliateUrl = await getSetting('affiliateUrl');
  const prompt = `You are a careful English-language crypto market writer for Binance Square.
Create one original, useful post as JSON with keys: title, body, coin, pair, imagePrompt.
Category: ${category}.
Live Binance USDT-M perpetual futures 24h data (use only these facts): ${JSON.stringify(market)}.
Extra context: ${JSON.stringify(context)}.
Rules:
- Natural editorial English, varied and specific; never mention being an AI.
- Never invent prices, news, listings, partnerships, volume or events.
- For analysis, distinguish observation from possibility; no guaranteed predictions or certainty.
- If discussing a futures pair, set pair to an existing symbol from the supplied market list, formatted e.g. BTCUSDT; otherwise empty.
- Include the relevant cashtag such as $BTC and 2-4 relevant hashtags naturally.
- If a pair is selected, include a plain Binance Futures market URL https://www.binance.com/en/futures/PAIR, clearly labelled as a market link. This is a normal URL, not a native embedded chart.
- Include a brief risk disclaimer for derivatives content.
- If this is news, cite the original source URL in the body and do not state anything not supported by the source.
- If affiliate URL is supplied, include it only in a clearly labelled optional educational Futures CTA; do not imply guaranteed returns. URL: ${affiliateUrl || 'none'}.
- Keep body under 1,200 characters.
- imagePrompt should describe a clean original 16:9 editorial crypto graphic with no fake exchange UI, no fake PnL, no logos, no text.
Return valid JSON only.`;
  const raw = await gemini([{ text: prompt }]);
  const obj = parseJson(raw);
  if (!obj.body || typeof obj.body !== 'string') throw new Error('Gemini returned an invalid post draft.');
  return { title: String(obj.title || category), body: obj.body, coin: String(obj.coin || ''), pair: String(obj.pair || ''), imagePrompt: String(obj.imagePrompt || '') };
}
async function generateImage(prompt) {
  const key = await getSetting('geminiApiKey');
  const model = await getSetting('imageModel') || DEFAULTS.imageModel;
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE','TEXT'] } })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `Gemini image API error ${response.status}`);
  const part = data.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data);
  if (!part) throw new Error('The selected Gemini model did not return an image. Check model access and API quota.');
  const ext = (part.inlineData.mimeType || 'image/png').includes('jpeg') ? 'jpg' : 'png';
  const file = path.join(os.tmpdir(), `squarepilot-${crypto.randomUUID()}.${ext}`);
  await fs.writeFile(file, Buffer.from(part.inlineData.data, 'base64'));
  return file;
}
function skillDir() {
  return process.env.BINANCE_SQUARE_SKILL_DIR || path.join(__dirname, 'vendor', 'binance-skills-hub', 'skills', 'binance', 'square-post');
}
async function publishToSquare(body, imagePath = null) {
  const key = await getSetting('binanceSquareKey');
  if (!key) throw new Error('Add your Binance Square Posting API key in Settings first.');
  const dir = skillDir();
  const script = path.join(dir, 'scripts', imagePath ? 'post-image.mjs' : 'post-text.mjs');
  try { await fs.access(script); } catch { throw new Error('Official Binance Square Skill is not installed. Use the Dockerfile deployment or install the official skill repository.'); }
  const args = imagePath ? [script, '--text', body, '--images', imagePath] : [script, '--text', body];
  const result = await execFileAsync('node', args, { cwd: dir, env: { ...process.env, BINANCE_SQUARE_OPENAPI_KEY: key }, timeout: 120000, maxBuffer: 2 * 1024 * 1024 });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  const id = output.match(/(?:ID|Post ID):\s*([A-Za-z0-9_-]+)/i)?.[1] || null;
  const url = output.match(/https:\/\/www\.binance\.com\/square\/post\/[A-Za-z0-9_-]+/)?.[0] || (id ? `https://www.binance.com/square/post/${id}` : null);
  if (!/success/i.test(output) && !id && !url) throw new Error(output.trim().slice(-1200) || 'Binance publishing failed without a response.');
  return { id, url, output: output.slice(-1800) };
}
async function publishCategory(category, context = {}) {
  const cap = Number(await getSetting('dailyMax') || 4);
  const count = await pool.query(`SELECT COUNT(*)::int AS n FROM posts WHERE status='published' AND (published_at AT TIME ZONE 'Asia/Dhaka')::date=(NOW() AT TIME ZONE 'Asia/Dhaka')::date`);
  if (count.rows[0].n >= cap) return { skipped: true, reason: `Daily publishing cap (${cap}) reached.` };
  const draft = await generateDraft(category, context);
  const inserted = await pool.query(`INSERT INTO posts(category,title,body,coin,pair,status,source_url) VALUES($1,$2,$3,$4,$5,'publishing',$6) RETURNING id`,
    [category, draft.title, draft.body, draft.coin, draft.pair, context.sourceUrl || null]);
  let imagePath = null;
  try {
    if (await getSetting('imageEnabled') === 'true' && draft.imagePrompt) {
      try { imagePath = await generateImage(draft.imagePrompt); } catch (e) { console.error('Image generation skipped:', e.message); }
    }
    const result = await publishToSquare(draft.body, imagePath);
    await pool.query(`UPDATE posts SET status='published',binance_post_id=$1,post_url=$2,published_at=NOW() WHERE id=$3`, [result.id, result.url, inserted.rows[0].id]);
    return { ok: true, ...draft, ...result };
  } catch (e) {
    await pool.query(`UPDATE posts SET status='failed',error=$1 WHERE id=$2`, [String(e.message).slice(0,2000), inserted.rows[0].id]);
    throw e;
  } finally {
    if (imagePath) await fs.unlink(imagePath).catch(() => {});
  }
}
async function getLatestNews() {
  const feeds = (await getSetting('newsFeeds')).split(',').map(x => x.trim()).filter(Boolean);
  const items = [];
  for (const url of feeds) {
    try {
      const feed = await rss.parseURL(url);
      for (const item of (feed.items || []).slice(0, 10)) {
        if (item.link && item.title) items.push({ title: item.title, link: item.link, date: item.isoDate || item.pubDate || '' });
      }
    } catch (e) { console.warn('RSS feed error:', url, e.message); }
  }
  return items.sort((a,b) => new Date(b.date || 0) - new Date(a.date || 0));
}
async function monitorNews() {
  if (await getSetting('autoPosting') !== 'true') return;
  const items = await getLatestNews();
  for (const item of items.slice(0, 12)) {
    const seen = await pool.query('SELECT 1 FROM seen_news WHERE url=$1', [item.link]);
    if (seen.rowCount) continue;
    const title = item.title.toLowerCase();
    const keywords = ['bitcoin','ethereum','binance','sec ','etf','listing','delisting','hack','exploit','regulation','fed ','stablecoin','solana','market crash','all-time high'];
    const important = keywords.some(k => title.includes(k));
    await pool.query('INSERT INTO seen_news(url,title) VALUES($1,$2) ON CONFLICT DO NOTHING', [item.link, item.title]);
    if (!important) continue;
    try {
      await publishCategory('Breaking Crypto News', { newsTitle: item.title, sourceUrl: item.link, publishedDate: item.date });
      break; // At most one breaking-news post per scan.
    } catch (e) { console.error('Breaking news post failed:', e.message); }
  }
}
async function scheduledPost(category) {
  if (await getSetting('autoPosting') !== 'true') return;
  try { await publishCategory(category); } catch (e) { console.error('Scheduled post failed:', e.message); }
}
app.post('/api/run-now', auth, async (req, res) => {
  try {
    const category = String(req.body.category || 'Futures Market Analysis').slice(0,80);
    const result = await publishCategory(category);
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/automation', auth, async (req, res) => {
  await setSetting('autoPosting', req.body.enabled ? 'true' : 'false');
  res.json({ ok: true, enabled: !!req.body.enabled });
});
app.post('/api/test-gemini', auth, async (req, res) => {
  try { const text = await gemini([{ text: 'Reply with exactly: Gemini connection successful.' }]); res.json({ ok: true, result: text }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/test-binance', auth, async (req, res) => {
  try {
    const key = await getSetting('binanceSquareKey');
    if (!key) throw new Error('Add the Binance Square Posting API key first.');
    await fs.access(path.join(skillDir(), 'scripts', 'post-text.mjs'));
    res.json({ ok: true, result: 'Key saved and official Binance publishing script found. A real test post was not sent.' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

await initDb();
if (process.env.NODE_ENV !== 'test') {
  cron.schedule('0 9 * * *', () => scheduledPost('Bitcoin & Crypto Market Briefing'), { timezone: 'Asia/Dhaka' });
  cron.schedule('0 14 * * *', () => scheduledPost('Futures Market Analysis'), { timezone: 'Asia/Dhaka' });
  cron.schedule('0 20 * * *', () => scheduledPost('Altcoin & Trading Education'), { timezone: 'Asia/Dhaka' });
  cron.schedule('*/30 * * * *', () => monitorNews().catch(e => console.error('News monitor:', e.message)), { timezone: 'Asia/Dhaka' });
}
app.listen(port, () => console.log(`SquarePilot AI listening on ${port}`));
