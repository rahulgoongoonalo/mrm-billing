import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { followUpApi } from '../../services/api';
import Icon from '../Icon';
import { go, useFuToast } from './fuContext';
import { COMPANY_BADGE, ago, errMsg, fmtWhen, inr } from './fuShared';

// The bell in the top bar: what was entered in MRM / Kangabeats lately —
// payments, royalty, new or changed clients. New ones (since you last
// opened it) are counted on the bell; it checks again every 2 minutes.

const LOOK = {
  payment: ['wallet', 'green'],
  correction: ['wallet', 'red'],
  royalty: ['file-text', 'blue'],
  adjustment: ['percent', 'purple'],
  deleted: ['trash', 'red'],
  'client-new': ['plus', 'blue'],
  'client-edit': ['edit', 'orange'],
  'client-off': ['user-minus', 'grey'],
  'client-on': ['check', 'green'],
  'client-moved': ['repeat', 'purple'],
};
const FILTERS = [
  ['', 'All', () => true],
  ['new', 'Unread', (u) => u.isNew],
  ['pay', 'Payments', (u) => u.kind === 'payment' || u.kind === 'correction'],
  ['roy', 'Royalty', (u) => u.kind === 'royalty' || u.kind === 'adjustment' || u.kind === 'deleted'],
  ['cli', 'Clients', (u) => u.kind.startsWith('client-')],
];

export function updateTitle(u) {
  switch (u.kind) {
    case 'payment': return `Payment entered ${inr(u.payment)}`;
    case 'correction': return `Payment corrected ${inr(u.payment)}`;
    case 'royalty': return `${u.royalty < 0 ? 'Royalty reduced' : u.newMonth ? 'New royalty' : 'Royalty added'} ${inr(u.royalty)}`;
    case 'adjustment': return u.tds ? `TDS entered ${inr(u.tds)}` : `Adjustment ${inr(u.extra)}`;
    case 'deleted': return 'Month entry deleted';
    case 'client-new': return 'New client added';
    case 'client-edit': return `${u.changes.map((c) => c.label).join(', ')} changed`;
    case 'client-on': return 'Client active again';
    default: return u.text || 'Changed';
  }
}
const detail = (u) => {
  if (u.kind === 'client-edit') return u.changes.map((c) => `${c.from || '—'} → ${c.to || '—'}`).join(' · ');
  const bits = [];
  if (u.month) bits.push(`${u.month} entry`);
  if (u.kind === 'royalty' && u.fee) bits.push(`our fee ${inr(u.fee)}`);
  if (u.kind === 'payment' && u.tds) bits.push(`TDS ${inr(u.tds)}`);
  return bits.join(' · ');
};
const dayLabel = (v) => {
  const a = ago(v);
  return a === 'today' ? 'Today' : a === 'yesterday' ? 'Yesterday' : new Date(v).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
};

