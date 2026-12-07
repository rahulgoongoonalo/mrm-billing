// What changed in the billing apps (MRM + Kangabeats) that matters for the
// follow-up: payments entered, new royalty, TDS / adjustments, months deleted,
// clients added, changed (name / phone / email), stopped or moved.
//
// Read only: it reads each company's activity log (the same one behind
// All Entries > Activity). Test clients are left out.
const { runWithCompany } = require('../config/tenant');
const ActivityEvent = require('../models/ActivityEvent');
const User = require('../models/User');
const { SOCIETIES, SOCIETY_FIELDS } = require('../utils/clientProfile');
const { isTest, RECEIPT_FIELDS } = require('./ledger');
const { COMPANY_KEYS } = require('./store');

const ROYALTY_FIELDS = SOCIETIES.map((s) => SOCIETY_FIELDS[s].amount);
const TDS_FIELDS = ['currentMonthTds', 'previousMonthTds'];
const CLIENT_FIELDS = { name: 'Name', phone: 'Phone', email: 'Email' };
const ACTIONS = ['entry.created', 'entry.updated', 'entry.submitted', 'entry.deleted',
  'client.created', 'client.updated', 'client.deactivated', 'client.reactivated', 'client.deleted', 'client.moved'];
const MON = { jan: 'Jan', feb: 'Feb', mar: 'Mar', apr: 'Apr', may: 'May', jun: 'Jun', jul: 'Jul', aug: 'Aug', sep: 'Sep', oct: 'Oct', nov: 'Nov', dec: 'Dec' };
const r2 = (v) => Math.round(((v || 0) + Number.EPSILON) * 100) / 100;

const delta = (ev, fields) => r2((ev.changes || []).filter((c) => fields.includes(c.field))
  .reduce((s, c) => s + ((Number(c.to) || 0) - (Number(c.from) || 0)), 0));

// One activity -> one update (or null when nothing that matters changed).
function toUpdate(key, ev) {
  const base = { id: String(ev._id), company: key, clientId: ev.clientId, clientName: ev.clientName, at: ev.at, by: ev.userEmail || '' };
  const month = ev.month ? `${MON[ev.month] || ev.month} ${ev.year || ''}`.trim() : '';
  switch (ev.action) {
    case 'entry.created':
    case 'entry.updated':
    case 'entry.submitted': {
      const payment = delta(ev, RECEIPT_FIELDS);
      const royalty = delta(ev, ROYALTY_FIELDS);
      const tds = delta(ev, TDS_FIELDS);
      const fee = delta(ev, ['totalCommission']);
      const extra = delta(ev, ['extraAmount']);
      if (![payment, royalty, tds, extra].some((x) => Math.abs(x) >= 0.01)) return null;
      const kind = Math.abs(payment) >= 0.01 ? (payment > 0 ? 'payment' : 'correction') : Math.abs(royalty) >= 0.01 ? 'royalty' : 'adjustment';
      return { ...base, kind, month, newMonth: ev.action === 'entry.created', payment, royalty, fee, tds, extra };
    }
    case 'entry.deleted':
      return { ...base, kind: 'deleted', month };
    case 'client.created':
      return { ...base, kind: 'client-new' };
    case 'client.updated': {
      const changes = (ev.changes || []).filter((c) => CLIENT_FIELDS[c.field])
        .map((c) => ({ label: CLIENT_FIELDS[c.field], from: c.from || '', to: c.to || '' }));
      return changes.length ? { ...base, kind: 'client-edit', changes } : null;
    }
    case 'client.deactivated':
    case 'client.deleted':
      return { ...base, kind: 'client-off', text: ev.action === 'client.deleted' ? 'Client deleted' : 'Client made inactive' };
    case 'client.reactivated':
      return { ...base, kind: 'client-on' };
    case 'client.moved':
      return { ...base, kind: 'client-moved', text: ev.meta?.to ? `Moved to ${ev.meta.to === 'kangabeats' ? 'Kangabeats' : 'MRM'}` : 'Moved to the other company' };
    default:
      return null;
  }
}

let names = { at: 0, map: new Map() };
async function nameOf(email) {
  if (Date.now() - names.at > 10 * 60 * 1000) {
    const users = await User.find({}).select('name email').lean();
    names = { at: Date.now(), map: new Map(users.map((u) => [String(u.email).toLowerCase(), u.name])) };
  }
  return names.map.get(String(email).toLowerCase()) || String(email).split('@')[0];
}

// Newest first. kinds: only these kinds (e.g. ['payment', 'royalty']).
async function recentUpdates({ since, kinds = null, limit = 400 } = {}) {
  const out = [];
  for (const key of COMPANY_KEYS) {
    const evs = await runWithCompany(key, () => ActivityEvent.find({ at: { $gte: since }, action: { $in: ACTIONS } })
      .sort({ at: -1 }).limit(2000).select('at userEmail action clientId clientName month year changes meta').lean());
    for (const ev of evs) {
      if (isTest({ clientId: ev.clientId || '', name: ev.clientName || '' })) continue;
      const u = toUpdate(key, ev);
      if (u && (!kinds || kinds.includes(u.kind))) out.push(u);
    }
  }
  out.sort((a, b) => b.at - a.at);
  const list = out.slice(0, limit);
  for (const u of list) u.byName = await nameOf(u.by);
  return list;
}

module.exports = { recentUpdates };
