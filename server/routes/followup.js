// Money Follow Up: the collections workspace over MRM and Kangabeats.
//
// Balances come live from the billing companies (followup/ledger.js, read
// only). Everything Money Follow Up writes - calls, promises, tasks, holds,
// settings - goes to its own database (followup/store.js). Nothing here ever
// writes to MRM's or Kangabeats' data.

const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/User');
const { authenticateToken } = require('../middleware/auth');
const { snapshot, clientLines, societyMonth, halfWindow } = require('../followup/ledger');
const { SOCIETIES } = require('../utils/clientProfile');
const { OUTCOMES, CHANNELS, COMPANY_KEYS, Event, Task, ClientWork, FuSettings, Seen, SocietyCheck, getSettings } = require('../followup/store');
const { recentUpdates } = require('../followup/updates');
const { today, istMidnight, isDate, cycleFor, whoAmI, people, workState } = require('../followup/state');
const { sendMorningMail } = require('../followup/morningMail');

const router = express.Router();
router.use(authenticateToken);

const sum = (rs, f) => Math.round(rs.reduce((s, r) => s + (f(r) || 0), 0) * 100) / 100;

// ---------- the one follow-up screen ----------
// Every client with money due, each in one simple group:
//   call    - to call now (missed promises and overdue first, then today, then new)
//   waiting - promised or asked to call later, date not reached yet
//   team    - waiting for someone in the team (payment check / problem)
//   off     - not being called (excluded, or below the minimum)
const GROUP_ORDER = { call: 0, waiting: 1, team: 2, off: 3 };
const groupOf = (r) => (!r.callable ? 'off' : r.status === 'hold' ? 'team' : r.status === 'upcoming' ? 'waiting' : 'call');

router.get('/home', async (req, res) => {
  try {
    const [st, recent] = await Promise.all([
      workState({ fresh: req.query.refresh === '1' }),
      // Payments / royalty entered in the last 7 days, to mark them in the list.
      recentUpdates({ since: new Date(Date.now() - 7 * 86400000), kinds: ['payment', 'royalty'] }),
    ]);
    const recentBy = new Map();
    for (const u of recent) if (!recentBy.has(`${u.company}:${u.clientId}`)) recentBy.set(`${u.company}:${u.clientId}`, u);
    const monthStart = istMidnight(`${st.day.slice(0, 8)}01`);
    const rows = st.rows.filter((r) => r.balance > 1).map((r) => ({
      key: r.key, company: r.company, clientId: r.clientId, name: r.name, phone: r.phone, email: r.email,
      balance: r.balance, asAt: r.asAt, lastPayment: r.lastPayment, lastPaymentAmount: r.lastPaymentAmount, neverPaid: r.neverPaid,
      group: groupOf(r), status: r.status, nextDate: r.nextDate, promise: r.promise, hold: r.hold,
      lastContactAt: r.lastContactAt, lastContactOutcome: r.lastContactOutcome, lastFeedback: r.lastFeedback,
      owner: r.owner, excluded: r.excluded, excludedReason: r.excludedReason, isTest: r.isTest,
      monthsUnpaid: r.monthsUnpaid, owingFrom: r.owingFrom, contacts: r.contacts, lastEntryAt: r.lastEntryAt,
      recent: recentBy.has(r.key) ? (({ kind, payment, royalty, at }) => ({ kind, payment, royalty, at }))(recentBy.get(r.key)) : null,
    }));
    const order = { overdue: 0, today: 1, new: 2 };
    // Practice (test) clients first, so they are easy to find.
    rows.sort((a, b) => Number(b.isTest) - Number(a.isTest) || GROUP_ORDER[a.group] - GROUP_ORDER[b.group]
      || (a.group === 'call' ? (order[a.status] ?? 3) - (order[b.status] ?? 3) : 0)
      || (a.group === 'waiting' ? (a.nextDate || '').localeCompare(b.nextDate || '') : 0)
      || b.balance - a.balance);
    const real = rows.filter((r) => !r.isTest);
    const off = real.filter((r) => r.group === 'off');
    const monthRc = st.receipts.filter((r) => r.at >= monthStart);
    // Today's work (real clients only): messages logged, by everyone and by me.
    const me = await whoAmI(req);
    const realKeys = new Set(real.map((r) => r.key));
    const todayEv = st.events.filter((e) => e.at >= istMidnight(st.day) && e.outcome !== 'note' && realKeys.has(`${e.company}:${e.clientId}`));
    const todayPromised = todayEv.filter((e) => e.outcome === 'promised');
    const open = real.filter((r) => r.promise && r.promise.status !== 'kept');
    res.json({
      day: st.day,
      refreshedAt: st.refreshedAt,
      people: await people(),
      settings: { accountsOwner: st.settings.accountsOwner, escalationOwners: st.settings.escalationOwners, defaultCaller: st.settings.defaultCaller },
      totals: {
        // Same as the billing apps: every client's latest closing balance above zero.
        due: sum(real, (r) => r.balance),
        clients: real.length,
        notCalled: sum(off, (r) => r.balance),
        notCalledClients: off.length,
        // Net of corrections, entered in MRM / Kangabeats since the 1st.
        collectedThisMonth: sum(monthRc, (r) => r.amount),
        paymentsThisMonth: monthRc.filter((r) => r.amount > 0).length,
        today: {
          clients: new Set(todayEv.map((e) => `${e.company}:${e.clientId}`)).size,
          mine: todayEv.filter((e) => e.byEmail === me.email).length,
          promises: todayPromised.length,
          promised: sum(todayPromised, (e) => e.promiseAmount),
        },
        promises: {
          clients: open.length,
          amount: sum(open, (r) => r.promise.amount || r.balance),
          broken: open.filter((r) => r.promise.status === 'missed').length,
          dueToday: open.filter((r) => r.promise.status === 'due').length,
        },
      },
      rows,
    });
  } catch (error) {
    console.error('followup home', error);
    res.status(500).json({ message: 'Could not load the follow-up list', error: error.message });
  }
});

