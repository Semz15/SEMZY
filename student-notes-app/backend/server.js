require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const JWT_SECRET = process.env.JWT_SECRET || (IS_PRODUCTION ? '' : 'semzy-local-demo-secret-change-me');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@semzy.local').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (IS_PRODUCTION ? '' : 'admin123');
const DEMO_ACCOUNTS_ENABLED = !IS_PRODUCTION && process.env.ENABLE_DEMO_ACCOUNTS !== 'false';
const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  ...(IS_PRODUCTION ? { ssl: { rejectUnauthorized: false } } : {})
}) : null;
const users = [];
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '1mb' }));

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

app.get('/health', asyncRoute(async (_req, res) => {
  if (!pool) return res.json({ status: 'ok' });
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (error) {
    console.error('Health check database query failed:', error);
    res.status(503).json({ status: 'unavailable' });
  }
}));

app.get('/api/config', (_req, res) => {
  res.json({ demoAccountsEnabled: DEMO_ACCOUNTS_ENABLED });
});

function issueToken(user) {
  return jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role || 'student' }, JWT_SECRET, { expiresIn: '7d' });
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role || 'student' };
}

function userFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    passwordHash: row.password_hash,
    createdAt: new Date(row.created_at).toISOString()
  };
}

async function findUserByEmail(email) {
  if (pool) {
    const result = await pool.query('SELECT * FROM semzy_users WHERE email = $1', [email]);
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }
  return users.find(user => user.email === email) || null;
}

async function createUser(user) {
  if (pool) {
    const result = await pool.query(
      'INSERT INTO semzy_users (id, name, email, role, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [user.id, user.name, user.email, user.role, user.passwordHash]
    );
    return userFromRow(result.rows[0]);
  }
  users.push(user);
  return user;
}

async function listUsers() {
  if (pool) {
    const result = await pool.query('SELECT id, name, email, role, created_at FROM semzy_users ORDER BY created_at');
    return result.rows.map(row => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      createdAt: new Date(row.created_at).toISOString()
    }));
  }
  return users;
}

async function ensureAdminUser() {
  const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  const admin = { id: 'semzy-admin', name: 'SEMZY Administrator', email: ADMIN_EMAIL, role: 'admin', passwordHash, createdAt: new Date().toISOString() };
  if (pool) {
    await pool.query(
      `INSERT INTO semzy_users (id, name, email, role, password_hash)
       VALUES ($1, $2, $3, 'admin', $4)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         name = EXCLUDED.name, role = 'admin', password_hash = EXCLUDED.password_hash`,
      [admin.id, admin.name, admin.email, passwordHash]
    );
    return;
  }
  const index = users.findIndex(user => user.email === ADMIN_EMAIL || user.id === admin.id);
  if (index >= 0) users[index] = admin;
  else users.push(admin);
}

