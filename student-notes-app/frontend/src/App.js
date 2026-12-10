const { useState } = React;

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
  const [name, setName] = useState(''); const [email, setEmail] = useState('');
  const [password, setPassword] = useState(''); const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault(); setError('');
    try {
      const data = await api(`/api/auth/${mode}`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({name,email,password}) });
      localStorage.setItem('semzy-token', data.token); localStorage.setItem('semzy-user', JSON.stringify(data.user)); onAuth(data.user);
    } catch (err) { setError(err.message); }
  }
  return <main className="card auth"><div className="brand">SEM<span>ZY</span></div><h1>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1><p className="muted">Ask questions and explore current information from the web.</p>{error&&<p className="error">{error}</p>}<form onSubmit={submit}>{mode==='register'&&<><label>Name</label><input required value={name} onChange={e=>setName(e.target.value)}/></>}<label>Email</label><input type="email" required value={email} onChange={e=>setEmail(e.target.value)}/><label>Password</label><input type="password" minLength="6" required value={password} onChange={e=>setPassword(e.target.value)}/><button>{mode==='login'?'Sign in':'Register'}</button></form><p><button className="secondary" onClick={()=>{setError('');setMode(mode==='login'?'register':'login')}}>{mode==='login'?'Create an account':'I already have an account'}</button></p><p className="muted small">Demo accounts are stored in memory and reset when the server restarts.</p></main>;
}

function Assistant({ user, onLogout }) {
  const [question,setQuestion]=useState(''); const [busy,setBusy]=useState(false); const [error,setError]=useState(''); const [messages,setMessages]=useState([]);
  async function ask(event) {
    event.preventDefault(); const text=question.trim(); if(!text||busy)return;
    setQuestion('');setError('');setBusy(true);setMessages(prev=>[...prev,{role:'user',text}]);
    try { const data=await api('/api/assistant',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:text})}); setMessages(prev=>[...prev,{role:'assistant',text:data.answer,sources:data.sources,aiEnabled:data.aiEnabled}]); }
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  return <><header className="topbar"><div className="brand">SEM<span>ZY</span><small> WEB ASSISTANT</small></div><div className="account"><span className="muted">{user.name}</span> <button className="secondary" onClick={onLogout}>Log out</button></div></header><main className="container chat-wrap"><div className="intro"><div className="eyebrow">YOUR WEB-POWERED STUDY PARTNER</div><h1>What would you like to know?</h1><p className="muted">Ask a question. SEMZY searches the web and shows its sources.</p></div><section className="conversation">{messages.length===0&&<div className="empty card"><div className="spark">✦</div><h2>Ask anything to get started</h2><p className="muted">Try a question about a topic, recent development, or concept you are studying.</p><div className="suggestions">{['Explain how photosynthesis works','What are the latest discoveries about Mars?','How does compound interest work?'].map(q=><button className="suggestion" key={q} onClick={()=>setQuestion(q)}>{q} ↗</button>)}</div></div>}{messages.map((message,i)=><article className={`message ${message.role}`} key={i}><div className="role">{message.role==='user'?'YOU':'SEMZY'}</div><div className="message-text">{message.text}</div>{message.sources?.length>0&&<div className="sources"><h3>Sources</h3>{message.sources.map((s,n)=><a className="source" key={s.url} href={s.url} target="_blank" rel="noopener noreferrer"><span className="source-number">{n+1}</span><span><strong>{s.title}</strong><small>{s.url}</small></span><span>↗</span></a>)}</div>}</article>)}{busy&&<div className="message assistant"><div className="role">SEMZY</div><div className="message-text">Searching the web and preparing an answer…</div></div>}{error&&<p className="error">{error}</p>}</section><form className="ask-form" onSubmit={ask}><textarea rows="2" maxLength="1000" required placeholder="Ask a question…" value={question} onChange={e=>setQuestion(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();e.currentTarget.form.requestSubmit()}}}/><button disabled={busy||!question.trim()}>{busy?'Searching…':'Ask SEMZY'} <span>↑</span></button></form><p className="disclaimer">AI can make mistakes. Check the linked sources, especially for important decisions.</p></main></>;
}

function App(){
  const [user,setUser]=useState(()=>{try{return JSON.parse(localStorage.getItem('semzy-user')||'null')}catch{return null}});
  function logout(){localStorage.removeItem('semzy-token');localStorage.removeItem('semzy-user');setUser(null)}
  return user?<Assistant user={user} onLogout={logout}/>:<Auth onAuth={setUser}/>;
}
ReactDOM.createRoot(document.getElementById('root')).render(<App/>);