// ---------- updates from the billing apps ----------
// Payments, royalty, new / changed clients entered in MRM and Kangabeats.
// Each person has their own read / unread / deleted state. Unread = newer than
// when they last pressed "Mark all read" (or marked unread by hand); their own
// changes never count as unread.
const DAY = 86400000;
async function readState(email) {
  const st = (await Seen().findOne({ email }).lean()) || {};
  return {
    since: st.updatesAt || new Date(Date.now() - DAY),
    read: new Set(st.read || []), unread: new Set(st.unread || []), hidden: new Set(st.hidden || []),
  };
}
const unreadFor = (st, me) => (u) => st.unread.has(u.id)
  || (String(u.by).toLowerCase() !== String(me.email).toLowerCase() && !st.read.has(u.id) && u.at > st.since);
// Ids are activity ids (ObjectIds): drop ones older than 30 days so the lists stay small.
const fresh = (ids) => [...ids].filter((id) => /^[0-9a-f]{24}$/.test(id) && parseInt(id.slice(0, 8), 16) * 1000 > Date.now() - 30 * DAY);

router.get('/updates', async (req, res) => {
  try {
    const me = await whoAmI(req);
    const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 60);
    const [all, st, snap] = await Promise.all([recentUpdates({ since: new Date(Date.now() - days * DAY) }), readState(me.email), snapshot()]);
    const bal = new Map(snap.rows.map((r) => [r.key, r.balance]));
    const isUnread = unreadFor(st, me);
    const items = all.filter((u) => !st.hidden.has(u.id))
      .map((u) => ({ ...u, isNew: isUnread(u), balance: bal.get(`${u.company}:${u.clientId}`) ?? null }));
    res.json({ unseen: items.filter((u) => u.isNew).length, items });
  } catch (error) {
    console.error('followup updates', error);
    res.status(500).json({ message: 'Could not load the updates', error: error.message });
  }
});

// Light check for the bell (every couple of minutes).
router.get('/updates/count', async (req, res) => {
  try {
    const me = await whoAmI(req);
    const st = await readState(me.email);
    const items = (await recentUpdates({ since: new Date(Date.now() - 14 * DAY), limit: 400 })).filter((u) => !st.hidden.has(u.id));
    const isUnread = unreadFor(st, me);
    const list = items.filter(isUnread);
    res.json({ unseen: list.length, latest: list[0] || null });
  } catch (error) {
    res.status(500).json({ message: 'Could not check for updates', error: error.message });
  }
});