async function initializeStorage() {
  if (IS_PRODUCTION) {
    if (!pool) throw new Error('DATABASE_URL is required in production.');
    if (JWT_SECRET.length < 32 || JWT_SECRET === 'replace-this-with-a-long-random-secret') {
      throw new Error('Set JWT_SECRET to a random value of at least 32 characters.');
    }
    if (!process.env.ADMIN_EMAIL || !/^\S+@\S+\.\S+$/.test(ADMIN_EMAIL)) throw new Error('Set ADMIN_EMAIL to a valid administrator email.');
    if (ADMIN_PASSWORD.length < 16 || ['admin123', 'change-this-local-admin-password'].includes(ADMIN_PASSWORD)) {
      throw new Error('Set ADMIN_PASSWORD to a unique password of at least 16 characters.');
    }
  }
  if (pool) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS semzy_users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('admin', 'student')),
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS semzy_vault_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES semzy_users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT,
        size BIGINT,
        text_content TEXT,
        summary TEXT,
        stored_name TEXT,
        created_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS semzy_vault_user_created_idx ON semzy_vault_items(user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS semzy_activity (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES semzy_users(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        details JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS semzy_activity_user_created_idx ON semzy_activity(user_id, created_at);
    `);
    await pool.query('SELECT 1');
  }
  await ensureAdminUser();
}

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 6) {
      return res.status(400).json({ error: 'Enter your name, a valid email, and a password of at least 6 characters.' });
    }
    if (await findUserByEmail(email)) return res.status(409).json({ error: 'That email is already registered.' });
    const user = await createUser({
      id: crypto.randomUUID(),
      name,
      email,
      role: 'student',
      passwordHash: await bcrypt.hash(password, 10),
      createdAt: new Date().toISOString()
    });
    res.status(201).json({ token: issueToken(user), user: { id: user.id, name, email, role: 'student' } });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That email is already registered.' });
    console.error('Registration failed:', error);
    res.status(500).json({ error: 'Could not create account.' });
  }
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = await findUserByEmail(email);
  if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) return res.status(401).json({ error: 'Invalid email or password.' });
  res.json({ token: issueToken(user), user: { id: user.id, name: user.name, email: user.email, role: user.role || 'student' } });
}));

app.post('/api/auth/admin', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const admin = await findUserByEmail(email);
  if (email !== ADMIN_EMAIL || !admin || admin.role !== 'admin' || !(await bcrypt.compare(password, admin.passwordHash))) {
    return res.status(401).json({ error: 'Invalid administrator credentials.' });
  }
  res.json({ token: issueToken(admin), user: publicUser(admin) });
}));

app.post('/api/auth/demo', asyncRoute(async (req, res) => {
  if (!DEMO_ACCOUNTS_ENABLED) return res.status(404).json({ error: 'Demo accounts are disabled.' });
  const role = req.body.role === 'admin' ? 'admin' : 'student';
  if (role === 'admin') {
    const admin = await findUserByEmail(ADMIN_EMAIL);
    if (!admin) return res.status(503).json({ error: 'Demo administrator is not available.' });
    return res.json({ token: issueToken(admin), user: publicUser(admin) });
  }
  let student = await findUserByEmail('student@demo.semzy');
  if (!student) {
    student = await createUser({
      id: 'demo-student',
      name: 'Demo Student',
      email: 'student@demo.semzy',
      role: 'student',
      passwordHash: await bcrypt.hash(crypto.randomUUID(), 10),
      createdAt: new Date().toISOString()
    });
  }
  res.json({ token: issueToken(student), user: publicUser(student) });
}));

function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Please sign in again.' }); }
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Administrator access required.' });
  next();
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const vaultDir = path.join(dataDir, 'vault');
const vaultIndex = path.join(dataDir, 'vault.json');
const progressIndex = path.join(dataDir, 'progress.json');
fs.mkdirSync(vaultDir, { recursive: true });

function vaultItemFromRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    name: row.name,
    type: row.type,
    size: row.size === null ? null : Number(row.size),
    text: row.text_content,
    summary: row.summary,
    storedName: row.stored_name,
    createdAt: new Date(row.created_at).toISOString()
  };
}

async function readVault(userId) {
  if (pool) {
    const result = userId
      ? await pool.query('SELECT * FROM semzy_vault_items WHERE user_id = $1 ORDER BY created_at DESC', [userId])
      : await pool.query('SELECT * FROM semzy_vault_items ORDER BY created_at DESC');
    return result.rows.map(vaultItemFromRow);
  }
  try {
    const items = JSON.parse(fs.readFileSync(vaultIndex, 'utf8'));
    return userId ? items.filter(item => item.userId === userId) : items;
  }
  catch { return []; }
}

async function saveVaultItem(item) {
  if (pool) {
    await pool.query(
      `INSERT INTO semzy_vault_items
       (id, user_id, title, name, type, size, text_content, summary, stored_name, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [item.id, item.userId, item.title, item.name, item.type, item.size || null, item.text || null, item.summary || null, item.storedName || null, item.createdAt]
    );
    return;
  }
  const items = await readVault();
  items.push(item);
  fs.writeFileSync(vaultIndex, JSON.stringify(items, null, 2));
}

async function findVaultItem(id, userId) {
  if (pool) {
    const result = await pool.query('SELECT * FROM semzy_vault_items WHERE id = $1 AND user_id = $2', [id, userId]);
    return result.rows[0] ? vaultItemFromRow(result.rows[0]) : null;
  }
  return (await readVault()).find(item => item.id === id && item.userId === userId) || null;
}

async function deleteVaultItem(id, userId) {
  if (pool) {
    const result = await pool.query('DELETE FROM semzy_vault_items WHERE id = $1 AND user_id = $2 RETURNING stored_name', [id, userId]);
    return result.rows[0] || null;
  }
  const items = await readVault();
  const item = items.find(entry => entry.id === id && entry.userId === userId);
  if (!item) return null;
  fs.writeFileSync(vaultIndex, JSON.stringify(items.filter(entry => entry.id !== id), null, 2));
  return { stored_name: item.storedName };
}

async function readProgress(userId) {
  if (pool) {
    const result = userId
      ? await pool.query('SELECT id, user_id, type, details, created_at FROM semzy_activity WHERE user_id = $1 ORDER BY created_at', [userId])
      : await pool.query('SELECT id, user_id, type, details, created_at FROM semzy_activity ORDER BY created_at');
    return result.rows.map(row => ({
      id: String(row.id),
      userId: row.user_id,
      type: row.type,
      details: row.details,
      createdAt: new Date(row.created_at).toISOString()
    }));
  }
  try {
    const items = JSON.parse(fs.readFileSync(progressIndex, 'utf8'));
    return userId ? items.filter(item => item.userId === userId) : items;
  }
  catch { return []; }
}

async function recordActivity(userId, type, details = {}) {
  if (pool) {
    await pool.query('INSERT INTO semzy_activity (user_id, type, details) VALUES ($1, $2, $3)', [userId, type, details]);
    return;
  }
  const items = await readProgress();
  items.push({ id: String(Date.now()), userId, type, details, createdAt: new Date().toISOString() });
  fs.writeFileSync(progressIndex, JSON.stringify(items.slice(-5000), null, 2));
}

async function summarizeProgress(userId) {
  const activity = await readProgress(userId);
  const testResults = activity.filter(item => item.type === 'test');
  const scores = testResults.map(item => ({
    ...item.details,
    percentage: item.details.total ? Math.round((item.details.score / item.details.total) * 100) : 0
  }));
  const average = scores.length ? Math.round(scores.reduce((sum, item) => sum + item.percentage, 0) / scores.length) : 0;
  const lessons = new Set(activity.filter(item => item.type === 'lesson').map(item => `${item.details.subject}:${item.details.lesson}`));
  const summaries = activity.filter(item => item.type === 'summary').length;
  const searchCount = activity.filter(item => item.type === 'search').length;
  const flashcardState = new Map();
  for (const item of activity.filter(entry => entry.type === 'flashcard')) {
    flashcardState.set(`${item.details.subject}:${item.details.lesson}:${item.details.cardId}`, item.details.result);
  }
  return {
    lessonsCompleted: lessons.size,
    testsTaken: testResults.length,
    summariesCreated: summaries,
    questionsAsked: searchCount,
    flashcardsReviewed: activity.filter(item => item.type === 'flashcard').length,
    flashcardsMastered: [...flashcardState.values()].filter(result => result === 'known').length,
    averageScore: average,
    recentResults: scores.slice(-8).reverse(),
    activity: activity.slice(-12).reverse()
  };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, next) => {
    const allowed = /\.(txt|md|csv|json|html|htm|xml|rtf|pdf|docx)$/i.test(file.originalname);
    next(allowed ? null : new Error('Unsupported file type.'), allowed);
  }
});

