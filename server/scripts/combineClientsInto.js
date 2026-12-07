// Create a new MRM client whose months are the sum of two (or more) existing clients' months.
// Each month: IPRS receipt lines of every source client are put together (sorted by date), so the
// month's IPRS amount is the sum; invoices, receipts and TDS are added up; every derived figure
// (commission, GST, outstanding) is worked out by the app's own computeFields, and each month opens
// with the previous month's closing balance. Source clients are left as they are.
// Usage (from server/):
//   node scripts/combineClientsInto.js MRM-252 "Shikha Vohra" MRM-16 MRM-173            (dry run)
//   node scripts/combineClientsInto.js MRM-252 "Shikha Vohra" MRM-16 MRM-173 --apply
require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');
const { computeFields } = require('../models/RoyaltyAccounting');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const [NEW_ID, NEW_NAME, ...SRC] = args.filter((a) => a !== '--apply');
const M = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const ord = (e) => e.year * 12 + ((M.indexOf(e.month) + 3) % 12);
const r = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const SUM = ['iprsAmount', 'prsAmount', 'prsGbp', 'soundExchangeAmount', 'isamraAmount', 'ascapAmount', 'bmiAmount', 'socanAmount',
  'pplAmount', 'mlcAmount', 'imroAmount', 'extraAmount', 'currentMonthGstBase', 'previousOutstandingGstBase',
  'currentMonthReceipt', 'currentMonthTds', 'previousMonthReceipt', 'previousMonthTds'];

(async () => {
  if (!NEW_ID || !NEW_NAME || SRC.length < 2) throw new Error('usage: NEW_ID "Name" SRC1 SRC2 [...] [--apply]');
  const c = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    const db = c.db('mrm_billing');
    for (const d of ['mrm_billing', 'kangabeats_billing']) {
      if (await c.db(d).collection('clients').findOne({ clientId: NEW_ID })) throw new Error(`${NEW_ID} already exists in ${d}`);
      if (await c.db(d).collection('royaltyAccounting').findOne({ clientId: NEW_ID })) throw new Error(`${NEW_ID} has entries in ${d}`);
    }
    const srcClients = await db.collection('clients').find({ clientId: { $in: SRC } }).toArray();
    if (srcClients.length !== SRC.length) throw new Error('a source client is missing in mrm_billing');
    const base = srcClients.find((x) => x.clientId === SRC[0]);
    for (const x of srcClients) {   // the combined client can only take one rate setup
      for (const k of ['commissionRate', 'commissionMode', 'gstRate', 'type', 'paymentAccount']) {
        if (JSON.stringify(x[k]) !== JSON.stringify(base[k])) throw new Error(`${x.clientId} differs from ${base.clientId} on ${k}`);
      }
    }
    const now = new Date();
    const { _id, clientId, name, email, phone, gstId, contracts, createdAt, updatedAt, __v, ...setup } = base;
    const client = { ...setup, clientId: NEW_ID, name: NEW_NAME, email: '', phone: '', gstId: '', contracts: [], isActive: true, createdAt: now, updatedAt: now, __v: 0 };

    const src = await db.collection('royaltyAccounting').find({ clientId: { $in: SRC } }).toArray();
    const byMonth = new Map();
    for (const e of src) {
      if ((e.commissionOverrides || []).length || (e.prsEntries || []).length || (e.societyDates || []).length) {
        throw new Error(`${e.clientId} ${e.month} ${e.year} has overrides / PRS lines / society dates: combine by hand`);
      }
      const k = `${e.year}-${e.month}`;
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(e);
    }
    const months = [...byMonth.values()].sort((a, b) => ord(a[0]) - ord(b[0]));
    const out = [];
    let prev = 0;
    for (const group of months) {
      const f = group[0];
      const doc = {
        clientId: NEW_ID, clientName: NEW_NAME, month: f.month, year: f.year, royaltyType: client.type,
        commissionRate: f.commissionRate, commissionMode: f.commissionMode || 'flat', societyCommissions: [], commissionOverrides: [],
        gstRate: f.gstRate ?? 18, gbpToInrRate: 0, prsEntries: [], societyDates: [], mailLog: [],
        status: group.every((e) => e.status === 'submitted') ? 'submitted' : 'draft',
        lastEditedByEmail: '', lastEditedByUserId: '', lastMailSentAt: null,
      };
      for (const k of SUM) doc[k] = r(group.reduce((s, e) => s + (e[k] || 0), 0));
      doc.iprsEntries = group.flatMap((e) => e.iprsEntries || [])
        .map(({ _id: _, ...l }) => ({ ...l, commission: r((l.receivedAmount || 0) * (doc.commissionRate / 100)), _id: new ObjectId() }))
        .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      const lineSum = r(doc.iprsEntries.reduce((s, l) => s + (l.receivedAmount || 0), 0));
      if (Math.abs(lineSum - doc.iprsAmount) > 0.01) throw new Error(`${f.month} ${f.year}: lines ${lineSum} vs amount ${doc.iprsAmount}`);
      doc.previousMonthOutstanding = prev;
      computeFields(doc);
      prev = r(doc.totalOutstanding);
      Object.assign(doc, { createdAt: now, updatedAt: now, __v: 0 });
      out.push(doc);
      const parts = group.map((e) => `${e.clientId} ${e.iprsAmount}`).join(' + ');
      console.log(`${f.month} ${f.year}`.padEnd(9), `IPRS ${doc.iprsAmount}`.padEnd(14), `(${parts})`.padEnd(34),
        `lines ${doc.iprsEntries.length}`.padEnd(9), `fee ${doc.totalCommission}`.padEnd(14), `close ${doc.totalOutstanding}`);
    }
    const srcClose = SRC.map((id) => src.filter((e) => e.clientId === id).sort((a, b) => ord(b) - ord(a))[0].totalOutstanding);
    console.log(`\n${out.length} months | closing ${prev} | sources closing ${srcClose.join(' + ')} = ${r(srcClose.reduce((a, b) => a + b, 0))}`);
    console.log('client:', JSON.stringify(client));
    if (!APPLY) { console.log('\nDRY RUN - nothing written. Add --apply to write.'); return; }
    await db.collection('clients').insertOne(client);
    await db.collection('royaltyAccounting').insertMany(out);
    console.log(`\nWRITTEN: ${NEW_ID} + ${out.length} months in mrm_billing.`);
  } finally { await c.close(); }
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
