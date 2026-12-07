import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { followUpApi } from '../../services/api';
import Icon from '../Icon';
import { useFuToast } from './fuContext';
import {
  CHOICES, COMPANY_BADGE, OUTCOME_LABEL, OUTCOME_TONE, addDays, ago, errMsg, fmtDay, fmtWhen, inr, monthName,
  nextStep, phoneList, standing, todayIST,
} from './fuShared';

// The whole follow-up job on one screen, laid out like Data Entry:
// clients on the left, the picked client on the right. Message the client,
// tap what happened, pick the next date, Save — and the next client opens.

const TABS = [
  ['call', 'To call', 'Everyone who owes money and needs a message now. Start from the top: message the client, tap what happened, Save — the next client opens.'],
  ['waiting', 'Waiting', 'Said “No reply”, “Will pay” or “Follow up later”. They wait here and come back to To call by themselves on the date you picked (or open one and tap “Move to To call now”).'],
  ['team', 'With team', 'Said “Says paid” (accounts check the payment) or “Problem” (sent to a senior). They come back to To call when that person answers.'],
  ['off', 'Not calling', 'Clients you chose to stop calling, with the reason. Open one and tap “Start calling again” to bring it back.'],
  ['', 'All', 'Every client with money due, whatever their state.'],
];

// Quick filters inside To call.
const FILTERS = [
  ['missed', 'Broke promise', (r) => r.promise?.status === 'missed'],
  ['late', 'Late', (r) => r.status === 'overdue' && r.promise?.status !== 'missed'],
  ['today', 'Today', (r) => r.status === 'today'],
  ['new', 'Not contacted', (r) => r.status === 'new'],
  ['never', 'Never paid', (r) => r.neverPaid],
  ['mrm', 'MRM', (r) => r.company === 'mrm'],
  ['kangabeats', 'Kangabeats', (r) => r.company === 'kangabeats'],
];

// How the list is ordered. '' keeps the suggested order (who to message first).
// The choice is remembered on this computer.
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthOrder = (s) => { const [m, y] = String(s || '').split(' '); return Number(y) * 12 + MON3.indexOf(m); };
const time = (v) => (v ? new Date(v).getTime() : 0);
const SORTS = [
  ['', 'Suggested order', null],
  ['entry-new', 'Latest entry first', (a, b) => time(b.lastEntryAt) - time(a.lastEntryAt)],
  ['entry-old', 'Oldest entry first', (a, b) => (time(a.lastEntryAt) || Infinity) - (time(b.lastEntryAt) || Infinity)],
  ['due-old', 'Owing longest first', (a, b) => (b.monthsUnpaid || 0) - (a.monthsUnpaid || 0)],
  ['due-new', 'Owing shortest first', (a, b) => (a.monthsUnpaid || 0) - (b.monthsUnpaid || 0)],
  ['big', 'Biggest amount first', (a, b) => b.balance - a.balance],
  ['small', 'Smallest amount first', (a, b) => a.balance - b.balance],
  ['paid-old', 'Paid longest ago first', (a, b) => (a.neverPaid ? -Infinity : monthOrder(a.lastPayment)) - (b.neverPaid ? -Infinity : monthOrder(b.lastPayment))],
  ['msg-old', 'Messaged longest ago first', (a, b) => time(a.lastContactAt) - time(b.lastContactAt)],
  ['msg-new', 'Messaged recently first', (a, b) => time(b.lastContactAt) - time(a.lastContactAt)],
  ['name', 'Name A–Z', (a, b) => a.name.localeCompare(b.name)],
];
const SORT_KEY = 'fuSort';
const savedSort = () => { try { const v = localStorage.getItem(SORT_KEY); return SORTS.some(([k]) => k === v) ? v : ''; } catch (e) { return ''; } };

const blank = () => ({ outcome: '', nextDate: '', promiseAmount: '', promiseDate: '', paymentRef: '', nextOwner: '', feedback: '' });
const typing = (el) => el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);

