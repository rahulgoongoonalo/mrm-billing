// Eleven practice clients for Money Follow Up, one for every situation, so the
// team can try every tab and every button without touching a real client.
//
//   ZZ-T01 … ZZ-T10  in MRM (mrm_billing)       ZZ-T11  in Kangabeats (kangabeats_billing)
//
// - Names start with "Test NN –" and IDs with "ZZ": Money Follow Up shows them
//   with a TEST tag at the top and leaves them out of every total.
// - IDs have no plain number, so the app's "next client ID" is not used up.
// - Saved INACTIVE, so the managers' daily outstanding mail skips them.
// - No phone numbers: add your own number in Client Master to try WhatsApp.
// - Their follow-up history (dated from today) goes into money_followup.
//
// Usage (from server/):
//   node scripts/followupDemoClients.js            (dry run)
//   node scripts/followupDemoClients.js --apply    (write)
//   node scripts/followupDemoClients.js --remove   (delete the clients, entries and follow-up records)
require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');
const { computeFields } = require('../models/RoyaltyAccounting');

const FU_DB = process.env.FOLLOWUP_DB_NAME || 'money_followup';
const DBS = { mrm: 'mrm_billing', kangabeats: 'kangabeats_billing' };
const ID_RE = /^ZZ-T\d\d$/;
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const r = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// India dates
const IST = 330 * 60000;
const TODAY = new Date(Date.now() + IST).toISOString().slice(0, 10);
const day = (n) => new Date(new Date(`${TODAY}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const at = (n, hh = 11) => new Date(new Date(`${day(n)}T${String(hh).padStart(2, '0')}:00:00Z`).getTime() - IST);

// months: [month, year, royalty, payment received that month]
// events: { ago, outcome, next, promise, amount, feedback, ref, owner }   (ago/next/promise = days from today)
const DEMOS = [
  { id: 'ZZ-T01', name: 'Test 01 – Not contacted yet', months: [['aug', 2026, 24000, 0], ['sep', 2026, 0, 0], ['oct', 2026, 31500, 0], ['nov', 2026, 18000, 0]],
    tab: 'To call', note: 'Never contacted - try the first WhatsApp' },
  { id: 'ZZ-T02', name: 'Test 02 – Broke promise', months: [['jun', 2026, 52000, 0], ['jul', 2026, 0, 8000], ['aug', 2026, 40000, 0], ['oct', 2026, 26000, 0]],
    events: [
      { ago: 6, outcome: 'no-answer', next: -3 },
      { ago: 3, outcome: 'promised', promise: -1, amount: 15000, feedback: 'Said he will transfer 15,000 by yesterday' },
    ], tab: 'To call', note: 'Promised by yesterday, not paid (red)' },
  { id: 'ZZ-T03', name: 'Test 03 – Follow up today', months: [['jul', 2026, 38000, 0], ['sep', 2026, 0, 5000], ['oct', 2026, 22000, 0], ['nov', 2026, 14500, 0]],
    events: [{ ago: 2, outcome: 'call-back', next: 0, feedback: 'Asked to message again on Saturday' }],
    tab: 'To call', note: 'Follow-up date is today' },
  { id: 'ZZ-T04', name: 'Test 04 – No reply, overdue', months: [['may', 2026, 61000, 0], ['jul', 2026, 0, 10000], ['sep', 2026, 27000, 0]],
    events: [
      { ago: 9, outcome: 'no-answer', next: -6 },
      { ago: 5, outcome: 'no-answer', next: -2, feedback: 'Message seen, no reply' },
    ], tab: 'To call', note: 'Two no replies, follow-up was due 2 days ago (red)' },
  { id: 'ZZ-T05', name: 'Test 05 – Will pay next week', months: [['aug', 2026, 45000, 0], ['sep', 2026, 12000, 0], ['nov', 2026, 20000, 0]],
    events: [{ ago: 1, outcome: 'promised', promise: 7, amount: 0, feedback: 'Will pay full amount next week' }],
    tab: 'Waiting', note: 'Promised the full balance in 7 days (green)' },
  { id: 'ZZ-T06', name: 'Test 06 – Follow up later', months: [['jun', 2026, 33000, 0], ['aug', 2026, 0, 6000], ['oct', 2026, 19000, 0]],
    events: [
      { ago: 8, outcome: 'no-answer', next: -5 },
      { ago: 1, outcome: 'call-back', next: 5, feedback: 'Travelling, asked to message after 5 days' },
    ], tab: 'Waiting', note: 'Follow up again in 5 days' },
  { id: 'ZZ-T07', name: 'Test 07 – Says already paid', months: [['jul', 2026, 28000, 0], ['sep', 2026, 36000, 0], ['nov', 2026, 9000, 0]],
    events: [{ ago: 1, outcome: 'paid-claimed', ref: 'UTR 000000 (demo)', feedback: 'Says he paid by NEFT on 1 Dec', task: 'verify' }],
    tab: 'With team', note: 'Poonam must check the payment: try "Payment found" / "Not found"' },
  { id: 'ZZ-T08', name: 'Test 08 – Has a problem', months: [['jun', 2026, 47000, 0], ['aug', 2026, 15000, 0], ['oct', 2026, 21000, 0]],
    events: [{ ago: 2, outcome: 'escalated', feedback: 'Says our fee % is wrong for August (demo)', task: 'problem' }],
    tab: 'With team', note: 'Problem sent to Sherley: try "Sorted – call again"' },
  { id: 'ZZ-T09', name: 'Test 09 – Not calling', months: [['may', 2026, 29000, 0], ['jul', 2026, 18000, 0]],
    work: { reason: 'Demo – contract ended, legal is handling it' },
    tab: 'Not calling', note: 'Stopped calling: try "Start calling again"' },
  { id: 'ZZ-T10', name: 'Test 10 – Never paid (1 year+)', months: [['oct', 2025, 16000, 0], ['dec', 2025, 22000, 0], ['feb', 2026, 9500, 0], ['apr', 2026, 30000, 0], ['jul', 2026, 12000, 0], ['oct', 2026, 25000, 0]],
    tab: 'To call', note: 'Owes since Oct 2025, never paid (12+ months band)' },
  { id: 'ZZ-T11', company: 'kangabeats', name: 'Test 11 – KB promised today', months: [['aug', 2026, 54000, 0], ['sep', 2026, 0, 4000], ['oct', 2026, 37000, 0], ['nov', 2026, 23000, 0]],
    events: [{ ago: 4, outcome: 'promised', promise: 0, amount: 10000, feedback: 'Will pay 10,000 today (Kangabeats)' }],
    tab: 'To call', note: 'Kangabeats client, promised to pay today (orange)' },
];

function build(d) {
  const company = d.company || 'mrm';
  const kb = company === 'kangabeats';
  const rate = kb ? 15 : 20;
  const now = new Date();
  const client = {
    clientId: d.id, name: d.name, type: kb ? 'Royalty' : 'Royalty – IPRS', clientType: 'Royalty', fee: rate / 100, commissionRate: rate,
    previousBalance: 0, iprs: !kb, prs: false, isamra: false, isActive: false, email: '', phone: '',
    societies: kb ? [] : ['IPRS'], commissionMode: 'flat', contracts: [], gstId: '', gstRate: 18,
    paymentAccount: kb ? 'non-gst' : 'gst', societyCommissions: [], joiningDate: '', createdAt: now, updatedAt: now, __v: 0,
  };
  let prev = 0;
  const entries = d.months.map(([month, year, iprs, paid]) => {
    const mm = String(MON.indexOf(month) + 1).padStart(2, '0');
    const doc = {
      clientId: d.id, clientName: d.name, month, year, royaltyType: client.type,
      commissionRate: rate, commissionMode: 'flat', societyCommissions: [], commissionOverrides: [],
      gstRate: 18, gbpToInrRate: 0, prsEntries: [], societyDates: [], mailLog: [], status: 'submitted',
      lastEditedByEmail: '', lastEditedByUserId: '', lastMailSentAt: null,
      iprsAmount: iprs,
      iprsEntries: iprs ? [{ _id: new ObjectId(), date: `${year}-${mm}-10`, receivedAmount: iprs, tdsDeduction: 0,
        afterTdsAmount: iprs, emailDate: '', commission: r(iprs * rate / 100) }] : [],
      prsAmount: 0, prsGbp: 0, soundExchangeAmount: 0, isamraAmount: 0, ascapAmount: 0, bmiAmount: 0, socanAmount: 0,
      pplAmount: 0, mlcAmount: 0, imroAmount: 0, extraAmount: 0,
      currentMonthGstBase: !kb && iprs ? r(iprs * rate / 100) : 0, previousOutstandingGstBase: 0,
      currentMonthReceipt: 0, currentMonthTds: 0, previousMonthReceipt: paid, previousMonthTds: 0,
      previousMonthOutstanding: prev,
      createdAt: now, updatedAt: now, __v: 0,
    };
    computeFields(doc);
    prev = r(doc.totalOutstanding);
    return doc;
  });
  return { company, client, entries, due: prev };
}

function followUp(d, company, due, settings) {
  const events = []; const tasks = []; const works = [];
  for (const e of d.events || []) {
    const ev = {
      _id: new ObjectId(), company, clientId: d.id, clientName: d.name, at: at(-e.ago), contactAt: at(-e.ago),
      channel: 'whatsapp', spokeTo: '', outcome: e.outcome, feedback: e.feedback || '', paymentRef: e.ref || '',
      nextDate: e.next !== undefined ? day(e.next) : '', nextOwner: '', balanceAtCall: due,
      byName: 'Rahul', byEmail: '', legacy: false, source: 'demo',
    };
    if (e.outcome === 'promised') {
      ev.promiseAmount = e.amount || due;
      ev.promiseDate = day(e.promise);
      ev.nextDate = ev.promiseDate;
    }
    if (e.task) {
      const verify = e.task === 'verify';
      const t = {
        _id: new ObjectId(), company, clientId: d.id, clientName: d.name,
        kind: verify ? 'verify-payment' : 'escalation',
        owner: verify ? settings.accountsOwner || 'Poonam' : settings.escalationOwners?.[0] || 'Sherley',
        title: verify ? 'Client says paid - check the receipt' : 'Problem - needs your help',
        detail: verify ? [`Reference: ${ev.paymentRef}`, ev.feedback].filter(Boolean).join('\n') : ev.feedback,
        holdsCalls: true, status: 'open', createdAt: ev.at, createdBy: 'Rahul', dueDate: '', resolution: '', doneBy: '', eventId: ev._id,
      };
      ev.taskId = t._id; ev.nextOwner = t.owner;
      tasks.push(t);
    }
    events.push(ev);
  }
  if (d.work) {
    works.push({ company, clientId: d.id, owner: '', contactPerson: '', altContact: '', excluded: true,
      excludedReason: d.work.reason, excludedBy: 'Rahul', excludedAt: at(-3), updatedAt: at(-3) });
    events.push({ _id: new ObjectId(), company, clientId: d.id, clientName: d.name, at: at(-3), contactAt: at(-3), channel: 'other',
      spokeTo: '', outcome: 'note', feedback: `Stopped calling: ${d.work.reason}`, paymentRef: '', nextDate: '', nextOwner: '',
      balanceAtCall: due, byName: 'Rahul', byEmail: '', legacy: false, source: 'demo' });
  }
  return { events, tasks, works };
}

(async () => {
  const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--remove') ? 'remove' : 'dry';
  const c = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    const fu = c.db(FU_DB);
    const q = { clientId: ID_RE };
    if (mode === 'remove') {
      for (const [key, name] of Object.entries(DBS)) {
        const a = await c.db(name).collection('royaltyAccounting').deleteMany(q);
        const b = await c.db(name).collection('clients').deleteMany(q);
        console.log(`${key}: removed ${b.deletedCount} clients, ${a.deletedCount} entries`);
      }
      const e = await fu.collection('followups').deleteMany(q);
      const t = await fu.collection('tasks').deleteMany(q);
      const w = await fu.collection('clientWork').deleteMany(q);
      console.log(`${FU_DB}: removed ${e.deletedCount} follow-ups, ${t.deletedCount} tasks, ${w.deletedCount} client settings`);
      return;
    }
    for (const name of Object.values(DBS)) {
      const found = await c.db(name).collection('clients').find(q).project({ clientId: 1 }).toArray();
      if (found.length) throw new Error(`${name} already has ${found.map((x) => x.clientId).join(', ')} - run --remove first`);
    }
    if (await fu.collection('followups').countDocuments(q)) throw new Error(`${FU_DB} already has demo follow-ups - run --remove first`);
    const settings = (await fu.collection('settings').findOne({ key: 'main' })) || {};

    const plan = DEMOS.map((d) => {
      const b = build(d);
      return { d, ...b, ...followUp(d, b.company, b.due, settings) };
    });
    console.log(`Today ${TODAY}\n`);
    for (const p of plan) {
      console.log(`${p.d.id}  ${p.company === 'mrm' ? 'MRM' : 'KB '}  ${p.d.name.padEnd(32)} due ${String(p.due).padStart(9)}  ${p.entries.length} months  `
        + `${p.events.length} follow-ups${p.tasks.length ? ' + task' : ''}${p.works.length ? ' + not calling' : ''}  -> ${p.d.tab}`);
    }
    if (mode === 'dry') { console.log('\nDRY RUN - nothing written. Add --apply to write.'); return; }

    for (const p of plan) {
      const db = c.db(DBS[p.company]);
      await db.collection('clients').insertOne(p.client);
      await db.collection('royaltyAccounting').insertMany(p.entries);
      if (p.events.length) await fu.collection('followups').insertMany(p.events);
      if (p.tasks.length) await fu.collection('tasks').insertMany(p.tasks);
      if (p.works.length) await fu.collection('clientWork').insertMany(p.works);
    }
    console.log(`\nWRITTEN: ${plan.length} demo clients (inactive) with their entries, and their follow-up history in ${FU_DB}.`);
  } finally { await c.close(); }
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