// Mark some updates: read | unread | delete (hide from my list) | restore.
router.post('/updates/mark', async (req, res) => {
  try {
    const me = await whoAmI(req);
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(String).filter((id) => /^[0-9a-f]{24}$/.test(id)).slice(0, 500);
    const action = String(req.body.action || '');
    if (!ids.length || !['read', 'unread', 'delete', 'restore'].includes(action)) return res.status(400).json({ message: 'Nothing to mark' });
    const st = await readState(me.email);
    for (const id of ids) {
      if (action === 'read') { st.read.add(id); st.unread.delete(id); }
      if (action === 'unread') { st.unread.add(id); st.read.delete(id); }
      if (action === 'delete') { st.hidden.add(id); st.unread.delete(id); }
      if (action === 'restore') st.hidden.delete(id);
    }
    await Seen().updateOne({ email: me.email }, {
      $set: { read: fresh(st.read), unread: fresh(st.unread), hidden: fresh(st.hidden) },
      $setOnInsert: { updatesAt: st.since },
    }, { upsert: true });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: 'Could not save', error: error.message });
  }
});

// Mark all read (deleted ones stay deleted).
router.post('/updates/seen', async (req, res) => {
  try {
    const me = await whoAmI(req);
    await Seen().updateOne({ email: me.email }, { $set: { updatesAt: new Date(), read: [], unread: [] } }, { upsert: true });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: 'Could not save', error: error.message });
  }
});

// ---------- dashboard ----------
// Everything at a glance: what is due and how old it is, where the follow-up
// stands, and the money month by month (from the billing entries).
// The clients of one "how old" group, biggest due first.
const bandList = (rs) => [...rs].sort((a, b) => b.balance - a.balance).map((r) => ({
  key: r.key, company: r.company, clientId: r.clientId, name: r.name, balance: r.balance, lastPayment: r.lastPayment,
  lastPaymentAmount: r.lastPaymentAmount, neverPaid: r.neverPaid, monthsUnpaid: r.monthsUnpaid, owingFrom: r.owingFrom, group: groupOf(r),
}));

// Amount groups for "How big is the due": [key, from (incl.), below].
// Only clients owing more than ₹1 are counted, like every other "money due" figure.
const AMOUNT_BANDS = [
  ['10L+', 1000000, Infinity], ['5L-10L', 500000, 1000000], ['3L-5L', 300000, 500000], ['1L-3L', 100000, 300000],
  ['50k-1L', 50000, 100000], ['10k-50k', 10000, 50000], ['1k-10k', 1000, 10000], ['0-1k', 0, 1000],
];