function FuUpdates() {
  const notify = useFuToast();
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('');
  const [undo, setUndo] = useState(null);     // the updates just deleted
  const [sel, setSel] = useState(() => new Set()); // ticked updates (for read / unread / delete together)
  const latest = useRef(null);

  // Count new updates; pop a note when one arrives while the page is open.
  const check = useCallback(async () => {
    try {
      const { data: d } = await followUpApi.updatesCount();
      setCount(d.unseen);
      if (d.latest && latest.current && d.latest.id !== latest.current && !document.hidden) {
        notify(`New: ${updateTitle(d.latest)} – ${d.latest.clientName}`);
      }
      latest.current = d.latest?.id || latest.current || 'none';
    } catch { /* the bell just stays as it was */ }
  }, [notify]);
  useEffect(() => {
    check();
    const t = setInterval(check, 2 * 60 * 1000);
    const onShow = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, [check]);

  const load = async () => {
    try {
      const { data: d } = await followUpApi.updates();
      setData(d);
      setCount(d.unseen);
    } catch (e) { notify(errMsg(e, 'Could not load the updates'), 'error'); setOpen(false); }
  };
  const show = () => { setOpen(true); setData(null); setFilter(''); setUndo(null); setSel(new Set()); load(); };

  // read | unread | delete | restore — shown at once, saved in the background.
  const apply = (items) => { setData((d) => ({ ...d, items })); setCount(items.filter((u) => u.isNew).length); };
  const mark = async (list, action) => {
    if (!list.length) return;
    const ids = new Set(list.map((u) => u.id));
    setSel((x) => new Set([...x].filter((id) => !ids.has(id))));
    if (action === 'delete') { apply(data.items.filter((u) => !ids.has(u.id))); setUndo(list); }
    else apply(data.items.map((u) => (ids.has(u.id) ? { ...u, isNew: action === 'unread' } : u)));
    try { await followUpApi.updatesMark([...ids], action); } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); load(); }
  };
  const restore = async () => {
    const list = undo; setUndo(null);
    apply([...data.items, ...list].sort((a, b) => new Date(b.at) - new Date(a.at)));
    try { await followUpApi.updatesMark(list.map((u) => u.id), 'restore'); } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); load(); }
  };
  const markAllRead = async () => {
    apply(data.items.map((u) => ({ ...u, isNew: false })));
    try { await followUpApi.updatesSeen(); } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); load(); }
  };
  // Opening a client does NOT mark the update read – only the buttons do.
  const openClient = (u) => {
    setOpen(false);
    go(`#/home?q=${encodeURIComponent(u.clientId)}`);
  };
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const groups = useMemo(() => {
    if (!data) return [];
    const f = FILTERS.find(([k]) => k === filter)[2];
    const out = [];
    for (const u of data.items.filter(f)) {
      const d = dayLabel(u.at);
      if (!out.length || out[out.length - 1].day !== d) out.push({ day: d, items: [] });
      out[out.length - 1].items.push(u);
    }
    return out;
  }, [data, filter]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([k, , f]) => [k, data ? data.items.filter(f).length : 0])), [data]);
  const visible = groups.flatMap((g) => g.items);
  const picked = data ? data.items.filter((u) => sel.has(u.id)) : [];
  const allOn = visible.length > 0 && visible.every((u) => sel.has(u.id));
  const toggle = (id) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSel(allOn ? new Set() : new Set(visible.map((u) => u.id)));

  return (
    <>
      <button className={`fu-bell ${count ? 'has' : ''}`} onClick={show} title="Updates from MRM and Kangabeats" aria-label={`Updates${count ? ` (${count} new)` : ''}`}>
        <Icon name="bell" size={18} />
        <span className="fu-bell-text">Updates</span>
        {count > 0 && <b>{count > 99 ? '99+' : count}</b>}
      </button>

      {open && (
        <div className="fu-drawer-wrap" onClick={() => setOpen(false)}>
          <aside className="fu-drawer" onClick={(e) => e.stopPropagation()} aria-label="Updates">
            <div className="fu-drawer-head">
              <div>
                <h3>Updates</h3>
                <p>Entered in MRM and Kangabeats · last 14 days</p>
              </div>
              <button className="fu-drawer-close" onClick={() => setOpen(false)} aria-label="Close"><Icon name="close" size={18} /></button>
            </div>
            <div className="fu-filters fu-drawer-filters">
              {FILTERS.map(([k, l]) => (
                <button key={k || 'all'} className={filter === k ? 'on' : ''} onClick={() => { setFilter(k); setSel(new Set()); }}>{l} {counts[k]}</button>
              ))}
            </div>
            {data && data.items.length > 0 && (
              <div className={`fu-drawer-actions ${picked.length ? 'picking' : ''}`}>
                <label className="fu-selall">
                  <input type="checkbox" checked={allOn} onChange={toggleAll} disabled={!visible.length} />
                  {picked.length ? `${picked.length} selected` : 'Select all'}
                </label>
                {picked.length ? (
                  <>
                    <button className="fu-act-main" onClick={() => mark(picked, 'read')} disabled={!picked.some((u) => u.isNew)}><Icon name="check" size={14} /> Mark as read</button>
                    <button onClick={() => mark(picked, 'unread')} disabled={!picked.some((u) => !u.isNew)}><Icon name="mail" size={14} /> Mark unread</button>
                    <button className="fu-act-del" onClick={() => mark(picked, 'delete')}><Icon name="trash" size={14} /> Delete</button>
                    <button className="fu-act-x" onClick={() => setSel(new Set())} title="Clear the selection"><Icon name="close" size={14} /></button>
                  </>
                ) : (
                  <>
                    <button onClick={markAllRead} disabled={!counts.new}><Icon name="check" size={14} /> Mark all read</button>
                    <button onClick={() => mark(data.items.filter((u) => !u.isNew), 'delete')} disabled={counts.new === data.items.length}><Icon name="trash" size={14} /> Delete read</button>
                  </>
                )}
              </div>
            )}
            {undo && (
              <div className="fu-undo">
                <span>{undo.length === 1 ? '1 update deleted' : `${undo.length} updates deleted`}</span>
                <button onClick={restore}>Undo</button>
                <button className="fu-undo-x" onClick={() => setUndo(null)} aria-label="Hide"><Icon name="close" size={14} /></button>
              </div>
            )}
            <div className="fu-drawer-body">
              {!data && <div className="fu-loading"><div className="spinner" /></div>}
              {data && !groups.length && <div className="fu-none">{filter === 'new' ? 'All caught up – nothing unread.' : 'Nothing here in the last 14 days.'}</div>}
              {groups.map((g) => (
                <section key={g.day}>
                  <h4 className="fu-drawer-day">{g.day}</h4>
                  {g.items.map((u) => {
                    const [icon, tone] = LOOK[u.kind] || ['activity', 'grey'];
                    return (
                      <div key={u.id} role="button" tabIndex={0} className={`fu-upd ${u.isNew ? 'new' : ''} ${sel.has(u.id) ? 'sel' : ''}`} onClick={() => openClient(u)} onKeyDown={(e) => { if (e.key === 'Enter') openClient(u); }}>
                        <span className="fu-upd-check" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={sel.has(u.id)} onChange={() => toggle(u.id)} aria-label="Select" />
                        </span>
                        <span className={`fu-upd-icon fu-pill-${tone}`}><Icon name={icon} size={16} /></span>
                        <span className="fu-upd-main">
                          <b className={`fu-${tone === 'grey' ? 'grey' : tone}`}>{updateTitle(u)}</b>
                          <span className="fu-upd-client">{u.clientName} <i>{u.clientId} · {COMPANY_BADGE[u.company]}</i></span>
                          {detail(u) && <span className="fu-upd-detail">{detail(u)}</span>}
                          <small>{u.byName} · {fmtWhen(u.at)}</small>
                        </span>
                        <span className="fu-upd-side">
                          {u.balance != null && <span className="fu-upd-due"><small>due now</small>{inr(u.balance)}</span>}
                          <span className="fu-upd-acts" onClick={(e) => e.stopPropagation()}>
                            <button className={u.isNew ? 'fu-upd-read' : ''} onClick={() => mark([u], u.isNew ? 'read' : 'unread')}>
                              <Icon name={u.isNew ? 'check' : 'mail'} size={13} /> {u.isNew ? 'Mark as read' : 'Mark unread'}
                            </button>
                            <button className="fu-upd-del" onClick={() => mark([u], 'delete')} title="Delete"><Icon name="trash" size={13} /></button>
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}

export default FuUpdates;
