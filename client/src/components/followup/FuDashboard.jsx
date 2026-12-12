import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { followUpApi } from '../../services/api';
import Icon from '../Icon';
import { go, useFuToast } from './fuContext';
import { COMPANY_BADGE, errMsg, inr, monthName, todayIST } from './fuShared';

// Everything at a glance: what is due, how big and how old it is, where the follow-up
// stands, and the money month by month (from MRM and Kangabeats entries).

const GROUPS = { call: ['To call', 'orange'], waiting: ['Waiting', 'green'], team: ['With team', 'purple'], off: ['Not calling', 'grey'] };
const BAND_TEXT = {
  '0-3 months': 'Paid in the last 3 months',
  '3 months': '3–5 months without payment',
  '6 months': '6–8 months without payment',
  '9 months': '9–11 months without payment',
  '12+ months': '12 months or more without payment',
  Other: 'No royalty yet',
};
const SIZE_TEXT = {
  '10L+': 'Above ₹10 lakh',
  '5L-10L': '₹5 lakh – ₹10 lakh',
  '3L-5L': '₹3 lakh – ₹5 lakh',
  '1L-3L': '₹1 lakh – ₹3 lakh',
  '50k-1L': '₹50,000 – ₹1 lakh',
  '10k-50k': '₹10,000 – ₹50,000',
  '1k-10k': '₹1,000 – ₹10,000',
  '0-1k': 'Up to ₹1,000',
  zero: 'Nothing due (₹0)',
};
// Text of a group from either table ("how big" or "how old").
const groupText = (kind, b) => (kind === 'size' ? SIZE_TEXT[b] : BAND_TEXT[b]) || b;
const fyOf = (order) => { const y = Math.floor(order / 12); return order % 12 >= 3 ? y : y - 1; };
const fyLabel = (y) => `FY ${y}-${String(y + 1).slice(2)}`;

