// Live balances for Money Follow Up, read from the billing companies.
//
// READ ONLY: this file only ever calls find() on MRM's and Kangabeats' models.
// Test clients (name with "test", IDs ZZ...) are kept, marked isTest, so the
// team can practise on them; totals leave them out.
// Each client's figures follow the same rules as the team tracker
// (reports/09_tracker_update.py), so the numbers match what the team knows:
//   balance        = the latest month's closing balance (totalOutstanding)
//   last payment   = the latest month with a receipt (TDS alone is not a payment)
//   months unpaid  = from the first month owing after that payment (or the
//                    first month with a balance, if never paid) to "now", where
//                    "now" is the latest month that nearly every client has.
//   band           = 0-3 / 3 / 6 / 9 / 12+ months, or Nothing due / No royalty / No entries.

const { runWithCompany } = require('../config/tenant');
const { COMPANIES } = require('../config/companies');
const Client = require('../models/Client');
const RoyaltyAccounting = require('../models/RoyaltyAccounting');
const ActivityEvent = require('../models/ActivityEvent');
const { SOCIETIES, SOCIETY_FIELDS } = require('../utils/clientProfile');
const { statementUrl } = require('../services/statementBuilder');
const { COMPANY_KEYS } = require('./store');

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const idx = (e) => e.year * 12 + MONTHS.indexOf(e.month);
const label = (i) => `${LABEL[i % 12]} ${Math.floor(i / 12)}`;
const r2 = (v) => Math.round(((v || 0) + Number.EPSILON) * 100) / 100;
const receipt = (e) => (e.currentMonthReceipt || 0) + (e.previousMonthReceipt || 0);
const tds = (e) => (e.currentMonthTds || 0) + (e.previousMonthTds || 0);
const royalty = (e) => SOCIETIES.reduce((s, soc) => s + (e[SOCIETY_FIELDS[soc].amount] || 0), 0);
const isTest = (c) => /test/i.test(c.name || '') || /^ZZ/.test(c.clientId) || ['MRM-250', 'MRM-10000'].includes(c.clientId);

const BANDS = ['12+ months', '9 months', '6 months', '3 months', '0-3 months'];
const bandFor = (m) => (m >= 12 ? '12+ months' : m >= 9 ? '9 months' : m >= 6 ? '6 months' : m >= 3 ? '3 months' : '0-3 months');

const RECEIPT_FIELDS = ['currentMonthReceipt', 'previousMonthReceipt'];
const ENTRY_FIELDS = ['clientId', 'month', 'year', 'totalOutstanding', 'previousMonthOutstanding', 'totalCommission',
  'currentMonthGst', 'previousOutstandingGst', 'currentMonthInvoiceTotal', 'previousOutstandingInvoiceTotal',
  'currentMonthReceipt', 'previousMonthReceipt', 'currentMonthTds', 'previousMonthTds', 'extraAmount',
  'updatedAt', ...SOCIETIES.map((s) => SOCIETY_FIELDS[s].amount)].join(' ');