function DateChips({ value, onChange, options }) {
  const today = todayIST();
  return (
    <div className="fu-dates">
      {options.map(([label, n]) => {
        const d = addDays(today, n);
        return <button type="button" key={label} className={value === d ? 'on' : ''} onClick={() => onChange(d)}>{label}<small>{fmtDay(d)}</small></button>;
      })}
      <input type="date" value={value} min={today} onChange={(e) => onChange(e.target.value)} aria-label="Pick a date" />
    </div>
  );
}

function FuHome({ params = {} }) {
  const notify = useFuToast();
  const [home, setHome] = useState(null);
  const [tab, setTab] = useState(TABS.some(([k]) => k === params.tab) ? params.tab : 'call');
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState(params.q || '');
  const [sort, setSort] = useState(savedSort);
  const [selected, setSelected] = useState(null);     // row key
  const [client, setClient] = useState(null);         // detail of the selected client
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const [stopReason, setStopReason] = useState(null);
  const formRef = useRef(null);

  const loadHome = useCallback(async (fresh = false) => {
    try {
      const r = await followUpApi.home(fresh ? { refresh: 1 } : {});
      setHome(r.data);
      return r.data;
    } catch (e) { notify(errMsg(e, 'Could not load the list'), 'error'); return null; }
  }, [notify]);
  useEffect(() => { loadHome(); }, [loadHome]);

  const tabRows = useMemo(() => {
    if (!home) return [];
    const q = search.trim().toLowerCase();
    return home.rows.filter((r) => (q ? `${r.name} ${r.clientId}`.toLowerCase().includes(q) : !tab || r.group === tab));
  }, [home, tab, search]);
  const filterCounts = useMemo(() => Object.fromEntries(FILTERS.map(([k, , f]) => [k, tabRows.filter(f).length])), [tabRows]);
  const list = useMemo(() => {
    const f = FILTERS.find(([k]) => k === filter);
    const rows = f && !search ? tabRows.filter(f[2]) : tabRows;
    const by = SORTS.find(([k]) => k === sort)?.[2];
    // ties keep the suggested order (Array.sort is stable)
    return by ? [...rows].sort(by) : rows;
  }, [tabRows, filter, search, sort]);
  const pickSort = (v) => {
    setSort(v);
    try { localStorage.setItem(SORT_KEY, v); } catch (e) { /* storage unavailable */ }
  };
  const counts = useMemo(() => {
    const c = { '': 0 };
    for (const r of home?.rows || []) { c[r.group] = (c[r.group] || 0) + 1; c['']++; }
    return c;
  }, [home]);

  const open = useCallback(async (row) => {
    if (!row) { setSelected(null); setClient(null); return; }
    setSelected(row.key); setClient(null); setForm(blank()); setAllHistory(false); setStopReason(null);
    try {
      const r = await followUpApi.client(row.company, row.clientId);
      setClient(r.data);
    } catch (e) { notify(errMsg(e, 'Could not open this client'), 'error'); }
    if (window.innerWidth < 1024) setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
  }, [notify]);

  // Open the first client of the list when nothing is picked.
  useEffect(() => {
    if (home && !selected && list.length) open(list[0]);
  }, [home, list, selected, open]);

  const pick = (key) => {
    const c = client?.client;
    setForm({
      ...blank(),
      feedback: form.feedback,
      outcome: key,
      nextDate: key === 'no-answer' ? addDays(todayIST(), 1) : key === 'call-back' ? addDays(todayIST(), 3) : '',
      promiseAmount: key === 'promised' && c ? String(Math.round(c.balance)) : '',
      promiseDate: key === 'promised' ? addDays(todayIST(), 7) : '',
      nextOwner: key === 'escalated' ? (home.settings.escalationOwners?.[0] || home.settings.accountsOwner) : '',
    });
  };

  const goNext = async (fromKey) => {
    const i = list.findIndex((r) => r.key === fromKey);
    const next = list.slice(i + 1).find((r) => r.key !== fromKey) || null;
    await loadHome();
    if (next) open(next); else { setSelected(null); setClient(null); }
  };

  const save = async () => {
    const c = client.client;
    if (!form.outcome) { notify('Tap what happened first', 'error'); return; }
    if (form.outcome === 'escalated' && !form.feedback.trim()) { notify('Write what the problem is', 'error'); return; }
    setSaving(true);
    try {
      await followUpApi.logEvent(c.company, c.clientId, { ...form, channel: 'whatsapp' });
      notify(`Saved – ${nextStep(form, home.settings)}`);
      await goNext(c.key);
    } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); } finally { setSaving(false); }
  };

  // Keys: 1–5 pick the answer, Ctrl+Enter saves.
  const keys = useRef({});
  keys.current = { client, pick, save, saving, opt: form.outcome };
  useEffect(() => {
    const onKey = (e) => {
      const k = keys.current;
      if (!k.client || k.client.client.hold) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (k.opt && !k.saving) { e.preventDefault(); k.save(); }
        return;
      }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const i = Number(e.key) - 1;
      if (i >= 0 && i < CHOICES.length) { e.preventDefault(); k.pick(CHOICES[i].key); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeTask = async (found) => {
    const c = client.client;
    setSaving(true);
    try {
      await followUpApi.updateTask(c.hold.taskId, {
        status: 'done',
        resolution: found ? 'Payment found' : (form.feedback.trim() || 'Payment not found – call again'),
        // Found: give accounts a few days to enter it; the balance then drops by itself.
        nextDate: found ? addDays(todayIST(), 3) : todayIST(),
      });
      notify(found ? `Closed – payment found. Check again on ${fmtDay(addDays(todayIST(), 3))}` : 'Back in the call list');
      await loadHome();
      open(c);
    } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); } finally { setSaving(false); }
  };
  const solveProblem = async () => {
    const c = client.client;
    if (!form.feedback.trim()) { notify('Write what was decided', 'error'); return; }
    setSaving(true);
    try {
      await followUpApi.updateTask(c.hold.taskId, { status: 'done', resolution: form.feedback.trim(), nextDate: todayIST() });
      notify('Done – back in the call list');
      await loadHome();
      open(c);
    } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); } finally { setSaving(false); }
  };

  // A Waiting client comes back by itself on its date; this brings it back now.
  const callNow = async () => {
    const c = client.client;
    setSaving(true);
    try {
      await followUpApi.logEvent(c.company, c.clientId, { outcome: 'note', channel: 'other', nextDate: todayIST(), feedback: 'Moved back to To call' });
      notify('Back in To call');
      await loadHome();
      open(c);
    } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); } finally { setSaving(false); }
  };

  const setCalling = async (on) => {
    const c = client.client;
    if (!on && !String(stopReason || '').trim()) { notify('Write why calls should stop', 'error'); return; }
    try {
      await followUpApi.saveWork(c.company, c.clientId, on ? { excluded: false } : { excluded: true, excludedReason: stopReason.trim() });
      notify(on ? 'Back in the call list' : 'Calls stopped for this client');
      await loadHome();
      open(c);
    } catch (e) { notify(errMsg(e, 'Could not save'), 'error'); }
  };

  const exportXlsx = () => {
    const tabName = search ? `search "${search}"` : TABS.find(([k]) => k === tab)[1];
    const ws = XLSX.utils.aoa_to_sheet([
      [`Money Follow Up – ${tabName} – ${fmtDay(todayIST())}`],
      [],
      ['Company', 'Client ID', 'Client', 'Due', 'Phone', 'Where it stands', 'Months unpaid', 'Last message', 'Last note', 'Last payment'],
      ...list.map((r) => [COMPANY_BADGE[r.company], r.clientId, r.name, r.balance, r.phone, standing(r).text, r.monthsUnpaid ?? '',
        r.lastContactAt ? fmtWhen(r.lastContactAt) : '', r.lastFeedback || '', r.lastPayment || 'Never']),
      [],
      ['', '', `Total (${list.length})`, list.reduce((a, r) => a + r.balance, 0)],
    ]);
    ws['!cols'] = [8, 11, 34, 14, 24, 34, 8, 16, 50, 12].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Follow Up');
    XLSX.writeFile(wb, `Follow_Up_${todayIST()}.xlsx`);
  };

  // History: what was logged plus payments entered in billing, newest first.
  const history = useMemo(() => {
    if (!client) return [];
    const evs = client.events.map((e) => ({ at: new Date(e.contactAt || e.at), e }));
    const rcs = client.receipts.map((r) => ({ at: new Date(r.at), r }));
    return [...evs, ...rcs].sort((a, b) => b.at - a.at);
  }, [client]);

  if (!home) return <div className="fu-loading"><div className="spinner" /><span>Reading MRM and Kangabeats balances…</span></div>;
  const t = home.totals;
  const c = client?.client;
  const row = home.rows.find((r) => r.key === selected);
  const phones = c ? phoneList(c.phone) : [];
  const link = client?.ledger.statementUrl;
  const opt = form.outcome;
  const done = t.today?.clients || 0;
  const left = counts.call || 0;
  const pct = done + left ? Math.round((done / (done + left)) * 100) : 0;
  const pr = t.promises || { clients: 0, amount: 0, broken: 0, dueToday: 0 };
  const step = opt ? nextStep(form, home.settings) : '';

  return (
    <div className="fu-page">
      <div className="stats-grid fu-stats4">
        <div className="stat-card">
          <div className="stat-label">Total due · MRM + KB</div>
          <div className="stat-value">{inr(t.due)}</div>
          <div className="stat-sub">{t.clients} clients{t.notCalled > 0 ? ` · ${inr(t.notCalled)} not being called` : ''}</div>
        </div>
        <div className="stat-card" style={{ '--card-accent': 'var(--accent-orange)' }}>
          <div className="stat-label">Today’s work</div>
          <div className="stat-value">{done} <small className="fu-of">done · {left} to call</small></div>
          <div className="fu-progress" title={`${pct}% of today’s list done`}><i style={{ width: `${pct}%` }} /></div>
          <div className="stat-sub">{t.today?.mine ? `You: ${t.today.mine} · ` : ''}{t.today?.promises ? `${t.today.promises} promised ${inr(t.today.promised)} today` : 'No promises yet today'}</div>
        </div>
        <div className="stat-card" style={{ '--card-accent': 'var(--accent-purple)' }}>
          <div className="stat-label">Promised, not yet paid</div>
          <div className="stat-value">{inr(pr.amount)}</div>
          <div className="stat-sub">
            {pr.clients} clients
            {pr.broken > 0 && <> · <button className="fu-inline-link fu-red" onClick={() => { setSearch(''); setTab('call'); setFilter('missed'); setSelected(null); }}>{pr.broken} broke the promise</button></>}
            {pr.dueToday > 0 && <> · <span className="fu-orange">{pr.dueToday} due today</span></>}
          </div>
        </div>
        <div className="stat-card" style={{ '--card-accent': 'var(--accent-green)' }}>
          <div className="stat-label">Collected in {monthName(home.day)}</div>
          <div className="stat-value">{inr(t.collectedThisMonth)}</div>
          <div className="stat-sub">{t.paymentsThisMonth} payments entered</div>
        </div>
      </div>

      <div className="fu-tabs-row">
        <div className="month-tabs fu-tabs">
          {TABS.map(([k, l]) => (
            <button key={k || 'all'} className={`month-tab ${!search && tab === k ? 'active' : ''}`} onClick={() => { setSearch(''); setTab(k); setFilter(''); setSelected(null); }}>
              {l} <span className="fu-count">{counts[k] || 0}</span>
            </button>
          ))}
        </div>
        <div className="fu-tools">
          <button className="btn btn-secondary btn-sm" onClick={() => loadHome(true)} title="Read the balances again"><Icon name="refresh" size={14} /> Refresh</button>
          <button className="btn btn-secondary btn-sm" onClick={exportXlsx} disabled={!list.length}><Icon name="download" size={14} /> Excel</button>
        </div>
      </div>

      {!search && <div className="fu-tabhelp"><Icon name="alert" size={15} /> {TABS.find(([k]) => k === tab)[2]}</div>}

      <div className="content-grid">
        <aside className="client-panel">
          <div className="client-panel-header">
            <h3>{search ? 'Search' : TABS.find(([k]) => k === tab)[1]} · {list.length}</h3>
            <div className="client-search">
              <Icon name="search" size={16} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search any client or ID" />
            </div>
            {!search && tabRows.length > 0 && (
              <div className="fu-filters">
                <button className={!filter ? 'on' : ''} onClick={() => { setFilter(''); setSelected(null); }}>All {tabRows.length}</button>
                {FILTERS.filter(([k]) => filterCounts[k] > 0 && filterCounts[k] < tabRows.length).map(([k, l]) => (
                  <button key={k} className={`fu-f-${k} ${filter === k ? 'on' : ''}`} onClick={() => { setFilter(filter === k ? '' : k); setSelected(null); }}>{l} {filterCounts[k]}</button>
                ))}
              </div>
            )}
            {tabRows.length > 1 && (
              <label className={`fu-sort ${sort ? 'on' : ''}`}>
                <Icon name="list" size={14} />
                <span>Sort</span>
                <select value={sort} onChange={(e) => pickSort(e.target.value)} aria-label="Sort the list">
                  {SORTS.map(([k, l]) => <option key={k || 'suggested'} value={k}>{l}</option>)}
                </select>
                {sort && <button type="button" className="fu-sort-x" onClick={(e) => { e.preventDefault(); pickSort(''); }} title="Back to suggested order"><Icon name="close" size={12} /></button>}
              </label>
            )}
          </div>
          <div className="client-list fu-list">
            {!list.length && <div className="fu-none">{search ? 'No client found.' : tab === 'call' && !filter ? 'Everyone is done. Well done!' : 'Nobody here.'}</div>}
            {list.map((r) => {
              const s = standing(r);
              return (
                <div key={r.key} className={`client-item fu-item fu-tone-${s.tone} ${selected === r.key ? 'selected' : ''}`} onClick={() => open(r)}>
                  <div className="fu-item-top">
                    <span className="client-name">{r.isTest && <span className="fu-test">TEST</span>}{r.name}</span>
                    <b className="fu-amt">{inr(r.balance)}</b>
                  </div>
                  <div className="fu-item-sub">
                    <span className={`fu-state fu-${s.tone}`}><i className={`fu-dot fu-bg-${s.tone}`} />{s.text}</span>
                    {r.neverPaid ? <span className="fu-age fu-age-red">Never paid</span>
                      : r.monthsUnpaid >= 3 ? <span className={`fu-age ${r.monthsUnpaid >= 9 ? 'fu-age-red' : ''}`}>{r.monthsUnpaid} mo unpaid</span> : null}
                  </div>
                  <div className="fu-item-meta">
                    <span className="client-id">{r.clientId} · {COMPANY_BADGE[r.company]}</span>
                    {r.recent?.kind === 'payment' ? <span className="fu-recent fu-green">Paid {inr(r.recent.payment)} {ago(r.recent.at)}</span>
                      : r.recent?.kind === 'royalty' ? <span className="fu-recent fu-blue">New royalty {ago(r.recent.at)}</span>
                        : sort.startsWith('entry') && r.lastEntryAt ? <span>Entry {ago(r.lastEntryAt)}</span>
                          : r.lastContactAt && <span>Msg {ago(r.lastContactAt)}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        <section className="data-form" ref={formRef}>
          {!selected ? (
            <div className="fu-none fu-none-big"><Icon name="check" size={28} /><span>{list.length ? 'Pick a client from the list.' : 'Nothing left here.'}</span></div>
          ) : !client ? (
            <div className="fu-loading"><div className="spinner" /></div>
          ) : (
            <>
              <div className="form-header">
                <div className="form-header-info">
                  <h2>{c.isTest && <span className="fu-test">TEST</span>}{c.name}</h2>
                  <span>
                    {c.clientId} · {COMPANY_BADGE[c.company]}
                    {row && <> · <span className={`fu-pill fu-pill-${standing(row).tone}`}>{standing(row).text}</span></>}
                  </span>
                </div>
                <div className="fu-due">
                  <span className="month-badge">{inr(c.balance, 2)}</span>
                  <small>due as at {c.asAt}</small>
                </div>
              </div>

              <div className="form-body">
                {row?.recent?.kind === 'payment' && (
                  <div className="fu-paidnote">
                    <Icon name="wallet" size={16} />
                    <span>A payment of <b>{inr(row.recent.payment)}</b> was entered {ago(row.recent.at)}. The due above already counts it – check before sending a reminder.</span>
                  </div>
                )}
                <div className="fu-facts">
                  <div>
                    <small>Owes since</small>
                    <b>{c.owingFrom || '–'}</b>
                    <span className={c.monthsUnpaid >= 9 ? 'fu-red' : c.monthsUnpaid >= 3 ? 'fu-orange' : ''}>{c.monthsUnpaid ? `${c.monthsUnpaid} months` : ''}</span>
                  </div>
                  <div>
                    <small>Last paid</small>
                    <b className={c.lastPayment ? '' : 'fu-red'}>{c.lastPayment || 'Never'}</b>
                    <span>{c.lastPayment ? inr(c.lastPaymentAmount) : ''}</span>
                  </div>
                  <div>
                    <small>Last message</small>
                    <b>{c.lastContactAt ? ago(c.lastContactAt) : 'Not yet'}</b>
                    <span>{c.lastContactOutcome ? OUTCOME_LABEL[c.lastContactOutcome] || c.lastContactOutcome : ''}</span>
                  </div>
                  <div>
                    <small>{c.promise && c.promise.status !== 'kept' ? 'Promised' : 'Messages sent'}</small>
                    {c.promise && c.promise.status !== 'kept'
                      ? <><b className={c.promise.status === 'missed' ? 'fu-red' : 'fu-green'}>{inr(c.promise.amount || c.balance)}</b><span>by {fmtDay(c.promise.date)}</span></>
                      : <><b>{c.contacts || 0}</b><span>{c.contacts ? 'so far' : ''}</span></>}
                  </div>
                </div>

                <div className="fu-contact">
                  {phones.map((p) => (
                    <div key={p} className="fu-contact-phone">
                      <span><Icon name="phone" size={15} /> {p}</span>
                    </div>
                  ))}
                  {!phones.length && <span className="fu-muted">No phone number – add it in Client Master of {COMPANY_BADGE[c.company]}.</span>}
                  <div className="fu-contact-end">
                    {c.email && <span className="fu-muted"><Icon name="mail" size={14} /> {c.email}</span>}
                    <a className="btn btn-secondary btn-sm" href={link} target="_blank" rel="noreferrer">Statement</a>
                  </div>
                </div>

                {c.hold && (
                  <div className="fu-box fu-box-purple">
                    <b>Waiting for {c.hold.owner}: {c.hold.kind === 'verify-payment' ? 'client says paid – check the payment' : 'problem to sort out'}</b>
                    {client.tasks.find((x) => String(x._id) === String(c.hold.taskId))?.detail && <p>{client.tasks.find((x) => String(x._id) === String(c.hold.taskId)).detail}</p>}
                    {c.hold.kind === 'verify-payment' ? (
                      <div className="fu-row">
                        <button className="btn btn-success btn-sm" onClick={() => closeTask(true)} disabled={saving}>Payment found</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => closeTask(false)} disabled={saving}>Not found – call again</button>
                      </div>
                    ) : (
                      <div className="fu-row">
                        <input className="fu-input" value={form.feedback} onChange={(e) => setForm({ ...form, feedback: e.target.value })} placeholder="What was decided?" />
                        <button className="btn btn-success btn-sm" onClick={solveProblem} disabled={saving}>Sorted – call again</button>
                      </div>
                    )}
                  </div>
                )}

                {c.status === 'upcoming' && !c.hold && (
                  <div className="fu-box">
                    <b>Waiting till {fmtDay(c.nextDate)}{c.promise ? ' – promised to pay' : ''}. It goes back to To call by itself on that day.</b>
                    <div className="fu-row"><button className="btn btn-secondary btn-sm" onClick={callNow} disabled={saving}>Move to To call now</button></div>
                  </div>
                )}

                {c.excluded && (
                  <div className="fu-box">
                    <b>Not being called{c.excludedReason ? `: ${c.excludedReason}` : ''}</b>
                    <div className="fu-row"><button className="btn btn-secondary btn-sm" onClick={() => setCalling(true)}>Start calling again</button></div>
                  </div>
                )}

                {!c.hold && (
                  <>
                    <h4 className="fu-label">What happened? <span className="fu-keyhint">keys 1–5</span></h4>
                    <div className="fu-choices">
                      {CHOICES.map((o, i) => (
                        <button key={o.key} type="button" className={`fu-c-${o.tone} ${opt === o.key ? 'on' : ''}`} onClick={() => pick(o.key)}>
                          <kbd>{i + 1}</kbd>
                          <Icon name={o.icon} size={20} /> {o.label}
                        </button>
                      ))}
                    </div>

                    {(opt === 'no-answer' || opt === 'call-back') && (
                      <>
                        <h4 className="fu-label">Follow up again on</h4>
                        <DateChips value={form.nextDate} onChange={(d) => setForm({ ...form, nextDate: d })} options={[['Tomorrow', 1], ['In 3 days', 3], ['Next week', 7], ['In 15 days', 15]]} />
                      </>
                    )}
                    {opt === 'promised' && (
                      <>
                        <h4 className="fu-label">How much, and by when?</h4>
                        <div className="fu-row">
                          <span className="fu-rs">₹</span>
                          <input className="fu-input fu-amount" type="number" min="1" value={form.promiseAmount} onChange={(e) => setForm({ ...form, promiseAmount: e.target.value })} />
                          {Number(form.promiseAmount) > 0 && Number(form.promiseAmount) < c.balance - 1 && <span className="fu-muted">part payment · {inr(c.balance - Number(form.promiseAmount))} will still be due</span>}
                        </div>
                        <DateChips value={form.promiseDate} onChange={(d) => setForm({ ...form, promiseDate: d })} options={[['In 3 days', 3], ['Next week', 7], ['In 15 days', 15], ['In a month', 30]]} />
                      </>
                    )}
                    {opt === 'paid-claimed' && (
                      <>
                        <h4 className="fu-label">Payment details (if they gave any)</h4>
                        <input className="fu-input" value={form.paymentRef} onChange={(e) => setForm({ ...form, paymentRef: e.target.value })} placeholder="UTR / cheque no. / date / amount" />
                      </>
                    )}
                    {opt === 'escalated' && (
                      <>
                        <h4 className="fu-label">Send to</h4>
                        <select className="fu-input" value={form.nextOwner} onChange={(e) => setForm({ ...form, nextOwner: e.target.value })}>
                          {[...new Set([...(home.settings.escalationOwners || []), home.settings.accountsOwner, ...home.people])].map((p) => <option key={p}>{p}</option>)}
                        </select>
                      </>
                    )}

                    {opt && (
                      <>
                        <h4 className="fu-label">{opt === 'escalated' ? 'What is the problem?' : 'What did they say? (optional)'}</h4>
                        <textarea className="fu-input" rows={2} value={form.feedback} onChange={(e) => setForm({ ...form, feedback: e.target.value })} placeholder="Their words, in short" />
                        <div className="fu-save">
                          <span className="fu-step"><Icon name="chevron-right" size={15} /> {step}</span>
                          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save & next client'} <kbd>Ctrl+Enter</kbd></button>
                        </div>
                      </>
                    )}
                  </>
                )}

                <h4 className="fu-label fu-history-title">Full account – month by month</h4>
                {!client.ledger.lines.length ? <p className="fu-muted">No entries.</p> : (
                  <div className="table-wrapper fu-ledger">
                    <table className="report-table">
                      <thead>
                        <tr><th>Month</th><th className="num">Royalty</th><th className="num">Our fee</th><th className="num">GST</th><th className="num">Paid</th><th className="num">TDS</th><th className="num">Due at month end</th></tr>
                      </thead>
                      <tbody>
                        {[...client.ledger.lines].reverse().map((l) => (
                          <tr key={l.month}>
                            <td>{l.month}</td>
                            <td className="num">{l.royalty ? inr(l.royalty) : '–'}</td>
                            <td className="num">{l.fee ? inr(l.fee) : '–'}</td>
                            <td className="num">{l.gst ? inr(l.gst) : '–'}</td>
                            <td className="num">{l.received ? <span className="fu-green">{inr(l.received)}</span> : '–'}</td>
                            <td className="num">{l.tds ? inr(l.tds) : '–'}</td>
                            <td className="num"><b>{inr(l.closing)}</b></td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td>Total</td>
                          {['royalty', 'fee', 'gst', 'received', 'tds'].map((f) => <td key={f} className="num">{inr(client.ledger.lines.reduce((a, l) => a + (l[f] || 0), 0))}</td>)}
                          <td className="num"><b>{inr(c.balance)}</b></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}

                <h4 className="fu-label fu-history-title">History</h4>
                {!history.length && <p className="fu-muted">Nothing yet.</p>}
                <ul className="fu-history">
                  {(allHistory ? history : history.slice(0, 5)).map((h, i) => (h.r ? (
                    <li key={`r${i}`} className="fu-h-green">
                      <span>{fmtWhen(h.at)}</span>
                      <b className="fu-green">Payment entered {inr(h.r.amount)}</b>
                      <em>{h.r.month ? `${h.r.month.toUpperCase()} ${h.r.year} entry` : ''}</em>
                    </li>
                  ) : (
                    <li key={h.e._id} className={`fu-h-${OUTCOME_TONE[h.e.outcome] || 'grey'}`}>
                      <span>{fmtWhen(h.at)}</span>
                      <b>{OUTCOME_LABEL[h.e.outcome] || h.e.outcome}
                        {h.e.promiseDate ? ` – ${h.e.promiseAmount ? inr(h.e.promiseAmount) : ''} by ${fmtDay(h.e.promiseDate)}` : h.e.nextDate && h.e.outcome !== 'note' ? ` – next ${fmtDay(h.e.nextDate)}` : ''}
                        {h.e.taskId && h.e.nextOwner && h.e.outcome !== 'note' ? ` → ${h.e.nextOwner}` : ''}
                      </b>
                      {(h.e.feedback || h.e.paymentRef) && <em>{[h.e.paymentRef, h.e.feedback].filter(Boolean).join(' · ')}</em>}
                      <small>{h.e.byName}{h.e.legacy ? ' (old sheet)' : ''}</small>
                    </li>
                  )))}
                </ul>
                {history.length > 5 && <button className="fu-link" onClick={() => setAllHistory((v) => !v)}>{allHistory ? 'Show less' : `Show all ${history.length}`}</button>}

                {!c.excluded && (
                  <div className="fu-stop">
                    {stopReason === null ? (
                      <button className="fu-link fu-link-muted" onClick={() => setStopReason('')}>Stop calling this client…</button>
                    ) : (
                      <div className="fu-row">
                        <input className="fu-input" value={stopReason} onChange={(e) => setStopReason(e.target.value)} placeholder="Why? Who agreed?" autoFocus />
                        <button className="btn btn-secondary btn-sm" onClick={() => setCalling(false)}>Stop calls</button>
                        <button className="fu-link fu-link-muted" onClick={() => setStopReason(null)}>Cancel</button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default FuHome;
