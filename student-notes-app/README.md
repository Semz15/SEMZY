# SEMZY — web research assistant

SEMZY lets you ask a question, searches the web, generates an answer from search results, and links the sources used.

## Run locally

Requires Node.js 18 or newer.

```bash
cd student-notes-app/backend
npm install
cp .env.example .env
# Add an OpenAI API key to .env to enable AI-synthesized answers; web search works without it.
npm start
```

Open http://localhost:5000, create an account, and ask a question. The demo keeps accounts in server memory, so they are cleared when the server restarts. Configure `JWT_SECRET` and `OPENAI_API_KEY` in `.env` for a production setup. SEMZY searches DuckDuckGo, Bing, and Wikipedia, combining up to five unique results. Search availability may vary, and the assistant is not guaranteed to answer every question correctly; verify important claims against the linked sources.

## Study features

- **Summarizer:** paste text or upload PDF, DOCX, TXT, Markdown, HTML, CSV, JSON, XML, or RTF documents.
- **Vault:** store original files and summaries on the server, then download or delete them from your account.
- **Academy:** study Mathematics, Science, History, English, or Technology lessons and generate Easy, Medium, or Hard tests.
- **Flashcards:** practice lesson concepts with active recall and save mastery progress to your dashboard.
- **Dashboard:** track completed lessons, summaries, questions, test scores, and recent activity.
- **Admin:** view aggregate statistics and every student’s progress. Configure `ADMIN_EMAIL` and `ADMIN_PASSWORD` for the administrator account.

Environment variables:

- `PORT`: server port (default `5000`)
- `JWT_SECRET`: secret used to sign login tokens (production requires at least 32 characters)
- `DATABASE_URL`: PostgreSQL connection string; required in production
- `DATA_DIR`: local data directory (set to `/data` and attach a Railway volume mounted at `/data`)
- `NODE_ENV`: use `production` when hosting
- `ENABLE_DEMO_ACCOUNTS`: local-only demo sign-ins; demo accounts are always disabled in production
- `OPENAI_API_KEY`: optional API key for AI-generated answers
- `OPENAI_MODEL`: optional chat model name (default `gpt-4o-mini`)
- `ADMIN_EMAIL` / `ADMIN_PASSWORD`: administrator credentials; production requires an explicit email and unique password of at least 16 characters

## Deploy to Railway

1. Create a Railway project from this GitHub repository and set the app service root directory to `student-notes-app`. Its Railway config installs backend dependencies, starts the backend, and includes the frontend files.
2. Add a Railway PostgreSQL service and set the app service's `DATABASE_URL` to the PostgreSQL service's private connection URL. The app creates its tables and configured admin account on first startup.
3. Add a Railway volume mounted at `/data`, and set `DATA_DIR=/data` so uploaded vault files survive deploys and restarts.
4. Configure `JWT_SECRET` with a randomly generated value, `ADMIN_EMAIL`, and a unique `ADMIN_PASSWORD` in Railway's Variables panel. Add `OPENAI_API_KEY` if AI-generated summaries, lessons, tests, and answers are desired.
5. Deploy and wait for the `/health` check to pass. Public signup creates student-only accounts; demo and demo-admin sign-ins are disabled in production.

Existing local demo accounts and local vault contents are not migrated automatically. Create the production administrator by setting its email and password before the first deployment; use the local app for local demo accounts only.
