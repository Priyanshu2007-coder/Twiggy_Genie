import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './lib/api';

type Profile = {
  id: string; name?: string; email?: string; city: string; diet: string; allergens: string[];
  default_budget: number; address?: string | null;
};
type CartItem = { id: string; dish_id: string; name: string; quantity: number; unit_price: number; line_total: number };
type Cart = { id: string; restaurant_name?: string | null; items: CartItem[]; subtotal: number; delivery_fee: number; taxes: number; total: number; budget_cap?: number; budget_is_explicit?: boolean };
type Message = { role: 'user' | 'assistant'; content: string };
type Trace = { id: number; toolName: string; status: 'running' | 'done' | 'error'; input?: unknown; output?: unknown; error?: string };
type Preview = {
  confirmation_id: string; expires_in_seconds: number; items: CartItem[]; subtotal: number;
  delivery_fee: number; taxes: number; total: number; estimated_eta_minutes: number;
  requires_additional_confirmation: boolean; additional_confirmation_reason?: string | null;
};
type Order = { order_id: string; status: string; estimated_eta_minutes: number; total: number };

const money = (value: number) => `₹${Number(value || 0).toLocaleString('en-IN')}`;

function AuthScreen({ onLogin }: { onLogin: (token: string) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [form, setForm] = useState({ name: '', email: '', password: '', city: 'Bengaluru', diet: 'veg', allergens: '', budget: '500', address: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = (key: string, value: string) => setForm((current) => ({ ...current, [key]: value }));
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const path = mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const body = mode === 'signup' ? {
        ...form,
        allergens: form.allergens.split(',').map((x) => x.trim()).filter(Boolean),
        budget: Number(form.budget)
      } : { email: form.email, password: form.password };
      const result = await api<{ token: string }>(path, undefined, { method: 'POST', body: JSON.stringify(body) });
      onLogin(result.token);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not sign in.'); }
    finally { setBusy(false); }
  }
  return <main className="auth-shell">
    <div className="auth-decoration"><div className="brand-mark">✳</div><span className="eyebrow">TWIGGY FOOD INTELLIGENCE</span><h1>Good food.<br/><em>Thoughtfully</em> chosen.</h1><p>Meet Genie — a food assistant that understands your preferences, checks every ingredient and never places an order without your approval.</p><div className="auth-note"><span>✦</span> Your diet and allergen profile is enforced by the commerce backend, not just the AI.</div></div>
    <section className="auth-card">
      <div className="brand-line"><span className="brand-dot">✳</span><span>genie <small>by twiggy</small></span></div>
      <div className="tabs"><button className={mode === 'signup' ? 'active' : ''} onClick={() => setMode('signup')}>Create account</button><button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Log in</button></div>
      <h2>{mode === 'signup' ? 'Let’s get to know you.' : 'Welcome back.'}</h2><p className="muted">Your next good meal is a conversation away.</p>
      <form onSubmit={submit} className="auth-form">
        {mode === 'signup' && <label>Your name<input required value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="Name"/></label>}
        <label>Email address<input required type="email" value={form.email} onChange={(e) => update('email', e.target.value)} placeholder="you@example.com"/></label>
        <label>Password<input required minLength={mode === 'signup' ? 8 : 1} type="password" value={form.password} onChange={(e) => update('password', e.target.value)} placeholder="At least 8 characters"/></label>
        {mode === 'signup' && <>
          <div className="form-row"><label>City<select value={form.city} onChange={(e) => update('city', e.target.value)}>{['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune'].map((city) => <option key={city}>{city}</option>)}</select></label><label>Diet<select value={form.diet} onChange={(e) => update('diet', e.target.value)}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select></label></div>
          <label>Allergens <span className="field-hint">comma-separated</span><input value={form.allergens} onChange={(e) => update('allergens', e.target.value)} placeholder="peanut, dairy, soy"/></label>
          <div className="form-row"><label>Default budget (₹)<input type="number" min="0" value={form.budget} onChange={(e) => update('budget', e.target.value)}/></label><label>Delivery address<input value={form.address} onChange={(e) => update('address', e.target.value)} placeholder="Area, street, landmark"/></label></div>
        </>}
        {error && <div className="form-error">{error}</div>}
        <button className="primary-button wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create my account' : 'Log in'} <span>→</span></button>
      </form>
      <p className="tiny muted">By continuing, you agree to let Genie use your profile to filter food safely.</p>
    </section>
  </main>;
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem('twiggy_token') || '');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [messages, setMessages] = useState<Message[]>([{ role: 'assistant', content: 'Hi! I’m Genie. Tell me what you’re craving — I’ll find options that fit your diet, allergens and budget.' }]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [traces, setTraces] = useState<Trace[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [needsSecondApproval, setNeedsSecondApproval] = useState(false);
  const [latestOrder, setLatestOrder] = useState<Order | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const nextTraceId = useRef(1);
  const chatEnd = useRef<HTMLDivElement | null>(null);

  const refreshProfile = useCallback(async () => {
    if (!token) return;
    const value = await api<Profile>('/api/profile', token);
    setProfile(value);
  }, [token]);
  const refreshCart = useCallback(async () => {
    if (!token) return;
    const value = await api<Cart>('/api/cart', token);
    setCart(value);
  }, [token]);

  useEffect(() => {
    if (!token) { localStorage.removeItem('twiggy_token'); setProfile(null); return; }
    localStorage.setItem('twiggy_token', token);
    Promise.all([refreshProfile(), refreshCart()]).catch((e) => {
      setError(e instanceof Error ? e.message : 'Session could not be loaded.');
      setToken('');
    });
  }, [token, refreshProfile, refreshCart]);

  useEffect(() => {
    if (!token) return;
    const interval = window.setInterval(() => { void refreshCart().catch(() => undefined); }, 12000);
    return () => window.clearInterval(interval);
  }, [token, refreshCart]);

  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, streamText, traces]);

  useEffect(() => {
    if (!latestOrder || !token) return;
    const updateStatus = async () => {
      try {
        const value = await api<Order>(`/api/orders/${latestOrder.order_id}/track`, token);
        setLatestOrder((previous) => previous ? { ...previous, ...value } : value);
      } catch { /* The order may have been removed from the local display. */ }
    };
    const interval = window.setInterval(() => { void updateStatus(); }, 5000);
    return () => window.clearInterval(interval);
  }, [latestOrder?.order_id, token]);

  function login(newToken: string) { setToken(newToken); setError(''); }
  function logout() { localStorage.removeItem('twiggy_token'); setToken(''); setProfile(null); setCart(null); setPreview(null); setLatestOrder(null); }

  async function confirmOrder(highValueAcknowledged: boolean) {
    if (!preview) return;
    setError(''); setNotice('');
    try {
      const order = await api<Order>('/api/orders/confirm', token, {
        method: 'POST', body: JSON.stringify({ confirmation_id: preview.confirmation_id, high_value_acknowledged: highValueAcknowledged })
      });
      setLatestOrder(order); setPreview(null); setNeedsSecondApproval(false);
      setNotice(`Order ${order.order_id} placed successfully. Genie will keep you updated.`);
      setMessages((old) => [...old, { role: 'assistant', content: `Your order ${order.order_id} is placed! It is currently ${order.status}. Estimated delivery: ${order.estimated_eta_minutes} minutes.` }]);
      await refreshCart();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Order could not be placed.');
    }
  }

  async function sendChat(text?: string) {
    const content = (text ?? input).trim();
    if (!content || streaming || !token) return;
    setInput(''); setError(''); setNotice('');
    if (preview && /^(yes|confirm|place (the )?order|go ahead)$/i.test(content)) {
      if (preview.requires_additional_confirmation && !needsSecondApproval) {
        setNeedsSecondApproval(true); setNotice('This preview needs one more acknowledgement. Use the separate confirmation control below.');
      } else {
        await confirmOrder(preview.requires_additional_confirmation);
      }
      return;
    }
    const nextMessages: Message[] = [...messages, { role: 'user', content }];
    setMessages(nextMessages); setStreaming(true); setStreamText(''); setTraces([]); setPreview(null); setNeedsSecondApproval(false);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messages: nextMessages.slice(-20) })
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `Chat request failed (${response.status}).`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalPreview: Preview | null = null;
      let finishedText = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const eventLine = frame.split('\n').find((line) => line.startsWith('event:'));
          const dataLine = frame.split('\n').find((line) => line.startsWith('data:'));
          if (!eventLine || !dataLine) continue;
          const eventName = eventLine.slice(6).trim();
          const data = JSON.parse(dataLine.slice(5).trim());
          if (eventName === 'delta') {
            finishedText += data.text || '';
            setStreamText(finishedText);
          } else if (eventName === 'tool_call') {
            const id = nextTraceId.current++;
            setTraces((old) => [...old, { id, toolName: data.toolName, input: data.input, status: 'running' }]);
          } else if (eventName === 'tool_result') {
            setTraces((old) => {
              const index = [...old].map((trace) => trace.toolName).lastIndexOf(data.toolName);
              if (index < 0) return [...old, { id: nextTraceId.current++, toolName: data.toolName, output: data.output, status: 'done' }];
              return old.map((trace, i) => i === index ? { ...trace, status: 'done', output: data.output } : trace);
            });
            if (data.toolName === 'preview_order') finalPreview = data.output as Preview;
          } else if (eventName === 'tool_error') {
            setTraces((old) => [...old, { id: nextTraceId.current++, toolName: data.toolName, status: 'error', error: data.error }]);
          } else if (eventName === 'agent_error') {
            setError(data.message || 'Agent error.');
          } else if (eventName === 'done') {
            finalPreview = data.pendingConfirmation || finalPreview;
          }
        }
      }
      setMessages((old) => [...old, { role: 'assistant', content: finishedText || 'I completed the tool steps. Please review the results above.' }]);
      setStreamText('');
      setPreview(finalPreview);
      await refreshCart();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chat failed.');
      setMessages((old) => [...old, { role: 'assistant', content: 'I hit an issue while processing that. Please try again or adjust your request.' }]);
    } finally { setStreaming(false); }
  }

  async function updateQuantity(item: CartItem, quantity: number) {
    if (quantity < 1) return;
    try {
      await api(`/api/cart/items/${item.id}`, token, { method: 'PATCH', body: JSON.stringify({ quantity }) });
      await refreshCart(); setPreview(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Cart update failed.'); }
  }
  async function removeItem(item: CartItem) {
    try { await api(`/api/cart/items/${item.id}`, token, { method: 'DELETE' }); await refreshCart(); setPreview(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove item.'); }
  }

  const totalItems = useMemo(() => cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0, [cart]);

  if (!token) return <AuthScreen onLogin={login}/>;
  if (!profile) return <main className="loading-screen"><div className="spinner"/><p>Loading your Twiggy profile…</p></main>;

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand-line"><span className="brand-dot">✳</span><span>genie <small>by twiggy</small></span></div>
      <div className="topbar-center"><span className="status-pulse"/> YOUR FOOD, THOUGHTFULLY CHOSEN</div>
      <div className="user-menu"><div className="avatar">{(profile.name || profile.email || 'G').slice(0,1).toUpperCase()}</div><div className="user-meta"><strong>{profile.name || profile.email}</strong><small>{profile.city} · {profile.diet}</small></div><button className="icon-button" onClick={logout} title="Log out">↗</button></div>
    </header>
    <main className="workspace">
      <section className="chat-panel">
        <div className="chat-heading"><div><span className="eyebrow">YOUR PERSONAL FOOD ASSISTANT</span><h1>What sounds <em>good?</em></h1><p>Tell me what you want. I’ll take care of the details.</p></div><div className="genie-orb">✳</div></div>
        <div className="profile-chips"><span>◈ {profile.diet}</span>{profile.allergens.map((allergen) => <span className="allergy-chip" key={allergen}>⊘ {allergen}</span>)}<span>⌁ Budget {money(profile.default_budget)}</span></div>
        <div className="conversation">
          {messages.map((message, index) => <div key={index} className={`message-row ${message.role}`}><div className="message-avatar">{message.role === 'assistant' ? '✳' : 'YOU'}</div><div className="message-bubble"><div className="message-content">{message.content}</div></div></div>)}
          {streamText && <div className="message-row assistant"><div className="message-avatar">✳</div><div className="message-bubble"><div className="message-content">{streamText}<span className="cursor">▍</span></div></div></div>}
          {streaming && !streamText && <div className="typing"><span/><span/><span/> Genie is thinking</div>}
          {traces.length > 0 && <div className="trace-box"><div className="trace-title"><span>⌘</span> TOOL ACTIVITY <small>{traces.length} calls</small></div>{traces.map((trace) => <div className="trace-row" key={trace.id}><span className={`trace-state ${trace.status}`}>{trace.status === 'done' ? '✓' : trace.status === 'error' ? '!' : '↻'}</span><div className="trace-main"><strong>{trace.toolName}</strong><small>{trace.status === 'running' ? 'Running securely…' : trace.status === 'error' ? trace.error : 'Completed'}</small></div><span className="trace-chevron">{trace.status === 'done' ? '✓' : '·'}</span></div>)}</div>}
          <div ref={chatEnd}/>
        </div>
        {preview && <div className="preview-card">
          <div className="preview-top"><div><span className="eyebrow">ORDER REVIEW</span><h3>One last look.</h3></div><span className="preview-clock">Expires in 5 min</span></div>
          {preview.items.map((item: any, i: number) => <div className="preview-item" key={item.id || i}><span>{item.quantity} × {item.name}</span><strong>{money(item.line_total ?? item.quantity * item.unit_price)}</strong></div>)}
          <div className="price-line"><span>Subtotal</span><span>{money(preview.subtotal)}</span></div><div className="price-line"><span>Delivery</span><span>{money(preview.delivery_fee)}</span></div><div className="price-line"><span>Taxes</span><span>{money(preview.taxes)}</span></div>
          <div className="preview-total"><span>Total</span><strong>{money(preview.total)}</strong></div>
          <div className="arrival-line">↗ Estimated arrival in {preview.estimated_eta_minutes} minutes</div>
          {preview.requires_additional_confirmation && <div className="caution-box">! {preview.additional_confirmation_reason} A separate acknowledgement is required.</div>}
          {!needsSecondApproval ? <button className="primary-button wide" onClick={() => preview.requires_additional_confirmation ? setNeedsSecondApproval(true) : void confirmOrder(false)}>Yes, place my order <span>→</span></button>
            : <div className="second-approval"><p>Please confirm you understand the amount is above the applicable threshold.</p><button className="primary-button wide" onClick={() => void confirmOrder(true)}>I acknowledge — place order</button></div>}
          <button className="text-button wide" onClick={() => { setPreview(null); setNeedsSecondApproval(false); setNotice('Preview dismissed. Your cart has not been ordered.'); }}>Not now</button>
        </div>}
        {notice && <div className="notice">✓ {notice}</div>}
        {error && <div className="error-banner">{error}<button onClick={() => setError('')}>×</button></div>}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void sendChat(); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Try ‘spicy vegetarian food under ₹300…’" disabled={streaming}/>
          <button type="submit" disabled={!input.trim() || streaming} aria-label="Send message">↑</button>
        </form>
        <div className="composer-foot"><span>✦ Genie checks allergens and diet in the backend.</span><span>Press Enter to send</span></div>
      </section>

      <aside className="side-panel">
        <div className="side-heading"><div><span className="eyebrow">YOUR SELECTION</span><h2>My cart <span className="cart-count">{totalItems}</span></h2></div><button className="subtle-button" onClick={() => void refreshCart()}>↻</button></div>
        {cart?.restaurant_name && <div className="restaurant-tag">⌂ {cart.restaurant_name}</div>}
        {cart?.items.length ? <div className="cart-list">{cart.items.map((item) => <div className="cart-item" key={item.id}><div className="dish-art">✳</div><div className="dish-info"><strong>{item.name}</strong><small>{money(item.unit_price)} each</small><div className="quantity-control"><button onClick={() => void updateQuantity(item, item.quantity - 1)} disabled={item.quantity <= 1}>−</button><span>{item.quantity}</span><button onClick={() => void updateQuantity(item, item.quantity + 1)}>+</button></div></div><div className="dish-price"><strong>{money(item.line_total)}</strong><button onClick={() => void removeItem(item)} title="Remove">×</button></div></div>)}</div>
          : <div className="empty-cart"><div className="empty-art">◌</div><h3>Your cart is waiting.</h3><p>Tell Genie what you're craving and your safe matches will appear here.</p></div>}
        <div className="cart-summary"><div><span>Subtotal</span><strong>{money(cart?.subtotal ?? 0)}</strong></div><div><span>Delivery fee</span><strong>{money(cart?.delivery_fee ?? 0)}</strong></div><div><span>Taxes</span><strong>{money(cart?.taxes ?? 0)}</strong></div><div className="summary-total"><span>Total</span><strong>{money(cart?.total ?? 0)}</strong></div>{cart?.items.length ? <p className="cart-caption">Final total is revalidated before order placement.</p> : null}</div>
        {latestOrder && <div className="order-card"><span className="eyebrow">LATEST ORDER</span><div className="order-id">{latestOrder.order_id}</div><div className="order-status"><span className="status-pulse"/>{latestOrder.status.replaceAll('_',' ')}</div><small>ETA estimate: {latestOrder.estimated_eta_minutes} min</small></div>}
        <div className="safety-card"><div className="safety-icon">✓</div><div><strong>Safety comes first</strong><p>Your {profile.diet} diet and {profile.allergens.length ? profile.allergens.join(', ') : 'allergen'} restrictions are checked on every cart and checkout operation.</p></div></div>
        <div className="powered-note">POWERED BY TWIGGY COMMERCE + MCP</div>
      </aside>
    </main>
  </div>;
}

export default App;
