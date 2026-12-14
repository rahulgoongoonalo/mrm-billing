import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { followUpApi } from '../../services/api';
import Icon from '../Icon';
import { useFuToast } from './fuContext';
import { COMPANY_BADGE, errMsg, fmtDay, inr, todayIST } from './fuShared';

// Society check: for one month (the month the entries are done in), every
// client and each society it is with (Client Master), and whether that
// society's royalty is in:
//   Entered       - typed in that month (usually into the month before's entry),
//                   or already in that month's / the month before's entry
//   Viewed        - someone looked at the society's statement (click to mark
//                   here; saved with the day and who) and there was nothing to enter,
//                   or the client's entry was saved in Data Entry that month
//   Not viewed    - neither yet
// So each month the team can see at a glance which statements are still to look at.

const SHOW = [
  ['all', 'All clients'],
  ['pending', 'Not viewed yet'],
  ['viewed', 'Viewed'],
  ['entered', 'Royalty entered'],
  ['noentry', 'Nothing entered'],
  ['done', 'All done'],
  ['unopened', 'Not opened'],
];
const STATUS_TEXT = { entered: 'Entered', nothing: 'Viewed', pending: 'Not viewed' };
const ymdIST = (v) => new Date(new Date(v).getTime() + 330 * 60000).toISOString().slice(0, 10);
const shortMonth = (label) => String(label || '').split(' ')[0];   // 'Nov 2026' -> 'Nov'