async function readCompany(key) {
  return runWithCompany(key, async () => {
    const [clients, entries] = await Promise.all([
      Client.find({}).select('clientId name email phone isActive').lean(),
      RoyaltyAccounting.find({}).select(ENTRY_FIELDS).lean(),
    ]);
    // "Now" = the latest month that at least 90% of the busiest month's clients have.
    const perMonth = new Map();
    for (const e of entries) perMonth.set(idx(e), (perMonth.get(idx(e)) || 0) + 1);
    const most = Math.max(0, ...perMonth.values());
    const now = Math.max(...[...perMonth].filter(([, n]) => n >= 0.9 * most).map(([m]) => m), 0);

    const byClient = new Map();
    for (const e of entries) {
      if (!byClient.has(e.clientId)) byClient.set(e.clientId, []);
      byClient.get(e.clientId).push(e);
    }
    const rows = [];
    const testIds = new Set(clients.filter(isTest).map((c) => c.clientId));
    // Month by month for the dashboard (test clients left out).
    // Up to this calendar month only (a few advance entries for later months are left out).
    const nowIst = new Date(Date.now() + 330 * 60000);
    const thisMonth = nowIst.getUTCFullYear() * 12 + nowIst.getUTCMonth();
    const months = new Map();
    for (const e of entries) {
      if (testIds.has(e.clientId) || idx(e) > thisMonth) continue;
      const i = idx(e);
      const m = months.get(i) || { order: i, month: label(i), clients: 0, royalty: 0, fee: 0, gst: 0, received: 0, tds: 0, due: 0 };
      m.clients++;
      m.royalty += royalty(e);
      m.fee += e.totalCommission || 0;
      m.gst += (e.currentMonthGst || 0) + (e.previousOutstandingGst || 0);
      m.received += receipt(e);
      m.tds += tds(e);
      months.set(i, m);
    }
    // Due at month end: each client's latest balance up to that month, carried
    // forward through months without an entry (so a month not yet entered for
    // everyone still shows the whole amount due).
    const lastMonth = thisMonth;
    const first = Math.min(...months.keys());
    for (let i = first; i <= lastMonth; i++) {
      if (!months.has(i)) months.set(i, { order: i, month: label(i), clients: 0, royalty: 0, fee: 0, gst: 0, received: 0, tds: 0, due: 0 });
    }
    const perClient = new Map();
    for (const e of entries) {
      if (testIds.has(e.clientId)) continue;
      if (!perClient.has(e.clientId)) perClient.set(e.clientId, []);
      perClient.get(e.clientId).push(e);
    }
    for (const list of perClient.values()) {
      list.sort((a, b) => idx(a) - idx(b));
      let j = 0; let bal = 0;
      for (let i = idx(list[0]); i <= lastMonth; i++) {
        while (j < list.length && idx(list[j]) <= i) { bal = list[j].totalOutstanding || 0; j++; }
        const m = months.get(i);
        if (m && bal > 0) m.due += bal;
      }
    }
    for (const c of clients) {
      const test = isTest(c);
      const es = (byClient.get(c.clientId) || []).sort((a, b) => idx(a) - idx(b));
      const last = es[es.length - 1];
      const rev = r2(es.reduce((s, e) => s + royalty(e), 0));
      const balance = last ? r2(last.totalOutstanding) : 0;
      const paid = es.filter((e) => receipt(e) > 0);
      const lp = paid[paid.length - 1];
      let band; let months = null; let owingFrom = null;
      if (!es.length) band = 'No entries';
      else if (rev === 0) band = 'No royalty';
      else if (balance <= 1) band = 'Nothing due';
      else {
        const owing = es.find((e) => (!lp || idx(e) > idx(lp)) && (e.totalOutstanding || 0) > 1);
        months = owing ? Math.max(now - idx(owing) + 1, 0) : 0;
        owingFrom = owing ? label(idx(owing)) : null;
        band = bandFor(months);
      }
      rows.push({
        key: `${key}:${c.clientId}`,
        company: key,
        companyBadge: COMPANIES[key].shortName,
        clientId: c.clientId,
        name: c.name,
        email: c.email || '',
        phone: c.phone || '',
        isActive: c.isActive !== false,
        balance,
        asAt: last ? label(idx(last)) : null,
        lastPayment: lp ? label(idx(lp)) : null,
        lastPaymentAmount: lp ? r2(receipt(lp)) : null,
        neverPaid: !lp,
        monthsUnpaid: months,
        owingFrom,
        band,
        owing: BANDS.includes(band),
        totalRoyalty: rev,
        totalReceived: r2(paid.reduce((s, e) => s + receipt(e), 0)),
        latestOrder: last ? idx(last) : null,
        // when this client's account was last entered or changed in the billing app
        lastEntryAt: es.reduce((m, e) => (e.updatedAt && (!m || e.updatedAt > m) ? e.updatedAt : m), null),
        isTest: test,
      });
    }
    const monthList = [...months.values()].sort((a, b) => a.order - b.order)
      .map((m) => ({ ...m, royalty: r2(m.royalty), fee: r2(m.fee), gst: r2(m.gst), received: r2(m.received), tds: r2(m.tds), due: r2(m.due) }));
    return { key, now: label(now), rows, months: monthList };
  });
}

// One month of a client's ledger, in statement terms.
const lineOf = (e) => ({
  month: label(idx(e)),
  order: idx(e),
  opening: r2(e.previousMonthOutstanding),
  royalty: r2(royalty(e)),
  fee: r2(e.totalCommission),
  gst: r2((e.currentMonthGst || 0) + (e.previousOutstandingGst || 0)),
  invoiced: r2((e.currentMonthInvoiceTotal || 0) + (e.previousOutstandingInvoiceTotal || 0)),
  received: r2(receipt(e)),
  tds: r2(tds(e)),
  credit: r2(e.extraAmount),
  closing: r2(e.totalOutstanding),
});

