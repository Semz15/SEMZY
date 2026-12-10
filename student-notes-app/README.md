# SEMZY — web research assistant

SEMZY lets you ask a question, searches the web, generates an answer from search results, and links the sources used.

## Run locally

Requires Node.js 18 or newer.

```bash
cd student-notes-app/backend
npm install
cp .env.example .env
# Add an OpenAI API key to .env to enable generated answers; web search works without it.
npm start
```

Open http://localhost:5000, create an account, and ask a question. The demo keeps accounts in server memory, so they are cleared when the server restarts. Configure `JWT_SECRET` and `OPENAI_API_KEY` in `.env` for a persistent/production setup. Web search is provided by DuckDuckGo HTML search and may be subject to its availability. The assistant is not guaranteed to answer every question correctly; verify important claims against the linked sources.

Environment variables:

- `PORT`: server port (default `5000`)
- `JWT_SECRET`: secret used to sign login tokens
- `OPENAI_API_KEY`: optional API key for AI-generated answers
- `OPENAI_MODEL`: optional chat model name (default `gpt-4o-mini`)
