require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'semzy-local-demo-secret-change-me';
const users = [];
app.use(cors());
app.use(express.json({ limit: '1mb' }));

function issueToken(user) {
  return jwt.sign({ id: user.id, name: user.name, email: user.email }, JWT_SECRET, { expiresIn: '7d' });
}

app.post('/api/auth/register', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 6) {
      return res.status(400).json({ error: 'Enter your name, a valid email, and a password of at least 6 characters.' });
    }
    if (users.some(user => user.email === email)) return res.status(409).json({ error: 'That email is already registered.' });
    const user = { id: String(Date.now()), name, email, password: await bcrypt.hash(password, 10) };
    users.push(user);
    res.status(201).json({ token: issueToken(user), user: { id: user.id, name, email } });
  } catch (error) { res.status(500).json({ error: 'Could not create account.' }); }
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = users.find(item => item.email === email);
  if (!user || !(await bcrypt.compare(password, user.password))) return res.status(401).json({ error: 'Invalid email or password.' });
  res.json({ token: issueToken(user), user: { id: user.id, name: user.name, email: user.email } });
});

function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Please sign in again.' }); }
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

async function searchWeb(query) {
  const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetch(endpoint, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SEMZY/1.0)' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Web search is temporarily unavailable. Please try again.');
  const html = await response.text();
  const blocks = html.match(/<div[^>]*class="[^"]*result[^"]*"[^>]*>[\s\S]*?<\/div>\s*<\/div>/gi) || [];
  const results = [];
  for (const block of blocks) {
    const anchors = block.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
    const titleAnchor = anchors.find(a => /class="[^"]*result__a/.test(a));
    const snippetMatch = block.match(/<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (!titleAnchor) continue;
    const href = (titleAnchor.match(/href="([^"]+)"/i) || [])[1];
    const title = plainText(titleAnchor);
    const url = href && searchResultUrl(href);
    const snippet = plainText(snippetMatch && (snippetMatch[1] || snippetMatch[2]));
    if (title && url) results.push({ title, url, snippet });
    if (results.length >= 5) break;
  }
  if (!results.length) throw new Error('No web results were found. Try rephrasing your question.');
  return results;
}

app.post('/api/assistant', requireAuth, async (req, res) => {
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
            { role: 'system', content: 'Answer the user using only the supplied web search results. Be clear and concise. If the results do not support an answer, say so. Cite factual claims inline as [1], [2], matching the numbered source list.' },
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
      answer = `I found these relevant web results. Add an OPENAI_API_KEY to enable AI-generated answers.\n\n${sources.filter(s => s.snippet).slice(0, 3).map((s, i) => `[${sources.indexOf(s) + 1}] ${s.snippet}`).join('\n\n')}`;
    }
    res.json({ answer, sources, searchedAt: new Date().toISOString(), aiEnabled: Boolean(process.env.OPENAI_API_KEY) });
  } catch (error) {
    res.status(502).json({ error: error.message || 'Could not search the web right now.' });
  }
});

const frontend = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontend));
app.get('*', (req, res) => res.sendFile(path.join(frontend, 'public', 'index.html')));
app.listen(PORT, () => console.log(`SEMZY is running at http://localhost:${PORT}`));
