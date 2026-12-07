// A practice client for Money Follow Up: "Rahul Test" (ZZ-RAHUL) in MRM with
// six months of made-up IPRS royalty, one payment and money still due.
//
// - The ID has no number, so the app's "next client ID" (MRM-253) is not used up.
// - "ZZ" + "Test" mark it as a test client: Money Follow Up shows it with a
//   TEST tag and leaves it out of every total.
// - It is saved INACTIVE, so the managers' daily outstanding mail skips it.
//
// Usage (from server/):
//   node scripts/followupTestClient.js            (dry run)
//   node scripts/followupTestClient.js --apply    (write)
//   node scripts/followupTestClient.js --remove   (delete the client and its entries)
require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');
const { computeFields } = require('../models/RoyaltyAccounting');

const ID = 'ZZ-RAHUL';
const NAME = 'Rahul Test';
const RATE = 20;
const r = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// month, year, IPRS received, payment received from the client, GST invoiced on the fee?
const MONTHS = [
  ['jun', 2026, 42000, 0, true],
  ['jul', 2026, 18500, 0, true],
  ['aug', 2026, 0, 10000, false],
  ['sep', 2026, 65250, 0, true],
  ['oct', 2026, 12000, 0, true],
  ['nov', 2026, 30500, 0, true],
];

(async () => {
  const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--remove') ? 'remove' : 'dry';
  const c = await MongoClient.connect(process.env.MONGODB_URI);
  try {
    const db = c.db('mrm_billing');
    if (mode === 'remove') {
      const a = await db.collection('royaltyAccounting').deleteMany({ clientId: ID });
      const b = await db.collection('clients').deleteMany({ clientId: ID });
      console.log(`Removed ${b.deletedCount} client and ${a.deletedCount} entries.`);
      return;
    }
    if (await db.collection('clients').findOne({ clientId: ID })) throw new Error(`${ID} already exists`);
    const now = new Date();
    const client = {
      clientId: ID, name: NAME, type: 'Royalty – IPRS', clientType: 'Royalty', fee: RATE / 100, commissionRate: RATE,
      previousBalance: 0, iprs: true, prs: false, isamra: false, isActive: false, email: '', phone: '',
      societies: ['IPRS'], commissionMode: 'flat', contracts: [], gstId: '', gstRate: 18, paymentAccount: 'gst',
      societyCommissions: [], joiningDate: '', createdAt: now, updatedAt: now, __v: 0,
    };
    const out = [];
    let prev = 0;
    for (const [month, year, iprs, paid, gst] of MONTHS) {
      const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(month) + 1;
      const doc = {
        clientId: ID, clientName: NAME, month, year, royaltyType: client.type,
        commissionRate: RATE, commissionMode: 'flat', societyCommissions: [], commissionOverrides: [],
        gstRate: 18, gbpToInrRate: 0, prsEntries: [], societyDates: [], mailLog: [], status: 'submitted',
        lastEditedByEmail: '', lastEditedByUserId: '', lastMailSentAt: null,
        iprsAmount: iprs,
        iprsEntries: iprs ? [{ _id: new ObjectId(), date: `${year}-${String(mi).padStart(2, '0')}-10`, receivedAmount: iprs, tdsDeduction: 0,
          afterTdsAmount: iprs, emailDate: '', commission: r(iprs * RATE / 100) }] : [],
        prsAmount: 0, prsGbp: 0, soundExchangeAmount: 0, isamraAmount: 0, ascapAmount: 0, bmiAmount: 0, socanAmount: 0,
        pplAmount: 0, mlcAmount: 0, imroAmount: 0, extraAmount: 0,
        currentMonthGstBase: gst ? r(iprs * RATE / 100) : 0, previousOutstandingGstBase: 0,
        currentMonthReceipt: 0, currentMonthTds: 0, previousMonthReceipt: paid, previousMonthTds: 0,
        previousMonthOutstanding: prev,
        createdAt: now, updatedAt: now, __v: 0,
      };
      computeFields(doc);
      prev = r(doc.totalOutstanding);
      out.push(doc);
      console.log(`${month} ${year}`.padEnd(9), `royalty ${iprs}`.padEnd(15), `fee ${doc.totalCommission}`.padEnd(11),
        `gst ${doc.currentMonthGst}`.padEnd(10), `paid ${paid}`.padEnd(11), `due ${doc.totalOutstanding}`);
    }
    if (mode === 'dry') { console.log('\nDRY RUN - nothing written. Add --apply to write.'); return; }
    await db.collection('clients').insertOne(client);
    await db.collection('royaltyAccounting').insertMany(out);
    console.log(`\nWRITTEN: ${ID} "${NAME}" (inactive) + ${out.length} months in mrm_billing. Due: ${prev}`);
  } finally { await c.close(); }
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