function FuSocieties() {
  const notify = useFuToast();
  const [d, setD] = useState(null);
  const [month, setMonth] = useState('');
  const [co, setCo] = useState('');
  const [soc, setSoc] = useState('');
  const [show, setShow] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (m, h) => {
    try {
      const res = await followUpApi.societies(m ? { month: m, ...(h ? { half: h } : {}) } : {});
      setD(res.data);
      setMonth(res.data.month);
    } catch (e) { notify(errMsg(e, 'Could not load the society check'), 'error'); }
  }, [notify]);
  useEffect(() => { load(); }, [load]);

  // Half a month at a time: 1-15, then 16 to the end.
  const pick = (m, h) => { setD(null); load(m, h); };
  const idx = d ? d.months.findIndex((m) => m.month === month) : -1;   // 0 = this month
  const prevHalf = () => (d.half === 2 ? pick(month, 1) : pick(d.months[idx + 1].month, 2));
  const nextHalf = () => (d.half === 1 ? pick(month, 2) : pick(d.months[idx - 1].month, 1));
  const hasPrev = d && (d.half === 2 || idx < d.months.length - 1);
  const hasNext = d && (d.half === 1 ? d.halves[1].open : idx > 0);

  // Company + search first; the society cards count from these.
  const base = useMemo(() => {
    if (!d) return [];
    const needle = q.trim().toLowerCase();
    return d.rows.filter((r) => (!co || r.company === co)
      && (!needle || r.name.toLowerCase().includes(needle) || r.clientId.toLowerCase().includes(needle)));
  }, [d, co, q]);

  const cols = d ? (soc ? [soc] : d.societies) : [];
  const cellsOf = (r) => cols.filter((s) => r.cells[s]).map((s) => r.cells[s]);

  const counts = useMemo(() => {
    const c = {};
    for (const s of d?.societies || []) c[s] = { total: 0, entered: 0, nothing: 0, pending: 0 };
    for (const r of base) for (const [s, cell] of Object.entries(r.cells)) { c[s].total++; c[s][cell.status]++; }
    return c;
  }, [d, base]);

  const matches = useCallback((r, f) => {
    const cs = cellsOf(r);
    if (!cs.length) return false;
    if (f === 'pending') return cs.some((x) => x.status === 'pending');
    if (f === 'viewed') return cs.some((x) => x.status === 'nothing');
    if (f === 'entered') return cs.some((x) => x.status === 'entered');
    if (f === 'noentry') return !cs.some((x) => x.status === 'entered');
    if (f === 'done') return cs.every((x) => x.status !== 'pending');
    if (f === 'unopened') return !r.opened;
    return true;
  }, [cols]); // eslint-disable-line react-hooks/exhaustive-deps

  const showCounts = useMemo(() => Object.fromEntries(SHOW.map(([k]) => [k, base.filter((r) => matches(r, k)).length])), [base, matches]);

  const rows = useMemo(() => base.filter((r) => matches(r, show)).map((r) => {
    const cs = cellsOf(r);
    return { ...r, pending: cs.filter((x) => x.status === 'pending').length, of: cs.length };
  }).sort((a, b) => b.pending - a.pending || a.name.localeCompare(b.name)), [base, show, matches]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mark / clear "viewed" (shown at once, saved behind).
  const setCells = (items, nothing) => {
    setD((cur) => ({
      ...cur,
      rows: cur.rows.map((r) => {
        const mine = items.filter((i) => i.company === r.company && i.clientId === r.clientId);
        if (!mine.length) return r;
        const cells = { ...r.cells };
        for (const i of mine) {
          if (cells[i.society]?.status === 'entered') continue;
          cells[i.society] = nothing
            ? { status: 'nothing', by: 'You', at: new Date().toISOString() }
            : r.saved ? { status: 'nothing', auto: true, ...r.saved } : { status: 'pending' };
        }
        return { ...r, cells };
      }),
    }));
  };
  const save = async (items, nothing) => {
    setCells(items, nothing);
    try {
      await followUpApi.societiesCheck({ period: d.period, items, nothing });
    } catch (e) {
      setCells(items, !nothing);
      notify(errMsg(e, 'Could not save'), 'error');
    }
  };
  const toggle = (r, s) => {
    const cell = r.cells[s];
    if (!cell || cell.status === 'entered' || cell.auto) return;
    save([{ company: r.company, clientId: r.clientId, society: s }], cell.status === 'pending');
  };

  // All the not-checked cells of one society, in the list as shown.
  const bulk = soc ? rows.filter((r) => r.cells[soc]?.status === 'pending') : [];
  const markAll = async () => {
    if (!window.confirm(`Mark ${bulk.length} client${bulk.length === 1 ? '' : 's'} as "${soc}: viewed" for ${d.label}?`)) return;
    setBusy(true);
    await save(bulk.map((r) => ({ company: r.company, clientId: r.clientId, society: soc })), true);
    setBusy(false);
    notify(`${bulk.length} marked: ${soc} viewed`);
  };

  const exportXlsx = () => {
    const text = (c) => (!c ? '' : c.status === 'entered'
      ? `Entered ${c.amount} – ${c.entry} entry${c.typedAt ? `, typed ${fmtDay(ymdIST(c.typedAt))}` : ''}`
      : c.status === 'nothing' ? `Viewed ${fmtDay(ymdIST(c.at))} – ${c.by}${c.auto ? ` (${c.entry} entry saved)` : ''}` : STATUS_TEXT[c.status]);
    const ws = XLSX.utils.aoa_to_sheet([
      [`Society check – ${d.label}${co ? ` – ${COMPANY_BADGE[co]}` : ''}`], [],
      ['Company', 'Client ID', 'Client', 'Opened in Data Entry', ...cols, 'Not viewed'],
      ...rows.map((r) => [COMPANY_BADGE[r.company], r.clientId, r.name,
        r.opened ? `${fmtDay(ymdIST(r.opened.at))} – ${r.opened.by}` : 'Not opened',
        ...cols.map((s) => text(r.cells[s])), r.pending]),
    ]);
    ws['!cols'] = [8, 11, 34, 20, ...cols.map(() => 22), 11].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Society check');
    XLSX.writeFile(wb, `Society_Check_${d.month}_${d.half === 1 ? '1-15' : '16-end'}_${todayIST()}.xlsx`);
  };

  if (!d) return <div className="fu-loading"><div className="spinner" /><span>Reading this month's entries…</span></div>;

  const all = Object.values(counts).reduce((a, c) => ({
    total: a.total + c.total, entered: a.entered + c.entered, nothing: a.nothing + c.nothing, pending: a.pending + c.pending,
  }), { total: 0, entered: 0, nothing: 0, pending: 0 });
  const Bar = ({ c }) => (
    <div className="fu-sc-bar" aria-hidden="true">
      <i className="in" style={{ width: `${(c.entered / Math.max(1, c.total)) * 100}%` }} />
      <i className="nil" style={{ width: `${(c.nothing / Math.max(1, c.total)) * 100}%` }} />
    </div>
  );

  return (
    <div className="fu-page">
      <section className="data-form">
        <div className="form-header">
          <div className="form-header-info">
            <h2>{d.label}</h2>
            <span>What the team did in {d.label}: royalty typed in (mostly into the month before's entries) and entries saved · click an orange box once you have viewed that society</span>
          </div>
          <div className="fu-tools">
            <button className="btn btn-secondary btn-sm" disabled={!hasPrev} onClick={prevHalf} title="Half before">‹</button>
            <select className="fu-input fu-fy" value={month} onChange={(e) => pick(e.target.value, d.half)}>
              {d.months.map((m) => <option key={m.month} value={m.month}>{m.label}</option>)}
            </select>
            <div className="month-tabs fu-mini-tabs">
              {d.halves.map((h) => (
                <button key={h.half} className={`month-tab ${d.half === h.half ? 'active' : ''}`} disabled={!h.open}
                  onClick={() => d.half !== h.half && pick(month, h.half)} title={h.open ? '' : 'Not started yet'}>{h.label}</button>
              ))}
            </div>
            <button className="btn btn-secondary btn-sm" disabled={!hasNext} onClick={nextHalf} title="Half after">›</button>
            <div className="month-tabs fu-mini-tabs">
              {[['', 'MRM + KB'], ['mrm', 'MRM'], ['kangabeats', 'KB']].map(([k, l]) => (
                <button key={k || 'all'} className={`month-tab ${co === k ? 'active' : ''}`} onClick={() => setCo(k)}>{l}</button>
              ))}
            </div>
            <button className="btn btn-secondary btn-sm" onClick={exportXlsx}><Icon name="download" size={14} /> Excel</button>
            <button className="btn btn-secondary btn-sm" onClick={() => pick(month, d.half)} title="Refresh"><Icon name="refresh" size={14} /></button>
          </div>
        </div>

        <div className="fu-sc-cards">
          <button className={`fu-sc-card ${!soc ? 'on' : ''}`} onClick={() => setSoc('')}>
            <span className="fu-sc-name">All societies</span>
            <b>{all.pending}</b><span className="fu-sc-sub">not viewed of {all.total}</span>
            <Bar c={all} />
            <span className="fu-sc-foot"><em className="in">{all.entered} entered</em> · <em className="nil">{all.nothing} viewed</em></span>
          </button>
          {d.societies.map((s) => (
            <button key={s} className={`fu-sc-card ${soc === s ? 'on' : ''}`} onClick={() => setSoc(soc === s ? '' : s)}>
              <span className="fu-sc-name">{s}</span>
              <b>{counts[s].pending}</b><span className="fu-sc-sub">not viewed of {counts[s].total}</span>
              <Bar c={counts[s]} />
              <span className="fu-sc-foot"><em className="in">{counts[s].entered} entered</em> · <em className="nil">{counts[s].nothing} viewed</em></span>
            </button>
          ))}
        </div>

        <div className="fu-sc-filters">
          <div className="fu-filters">
            {SHOW.map(([k, l]) => (
              <button key={k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{l} · {showCounts[k]}</button>
            ))}
          </div>
          <input className="fu-input fu-sc-search" placeholder="Search client or ID" value={q} onChange={(e) => setQ(e.target.value)} />
          {bulk.length > 0 && (
            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={markAll}>
              <Icon name="check" size={14} /> Mark {bulk.length} shown as {soc}: viewed
            </button>
          )}
        </div>
        <div className="fu-sc-legend">
          <span><i className="fu-sc-dot pend" />Not viewed – click it once you have looked at that society</span>
          <span><i className="fu-sc-dot nil" />Viewed – the entry was saved in Data Entry this month, or clicked here (with the day and who)</span>
          <span><i className="fu-sc-dot in" />Entered – royalty is in, with the entry and the day typed</span>
          {d.noSocieties > 0 && <span className="fu-muted">{d.noSocieties} clients have no society in Client Master</span>}
        </div>
      </section>

      <section className="data-form">
        <div className="table-wrapper">
          <table className="report-table fu-dtable fu-sc-table">
            <thead>
              <tr>
                <th>#</th><th>Client</th>
                {cols.map((s) => <th key={s} className="fu-sc-col">{s}</th>)}
                <th className="num">Not viewed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key}>
                  <td className="fu-rank">{i + 1}</td>
                  <td>
                    <b>{r.name}</b> <span className="client-id">{r.clientId} · {COMPANY_BADGE[r.company]}</span>
                    <div className="fu-sc-opened">
                      {r.opened
                        ? <span title={`Opened in Data Entry ${r.opened.times} time${r.opened.times === 1 ? '' : 's'} in ${d.label}, last on ${fmtDay(ymdIST(r.opened.at))} by ${r.opened.by}`}>
                            <Icon name="check" size={11} />Opened {fmtDay(ymdIST(r.opened.at))} · {r.opened.by}
                          </span>
                        : <span className="fu-orange">Not opened in {d.halves[d.half - 1].label} {shortMonth(d.monthLabel)}</span>}
                    </div>
                  </td>
                  {cols.map((s) => {
                    const c = r.cells[s];
                    if (!c) return <td key={s} className="fu-sc-col"><span className="fu-sc-na">–</span></td>;
                    if (c.status === 'entered') {
                      return (
                        <td key={s} className="fu-sc-col">
                          <span className="fu-sc fu-sc-in" title={`${s}: ${inr(c.amount)} in the ${c.entry} entry${c.typedAt ? ` · typed ${fmtDay(ymdIST(c.typedAt))}` : ''}${c.date ? ` · received ${fmtDay(c.date)}` : ''}${c.emailDate ? ` · email ${fmtDay(c.emailDate)}` : ''}${c.registered ? '' : ' · not ticked in Client Master'}`}>
                            <Icon name="check" size={12} />{inr(c.amount)}
                            <small>{shortMonth(c.entry)} entry{c.typedAt ? ` · ${fmtDay(ymdIST(c.typedAt))}` : ''}</small>
                          </span>
                        </td>
                      );
                    }
                    if (c.auto) {
                      return (
                        <td key={s} className="fu-sc-col">
                          <span className="fu-sc fu-sc-nil" title={`${c.entry} entry saved in Data Entry on ${fmtDay(ymdIST(c.at))} by ${c.by} – no ${s} royalty in it`}>
                            <span><Icon name="check" size={12} /> Viewed</span><small>{fmtDay(ymdIST(c.at))} · {c.by}</small>
                          </span>
                        </td>
                      );
                    }
                    return (
                      <td key={s} className="fu-sc-col">
                        <button className={`fu-sc ${c.status === 'nothing' ? 'fu-sc-nil' : 'fu-sc-pend'}`} onClick={() => toggle(r, s)}
                          title={c.status === 'nothing' ? `Viewed by ${c.by || '—'} on ${fmtDay(ymdIST(c.at))} · click to undo` : `Click once you have viewed ${s} for this client`}>
                          {c.status === 'nothing'
                            ? <><span><Icon name="check" size={12} /> Viewed</span><small>{c.at ? fmtDay(ymdIST(c.at)) : ''}{c.by ? ` · ${c.by}` : ''}</small></>
                            : <>Not viewed<small>click when viewed</small></>}
                        </button>
                      </td>
                    );
                  })}
                  <td className="num">{r.pending ? <b className="fu-orange">{r.pending} of {r.of}</b> : <span className="fu-green">Done</span>}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={cols.length + 3} className="fu-muted" style={{ textAlign: 'center', padding: 28 }}>No clients match</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default FuSocieties;
