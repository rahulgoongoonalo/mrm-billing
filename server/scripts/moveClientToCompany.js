// Move clients from one company's database to another's (e.g. MRM's non-GST
// clients to Kangabeats), keeping every record exactly as it is.
//
//   node scripts/moveClientToCompany.js MRM-212 --to kangabeats            (dry run)
//   node scripts/moveClientToCompany.js MRM-212 MRM-103 --to kangabeats --apply
//   node scripts/moveClientToCompany.js --restore <backup file>            (dry run)
//   node scripts/moveClientToCompany.js --restore <backup file> --apply    (undo a move)
//
// The move itself is services/clientMove.js - the same code the Client Master
// "Move" button runs (all its checks, the lock and the database backup). The
// script also writes a backup file (backups/client-moves/...json), and runs as
// an admin, so the 7-day rule for users does not stop it.
//
// --restore puts a moved client back exactly as the backup holds it and
// removes it from the target.

require('dotenv').config();
const dns = require('dns');
dns.setServers(['1.1.1.1', '8.8.8.8']);

const fs = require('fs');
const mongoose = require('mongoose');
const { EJSON } = mongoose.mongo.BSON;
const { DEFAULT_COMPANY, isCompanyKey } = require('../config/companies');
const { previewMove, moveClient, readClient, cols, dbFor } = require('../services/clientMove');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const APPLY = args.includes('--apply');
const RESTORE = flag('--restore');
const FROM = flag('--from') || DEFAULT_COMPANY;
const TO = flag('--to');
const CLIENT_IDS = args.filter((a, i) => !a.startsWith('--') && !['--to', '--from', '--restore'].includes(args[i - 1]));

async function moveOne(clientId) {
  console.log(`\n=== ${clientId}: ${FROM} -> ${TO} ${APPLY ? '' : '(dry run)'}`);
  if (!APPLY) {
    const p = await previewMove({ clientId, from: FROM, to: TO, isAdmin: true });
    console.log(`  ${p.name} | ${p.entries} entries | ${p.activity} activity | payment account ${p.paymentAccountBefore || '-'}`);
    console.log(`  statement in ${FROM}: ${p.months ? `${p.months} months, closing ${p.closing}` : 'none'}`);
    return { clientId, dryRun: true, closing: p.closing };
  }
  return moveClient({ clientId, from: FROM, to: TO, by: 'script', isAdmin: true, fileBackup: true, log: (m) => console.log(m) });
}

async function restore(file) {
  const b = EJSON.parse(fs.readFileSync(file, 'utf8'), { relaxed: false });
  console.log(`Restore ${b.clientId}: back to ${b.from}, out of ${b.to} ${APPLY ? '' : '(dry run)'}`);
  const src = cols(dbFor(b.from));
  const dst = cols(dbFor(b.to));
  const inSrc = await src.clients.countDocuments({ clientId: b.clientId })
    + await src.entries.countDocuments({ clientId: b.clientId });
  if (inSrc) throw new Error(`${b.from} already holds records of ${b.clientId}; not restoring over them`);
  const inDst = await readClient(b.to, b.clientId);
  console.log(`  in ${b.to} now: ${inDst.clients.length} client, ${inDst.entries.length} entries, ${inDst.activity.length} activity`);
  const newer = inDst.entries.filter((e) => !b.entries.some((x) => String(x._id) === String(e._id)));
  if (newer.length) console.log(`  NOTE: ${newer.length} entr(ies) were added in ${b.to} after the move; they are kept in the restore.`);
  if (!APPLY) return;
  // Current versions (including edits made after the move) go back.
  const client = { ...inDst.clients[0] || b.clients[0] };
  delete client.movedFrom;
  if (b.clients[0] && 'paymentAccount' in b.clients[0]) client.paymentAccount = b.clients[0].paymentAccount;
  await src.clients.insertOne(client);
  if (inDst.entries.length) await src.entries.insertMany(inDst.entries);
  const activity = inDst.activity.length ? inDst.activity : b.activity;
  if (activity.length) await src.activity.insertMany(activity);
  await dst.clients.deleteMany({ clientId: b.clientId });
  await dst.entries.deleteMany({ clientId: b.clientId });
  await dst.activity.deleteMany({ clientId: b.clientId });
  console.log(`  restored to ${b.from}`);
}

(async () => {
  if (!RESTORE && (!TO || !isCompanyKey(TO) || !isCompanyKey(FROM) || TO === FROM || !CLIENT_IDS.length)) {
    console.log('Usage: node scripts/moveClientToCompany.js <clientId...> --to <company> [--from mrm] [--apply]');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  try {
    if (RESTORE) await restore(RESTORE);
    else for (const id of CLIENT_IDS) await moveOne(id);
  } catch (err) {
    console.error(`\nSTOPPED: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
})();