router.get('/dashboard', async (req, res) => {
  try {
    const st = await workState({ fresh: req.query.refresh === '1' });
    // Test clients are left out unless asked for (?tests=1, to practise).
    const tests = req.query.tests === '1';
    const testKeys = new Set(st.rows.filter((r) => r.isTest).map((r) => r.key));
    const real = (o) => tests || !testKeys.has(`${o.company}:${o.clientId}`);
    const rows = st.rows.filter((r) => r.balance > 1 && (tests || !r.isTest));
    const events = st.events.filter(real);
    const monthStart = istMidnight(`${st.day.slice(0, 8)}01`);
    const BAND_ROWS = ['0-3 months', '3 months', '6 months', '9 months', '12+ months'];
    const grp = (g) => rows.filter((r) => groupOf(r) === g);
    // Follow-up work per calendar month (when it was logged).
    const work = new Map();
    const mkey = (d) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 7);
    for (const e of events.filter((x) => x.outcome !== 'note')) {
      const k = mkey(e.at);
      const w = work.get(k) || { month: k, contacts: 0, clients: new Set(), promises: 0, promised: 0 };
      w.contacts++; w.clients.add(`${e.company}:${e.clientId}`);
      if (e.outcome === 'promised') { w.promises++; w.promised += e.promiseAmount || 0; }
      work.set(k, w);
    }
    const promises = rows.filter((r) => r.promise && r.promise.status !== 'kept');
    res.json({
      day: st.day,
      tests,
      testClients: st.rows.filter((r) => r.isTest && r.balance > 1).length,
      refreshedAt: st.refreshedAt,
      totals: {
        due: sum(rows, (r) => r.balance),
        clients: rows.length,
        neverPaid: rows.filter((r) => r.neverPaid).length,
        neverPaidAmount: sum(rows.filter((r) => r.neverPaid), (r) => r.balance),
        collectedThisMonth: sum(st.receipts.filter((r) => r.at >= monthStart), (r) => r.amount),
        promisedOpen: sum(promises, (r) => r.promise.amount || 0),
        promisesOpen: promises.length,
        contactsThisMonth: events.filter((e) => e.at >= monthStart && e.outcome !== 'note').length,
      },
      byCompany: COMPANY_KEYS.map((co) => ({ company: co, clients: rows.filter((r) => r.company === co).length, due: sum(rows.filter((r) => r.company === co), (r) => r.balance) })),
      groups: ['call', 'waiting', 'team', 'off'].map((g) => ({ group: g, clients: grp(g).length, due: sum(grp(g), (r) => r.balance) })),
      bands: [...BAND_ROWS.map((b) => {
        const rs = rows.filter((r) => r.band === b);
        return { band: b, clients: rs.length, due: sum(rs, (r) => r.balance), neverPaid: rs.filter((r) => r.neverPaid).length, list: bandList(rs) };
      }), ...(() => {
        const rest = rows.filter((r) => !BAND_ROWS.includes(r.band));
        return rest.length ? [{ band: 'Other', clients: rest.length, due: sum(rest, (r) => r.balance), neverPaid: 0, list: bandList(rest) }] : [];
      })()],
      // How big the due is: amount groups, biggest first, then clients with
      // nothing due (an account entered, closing balance ₹1 or less).
      sizes: (() => {
        const zero = st.rows.filter((r) => r.balance <= 1 && r.asAt && (tests || !r.isTest));
        const out = AMOUNT_BANDS.map(([band, lo, hi]) => {
          const rs = rows.filter((r) => r.balance >= lo && r.balance < hi);
          return { band, clients: rs.length, due: sum(rs, (r) => r.balance), neverPaid: rs.filter((r) => r.neverPaid).length, list: bandList(rs) };
        });
        out.push({ band: 'zero', clients: zero.length, due: 0, neverPaid: 0, list: bandList(zero) });
        return out;
      })(),
      top: [...rows].sort((a, b) => b.balance - a.balance).slice(0, 10).map((r) => ({
        key: r.key, company: r.company, clientId: r.clientId, name: r.name, balance: r.balance, lastPayment: r.lastPayment, group: groupOf(r),
      })),
      months: st.months,
      work: [...work.values()].map((w) => ({ ...w, clients: w.clients.size, promised: Math.round(w.promised) })).sort((a, b) => a.month.localeCompare(b.month)),
    });
  } catch (error) {
    console.error('followup dashboard', error);
    res.status(500).json({ message: 'Could not load the dashboard', error: error.message });
  }
});

// ---------- society check ----------
// Half a month at a time (1-15, 16 to the end, of the month the entries are
// done in), for every client and each society it is registered with:
//   entered  - royalty for the society was typed in that month, or is already in
//              that month's or the month before's entry (ledger.societyMonth)
//   nothing  - "Viewed": the team looked at the society, nothing to enter - marked here,
//              or the client's entry (this / last month) was saved this month (auto)
//   pending  - not checked yet
// A society with royalty entered but not ticked in Client Master is shown too.
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isMonth = (m) => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const monthOrder = (m) => { const [y, mm] = m.split('-').map(Number); return y * 12 + mm - 1; };
const orderMonth = (o) => `${Math.floor(o / 12)}-${String((o % 12) + 1).padStart(2, '0')}`;
const monthText = (o) => `${MON3[o % 12]} ${Math.floor(o / 12)}`;
// Each month is looked at in two halves: 1-15 and 16 to the end. Marks are kept
// per half ("YYYY-MM-1" / "YYYY-MM-2"); older marks saved per month ("YYYY-MM")
// count in the half they were made in.
const isPeriod = (p) => typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])-[12]$/.test(p);
const lastDay = (o) => new Date(Date.UTC(Math.floor(o / 12), (o % 12) + 1, 0)).getUTCDate();
const halfText = (o, h) => `${monthText(o)} · ${h === 1 ? '1–15' : `16–${lastDay(o)}`}`;