async function extractText(file) {
  const name = file.originalname.toLowerCase();
  if (name.endsWith('.pdf')) return (await pdfParse(file.buffer)).text;
  if (name.endsWith('.docx')) return (await mammoth.extractRawText({ buffer: file.buffer })).value;
  const text = file.buffer.toString('utf8');
  return /\.(html?|xml)$/i.test(name) ? plainText(text) : text;
}

function extractiveSummary(text, sentenceLimit = 5) {
  const clean = text.replace(/\r/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const sentences = clean.match(/[^.!?\n]+[.!?]+(?:\s|$)|[^.!?\n]+$/g) || [clean];
  if (sentences.length <= sentenceLimit) return sentences.join(' ').trim();
  const words = clean.toLowerCase().match(/[a-z0-9'-]+/g) || [];
  const frequencies = new Map();
  for (const word of words) {
    if (word.length > 3) frequencies.set(word, (frequencies.get(word) || 0) + 1);
  }
  const scored = sentences.map((sentence, index) => {
    const score = (sentence.toLowerCase().match(/[a-z0-9'-]+/g) || [])
      .reduce((total, word) => total + (frequencies.get(word) || 0), 0);
    return { sentence: sentence.trim(), index, score };
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, sentenceLimit).sort((a, b) => a.index - b.index).map(item => item.sentence).join(' ');
}

async function aiText(prompt, temperature = 0.3) {
  if (!process.env.OPENAI_API_KEY) return null;
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      temperature,
      messages: [{ role: 'system', content: 'You are a precise study assistant.' }, { role: 'user', content: prompt }]
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) return null;
  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || null;
}

function decodeHtml(value = '') {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}
function plainText(html = '') { return decodeHtml(html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')).trim(); }
function searchResultUrl(href) {
  try {
    const parsed = new URL(decodeHtml(href), 'https://duckduckgo.com');
    const target = parsed.searchParams.get('uddg');
    const url = new URL(target || parsed.href);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

function decodeBingUrl(href) {
  try {
    const parsed = new URL(decodeHtml(href), 'https://www.bing.com');
    const encoded = parsed.searchParams.get('u');
    if (encoded?.startsWith('a1')) {
      const decoded = Buffer.from(encoded.slice(2), 'base64').toString('utf8');
      const url = new URL(decoded);
      if (['http:', 'https:'].includes(url.protocol)) return url.href;
    }
    if (parsed.hostname !== 'www.bing.com' && ['http:', 'https:'].includes(parsed.protocol)) return parsed.href;
  } catch {}
  return null;
}

const ignoredSearchTerms = new Set([
  'about', 'after', 'again', 'and', 'are', 'can', 'could', 'did', 'does', 'for', 'from',
  'have', 'how', 'into', 'latest', 'many', 'more', 'most', 'what', 'when', 'where', 'which',
  'who', 'why', 'with', 'would', 'the', 'this', 'that', 'these', 'those', 'there', 'their',
  'they', 'them', 'then', 'than', 'was', 'were', 'will', 'you', 'your', 'form', 'forms'
]);

function normalizeSearchTerm(term) {
  if (term.endsWith('ies') && term.length > 4) return `${term.slice(0, -3)}y`;
  if (term.endsWith('s') && term.length > 4 && !/(?:ss|us|is)$/.test(term)) return term.slice(0, -1);
  return term;
}

function searchTerms(query) {
  return [...new Set((query.toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter(term => term.length > 2 && !ignoredSearchTerms.has(term))
    .map(normalizeSearchTerm))];
}

function addResult(results, title, url, snippet, query) {
  const cleanTitle = plainText(title);
  const cleanSnippet = plainText(snippet);
  if (!cleanTitle || !url || results.some(result => result.url === url)) return;
  const terms = searchTerms(query);
  if (terms.length) {
    const searchable = new Set((`${cleanTitle} ${cleanSnippet}`.toLowerCase().match(/[a-z0-9]+/g) || []).map(normalizeSearchTerm));
    if (!terms.some(term => searchable.has(term))) return;
  }
  results.push({ title: cleanTitle, url, snippet: cleanSnippet });
}

async function searchBing(query) {
  const endpoint = `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=10`;
  const response = await fetch(endpoint, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SEMZY/1.1)' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) return [];
  const html = await response.text();
  const results = [];
  const blocks = html.match(/<li class="b_algo"[^>]*>[\s\S]*?<\/li>/gi) || [];
  for (const block of blocks) {
    const match = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!match) continue;
    const caption = (block.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '';
    addResult(results, match[2], decodeBingUrl(match[1]), caption, query);
    if (results.length >= 5) break;
  }
  return results;
}

async function searchWikipedia(query) {
  const queryText = searchTerms(query).join(' ') || query;
  const endpoint = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(queryText)}&gsrlimit=5&prop=extracts&exintro=1&explaintext=1&format=json`;
  const response = await fetch(endpoint, { headers: { 'User-Agent': 'SEMZY/1.1 (student research app)' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) return [];
  const data = await response.json();
  const results = [];
  for (const item of Object.values(data.query?.pages || {})) {
    addResult(
      results,
      item.title,
      `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
      item.extract,
      query
    );
  }
  return results;
}

async function searchWeb(query) {
  const results = [];
  try {
    const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const response = await fetch(endpoint, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SEMZY/1.0)' }, signal: AbortSignal.timeout(12000) });
    if (response.ok) {
      const html = await response.text();
      const blocks = html.match(/<div[^>]*class="[^"]*result[^"]*"[^>]*>[\s\S]*?<\/div>\s*<\/div>/gi) || [];
      for (const block of blocks) {
        const anchors = block.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
        const titleAnchor = anchors.find(a => /class="[^"]*result__a/.test(a));
        const snippetMatch = block.match(/<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
        if (!titleAnchor) continue;
        const href = (titleAnchor.match(/href="([^"]+)"/i) || [])[1];
        const title = plainText(titleAnchor);
        const url = href && searchResultUrl(href);
        const snippet = plainText(snippetMatch && (snippetMatch[1] || snippetMatch[2]));
        addResult(results, title, url, snippet, query);
        if (results.length >= 5) break;
      }
    }
  } catch {}

  if (results.length < 5) {
    try {
      for (const bingResult of await searchBing(query)) addResult(results, bingResult.title, bingResult.url, bingResult.snippet, query);
    } catch {}
  }
  if (results.length < 5) {
    try {
      for (const wikiResult of await searchWikipedia(query)) addResult(results, wikiResult.title, wikiResult.url, wikiResult.snippet, query);
    } catch {}
  }
  if (!results.length) throw new Error('No web results were found. Try rephrasing your question.');
  return results;
}

app.post('/api/assistant', requireAuth, asyncRoute(async (req, res) => {
  const question = String(req.body.question || '').trim();
  if (!question) return res.status(400).json({ error: 'Type a question first.' });
  if (question.length > 1000) return res.status(400).json({ error: 'Questions must be 1,000 characters or fewer.' });
  try {
    const sources = await searchWeb(question);
    let answer;
    if (process.env.OPENAI_API_KEY) {
      const completion = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          temperature: 0.2,
          messages: [
            { role: 'system', content: 'Answer the user using only the supplied web search results. Search snippets may come from multiple independent sources. Synthesize a direct answer, distinguish established facts from uncertain or conflicting claims, and cite factual claims inline as [1], [2], matching the numbered source list. If the snippets do not support a complete answer, say exactly what is missing rather than inventing information.' },
            { role: 'user', content: `Question: ${question}\n\nWeb search results:\n${sources.map((s, i) => `[${i + 1}] ${s.title}\n${s.url}\n${s.snippet}`).join('\n\n')}` }
          ]
        }),
        signal: AbortSignal.timeout(30000)
      });
      if (!completion.ok) throw new Error('The AI answer service failed. Check your API key and try again.');
      const data = await completion.json();
      answer = data.choices?.[0]?.message?.content?.trim();
      if (!answer) throw new Error('The AI service returned an empty answer.');
    } else {
      const summaries = sources.filter(source => source.snippet).slice(0, 5);
      answer = summaries.length
        ? `Information about "${question}" from relevant search results (AI synthesis is off):\n\n${summaries.map(source => `[${sources.indexOf(source) + 1}] ${source.snippet.slice(0, 1200)}`).join('\n\n')}`
        : 'I found relevant sources, but they did not provide usable excerpts. Open them below for the answer.';
    }
    await recordActivity(req.user.id, 'search', { question });
    res.json({ answer, sources, searchedAt: new Date().toISOString(), aiEnabled: Boolean(process.env.OPENAI_API_KEY) });
  } catch (error) {
    res.status(502).json({ error: error.message || 'Could not search the web right now.' });
  }
}));

app.post('/api/summarize', requireAuth, upload.single('file'), asyncRoute(async (req, res) => {
  try {
    const mode = String(req.body.mode || 'medium');
    const limits = { short: 3, medium: 6, detailed: 10 };
    const limit = limits[mode] || limits.medium;
    let text = String(req.body.text || '').trim();
    let fileName = String(req.body.title || '').trim();
    if (req.file) {
      fileName = req.file.originalname;
      text = await extractText(req.file);
    }
    if (!text) return res.status(400).json({ error: 'Add text or upload a supported document.' });
    if (text.length > 200000) return res.status(400).json({ error: 'Document text is too large. Keep it under 200,000 characters.' });

    const aiSummary = await aiText(
      `Summarize the following study material as clear headings, key points, and a short takeaways section. Aim for ${mode} detail.\n\n${text.slice(0, 50000)}`
    );
    const summary = aiSummary || extractiveSummary(text, limit);
    const save = req.body.save === 'true';
    let vaultId = null;
    if (save) {
      const item = {
        id: crypto.randomUUID(),
        userId: req.user.id,
        title: fileName || `Summary ${new Date().toLocaleDateString()}`,
        name: fileName || 'Pasted text',
        type: req.file?.mimetype || 'text/plain',
        text,
        summary,
        createdAt: new Date().toISOString()
      };
      if (req.file) {
        const safeName = `${item.id}-${req.file.originalname.replace(/[^a-z0-9._-]/gi, '_')}`;
        fs.writeFileSync(path.join(vaultDir, safeName), req.file.buffer);
        item.storedName = safeName;
      }
      await saveVaultItem(item);
      vaultId = item.id;
    }
    await recordActivity(req.user.id, 'summary', { title: fileName || 'Pasted text', mode });
    res.json({ title: fileName || 'Summary', summary, aiEnabled: Boolean(process.env.OPENAI_API_KEY), vaultId });
  } catch (error) {
    res.status(422).json({ error: error.message || 'Could not read or summarize the document.' });
  }
}));

app.post('/api/vault/upload', requireAuth, upload.single('file'), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file to store.' });
  try {
    const text = await extractText(req.file);
    const id = crypto.randomUUID();
    const storedName = `${id}-${req.file.originalname.replace(/[^a-z0-9._-]/gi, '_')}`;
    fs.writeFileSync(path.join(vaultDir, storedName), req.file.buffer);
    const item = {
      id,
      userId: req.user.id,
      title: req.file.originalname,
      name: req.file.originalname,
      type: req.file.mimetype,
      size: req.file.size,
      text: text.slice(0, 200000),
      storedName,
      createdAt: new Date().toISOString()
    };
    await saveVaultItem(item);
    res.status(201).json(item);
  } catch (error) {
    console.error('Vault upload failed:', error);
    res.status(422).json({ error: error.message || 'Could not read the file.' });
  }
}));

app.get('/api/vault', requireAuth, asyncRoute(async (req, res) => {
  const items = (await readVault(req.user.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({ text, storedName, ...item }) => item);
  res.json({ items });
}));

app.get('/api/vault/:id/download', requireAuth, asyncRoute(async (req, res) => {
  const item = await findVaultItem(req.params.id, req.user.id);
  if (!item) return res.status(404).json({ error: 'File not found.' });
  if (!item.storedName) {
    const downloadName = `${String(item.name || 'notes').replace(/[^a-z0-9._-]/gi, '_')}.txt`;
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    return res.type('text/plain').send(item.text || item.summary || '');
  }
  const file = path.join(vaultDir, item.storedName);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'File not found.' });
  res.download(file, item.name);
}));

app.delete('/api/vault/:id', requireAuth, asyncRoute(async (req, res) => {
  const deleted = await deleteVaultItem(req.params.id, req.user.id);
  if (!deleted) return res.status(404).json({ error: 'File not found.' });
  if (deleted.stored_name) {
    const file = path.join(vaultDir, deleted.stored_name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  res.status(204).end();
}));

const academyCatalog = {
  mathematics: { title: 'Mathematics', description: 'Build strong foundations in algebra, geometry, and calculus.', lessons: ['Algebra foundations', 'Linear equations', 'Quadratic functions', 'Calculus basics'] },
  science: { title: 'Science', description: 'Explore biology, chemistry, physics, and the scientific method.', lessons: ['Scientific method', 'Cells and life', 'Forces and motion', 'Chemical reactions'] },
  history: { title: 'History', description: 'Study civilizations, movements, and major world events.', lessons: ['Ancient civilizations', 'The Renaissance', 'Industrial revolution', 'Modern history'] },
  english: { title: 'English', description: 'Improve reading, writing, grammar, and literary analysis.', lessons: ['Grammar essentials', 'Essay structure', 'Literary devices', 'Critical reading'] },
  technology: { title: 'Technology', description: 'Learn computing, the internet, cybersecurity, and AI basics.', lessons: ['How computers work', 'Internet fundamentals', 'Programming basics', 'Cybersecurity'] }
};

const academyFacts = {
  mathematics: {
    'Algebra foundations': [
      ['Variable', 'A symbol that represents an unknown or changing value.'],
      ['Expression', 'A combination of numbers, variables, and operations without an equals sign.'],
      ['Equation', 'A statement that two expressions have equal value.']
    ],
    'Linear equations': [
      ['Linear equation', 'An equation whose variable has a highest power of one.'],
      ['Inverse operation', 'An operation that reverses another, such as subtraction reversing addition.'],
      ['Solution', 'A value that makes both sides of an equation equal.']
    ],
    'Quadratic functions': [
      ['Quadratic function', 'A function with a squared variable as its highest power.'],
      ['Parabola', 'The U-shaped graph commonly produced by a quadratic function.'],
      ['Root', 'An input value where a quadratic function equals zero.']
    ],
    'Calculus basics': [
      ['Derivative', 'The instantaneous rate of change of a function.'],
      ['Integral', 'A measure of accumulated quantity, often represented as area under a curve.'],
      ['Limit', 'The value a function approaches as its input approaches a specified value.']
    ]
  },
  science: {
    'Scientific method': [
      ['Hypothesis', 'A testable proposed explanation for an observation.'],
      ['Control group', 'A comparison group that does not receive the tested treatment.'],
      ['Reproducibility', 'The ability to obtain consistent results when an investigation is repeated.']
    ],
    'Cells and life': [
      ['Cell membrane', 'A boundary that regulates what enters and leaves a cell.'],
      ['Nucleus', 'A structure in many cells that contains most of the cell’s genetic material.'],
      ['Mitochondrion', 'An organelle where much of a cell’s energy-releasing respiration occurs.']
    ],
    'Forces and motion': [
      ['Inertia', 'The tendency of an object to resist changes in its motion.'],
      ['Newton’s second law', 'The relationship stating that net force equals mass multiplied by acceleration.'],
      ['Friction', 'A force that opposes motion between surfaces in contact.']
    ],
    'Chemical reactions': [
      ['Reactants', 'The starting substances that take part in a chemical reaction.'],
      ['Products', 'The substances formed by a chemical reaction.'],
      ['Conservation of atoms', 'Atoms are rearranged in a reaction rather than created or destroyed.']
    ]
  },
  history: {
    'Ancient civilizations': [
      ['Agricultural surplus', 'Extra food that allowed some people to specialize in work beyond farming.'],
      ['Early writing', 'A system used to record information such as trade, laws, or events.'],
      ['Urban settlement', 'A permanent population center with shared institutions and specialized work.']
    ],
    'The Renaissance': [
      ['Humanism', 'An intellectual movement emphasizing classical learning and human potential.'],
      ['Linear perspective', 'An artistic method that creates an impression of depth on a flat surface.'],
      ['Patronage', 'Financial or social support that enables artists and scholars to create work.']
    ],
    'Industrial revolution': [
      ['Mechanization', 'The use of machines to perform work previously done mainly by hand.'],
      ['Factory system', 'Production organized in centralized workplaces using specialized labor and machinery.'],
      ['Urbanization', 'The growth of towns and cities as people move into urban areas.']
    ],
    'Modern history': [
      ['Industrialization', 'The expansion of machine-based manufacturing and industrial economies.'],
      ['Decolonization', 'The process through which colonies gained independence from imperial powers.'],
      ['Globalization', 'The increasing connections among societies through trade, communication, and movement.']
    ]
  },
  english: {
    'Grammar essentials': [
      ['Subject–verb agreement', 'A verb form should match its subject in number and person.'],
      ['Independent clause', 'A group of words with a subject and verb that can stand as a sentence.'],
      ['Punctuation', 'Written marks that clarify structure, pauses, and meaning in text.']
    ],
    'Essay structure': [
      ['Thesis statement', 'The central claim or position an essay aims to support.'],
      ['Supporting evidence', 'Facts, examples, or quotations used to support a claim.'],
      ['Conclusion', 'The closing section that reinforces the main point and brings the discussion together.']
    ],
    'Literary devices': [
      ['Metaphor', 'A comparison that describes one thing as another to suggest a shared quality.'],
      ['Imagery', 'Descriptive language that appeals to the senses.'],
      ['Irony', 'A contrast between an expectation and what actually happens or is meant.']
    ],
    'Critical reading': [
      ['Claim', 'A statement or position that an author asks readers to accept.'],
      ['Inference', 'A conclusion drawn from clues and evidence rather than stated directly.'],
      ['Bias', 'A perspective or preference that may influence how information is presented.']
    ]
  },
  technology: {
    'How computers work': [
      ['CPU', 'The component that processes instructions and coordinates computer operations.'],
      ['RAM', 'Temporary working memory used by programs while they are running.'],
      ['Storage', 'Non-volatile space used to keep files and programs after power is off.']
    ],
    'Internet fundamentals': [
      ['IP address', 'A numerical address used to identify a device on an IP network.'],
      ['DNS', 'A system that translates domain names into network addresses.'],
      ['HTTP', 'A protocol used to transfer web resources between clients and servers.']
    ],
    'Programming basics': [
      ['Variable', 'A named place in a program for storing a value.'],
      ['Conditional', 'A program instruction that selects a path based on whether a condition is true.'],
      ['Loop', 'A programming structure that repeats instructions.']
    ],
    Cybersecurity: [
      ['Multi-factor authentication', 'A sign-in method requiring more than one kind of proof of identity.'],
      ['Phishing', 'A deceptive attempt to obtain information by impersonating a trusted source.'],
      ['Encryption', 'A process that transforms data so it is unreadable without the proper key.']
    ]
  }
};

function fallbackTest(subject, lesson, difficulty) {
  const facts = academyFacts[subject]?.[lesson] || [];
  const count = difficulty === 'easy' ? 3 : difficulty === 'hard' ? 5 : 4;
  const questions = [];
  const formats = {
    easy: ['Which statement best defines {term}?', 'What does {term} mean?', 'Which description of {term} is accurate?'],
    medium: ['A learner is reviewing {lesson}. Which explanation of {term} is correct?', 'How should a student describe {term} in {lesson}?', 'Which statement about {term} best applies to {lesson}?'],
    hard: ['When applying {lesson}, which principle about {term} should guide the learner?', 'Which interpretation of {term} remains accurate in a new {lesson} problem?', 'A student must explain {term} precisely. Which answer is strongest?']
  };

  for (let index = 0; index < count; index += 1) {
    const first = facts[index % facts.length];
    const second = facts[(index + 1) % facts.length];
    const comparison = index >= facts.length;
    const correct = comparison
      ? `${first[0]}: ${first[1]} ${second[0]}: ${second[1]}`
      : first[1];
    const question = comparison
      ? index === facts.length
        ? `Which option correctly distinguishes ${first[0]} from ${second[0]} in ${lesson}?`
        : `How are ${first[0]} and ${second[0]} related within ${lesson}?`
      : formats[difficulty][index % formats[difficulty].length]
        .replace('{term}', first[0])
        .replace('{lesson}', lesson);
    const distractors = facts
      .filter((_fact, factIndex) => factIndex !== index % facts.length)
      .map(fact => fact[1]);
    while (distractors.length < 3) distractors.push(`It is unrelated to the ideas studied in ${lesson}.`);
    const options = [correct, ...distractors.slice(0, 3)];
    for (let i = options.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [options[i], options[j]] = [options[j], options[i]];
    }
    questions.push({
      question,
      options,
      answer: options.indexOf(correct),
      explanation: correct
    });
  }
  return questions;
}

app.get('/api/academy/subjects', requireAuth, (_req, res) => {
  res.json({ subjects: academyCatalog });
});

app.post('/api/academy/lesson', requireAuth, asyncRoute(async (req, res) => {
  const subject = String(req.body.subject || '');
  const lesson = String(req.body.lesson || '');
  const catalog = academyCatalog[subject];
  if (!catalog) return res.status(400).json({ error: 'Choose a valid subject.' });
  if (!catalog.lessons.includes(lesson)) return res.status(400).json({ error: 'Choose a valid lesson.' });

  const aiLesson = await aiText(
    `Create a clear beginner-friendly lesson titled "${lesson}" for ${catalog.title}. Include: Learning goals (3 bullets), Core concepts (4 short sections), Worked example, and Key takeaways (3 bullets).`,
    0.5
  );
  const facts = academyFacts[subject]?.[lesson] || [];
  const fallbackLesson = `# ${lesson}\n\n## Learning goals\n- Understand the main ideas in ${lesson}.\n- Explain important concepts in your own words.\n- Check your understanding with a short test.\n\n## Key concepts\n${facts.map(([term, meaning]) => `- ${term}: ${meaning}`).join('\n')}\n\n## Study tip\nFor each concept, explain what it means and give an example before moving on to the next one.`;
  await recordActivity(req.user.id, 'lesson', { subject, lesson });
  res.json({
    subject,
    title: lesson,
    content: aiLesson || fallbackLesson,
    aiEnabled: Boolean(process.env.OPENAI_API_KEY)
  });
}));

app.post('/api/academy/test', requireAuth, asyncRoute(async (req, res) => {
  const subject = String(req.body.subject || '');
  const lesson = String(req.body.lesson || '');
  const difficulty = ['easy', 'medium', 'hard'].includes(req.body.difficulty) ? req.body.difficulty : 'medium';
  const catalog = academyCatalog[subject];
  if (!catalog?.lessons.includes(lesson)) return res.status(400).json({ error: 'Choose a valid subject and lesson.' });
  const count = difficulty === 'easy' ? 3 : difficulty === 'hard' ? 5 : 4;

  const aiTest = await aiText(
    `Create ${count} distinct, lesson-specific multiple-choice questions about "${lesson}" in ${catalog.title} at ${difficulty} difficulty. Do not repeat question wording or test the same fact twice. Return only valid JSON as an array of objects with: question, options (4 distinct strings), answer (zero-based index), explanation.`,
    0.4
  );
  let questions = null;
  if (aiTest) {
    try {
      const parsed = JSON.parse(aiTest.replace(/^```json\s*|\s*```$/g, ''));
      if (Array.isArray(parsed) && parsed.length >= count) {
        const selected = parsed.slice(0, count);
        const uniqueQuestions = new Set(selected.map(item => String(item.question || '').trim().toLowerCase()));
        const valid = selected.every(item =>
          typeof item.question === 'string' &&
          Array.isArray(item.options) &&
          item.options.length === 4 &&
          item.options.every(option => typeof option === 'string') &&
          new Set(item.options.map(option => option.trim().toLowerCase())).size === 4 &&
          Number.isInteger(item.answer) &&
          item.answer >= 0 &&
          item.answer < 4
        );
        if (valid && uniqueQuestions.size === count) questions = selected;
      }
    } catch {}
  }
  if (!questions) questions = fallbackTest(subject, lesson, difficulty);
  res.json({ subject, lesson, difficulty, questions });
}));

app.get('/api/academy/flashcards', requireAuth, asyncRoute(async (req, res) => {
  const subject = String(req.query.subject || '');
  const lesson = String(req.query.lesson || '');
  if (!academyCatalog[subject]?.lessons.includes(lesson)) {
    return res.status(400).json({ error: 'Choose a valid subject and lesson.' });
  }
  const cards = (academyFacts[subject]?.[lesson] || []).map(([term, meaning], index) => ({
    id: String(index),
    front: `What does “${term}” mean?`,
    back: meaning
  }));
  const activity = (await readProgress(req.user.id)).filter(item => item.type === 'flashcard');
  const state = {};
  for (const item of activity) {
    if (item.details.subject === subject && item.details.lesson === lesson) {
      state[item.details.cardId] = item.details.result;
    }
  }
  res.json({
    cards,
    known: Object.values(state).filter(result => result === 'known').length,
    reviewed: activity.filter(item => item.details.subject === subject && item.details.lesson === lesson).length
  });
}));

app.post('/api/academy/flashcards/review', requireAuth, asyncRoute(async (req, res) => {
  const subject = String(req.body.subject || '');
  const lesson = String(req.body.lesson || '');
  const cardId = String(req.body.cardId || '');
  const result = String(req.body.result || '');
  const facts = academyFacts[subject]?.[lesson];
  if (!facts || !/^\d+$/.test(cardId) || Number(cardId) >= facts.length || !['known', 'again'].includes(result)) {
    return res.status(400).json({ error: 'Invalid flashcard review.' });
  }
  await recordActivity(req.user.id, 'flashcard', { subject, lesson, cardId, result });
  const activity = (await readProgress(req.user.id)).filter(item =>
    item.type === 'flashcard' &&
    item.details.subject === subject &&
    item.details.lesson === lesson
  );
  const state = {};
  for (const item of activity) state[item.details.cardId] = item.details.result;
  res.json({
    saved: true,
    known: Object.values(state).filter(value => value === 'known').length,
    reviewed: activity.length
  });
}));

app.post('/api/academy/test/submit', requireAuth, asyncRoute(async (req, res) => {
  const score = Number(req.body.score);
  const total = Number(req.body.total);
  const subject = String(req.body.subject || '');
  const lesson = String(req.body.lesson || '');
  const difficulty = String(req.body.difficulty || 'medium');
  if (!Number.isFinite(score) || !Number.isFinite(total) || total < 1 || score < 0 || score > total) {
    return res.status(400).json({ error: 'Invalid test result.' });
  }
  await recordActivity(req.user.id, 'test', { subject, lesson, difficulty, score, total });
  res.json({ score, total, percentage: Math.round((score / total) * 100) });
}));

app.get('/api/dashboard', requireAuth, asyncRoute(async (req, res) => {
  res.json({ user: { id: req.user.id, name: req.user.name, email: req.user.email, role: req.user.role }, progress: await summarizeProgress(req.user.id) });
}));

app.get('/api/admin/students', [requireAuth, requireAdmin], asyncRoute(async (_req, res) => {
  const allUsers = await listUsers();
  const students = allUsers
    .filter(user => user.role !== 'admin')
    .map(async user => ({
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt || null,
      progress: await summarizeProgress(user.id)
    }));
  const allProgress = await readProgress();
  res.json({
    summary: {
      totalStudents: students.length,
      testsTaken: allProgress.filter(item => item.type === 'test').length,
      lessonsStarted: allProgress.filter(item => item.type === 'lesson').length,
      summariesCreated: allProgress.filter(item => item.type === 'summary').length
    },
    students: await Promise.all(students)
  });
}));

const frontend = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontend));
app.get('*', (req, res) => res.sendFile(path.join(frontend, 'public', 'index.html')));
app.use((error, _req, res, next) => {
  console.error('Request failed:', error);
  if (res.headersSent) return next(error);
  if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Files must be 15 MB or smaller.' });
  if (error.message === 'Unsupported file type.') return res.status(400).json({ error: error.message });
  res.status(500).json({ error: 'The request could not be completed.' });
});

async function startServer() {
  await initializeStorage();
  const server = app.listen(PORT, () => console.log(`SEMZY is running at http://localhost:${PORT}`));
  const shutdown = () => {
    server.close(async () => {
      if (pool) await pool.end();
      process.exit(0);
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch(async error => {
  console.error('SEMZY startup failed:', error);
  if (pool) await pool.end().catch(poolError => console.error('Database pool shutdown failed:', poolError));
  process.exitCode = 1;
});