function FuDashboard() {
  const notify = useFuToast();
  const [d, setD] = useState(null);
  const [co, setCo] = useState('');
  const [fy, setFy] = useState(null);
  const [tests, setTests] = useState(false);   // practise clients (TEST) left out unless ticked
  const [band, setBand] = useState(null);      // { kind: 'size' | 'age', band } whose clients are shown
  const bandRef = useRef(null);

  const load = useCallback(async (fresh = false) => {
    const p = { ...(fresh ? { refresh: 1 } : {}), ...(tests ? { tests: 1 } : {}) };
    try { setD((await followUpApi.dashboard(p)).data); } catch (e) { notify(errMsg(e, 'Could not load the dashboard'), 'error'); }
  }, [notify, tests]);
  useEffect(() => { load(); }, [load]);

  // Months of the chosen company (or both added up), with the follow-up work.
  const months = useMemo(() => {
    if (!d) return [];
    const by = new Map();
    for (const key of co ? [co] : Object.keys(d.months)) {
      for (const m of d.months[key] || []) {
        const x = by.get(m.order) || { order: m.order, month: m.month, clients: 0, royalty: 0, fee: 0, gst: 0, received: 0, tds: 0, due: 0 };
        for (const f of ['clients', 'royalty', 'fee', 'gst', 'received', 'tds', 'due']) x[f] += m[f];
        by.set(m.order, x);
      }
    }
    for (const w of d.work) {
      const [y, mm] = w.month.split('-').map(Number);
      const x = by.get(y * 12 + mm - 1);
      if (x) Object.assign(x, { contacts: w.contacts, promised: w.promised });
    }
    return [...by.values()].sort((a, b) => b.order - a.order);
  }, [d, co]);
  const years = useMemo(() => [...new Set(months.map((m) => fyOf(m.order)))].sort((a, b) => b - a), [months]);
  const year = fy ?? years[0];
  const shown = months.filter((m) => fyOf(m.order) === year);

  const exportXlsx = () => {
    const wb = XLSX.utils.book_new();
    const add = (name, rows, widths) => {
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = widths.map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    };
    add('Month by month', [
      [`Month by month – ${co ? COMPANY_BADGE[co] : 'MRM + KB'}`], [],
      ['Month', 'Entries', 'Royalty', 'Our fee', 'GST', 'Paid', 'TDS', 'Due at month end', 'Follow-ups', 'Promised'],
      ...months.map((m) => [m.month, m.clients, m.royalty, m.fee, m.gst, m.received, m.tds, m.due, m.contacts || 0, m.promised || 0]),
    ], [12, 8, 14, 12, 12, 14, 10, 16, 10, 12]);
    add('How big', [['Group', 'Clients', 'Due', 'Never paid'], ...(d.sizes || []).map((b) => [SIZE_TEXT[b.band] || b.band, b.clients, b.due, b.neverPaid])], [28, 10, 14, 10]);
    add('How old', [['Group', 'Clients', 'Due', 'Never paid'], ...d.bands.map((b) => [BAND_TEXT[b.band] || b.band, b.clients, b.due, b.neverPaid])], [36, 10, 14, 10]);
    add('Biggest dues', [['Company', 'Client ID', 'Client', 'Due', 'Last paid'], ...d.top.map((r) => [COMPANY_BADGE[r.company], r.clientId, r.name, r.balance, r.lastPayment || 'Never'])], [8, 11, 34, 14, 12]);
    XLSX.writeFile(wb, `Follow_Up_Dashboard_${todayIST()}.xlsx`);
  };

  const isOpen = (kind, b) => band?.kind === kind && band.band === b;
  const openBand = (kind, b) => {
    const same = isOpen(kind, b);
    setBand(same ? null : { kind, band: b });
    if (!same) setTimeout(() => bandRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };
  const exportBand = (kind, b) => {
    const ws = XLSX.utils.aoa_to_sheet([
      [`${groupText(kind, b.band)} – ${b.clients} clients – ${todayIST()}`], [],
      ['Company', 'Client ID', 'Client', 'Owes since', 'Months unpaid', 'Last paid', 'Last payment', 'Follow-up', 'Due'],
      ...b.list.map((r) => [COMPANY_BADGE[r.company], r.clientId, r.name, r.owingFrom || '', r.monthsUnpaid ?? '', r.lastPayment || 'Never',
        r.lastPaymentAmount || '', GROUPS[r.group][0], r.balance]),
      [], ['', '', 'Total', '', '', '', '', '', b.due],
    ]);
    ws['!cols'] = [8, 11, 36, 11, 8, 11, 12, 12, 14].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Clients');
    XLSX.writeFile(wb, `Due_${groupText(kind, b.band).replace(/[^\w]+/g, '_')}_${todayIST()}.xlsx`);
  };

  if (!d) return <div className="fu-loading"><div className="spinner" /><span>Adding up MRM and Kangabeats…</span></div>;
  const t = d.totals;
  const sizes = d.sizes || [];
  const maxBand = Math.max(1, ...d.bands.map((b) => b.due));
  const maxSize = Math.max(1, ...sizes.map((b) => b.due));
  const sumOf = (f) => shown.reduce((a, m) => a + (m[f] || 0), 0);

  return (
    <div className="fu-page">
      {(tests || d.testClients > 0) && (
        <label className={`fu-testswitch ${tests ? 'on' : ''}`}>
          <input type="checkbox" checked={tests} onChange={(e) => setTests(e.target.checked)} />
          Include test clients{tests ? ' – figures below include TEST clients (month by month is always real entries only)' : ''}
        </label>
      )}
      <div className="stats-grid fu-stats4">
        <div className="stat-card">
          <div className="stat-label">Total due · MRM + KB</div>
          <div className="stat-value">{inr(t.due)}</div>
          <div className="stat-sub">{d.byCompany.map((c) => `${COMPANY_BADGE[c.company]} ${inr(c.due)}`).join(' · ')}</div>
        </div>
        <div className="stat-card" style={{ '--card-accent': 'var(--accent-purple)' }}>
          <div className="stat-label">Clients with money due</div>
          <div className="stat-value">{t.clients}</div>
          <div className="stat-sub">{t.neverPaid} never paid · {inr(t.neverPaidAmount)}</div>
        </div>
        <div className="stat-card" style={{ '--card-accent': 'var(--accent-green)' }}>
          <div className="stat-label">Collected in {monthName(d.day)}</div>
          <div className="stat-value">{inr(t.collectedThisMonth)}</div>
          <div className="stat-sub">{t.contactsThisMonth} follow-ups logged this month</div>
        </div>
        <div className="stat-card" style={{ '--card-accent': 'var(--accent-orange)' }}>
          <div className="stat-label">Promised, not yet paid</div>
          <div className="stat-value">{inr(t.promisedOpen)}</div>
          <div className="stat-sub">{t.promisesOpen} clients</div>
        </div>
      </div>

      <div className="fu-dash-2">
        <section className="data-form">
          <div className="form-header"><div className="form-header-info"><h2>How big is the due</h2><span>Clients by the amount they owe · click a line to see its clients</span></div></div>
          <table className="report-table fu-dtable">
            <tbody>
              {sizes.map((b) => (
                <tr key={b.band} className={`fu-click ${isOpen('size', b.band) ? 'fu-row-on' : ''}`} onClick={() => openBand('size', b.band)}>
                  <td><Icon name="chevron-right" size={14} className="fu-chev" />{SIZE_TEXT[b.band] || b.band}{b.neverPaid ? <small> · {b.neverPaid} never paid</small> : null}</td>
                  <td className="fu-barcell">{b.band !== 'zero' && <div className="fu-bar"><i style={{ width: `${(b.due / maxSize) * 100}%` }} /></div>}</td>
                  <td className="num">{b.clients}</td>
                  <td className="num"><b>{b.band === 'zero' ? '–' : inr(b.due)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="data-form">
          <div className="form-header"><div className="form-header-info"><h2>How old is the due</h2><span>Months since the last payment · click a line to see its clients</span></div></div>
          <table className="report-table fu-dtable">
            <tbody>
              {d.bands.map((b) => (
                <tr key={b.band} className={`fu-click ${isOpen('age', b.band) ? 'fu-row-on' : ''}`} onClick={() => openBand('age', b.band)}>
                  <td><Icon name="chevron-right" size={14} className="fu-chev" />{BAND_TEXT[b.band] || b.band}{b.neverPaid ? <small> · {b.neverPaid} never paid</small> : null}</td>
                  <td className="fu-barcell"><div className="fu-bar"><i style={{ width: `${(b.due / maxBand) * 100}%` }} /></div></td>
                  <td className="num">{b.clients}</td>
                  <td className="num"><b>{inr(b.due)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      {band && (() => {
        const { kind } = band;
        const b = (kind === 'size' ? sizes : d.bands).find((x) => x.band === band.band);
        if (!b) return null;
        const zero = kind === 'size' && b.band === 'zero';
        return (
          <section className="data-form fu-bandlist" ref={bandRef}>
            <div className="form-header">
              <div className="form-header-info">
                <h2>{groupText(kind, b.band)}</h2>
                <span>{b.clients} clients{zero ? '' : ` · ${inr(b.due)} due`}{b.neverPaid ? ` · ${b.neverPaid} never paid` : ''} · click a client to open it in Follow Up</span>
              </div>
              <div className="fu-tools">
                <button className="btn btn-secondary btn-sm" onClick={() => exportBand(kind, b)}><Icon name="download" size={14} /> Excel</button>
                <button className="btn btn-secondary btn-sm" onClick={() => setBand(null)}><Icon name="close" size={14} /> Close</button>
              </div>
            </div>
            <div className="table-wrapper">
              <table className="report-table fu-dtable">
                <thead>
                  <tr><th>#</th><th>Client</th><th>Owes since</th><th>Last paid</th><th>Follow-up</th><th className="num">Due</th></tr>
                </thead>
                <tbody>
                  {b.list.map((r, i) => (
                    <tr key={r.key} className="fu-click" onClick={() => go(`#/home?q=${encodeURIComponent(r.clientId)}`)}>
                      <td className="fu-rank">{i + 1}</td>
                      <td><b>{r.name}</b> <span className="client-id">{r.clientId} · {COMPANY_BADGE[r.company]}</span></td>
                      <td>{r.owingFrom || '–'}{r.monthsUnpaid ? <small> · {r.monthsUnpaid} months</small> : null}</td>
                      <td>{r.lastPayment ? <>{r.lastPayment} <small>· {inr(r.lastPaymentAmount)}</small></> : <span className="fu-red">Never paid</span>}</td>
                      <td><span className={`fu-${GROUPS[r.group][1]}`}>{GROUPS[r.group][0]}</span></td>
                      <td className="num"><b>{r.balance < 0 ? <span className="fu-green" title="Paid in advance">{inr(r.balance)}</span> : inr(r.balance)}</b></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td /><td>Total · {b.clients} clients</td><td /><td /><td /><td className="num">{zero ? '–' : inr(b.due)}</td></tr>
                </tfoot>
              </table>
            </div>
          </section>
        );
      })()}

      <section className="data-form">
        <div className="form-header">
          <div className="form-header-info"><h2>Month by month</h2><span>From the MRM and Kangabeats entries · follow-ups from this portal</span></div>
          <div className="fu-tools">
            <div className="month-tabs fu-mini-tabs">
              {[['', 'MRM + KB'], ['mrm', 'MRM'], ['kangabeats', 'KB']].map(([k, l]) => (
                <button key={k || 'all'} className={`month-tab ${co === k ? 'active' : ''}`} onClick={() => setCo(k)}>{l}</button>
              ))}
            </div>
            <select className="fu-input fu-fy" value={year ?? ''} onChange={(e) => setFy(Number(e.target.value))}>
              {years.map((y) => <option key={y} value={y}>{fyLabel(y)}</option>)}
            </select>
            <button className="btn btn-secondary btn-sm" onClick={exportXlsx}><Icon name="download" size={14} /> Excel</button>
            <button className="btn btn-secondary btn-sm" onClick={() => load(true)}><Icon name="refresh" size={14} /></button>
          </div>
        </div>
        <div className="table-wrapper">
          <table className="report-table fu-dtable">
            <thead>
              <tr><th>Month</th><th className="num">Entries</th><th className="num">Royalty</th><th className="num">Our fee</th><th className="num">GST</th><th className="num">Paid</th><th className="num">TDS</th><th className="num">Due at month end</th><th className="num">Follow-ups</th></tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.order}>
                  <td><b>{m.month}</b></td>
                  <td className="num">{m.clients}</td>
                  <td className="num">{inr(m.royalty)}</td>
                  <td className="num">{inr(m.fee)}</td>
                  <td className="num">{inr(m.gst)}</td>
                  <td className="num fu-green">{inr(m.received)}</td>
                  <td className="num">{m.tds ? inr(m.tds) : '–'}</td>
                  <td className="num"><b>{inr(m.due)}</b></td>
                  <td className="num">{m.contacts || '–'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>{fyLabel(year)}</td><td />
                <td className="num">{inr(sumOf('royalty'))}</td><td className="num">{inr(sumOf('fee'))}</td><td className="num">{inr(sumOf('gst'))}</td>
                <td className="num fu-green">{inr(sumOf('received'))}</td><td className="num">{inr(sumOf('tds'))}</td><td /><td className="num">{sumOf('contacts') || '–'}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <div className="fu-dash-2">
        <section className="data-form">
          <div className="form-header"><div className="form-header-info"><h2>Where the follow-up stands</h2><span>Click a line to open that list</span></div></div>
          <table className="report-table fu-dtable">
            <tbody>
              {d.groups.map((g) => (
                <tr key={g.group} className="fu-click" onClick={() => go(`#/home?tab=${g.group}`)}>
                  <td><span className={`fu-dot fu-bg-${GROUPS[g.group][1]}`} />{GROUPS[g.group][0]}</td>
                  <td className="num">{g.clients} clients</td>
                  <td className="num"><b>{inr(g.due)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="data-form">
          <div className="form-header"><div className="form-header-info"><h2>Biggest dues</h2><span>Click to open the client</span></div></div>
          <table className="report-table fu-dtable">
            <tbody>
              {d.top.map((r, i) => (
                <tr key={r.key} className="fu-click" onClick={() => go(`#/home?q=${encodeURIComponent(r.clientId)}`)}>
                  <td className="fu-rank">{i + 1}</td>
                  <td><b>{r.name}</b> <span className="client-id">{r.clientId} · {COMPANY_BADGE[r.company]}</span></td>
                  <td>{r.lastPayment ? `Last paid ${r.lastPayment}` : <span className="fu-red">Never paid</span>}</td>
                  <td><span className={`fu-${GROUPS[r.group][1]}`}>{GROUPS[r.group][0]}</span></td>
                  <td className="num"><b>{inr(r.balance)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}

export default FuDashboard;