router.get('/societies', async (req, res) => {
  try {
    const day = today();
    const now = monthOrder(day.slice(0, 7));
    const nowHalf = Number(day.slice(8, 10)) <= 15 ? 1 : 2;
    let month = isMonth(req.query.month) && monthOrder(req.query.month) <= now ? req.query.month : orderMonth(now);
    let half = req.query.half === '1' || req.query.half === '2' ? Number(req.query.half)
      : monthOrder(month) === now ? nowHalf : 2;
    if (monthOrder(month) === now && half > nowHalf) half = nowHalf;   // not the future
    const period = `${month}-${half}`;
    const order = monthOrder(month);
    const win = halfWindow(order, half);
    const tests = req.query.tests === '1';
    const [all, checks] = await Promise.all([
      societyMonth(order, half),
      SocietyCheck().find({ month: { $in: [period, month] } }).lean(),
    ]);
    const checked = new Map(checks
      .filter((c) => c.month === period || (c.at >= win.start && c.at < win.end))
      .map((c) => [`${c.company}:${c.clientId}:${c.society}`, c]));
    const used = new Map();                              // society -> clients
    let noSocieties = 0;
    const rows = [];
    // Names of the people who opened clients (logins live in MRM).
    const ids = [...new Set(all.flatMap((c) => [c.opened?.userId, c.saved?.userId]).filter((id) => id && mongoose.isValidObjectId(id)))];
    const names = new Map((await User.find({ _id: { $in: ids } }).select('name').lean()).map((u) => [String(u._id), u.name]));
    const who = (o) => names.get(o.userId) || (o.userEmail || '').split('@')[0];
    const openedBy = (o) => (o ? { at: o.at, times: o.times, by: who(o) } : null);
    const savedBy = (o) => (o ? { at: o.at, entry: o.entry, by: who(o) } : null);
    for (const c of all) {
      if (!c.isActive || (c.isTest && !tests)) continue;
      const socs = SOCIETIES.filter((soc) => c.societies.includes(soc) || c.amounts[soc]);
      if (!socs.length) { noSocieties++; continue; }
      const cells = {};
      const save = savedBy(c.saved);
      for (const soc of socs) {
        used.set(soc, (used.get(soc) || 0) + 1);
        const got = c.amounts[soc];
        const mark = checked.get(`${c.key}:${soc}`);
        cells[soc] = got
          ? { status: 'entered', amount: got.amount, entry: got.entry, typedAt: got.typedAt, date: got.date, emailDate: got.emailDate, registered: c.societies.includes(soc) }
          : mark
            ? { status: 'nothing', by: mark.byName, at: mark.at }
            // The entry was saved this month: looked at, so viewed (from the log).
            : save ? { status: 'nothing', auto: true, by: save.by, at: save.at, entry: save.entry } : { status: 'pending' };
      }
      rows.push({ key: c.key, company: c.company, clientId: c.clientId, name: c.name, isTest: c.isTest, cells, opened: openedBy(c.opened), saved: save });
    }
    // Most clients first (IPRS, PRS, ...).
    const societies = SOCIETIES.filter((soc) => used.has(soc)).sort((x, y) => used.get(y) - used.get(x));
    res.json({
      month,
      half,
      period,
      label: halfText(order, half),
      monthLabel: monthText(order),
      halves: [1, 2].map((h) => ({ half: h, label: h === 1 ? '1–15' : `16–${lastDay(order)}`, open: order < now || h <= nowHalf })),
      now: { month: orderMonth(now), half: nowHalf },
      // This month and the 12 before it.
      months: Array.from({ length: 13 }, (_, i) => now - i).map((o) => ({ month: orderMonth(o), label: monthText(o) })),
      societies,
      rows,
      noSocieties,
    });
  } catch (error) {
    console.error('followup societies', error);
    res.status(500).json({ message: 'Could not load the society check', error: error.message });
  }
});