// The month-by-month ledger of one client, for the client record.
async function clientLines(key, clientId) {
  return runWithCompany(key, async () => {
    const es = (await RoyaltyAccounting.find({ clientId }).select(ENTRY_FIELDS).lean()).sort((a, b) => idx(a) - idx(b));
    return { statementUrl: statementUrl(clientId, 'outstanding'), lines: es.map(lineOf) };
  });
}

// Receipts as they were entered (the activity log has the time; the monthly
// entry does not), so "received this cycle" and "promise kept" use real dates.
async function receiptsSince(since) {
  const out = [];
  for (const key of COMPANY_KEYS) {
    const evs = await runWithCompany(key, () => ActivityEvent.find({
      at: { $gte: since },
      action: { $in: ['entry.created', 'entry.updated', 'entry.submitted'] },
      'changes.field': { $in: RECEIPT_FIELDS },
    }).select('at clientId clientName month year changes userEmail').lean());
    for (const ev of evs) {
      const amount = (ev.changes || []).filter((ch) => RECEIPT_FIELDS.includes(ch.field))
        .reduce((s, ch) => s + ((Number(ch.to) || 0) - (Number(ch.from) || 0)), 0);
      if (Math.abs(amount) >= 0.01) {
        out.push({ company: key, clientId: ev.clientId, clientName: ev.clientName, at: ev.at, amount: r2(amount),
          month: ev.month, year: ev.year, by: ev.userEmail });
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// Short cache so moving between pages does not re-read every entry each time.
let cache = null;
async function snapshot({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < 60 * 1000) return cache;
  const parts = await Promise.all(COMPANY_KEYS.map(readCompany));
  cache = {
    at: Date.now(),
    asAt: Object.fromEntries(parts.map((p) => [p.key, p.now])),
    rows: parts.flatMap((p) => p.rows),
    months: Object.fromEntries(parts.map((p) => [p.key, p.months])),
  };
  return cache;
}

// Society check, for one half of a work month (1-15 or 16 to the end; the
// month the team types the entries in). For each client and society:
//   entered  - royalty typed in in that half (the activity log: the amount went
//              up, in any entry month - usually the month before), or already in
//              that month's or the month before's entry by the end of the half
//   amounts carry the entry it is in, the day it was typed (if logged) and the
//   day the money came in (latest receipt line for IPRS / PRS, else the society date)
// Also, within the half: when the client was last opened in Data Entry, and
// when its entry for that month or the month before was last saved (even
// "saved again, nothing changed") - a save means the entry was looked at.
const lastDate = (lines) => (lines || []).map((l) => l.date || '').filter(Boolean).sort().pop() || '';
const lastEmail = (lines) => (lines || []).map((l) => l.emailDate || '').filter(Boolean).sort().pop() || '';
const AMOUNT_SOCIETY = Object.fromEntries(SOCIETIES.map((soc) => [SOCIETY_FIELDS[soc].amount, soc]));
const IST_MS = 330 * 60000;
const istDay = (y, m, d) => new Date(Date.UTC(y, m, d) - IST_MS);   // midnight IST (m is 0-based, may overflow)

// half: 1 = days 1-15, 2 = day 16 to the end of the month.
function halfWindow(order, half) {
  const y = Math.floor(order / 12); const m = order % 12;
  return half === 1 ? { start: istDay(y, m, 1), end: istDay(y, m, 16) } : { start: istDay(y, m, 16), end: istDay(y, m + 1, 1) };
}

async function societyMonth(order, half) {
  const fields = ['clientId', 'month', 'year', 'status', 'iprsEntries', 'prsEntries', 'societyDates',
    ...SOCIETIES.map((soc) => SOCIETY_FIELDS[soc].amount)].join(' ');
  const { start, end } = halfWindow(order, half);
  const near = [order - 1, order].map((o) => ({ month: MONTHS[o % 12], year: Math.floor(o / 12) }));
  const isNear = (e) => near.some((n) => n.month === e.month && n.year === e.year);
  const since = istDay(Math.floor((order - 1) / 12), (order - 1) % 12, 1);   // start of the month before
  const out = [];
  for (const key of COMPANY_KEYS) {
    const part = await runWithCompany(key, async () => {
      const [clients, events, views, saves] = await Promise.all([
        Client.find({}).select('clientId name societies isActive').lean(),
        // Royalty typed from the start of the month before until now, to date what is in the entries.
        ActivityEvent.find({
          at: { $gte: since },
          action: { $in: ['entry.created', 'entry.updated', 'entry.submitted'] },
          'changes.field': { $in: Object.keys(AMOUNT_SOCIETY) },
        }).select('at clientId month year changes').lean(),
        ActivityEvent.find({ action: 'client.viewed', 'meta.where': 'data-entry', at: { $gte: start, $lt: end } })
          .select('at clientId userId userEmail').lean(),
        ActivityEvent.find({
          at: { $gte: start, $lt: end },
          action: { $in: ['entry.created', 'entry.updated', 'entry.submitted'] },
          $or: near,
        }).select('at clientId month year userId userEmail').lean(),
      ]);
      // client -> society -> { inHalf: latest typed in the half (any entry month),
      //   before: latest typed before the end of the half into this / last month's entry, later: typed only after }
      const typed = new Map();
      for (const ev of events) {
        for (const ch of ev.changes || []) {
          const soc = AMOUNT_SOCIETY[ch.field];
          if (!soc || !(Number(ch.to) > Number(ch.from || 0))) continue;
          if (!typed.has(ev.clientId)) typed.set(ev.clientId, {});
          const t = typed.get(ev.clientId);
          const x = t[soc] || (t[soc] = {});
          const hit = { month: ev.month, year: ev.year, at: ev.at };
          if (ev.at >= start && ev.at < end && (!x.inHalf || ev.at > x.inHalf.at)) x.inHalf = hit;
          if (isNear(ev)) {
            if (ev.at < end) { if (!x.before || ev.at > x.before.at) x.before = hit; } else x.later = true;
          }
        }
      }
      const latest = (list) => {
        const by = new Map();
        for (const v of list) {
          const o = by.get(v.clientId);
          if (!o) by.set(v.clientId, { at: v.at, userId: v.userId, userEmail: v.userEmail, times: 1, entry: v.month ? label(idx(v)) : undefined });
          else {
            o.times++;
            if (v.at > o.at) Object.assign(o, { at: v.at, userId: v.userId, userEmail: v.userEmail, entry: v.month ? label(idx(v)) : undefined });
          }
        }
        return by;
      };
      const opened = latest(views);
      const saved = latest(saves);

      // The entries needed: this month's, the month before's, and any typed into in the half.
      const want = new Map();
      const add = (m, y) => want.set(`${m}${y}`, { month: m, year: y });
      near.forEach((n) => add(n.month, n.year));
      for (const t of typed.values()) for (const x of Object.values(t)) if (x.inHalf) add(x.inHalf.month, x.inHalf.year);
      const entries = await RoyaltyAccounting.find({ $or: [...want.values()] }).select(fields).lean();
      const entryOf = new Map(entries.map((e) => [`${e.clientId}:${e.month}${e.year}`, e]));
      const inEntry = (e, soc) => {
        const amount = r2(e[SOCIETY_FIELDS[soc].amount]);
        if (!(amount > 0)) return null;
        const sd = (e.societyDates || []).find((d) => d.society === soc) || {};
        const lines = soc === 'IPRS' ? e.iprsEntries : soc === 'PRS' ? e.prsEntries : null;
        return {
          amount,
          entry: label(idx(e)),
          date: lines ? lastDate(lines) : sd.receivedDate || '',
          emailDate: lines ? lastEmail(lines) : sd.emailDate || '',
        };
      };
      return clients.map((c) => {
        const amounts = {};
        const t = typed.get(c.clientId) || {};
        for (const soc of SOCIETIES) {
          const x = t[soc] || {};
          // Typed in this half (with the day) ...
          const fromLog = x.inHalf && entryOf.get(`${c.clientId}:${x.inHalf.month}${x.inHalf.year}`);
          const hit = fromLog && inEntry(fromLog, soc);
          if (hit) { amounts[soc] = { ...hit, typedAt: x.inHalf.at }; continue; }
          // ... else already in this / last month's entry by the end of the half
          // (not if it was only typed in after the half).
          if (x.later && !x.before) continue;
          for (const n of [...near].reverse()) {
            const e = entryOf.get(`${c.clientId}:${n.month}${n.year}`);
            const got = e && inEntry(e, soc);
            if (got) { amounts[soc] = { ...got, typedAt: x.before?.at || null }; break; }
          }
        }
        return {
          key: `${key}:${c.clientId}`,
          company: key,
          clientId: c.clientId,
          name: c.name,
          societies: c.societies || [],
          isActive: c.isActive !== false,
          isTest: isTest(c),
          amounts,
          opened: opened.get(c.clientId) || null,
          saved: saved.get(c.clientId) || null,
        };
      });
    });
    out.push(...part);
  }
  return out;
}

module.exports = { snapshot, clientLines, receiptsSince, societyMonth, halfWindow, isTest, BANDS, label, MONTHS, RECEIPT_FIELDS };
