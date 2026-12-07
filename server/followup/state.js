// Shared by the Money Follow Up routes: India dates, the monthly cycle, who is
// signed in, and the working state of every client (live ledger + follow-up).
const mongoose = require('mongoose');
const User = require('../models/User');
const { snapshot, receiptsSince } = require('./ledger');
const { Event, Task, ClientWork, getSettings } = require('./store');

// ---------- dates (India time) ----------
const IST = 330 * 60 * 1000;
const ymd = (d) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
const today = () => ymd(new Date());
const istMidnight = (s) => new Date(new Date(`${s}T00:00:00Z`).getTime() - IST);
const addMonths = (s, n) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10); };
const addDays = (s, n) => new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

// The cycle: statements are cut on the cut-off day; calling starts the day after.
function cycleFor(settings, on = today()) {
  const [y, m, d] = on.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  let cutoff = `${y}-${pad(m)}-${pad(settings.cutoffDay)}`;
  if (d <= settings.cutoffDay) cutoff = addMonths(cutoff, -1);
  // Calling starts on callStartDay after the cut-off (the 21st by default).
  const startDay = settings.callStartDay || settings.cutoffDay + 1;
  let callStart = `${cutoff.slice(0, 8)}${pad(Math.min(startDay, 28))}`;
  if (startDay <= settings.cutoffDay) callStart = addMonths(callStart, 1);
  if (startDay > 28) callStart = addDays(cutoff, startDay - settings.cutoffDay);
  return { cutoff, callStart, nextCutoff: addMonths(cutoff, 1) };
}

// ---------- who is asking ----------
const userNames = new Map();
async function whoAmI(req) {
  const id = req.user?.userId;
  if (!userNames.has(id)) {
    const u = id && mongoose.isValidObjectId(id) ? await User.findById(id).select('name').lean() : null;
    userNames.set(id, u?.name || req.user?.email || 'Unknown');
  }
  return { name: userNames.get(id), email: req.user?.email || '' };
}
async function people() {
  const s = await getSettings();
  const users = await User.find({ isActive: { $ne: false } }).select('name').lean();
  const names = [...new Set([...users.map((u) => u.name).filter((n) => n && n !== 'MRM Admin'), ...(s.extraPeople || [])])];
  return names.sort((a, b) => a.localeCompare(b));
}

// ---------- the working state of every client ----------
// Combines the live ledger with the follow-up log, open tasks and promises.
async function workState({ fresh = false } = {}) {
  const [snap, settings, events, tasks, works] = await Promise.all([
    snapshot({ fresh }),
    getSettings(),
    Event().find({}).sort({ at: 1 }).lean(),
    Task().find({ status: 'open' }).lean(),
    ClientWork().find({}).lean(),
  ]);
  const day = today();
  const cycle = cycleFor(settings, day);
  const since = new Date(Math.min(istMidnight(cycle.callStart).getTime(), Date.now() - 200 * 86400000));
  const receipts = await receiptsSince(since);

  const k = (o) => `${o.company}:${o.clientId}`;
  const evBy = new Map(); const taskBy = new Map(); const rcBy = new Map();
  for (const e of events) { if (!evBy.has(k(e))) evBy.set(k(e), []); evBy.get(k(e)).push(e); }
  for (const t of tasks) { if (!taskBy.has(k(t))) taskBy.set(k(t), []); taskBy.get(k(t)).push(t); }
  for (const r of receipts) { if (!rcBy.has(k(r))) rcBy.set(k(r), []); rcBy.get(k(r)).push(r); }
  const workBy = new Map(works.map((w) => [k(w), w]));

  const rows = snap.rows.map((row) => {
    const evs = evBy.get(row.key) || [];
    const open = taskBy.get(row.key) || [];
    const rcs = rcBy.get(row.key) || [];
    const work = workBy.get(row.key) || {};
    const actions = evs.filter((e) => e.outcome !== 'note' || e.nextDate);
    const latest = actions[actions.length - 1] || null;
    const lastContact = [...evs].reverse().find((e) => e.outcome !== 'note') || null;

    // The current promise is the latest action, if that action was a promise.
    let promise = null;
    if (latest && latest.outcome === 'promised') {
      const paidAfter = rcs.filter((r) => r.at >= latest.at && r.amount > 0).reduce((s, r) => s + r.amount, 0);
      const status = paidAfter > 0 || row.balance < settings.minCallBalance ? 'kept'
        : latest.promiseDate && latest.promiseDate < day ? 'missed'
          : latest.promiseDate === day ? 'due' : 'pending';
      promise = { amount: latest.promiseAmount || null, date: latest.promiseDate || '', status, paidAfter: Math.round(paidAfter * 100) / 100 };
    }
    const hold = open.find((t) => t.holdsCalls) || null;
    const nextDate = latest ? latest.nextDate || '' : '';
    const callable = row.owing && row.balance >= settings.minCallBalance && !work.excluded;

    let status;
    if (!callable) status = work.excluded ? 'excluded' : 'clear';
    else if (hold) status = 'hold';
    else if (promise && promise.status === 'missed') status = 'overdue';
    else if (promise && promise.status === 'kept') status = 'today';      // paid something: confirm the rest
    else if (nextDate && nextDate < day) status = 'overdue';
    else if (nextDate === day) status = 'today';
    else if (nextDate > day) status = 'upcoming';
    else if (!lastContact) status = 'new';                          // only notes so far: still not contacted
    else status = 'today';

    const cycleReceived = rcs.filter((r) => r.at >= istMidnight(cycle.callStart)).reduce((s, r) => s + r.amount, 0);
    return {
      ...row,
      status,
      callable,
      owner: work.owner || settings.defaultCaller,
      excluded: !!work.excluded,
      excludedReason: work.excludedReason || '',
      contactPerson: work.contactPerson || '',
      altContact: work.altContact || '',
      lastContactAt: lastContact ? lastContact.contactAt || lastContact.at : null,
      lastOutcome: latest ? latest.outcome : null,
      lastContactOutcome: lastContact ? lastContact.outcome : null,
      // The newest words on file - a call's feedback or an answer from accounts.
      lastFeedback: [...evs].reverse().find((e) => e.feedback)?.feedback || '',
      nextDate,
      promise,
      hold: hold ? { kind: hold.kind, owner: hold.owner, title: hold.title, taskId: hold._id } : null,
      openTasks: open.length,
      contacts: evs.filter((e) => e.outcome !== 'note').length,
      receivedThisCycle: Math.round(cycleReceived * 100) / 100,
    };
  });
  return { rows, settings, cycle, events, tasks, receipts, months: snap.months, asAt: snap.asAt, refreshedAt: new Date(snap.at), day };
}


module.exports = { IST, ymd, today, istMidnight, addMonths, addDays, isDate, cycleFor, whoAmI, people, workState };