// Mark (or clear) "viewed" for one or many client + society cells of a month.
//   { period: 'YYYY-MM-1' | 'YYYY-MM-2', items: [{ company, clientId, society }], nothing: true | false }
router.post('/societies/check', async (req, res) => {
  try {
    const { period, items, nothing } = req.body || {};
    const month = period;
    if (!isPeriod(month)) return res.status(400).json({ message: 'Pick a month and half' });
    const list = (Array.isArray(items) ? items : []).filter((i) => i && COMPANY_KEYS.includes(i.company)
      && typeof i.clientId === 'string' && i.clientId && SOCIETIES.includes(i.society));
    if (!list.length) return res.status(400).json({ message: 'Nothing to mark' });
    if (list.length > 1000) return res.status(400).json({ message: 'Too many at once' });
    const C = SocietyCheck();
    if (nothing === false) {
      // Also an older mark saved for the whole month (YYYY-MM), if it was made in this half.
      const win = halfWindow(monthOrder(month.slice(0, 7)), Number(month.slice(-1)));
      const cells = list.map((i) => ({ company: i.company, clientId: i.clientId, society: i.society }));
      await C.deleteMany({ $or: [
        { month, $or: cells },
        { month: month.slice(0, 7), at: { $gte: win.start, $lt: win.end }, $or: cells },
      ] });
    } else {
      const me = await whoAmI(req);
      await C.bulkWrite(list.map((i) => ({
        updateOne: {
          filter: { month, company: i.company, clientId: i.clientId, society: i.society },
          update: { $setOnInsert: { byName: me.name, byEmail: me.email, at: new Date() } },
          upsert: true,
        },
      })));
    }
    res.json({ ok: true, count: list.length });
  } catch (error) {
    console.error('followup societies check', error);
    res.status(500).json({ message: 'Could not save', error: error.message });
  }
});

// ---------- one client ----------
const validCo = (req, res) => {
  if (!COMPANY_KEYS.includes(req.params.company)) { res.status(400).json({ message: 'Unknown company' }); return false; }
  return true;
};

