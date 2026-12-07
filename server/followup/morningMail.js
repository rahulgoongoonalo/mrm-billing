// Optional morning mail for Money Follow Up: today's calls, promises due and
// open tasks. Off until switched on in Settings; sent at most once a day.

const { getTransporter } = require('../services/emailService');
const { FuSettings, getSettings } = require('./store');
const { ymd, workState, istMidnight, addDays } = require('./state');

const r2 = (v) => Math.round(((v || 0) + Number.EPSILON) * 100) / 100;

async function morningSummary() {
  const st = await workState({ fresh: true });
  const live = st.rows.filter((r) => r.callable && !r.isTest);
  const by = (s) => live.filter((r) => r.status === s).sort((a, b) => b.balance - a.balance);
  const startToday = istMidnight(st.day);
  const yesterday = istMidnight(addDays(st.day, -1));
  return {
    day: st.day, cycle: st.cycle,
    overdue: by('overdue'), today: by('today'), fresh: by('new'),
    promisesDue: live.filter((r) => r.promise && (r.promise.status === 'due' || r.promise.status === 'missed')),
    tasks: st.tasks,
    yesterdayReceived: r2(st.receipts.filter((r) => r.at >= yesterday && r.at < startToday).reduce((s, r) => s + r.amount, 0)),
    monthReceived: r2(st.receipts.filter((r) => r.at >= istMidnight(`${st.day.slice(0, 8)}01`)).reduce((s, r) => s + r.amount, 0)),
    outstanding: r2(st.rows.filter((r) => r.balance > 1 && !r.isTest).reduce((s, r) => s + r.balance, 0)),
  };
}

const inr = (v) => `₹${Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDay = (s) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');

function table(title, rows, cols) {
  if (!rows.length) return '';
  const th = cols.map((c) => `<th style="text-align:${c.right ? 'right' : 'left'};padding:6px 8px;border-bottom:2px solid #00b0f0;font-size:12px;color:#334155">${c.h}</th>`).join('');
  const tr = rows.map((r, i) => `<tr style="background:${i % 2 ? '#f8fafc' : '#fff'}">${cols.map((c) => `<td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:13px;text-align:${c.right ? 'right' : 'left'}">${c.v(r)}</td>`).join('')}</tr>`).join('');
  return `<h3 style="font-size:15px;color:#0f172a;margin:22px 0 8px">${title}</h3><table style="border-collapse:collapse;width:100%">${th ? `<tr>${th}</tr>` : ''}${tr}</table>`;
}

function buildHtml(s, appUrl) {
  const clientCols = [
    { h: 'Client', v: (r) => `<b>${esc(r.clientId)}</b> ${esc(r.name)} <span style="color:#64748b;font-size:11px">${esc(r.companyBadge)}</span>` },
    { h: 'Balance', right: true, v: (r) => inr(r.balance) },
    { h: 'Phone', v: (r) => esc(r.phone || r.altContact || '—') },
    { h: 'Last note', v: (r) => esc((r.lastFeedback || '').slice(0, 80)) },
  ];
  const top = (a) => a.slice(0, 25);
  const more = (a) => (a.length > 25 ? `<p style="color:#64748b;font-size:12px">…and ${a.length - 25} more in the app.</p>` : '');
  const byOwner = {};
  for (const t of s.tasks) byOwner[t.owner] = (byOwner[t.owner] || 0) + 1;
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:760px;margin:auto;color:#0f172a">
  <div style="background:#00b0f0;color:#fff;padding:16px 20px;border-radius:8px 8px 0 0">
    <div style="font-size:12px;opacity:.85">Money Follow Up</div>
    <div style="font-size:20px;font-weight:600">Today's follow-ups – ${fmtDay(s.day)}</div>
  </div>
  <div style="padding:16px 20px;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 8px 8px">
    <table style="width:100%;border-collapse:collapse"><tr>
      ${[['Overdue', s.overdue.length], ['Due today', s.today.length], ['Not yet called', s.fresh.length], ['Received yesterday', inr(s.yesterdayReceived)], ['This month', inr(s.monthReceived)]]
        .map(([l, v]) => `<td style="padding:8px;text-align:center;border:1px solid #e2e8f0"><div style="font-size:18px;font-weight:600">${v}</div><div style="font-size:11px;color:#64748b">${l}</div></td>`).join('')}
    </tr></table>
    <p style="font-size:13px;color:#475569">Total due (MRM + Kangabeats): <b>${inr(s.outstanding)}</b>.</p>
    ${table('Promises due or missed', s.promisesDue, [
    ...clientCols.slice(0, 2),
    { h: 'Promised', right: true, v: (r) => (r.promise.amount ? inr(r.promise.amount) : '—') },
    { h: 'By', v: (r) => `${fmtDay(r.promise.date)}${r.promise.status === 'missed' ? ' <b style="color:#b91c1c">missed</b>' : ''}` },
  ])}
    ${table('Overdue call-backs', top(s.overdue), clientCols)}${more(s.overdue)}
    ${table('Due today', top(s.today), clientCols)}${more(s.today)}
    ${table('Not yet called (largest first)', top(s.fresh), clientCols)}${more(s.fresh)}
    ${s.tasks.length ? `<h3 style="font-size:15px;margin:22px 0 8px">Open tasks</h3><p style="font-size:13px">${Object.entries(byOwner).map(([o, n]) => `${esc(o)}: <b>${n}</b>`).join(' · ')}</p>` : ''}
    ${appUrl ? `<p style="margin-top:22px"><a href="${esc(appUrl)}" style="background:#00b0f0;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none;font-size:13px">Open Money Follow Up</a></p>` : ''}
  </div></div>`;
}

// force: send even if already sent today or switched off (the Settings test button).
async function sendMorningMail({ force = false, to } = {}) {
  const settings = await getSettings();
  const recipients = to ? [to] : settings.morningMailTo || [];
  if (!force && !settings.morningMail) return { sent: false, reason: 'off' };
  if (!recipients.length) return { sent: false, reason: 'no recipients' };
  const s = await morningSummary();
  if (!force && settings.morningMailLastSent && ymd(new Date(settings.morningMailLastSent)) === s.day) {
    return { sent: false, reason: 'already sent today' };
  }
  const appUrl = process.env.APP_URL || '';
  await getTransporter().sendMail({
    from: process.env.EMAIL_FROM,
    to: recipients.join(', '),
    subject: `Follow-ups for ${fmtDay(s.day)}: ${s.overdue.length} overdue, ${s.today.length} today, ${s.fresh.length} new`,
    html: buildHtml(s, appUrl),
  });
  if (!to) await FuSettings().updateOne({ key: 'main' }, { $set: { morningMailLastSent: new Date() } });
  return { sent: true, to: recipients };
}

module.exports = { sendMorningMail, buildHtml };
