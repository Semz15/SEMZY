const { useEffect, useState } = React;

async function api(path, options = {}) {
  const token = localStorage.getItem('semzy-token');
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function Auth({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [loginMethod, setLoginMethod] = useState('password');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [demoAccountsEnabled, setDemoAccountsEnabled] = useState(false);

  useEffect(() => {
    api('/api/config').then(config => setDemoAccountsEnabled(config.demoAccountsEnabled)).catch(err => setError(err.message));
  }, []);

  async function submit(event) {
    event.preventDefault();
    setError('');
    try {
      let path = `/api/auth/${mode}`;
      let body = { name, email, password };
      if (loginMethod === 'demo') path = '/api/auth/demo';
      if (loginMethod === 'demo-admin') {
        path = '/api/auth/demo';
        body = { role: 'admin' };
      }
      if (loginMethod === 'admin') path = '/api/auth/admin';
      const data = await api(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      localStorage.setItem('semzy-token', data.token);
      localStorage.setItem('semzy-user', JSON.stringify(data.user));
      onAuth(data.user);
    } catch (err) {
      setError(err.message);
    }
  }

  return <main className="card auth">
    <div className="brand">SEM<span>ZY</span></div>
    <h1>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
    <p className="muted">Study, summarize, store, and learn.</p>
    <div className="login-methods">
      <button type="button" className={loginMethod === 'password' ? 'selected' : ''} onClick={() => { setLoginMethod('password'); setError(''); }}>Email</button>
      {demoAccountsEnabled && <button type="button" className={loginMethod === 'demo' ? 'selected' : ''} onClick={() => { setLoginMethod('demo'); setMode('login'); setError(''); }}>Demo Student</button>}
      <button type="button" className={loginMethod === 'admin' ? 'selected' : ''} onClick={() => { setLoginMethod('admin'); setMode('login'); setError(''); }}>Admin</button>
      {demoAccountsEnabled && <button type="button" className={loginMethod === 'demo-admin' ? 'selected' : ''} onClick={() => { setLoginMethod('demo-admin'); setMode('login'); setError(''); }}>Demo Admin</button>}
    </div>
    {error && <p className="error">{error}</p>}
    <form onSubmit={submit}>
      {loginMethod === 'password' && mode === 'register' && <><label>Name</label><input required value={name} onChange={e => setName(e.target.value)} /></>}
      {(loginMethod === 'password' || loginMethod === 'admin') && <><label>Email</label><input type="email" required value={email} onChange={e => setEmail(e.target.value)} /><label>Password</label><input type="password" minLength="6" required value={password} onChange={e => setPassword(e.target.value)} /></>}
      {loginMethod === 'demo' && <p className="muted">Continue instantly with a demo student account.</p>}
      {loginMethod === 'admin' && <p className="muted small">Use the administrator credentials configured on the server.</p>}
      {loginMethod === 'demo-admin' && <p className="muted">Open the demo administrator dashboard.</p>}
      <button>{loginMethod === 'demo' ? 'Continue as Student' : loginMethod === 'demo-admin' ? 'Continue as Admin' : loginMethod === 'admin' ? 'Sign in as Admin' : mode === 'login' ? 'Sign in' : 'Register'}</button>
    </form>
    {loginMethod === 'password' && <p><button className="secondary" onClick={() => { setError(''); setMode(mode === 'login' ? 'register' : 'login'); }}>
      {mode === 'login' ? 'Create an account' : 'I already have an account'}
    </button></p>}
  </main>;
}

function Shell({ user, onLogout }) {
  const [view, setView] = useState('assistant');
  const nav = [
    ['dashboard', 'Dashboard'],
    ['assistant', 'Ask'],
    ['summarizer', 'Summarizer'],
    ['vault', 'Vault'],
    ['academy', 'Academy'],
    ['flashcards', 'Flashcards']
  ];
  if (user.role === 'admin') nav.push(['admin', 'Admin']);
  return <div className="app-shell">
    <header className="topbar">
      <div className="brand">SEM<span>ZY</span><small> LEARNING SUITE</small></div>
      <div className="account"><span className="muted">{user.name}</span><button className="secondary" onClick={onLogout}>Log out</button></div>
    </header>
    <div className="shell-body">
      <nav className="side-nav" aria-label="Main navigation">
        <span className="nav-heading">WORKSPACE</span>
        {nav.map(([id, label]) => <button key={id} className={view === id ? 'nav-active' : ''} onClick={() => setView(id)}>{label}</button>)}
      </nav>
      <div className="page-content">
        {view === 'dashboard' && <Dashboard />}
        {view === 'assistant' && <Assistant />}
        {view === 'summarizer' && <Summarizer />}
        {view === 'vault' && <Vault />}
        {view === 'academy' && <Academy />}
        {view === 'flashcards' && <Flashcards />}
        {view === 'admin' && user.role === 'admin' && <Admin />}
      </div>
    </div>
  </div>;
}

function Assistant() {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState([]);
  async function ask(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setQuestion(''); setError(''); setBusy(true);
    setMessages(prev => [...prev, { role: 'user', text }]);
    try {
      const data = await api('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: text }) });
      setMessages(prev => [...prev, { role: 'assistant', text: data.answer, sources: data.sources }]);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <main className="container chat-wrap">
    <div className="intro"><div className="eyebrow">INTERNET RESEARCH</div><h1>What would you like to know?</h1><p className="muted">Search across the web and receive cited answers.</p></div>
    <section className="conversation">
      {messages.length === 0 && <div className="empty card"><div className="spark">✦</div><h2>Ask anything</h2><div className="suggestions">{['Explain photosynthesis','Latest Mars discoveries','How compound interest works'].map(q => <button className="suggestion" key={q} onClick={() => setQuestion(q)}>{q} ↗</button>)}</div></div>}
      {messages.map((message, i) => <article className={`message ${message.role}`} key={i}>
        <div className="role">{message.role === 'user' ? 'YOU' : 'SEMZY'}</div><div className="message-text">{message.text}</div>
        {message.sources?.length > 0 && <div className="sources"><h3>Sources</h3>{message.sources.map((source, n) => <a className="source" key={source.url} href={source.url} target="_blank" rel="noopener noreferrer"><span className="source-number">{n + 1}</span><span><strong>{source.title}</strong><small>{source.url}</small></span><span>↗</span></a>)}</div>}
      </article>)}
      {busy && <div className="message assistant"><div className="role">SEMZY</div><div className="message-text">Searching the internet…</div></div>}
      {error && <p className="error">{error}</p>}
    </section>
    <form className="ask-form" onSubmit={ask}><textarea rows="2" maxLength="1000" required placeholder="Ask a question…" value={question} onChange={e => setQuestion(e.target.value)} /><button disabled={busy || !question.trim()}>{busy ? 'Searching…' : 'Ask'}</button></form>
  </main>;
}

function Summarizer() {
  const [text, setText] = useState('');
  const [mode, setMode] = useState('medium');
  const [save, setSave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  async function summarize(event) {
    event.preventDefault();
    setBusy(true); setError(''); setResult(null);
    try {
      const form = new FormData();
      const file = event.currentTarget.elements.file.files[0];
      if (file) form.append('file', file);
      else form.append('text', text);
      form.append('mode', mode);
      form.append('save', save ? 'true' : 'false');
      const data = await api('/api/summarize', { method: 'POST', body: form });
      setResult(data);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <main className="container feature-page">
    <div className="intro"><div className="eyebrow">NOTE SUMMARIZER</div><h1>Turn information into clear notes</h1><p className="muted">Paste text or upload PDF, DOCX, TXT, Markdown, HTML, CSV, JSON, or RTF.</p></div>
    <form className="card workspace" onSubmit={summarize}>
      <label>Upload a document</label><input name="file" type="file" accept=".pdf,.docx,.txt,.md,.csv,.json,.html,.htm,.xml,.rtf" />
      <div className="or">or paste text</div>
      <textarea rows="10" placeholder="Paste your notes, article, or lecture transcript…" value={text} onChange={e => setText(e.target.value)} />
      <div className="form-row"><label>Length</label><select value={mode} onChange={e => setMode(e.target.value)}><option value="short">Short</option><option value="medium">Medium</option><option value="detailed">Detailed</option></select><label className="check"><input type="checkbox" checked={save} onChange={e => setSave(e.target.checked)} /> Save to Vault</label></div>
      <button disabled={busy}>{busy ? 'Summarizing…' : 'Summarize'}</button>
      {error && <p className="error">{error}</p>}
    </form>
    {result && <section className="card result"><h2>{result.title}</h2><div className="summary-text">{result.summary}</div>{result.vaultId && <p className="muted small">Saved to your Vault.</p>}</section>}
  </main>;
}

function Flashcards() {
  const [subjects, setSubjects] = useState({});
  const [subject, setSubject] = useState('');
  const [lesson, setLesson] = useState('');
  const [cards, setCards] = useState([]);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [known, setKnown] = useState(0);
  const [reviewed, setReviewed] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/academy/subjects').then(data => setSubjects(data.subjects)).catch(err => setError(err.message));
  }, []);

  async function loadCards(nextLesson) {
    setLesson(nextLesson);
    setCards([]);
    setIndex(0);
    setFlipped(false);
    setError('');
    if (!subject || !nextLesson) return;
    setBusy(true);
    try {
      const params = new URLSearchParams({ subject, lesson: nextLesson });
      const data = await api(`/api/academy/flashcards?${params}`);
      setCards(data.cards);
      setKnown(data.known);
      setReviewed(data.reviewed);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function rateCard(result) {
    const card = cards[index];
    if (!card) return;
    setError('');
    try {
      const data = await api('/api/academy/flashcards/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, lesson, cardId: card.id, result })
      });
      setKnown(data.known);
      setReviewed(data.reviewed);
      setFlipped(false);
      setIndex(value => value + 1);
    } catch (err) { setError(err.message); }
  }

  const card = cards[index];
  return <main className="container feature-page">
    <div className="intro"><div className="eyebrow">ACTIVE RECALL</div><h1>Flashcards</h1><p className="muted">Practice key ideas from Academy lessons and track what you know.</p></div>
    <section className="card workspace flashcard-picker">
      <label>Subject</label>
      <select value={subject} onChange={event => { setSubject(event.target.value); setLesson(''); setCards([]); }}>
        <option value="">Choose a subject</option>
        {Object.entries(subjects).map(([id, item]) => <option value={id} key={id}>{item.title}</option>)}
      </select>
      {subject && <><label>Lesson</label><select value={lesson} onChange={event => loadCards(event.target.value)}>
        <option value="">Choose a lesson</option>
        {subjects[subject].lessons.map(item => <option value={item} key={item}>{item}</option>)}
      </select></>}
      {lesson && <p className="muted small">Mastered {known} of {cards.length} cards · {reviewed} reviews</p>}
    </section>
    {busy && <p className="muted">Loading cards…</p>}
    {error && <p className="error">{error}</p>}
    {card && <section className="flashcard-session">
      <p className="muted small">Card {index + 1} of {cards.length}</p>
      <button className={`flashcard ${flipped ? 'is-flipped' : ''}`} onClick={() => setFlipped(value => !value)}>
        <span className="flashcard-label">{flipped ? 'ANSWER' : 'QUESTION'}</span>
        <strong>{flipped ? card.back : card.front}</strong>
        <small>Click to flip</small>
      </button>
      {flipped && <div className="flashcard-actions">
        <button className="secondary" onClick={() => rateCard('again')}>Review again</button>
        <button onClick={() => rateCard('known')}>Got it</button>
      </div>}
    </section>}
    {lesson && !busy && cards.length > 0 && !card && <section className="card flashcard-finished">
      <div className="spark">✦</div><h2>Deck complete</h2>
      <p className="muted">You marked {known} of {cards.length} cards as known.</p>
      <button onClick={() => { setIndex(0); setFlipped(false); }}>Practice again</button>
    </section>}
  </main>;
}

function Vault() {
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    try { setItems((await api('/api/vault')).items); } catch (err) { setError(err.message); }
  }
  useEffect(() => { load(); }, []);
  async function upload(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const file = event.currentTarget.elements.file.files[0];
      if (!file) throw new Error('Choose a file.');
      const form = new FormData(); form.append('file', file);
      await api('/api/vault/upload', { method: 'POST', body: form });
      event.currentTarget.reset(); await load();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function remove(id) {
    await api(`/api/vault/${id}`, { method: 'DELETE' }); await load();
  }
  async function download(item) {
    const token = localStorage.getItem('semzy-token');
    const response = await fetch(`/api/vault/${item.id}/download`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error('Could not download the file.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = item.name || 'semzy-file';
    link.click();
    URL.revokeObjectURL(url);
  }
  return <main className="container feature-page">
    <div className="intro"><div className="eyebrow">PERSONAL VAULT</div><h1>Your saved files</h1><p className="muted">Store documents and summaries securely for this account.</p></div>
    <form className="card workspace upload-vault" onSubmit={upload}><input name="file" type="file" accept=".pdf,.docx,.txt,.md,.csv,.json,.html,.htm,.xml,.rtf" /><button disabled={busy}>{busy ? 'Saving…' : 'Add to Vault'}</button></form>
    {error && <p className="error">{error}</p>}
    <div className="vault-grid">{items.map(item => <article className="card vault-item" key={item.id}><div className="vault-icon">FILE</div><h3>{item.title}</h3><p className="muted small">{new Date(item.createdAt).toLocaleString()} · {item.type || 'document'}</p><div className="vault-actions"><button onClick={() => download(item)}>Download</button><button className="danger" onClick={() => remove(item.id)}>Delete</button></div></article>)}</div>
    {items.length === 0 && <div className="card empty"><h2>Your Vault is empty</h2><p className="muted">Upload a file or save a summary above.</p></div>}
  </main>;
}

function Dashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/api/dashboard').then(setData).catch(err => setError(err.message));
  }, []);
  if (error) return <main className="container feature-page"><p className="error">{error}</p></main>;
  if (!data) return <main className="container feature-page"><p className="muted">Loading progress…</p></main>;
  const progress = data.progress;
  const cards = [
    ['Lessons studied', progress.lessonsCompleted],
    ['Tests taken', progress.testsTaken],
    ['Average score', `${progress.averageScore}%`],
    ['Summaries', progress.summariesCreated],
    ['Questions asked', progress.questionsAsked],
    ['Cards mastered', progress.flashcardsMastered]
  ];
  return <main className="container feature-page">
    <div className="intro"><div className="eyebrow">MY DASHBOARD</div><h1>Welcome back, {data.user.name}</h1><p className="muted">Track your learning and recent progress.</p></div>
    <div className="progress-grid">{cards.map(([label, value]) => <article className="card progress-card" key={label}><strong>{value}</strong><span>{label}</span></article>)}</div>
    <div className="dashboard-columns">
      <section className="card dashboard-panel"><h2>Recent test results</h2>{progress.recentResults.length ? progress.recentResults.map((item, index) => <div className="progress-row" key={`${item.lesson}-${index}`}><span><strong>{item.lesson}</strong><small>{item.difficulty} · {item.subject}</small></span><b>{item.percentage}%</b></div>) : <p className="muted">Complete a test to see results here.</p>}</section>
      <section className="card dashboard-panel"><h2>Recent activity</h2>{progress.activity.length ? progress.activity.map((item, index) => <div className="activity-row" key={`${item.id}-${index}`}><span className="activity-dot"></span><span><strong>{item.type === 'test' ? 'Test completed' : item.type === 'lesson' ? 'Lesson opened' : item.type === 'summary' ? 'Summary created' : 'Question asked'}</strong><small>{new Date(item.createdAt).toLocaleString()}</small></span></div>) : <p className="muted">Your activity will appear here.</p>}</section>
    </div>
  </main>;
}

function Admin() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/api/admin/students').then(setData).catch(err => setError(err.message));
  }, []);
  if (error) return <main className="container feature-page"><p className="error">{error}</p></main>;
  if (!data) return <main className="container feature-page"><p className="muted">Loading student progress…</p></main>;
  const cards = [
    ['Students', data.summary.totalStudents],
    ['Tests taken', data.summary.testsTaken],
    ['Lessons opened', data.summary.lessonsStarted],
    ['Summaries', data.summary.summariesCreated]
  ];
  return <main className="container feature-page">
    <div className="intro"><div className="eyebrow">ADMIN CONSOLE</div><h1>Student progress overview</h1><p className="muted">Monitor learning activity across every student account.</p></div>
    <div className="progress-grid">{cards.map(([label, value]) => <article className="card progress-card" key={label}><strong>{value}</strong><span>{label}</span></article>)}</div>
    <section className="card admin-table"><div className="admin-row admin-header"><strong>Student</strong><strong>Lessons</strong><strong>Tests</strong><strong>Average</strong><strong>Summaries</strong></div>{data.students.map(student => <div className="admin-row" key={student.id}><span><strong>{student.name}</strong><small>{student.email}</small></span><span>{student.progress.lessonsCompleted}</span><span>{student.progress.testsTaken}</span><span>{student.progress.averageScore}%</span><span>{student.progress.summariesCreated}</span></div>)}</section>
  </main>;
}

function Academy() {
  const [subjects, setSubjects] = useState({});
  const [subject, setSubject] = useState('');
  const [lesson, setLesson] = useState('');
  const [difficulty, setDifficulty] = useState('medium');
  const [lessonText, setLessonText] = useState('');
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [score, setScore] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { api('/api/academy/subjects').then(data => setSubjects(data.subjects)).catch(err => setError(err.message)); }, []);
  async function openLesson(value) {
    setLesson(value); setQuestions([]); setScore(null); setBusy(true); setError('');
    try { const data = await api('/api/academy/lesson', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject, lesson: value }) }); setLessonText(data.content); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function generateTest() {
    if (!subject || !lesson) return;
    setBusy(true); setError(''); setQuestions([]); setAnswers({}); setScore(null);
    try { const data = await api('/api/academy/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject, lesson, difficulty }) }); setQuestions(data.questions); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function submitTest() {
    const nextScore = questions.reduce((total, question, index) => total + (Number(answers[index]) === question.answer ? 1 : 0), 0);
    setScore(nextScore);
    try {
      await api('/api/academy/test/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, lesson, difficulty, score: nextScore, total: questions.length })
      });
    } catch (err) { setError(err.message); }
  }
  return <main className="container feature-page academy">
    <div className="intro"><div className="eyebrow">SEMZY ACADEMY</div><h1>Learn one subject at a time</h1><p className="muted">Choose a subject, study a lesson, then generate a test.</p></div>
    <div className="subject-grid">{Object.entries(subjects).map(([id, item]) => <button className={`subject-card card ${subject === id ? 'selected' : ''}`} key={id} onClick={() => { setSubject(id); setLesson(''); setLessonText(''); setQuestions([]); setScore(null); }}><h3>{item.title}</h3><p>{item.description}</p></button>)}</div>
    {subject && <section className="card lesson-picker"><h2>{subjects[subject].title} lessons</h2><div className="lesson-list">{subjects[subject].lessons.map(item => <button key={item} className={lesson === item ? 'selected' : ''} onClick={() => openLesson(item)}>{item}</button>)}</div></section>}
    {lessonText && <section className="card lesson-content"><h2>{lesson}</h2><div className="lesson-text">{lessonText.split('\n').map((line, i) => line ? <p key={i}>{line.replace(/^#+\s*/, '')}</p> : <br key={i} />)}</div><div className="test-controls"><label>Difficulty</label><select value={difficulty} onChange={e => setDifficulty(e.target.value)}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select><button disabled={busy} onClick={generateTest}>{busy ? 'Generating…' : 'Generate test'}</button></div></section>}
    {questions.length > 0 && <section className="card test"><h2>{lesson} — {difficulty} test</h2>{questions.map((question, qIndex) => <fieldset key={qIndex}><legend>{qIndex + 1}. {question.question}</legend>{question.options.map((option, oIndex) => <label className="option" key={oIndex}><input type="radio" name={`q-${qIndex}`} checked={Number(answers[qIndex]) === oIndex} onChange={() => setAnswers(prev => ({ ...prev, [qIndex]: oIndex }))} /> {option}</label>)}</fieldset>)}
      <button onClick={submitTest}>Submit answers</button>
      {score !== null && <div className="score">Score: {score} / {questions.length}</div>}
    </section>}
    {error && <p className="error">{error}</p>}
  </main>;
}

function App() {
  const [user, setUser] = useState(() => { try { return JSON.parse(localStorage.getItem('semzy-user') || 'null'); } catch { return null; } });
  function logout() { localStorage.removeItem('semzy-token'); localStorage.removeItem('semzy-user'); setUser(null); }
  return user ? <Shell user={user} onLogout={logout} /> : <Auth onAuth={setUser} />;
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