router.get('/clients/:company/:clientId', async (req, res) => {
  if (!validCo(req, res)) return;
  try {
    const { company, clientId } = req.params;
    const st = await workState({ fresh: req.query.refresh === '1' });
    const row = st.rows.find((r) => r.company === company && r.clientId === clientId);
    if (!row) return res.status(404).json({ message: 'Client not found' });
    const [ledger, events, tasks] = await Promise.all([
      clientLines(company, clientId),
      Event().find({ company, clientId }).sort({ at: -1 }).lean(),
      Task().find({ company, clientId }).sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    res.json({
      client: row,
      ledger,
      events,
      tasks,
      receipts: st.receipts.filter((r) => r.company === company && r.clientId === clientId).reverse(),
      settings: st.settings,
      people: await people(),
      day: st.day,
      cycle: st.cycle,
    });
  } catch (error) {
    console.error('followup client', error);
    res.status(500).json({ message: 'Could not load the client', error: error.message });
  }
});

// Log a contact or note. The outcome decides which details are needed and
// whether someone else gets a task (which holds the client out of the queue).
router.post('/clients/:company/:clientId/events', async (req, res) => {
  if (!validCo(req, res)) return;
  try {
    const { company, clientId } = req.params;
    const b = req.body || {};
    const me = await whoAmI(req);
    const settings = await getSettings();
    const snap = await snapshot();
    const row = snap.rows.find((r) => r.company === company && r.clientId === clientId);
    if (!row) return res.status(404).json({ message: 'Client not found' });

    if (!OUTCOMES.includes(b.outcome)) return res.status(400).json({ message: 'Choose an outcome' });
    const channel = CHANNELS.includes(b.channel) ? b.channel : 'call';
    const need = (ok, msg) => { if (!ok) throw Object.assign(new Error(msg), { status: 400 }); };
    const nextDate = isDate(b.nextDate) ? b.nextDate : '';
    const ev = {
      company, clientId, clientName: row.name, channel, outcome: b.outcome,
      contactAt: b.contactAt ? new Date(b.contactAt) : new Date(),
      spokeTo: String(b.spokeTo || '').trim().slice(0, 200),
      feedback: String(b.feedback || '').trim().slice(0, 4000),
      paymentRef: String(b.paymentRef || '').trim().slice(0, 300),
      nextDate, nextOwner: String(b.nextOwner || '').trim(),
      balanceAtCall: row.balance, byName: me.name, byEmail: me.email,
    };
    if (Number.isNaN(ev.contactAt.getTime())) ev.contactAt = new Date();

    let task = null;
    switch (b.outcome) {
      case 'no-answer':
      case 'call-back':
      case 'details-sent':
        need(nextDate, 'Pick the next follow-up date');
        break;
      case 'next-royalty':
        need(nextDate, 'Pick the date to review again');
        break;
      case 'promised': {
        const amt = Number(b.promiseAmount) > 0 ? Number(b.promiseAmount) : row.balance;
        need(isDate(b.promiseDate), 'Pick the promised date');
        ev.promiseAmount = Math.round(amt * 100) / 100;
        ev.promiseDate = b.promiseDate;
        ev.nextDate = b.promiseDate;
        break;
      }
      case 'paid-claimed':
        task = { kind: 'verify-payment', owner: ev.nextOwner || settings.accountsOwner,
          title: 'Client says paid - check the receipt', detail: [ev.paymentRef && `Reference: ${ev.paymentRef}`, ev.feedback].filter(Boolean).join('\n') };
        break;
      case 'dispute':
        need(ev.feedback, 'Write what the client disputes');
        task = { kind: 'dispute', owner: ev.nextOwner || settings.accountsOwner, title: 'Client disputes the bill', detail: ev.feedback };
        break;
      case 'escalated':
        need(ev.feedback, 'Write what the problem is');
        task = { kind: 'escalation', owner: ev.nextOwner || settings.escalationOwners?.[0] || settings.accountsOwner, title: 'Problem - needs your help', detail: ev.feedback };
        break;
      case 'note':
        need(ev.feedback || nextDate, 'Write the note');
        break;
      default:
    }
    const saved = await Event().create(ev);
    if (task) {
      const t = await Task().create({ ...task, company, clientId, clientName: row.name, createdBy: me.name, dueDate: nextDate || '', eventId: saved._id });
      await Event().updateOne({ _id: saved._id }, { $set: { taskId: t._id, nextOwner: t.owner } });
    }
    res.status(201).json({ ok: true, id: saved._id });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    console.error('followup event', error);
    res.status(500).json({ message: 'Could not save the follow-up', error: error.message });
  }
});

// Owner, contact person and exclusion for one client.
router.put('/clients/:company/:clientId/work', async (req, res) => {
  if (!validCo(req, res)) return;
  try {
    const { company, clientId } = req.params;
    const b = req.body || {};
    const me = await whoAmI(req);
    const set = { updatedAt: new Date() };
    for (const f of ['owner', 'contactPerson', 'altContact']) if (typeof b[f] === 'string') set[f] = b[f].trim().slice(0, 300);
    if (typeof b.excluded === 'boolean') {
      if (b.excluded && !String(b.excludedReason || '').trim()) return res.status(400).json({ message: 'Write why this client is excluded' });
      Object.assign(set, b.excluded
        ? { excluded: true, excludedReason: String(b.excludedReason).trim(), excludedBy: me.name, excludedAt: new Date() }
        : { excluded: false, excludedReason: '', excludedBy: me.name, excludedAt: new Date() });
      await Event().create({ company, clientId, outcome: 'note', channel: 'other', byName: me.name, byEmail: me.email,
        feedback: b.excluded ? `Excluded from calls: ${set.excludedReason}` : 'Back in the call queue (exclusion removed)' });
    }
    const w = await ClientWork().findOneAndUpdate({ company, clientId }, { $set: set }, { upsert: true, new: true }).lean();
    res.json(w);
  } catch (error) {
    console.error('followup work', error);
    res.status(500).json({ message: 'Could not save', error: error.message });
  }
});

// ---------- tasks ----------
// Close a task (done / cancelled) or hand it to someone else. Closing writes a
// note in the client's history so the caller sees the answer.
router.put('/tasks/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Bad task id' });
    const me = await whoAmI(req);
    const b = req.body || {};
    const t = await Task().findById(req.params.id);
    if (!t) return res.status(404).json({ message: 'Task not found' });
    if (b.owner && b.owner !== t.owner) {
      await Event().create({ company: t.company, clientId: t.clientId, clientName: t.clientName, outcome: 'note', channel: 'other',
        byName: me.name, byEmail: me.email, feedback: `Task "${t.title}" handed from ${t.owner} to ${b.owner}` });
      t.owner = b.owner;
    }
    if (['done', 'cancelled'].includes(b.status) && t.status === 'open') {
      const resolution = String(b.resolution || '').trim();
      if (!resolution) return res.status(400).json({ message: 'Write what was found or done' });
      Object.assign(t, { status: b.status, resolution, doneAt: new Date(), doneBy: me.name });
      await Event().create({ company: t.company, clientId: t.clientId, clientName: t.clientName, outcome: 'note', channel: 'other',
        byName: me.name, byEmail: me.email, taskId: t._id,
        nextDate: isDate(b.nextDate) ? b.nextDate : today(),
        feedback: `${b.status === 'done' ? 'Done' : 'Cancelled'}: ${t.title} - ${resolution}` });
    }
    await t.save();
    res.json(t);
  } catch (error) {
    console.error('followup task', error);
    res.status(500).json({ message: 'Could not update the task', error: error.message });
  }
});

// ---------- settings ----------
router.get('/settings', async (req, res) => {
  try {
    const s = await getSettings();
    res.json({ settings: s, cycle: cycleFor(s), people: await people() });
  } catch (error) {
    res.status(500).json({ message: 'Could not load settings', error: error.message });
  }
});

router.put('/settings', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Only an admin can change these settings' });
    const me = await whoAmI(req);
    const b = req.body || {};
    const set = { updatedAt: new Date(), updatedBy: me.name };
    const int = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;
    if (b.cutoffDay !== undefined) { if (!int(b.cutoffDay, 1, 28)) return res.status(400).json({ message: 'Cut-off day must be 1 to 28' }); set.cutoffDay = Number(b.cutoffDay); }
    if (b.callStartDay !== undefined) { if (!int(b.callStartDay, 1, 31)) return res.status(400).json({ message: 'Calling start must be 1 to 31' }); set.callStartDay = Number(b.callStartDay); }
    if (b.minCallBalance !== undefined) { if (!(Number(b.minCallBalance) >= 0)) return res.status(400).json({ message: 'Minimum balance must be 0 or more' }); set.minCallBalance = Number(b.minCallBalance); }
    for (const f of ['defaultCaller', 'accountsOwner']) if (typeof b[f] === 'string' && b[f].trim()) set[f] = b[f].trim();
    for (const f of ['escalationOwners', 'extraPeople']) {
      if (Array.isArray(b[f])) set[f] = [...new Set(b[f].map((x) => String(x).trim()).filter(Boolean))];
    }
    if (b.morningMail !== undefined) set.morningMail = !!b.morningMail;
    if (Array.isArray(b.morningMailTo)) {
      const list = [...new Set(b.morningMailTo.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
      const bad = list.find((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad) return res.status(400).json({ message: `Not an email address: ${bad}` });
      set.morningMailTo = list;
    }
    if (set.morningMail && !(set.morningMailTo || (await getSettings()).morningMailTo || []).length) {
      return res.status(400).json({ message: 'Add at least one address before switching the morning mail on' });
    }
    const s = await FuSettings().findOneAndUpdate({ key: 'main' }, { $set: set }, { upsert: true, new: true }).lean();
    res.json({ settings: s, cycle: cycleFor(s), people: await people() });
  } catch (error) {
    res.status(500).json({ message: 'Could not save settings', error: error.message });
  }
});

// Sends the morning mail now, to the signed-in admin only (a test).
router.post('/settings/test-mail', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Only an admin can send a test' });
    const to = req.user?.email;
    if (!to) return res.status(400).json({ message: 'Your login has no email address' });
    res.json(await sendMorningMail({ force: true, to }));
  } catch (error) {
    console.error('followup test mail', error);
    res.status(500).json({ message: 'Could not send the test mail', error: error.message });
  }
});


module.exports = router;
