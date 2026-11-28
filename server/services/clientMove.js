// Move a client from one company's database to another's (e.g. MRM -> Kangabeats),
// keeping every record exactly as it is. Used by the Client Master "Move" button
// (routes/clients.js) and by scripts/moveClientToCompany.js.
//
// A move:
//   1. reads the client, all its royalty entries and its activity from the
//      source company, and refuses if it has referral records or if the target
//      already holds that client ID or any of those records;
//   2. takes a lock on the client ID, so two moves of the same client can never
//      run at once (two people clicking, or the button and the script);
//   3. saves a full backup in the database (clientMoveBackups) - and a file too
//      when asked - before changing anything;
//   4. copies every record into the target unchanged (same _id, same fields,
//      same client ID), marking the client with movedFrom so old statement links
//      redirect, and setting the target company's fixed bank account if it has one;
//   5. checks the copies field by field, and that the statement (every month and
//      the closing balance) comes out the same in the target;
//   6. checks the source records were not edited meanwhile, then deletes them
//      from the source. On any failure before this step, the copies are removed
//      and the source is left as it was.

const fs = require('fs');
const path = require('path');
const util = require('util');
const mongoose = require('mongoose');
const { COMPANIES, isCompanyKey } = require('../config/companies');
const { runWithCompany } = require('../config/tenant');
const Client = require('../models/Client');
const RoyaltyAccounting = require('../models/RoyaltyAccounting');
const { buildStatement } = require('./statementBuilder');

const { EJSON } = mongoose.mongo.BSON;

// A user (not an admin) may not move a client again until this long after its
// last move, so one person's move is not undone straight away by another.
const USER_MOVE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
// A lock older than this is left over from a crashed move and may be taken.
const LOCK_STALE_MS = 10 * 60 * 1000;
const FILE_BACKUP_DIR = path.join(__dirname, '..', 'backups', 'client-moves');

class MoveError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const dbFor = (key) => {
  const name = COMPANIES[key].dbName;
  return name ? mongoose.connection.useDb(name, { useCache: true }).db : mongoose.connection.db;
};
const cols = (db) => ({
  clients: db.collection('clients'),
  entries: db.collection('royaltyAccounting'),
  activity: db.collection('activityEvents'),
  deals: db.collection('referralDeals'),
});
// Shared bookkeeping lives in MRM's database (like the users).
const sharedDb = () => mongoose.connection.db;

// Same document? Compared as canonical extended JSON (types included).
const same = (a, b) => util.isDeepStrictEqual(EJSON.serialize(a), EJSON.serialize(b));
const ids = (docs) => docs.map((d) => d._id);
const byId = (docs) => new Map(docs.map((d) => [String(d._id), d]));

// Statement exactly as the statement page builds it, in the given company.
async function statementIn(company, clientId) {
  return runWithCompany(company, async () => {
    const client = await Client.findOne({ clientId });
    const rows = await RoyaltyAccounting.find({ clientId }).lean();
    const st = client && rows.length ? buildStatement(client, rows, { mode: 'full' }) : null;
    if (!st) return null;
    // Which bank account it shows is set by the company, not the ledger.
    const { paymentAccount, ...rest } = st;
    return rest;
  });
}

async function readClient(company, clientId) {
  const c = cols(dbFor(company));
  return {
    clients: await c.clients.find({ clientId }).toArray(),
    entries: await c.entries.find({ clientId }).toArray(),
    activity: await c.activity.find({ clientId }).toArray(),
    deals: await c.deals.find({ clientId }).toArray(),
  };
}

// When a user may next move this client, or null when they may now.
function lockedUntil(client, now = Date.now()) {
  const at = client?.movedFrom?.at ? new Date(client.movedFrom.at).getTime() : NaN;
  if (!Number.isFinite(at)) return null;
  const until = at + USER_MOVE_COOLDOWN_MS;
  return until > now ? new Date(until) : null;
}

function checkCompanies(from, to) {
  if (!isCompanyKey(from) || !isCompanyKey(to)) throw new MoveError('Unknown company');
  if (from === to) throw new MoveError('The client is already in this company');
}

// Everything the warning screen shows; also the checks a move starts with.
// Throws MoveError when the client cannot be moved at all.
async function previewMove({ clientId, from, to, isAdmin = false }) {
  checkCompanies(from, to);
  const data = await readClient(from, clientId);
  if (data.clients.length !== 1) throw new MoveError(`${clientId} was not found in ${COMPANIES[from].shortName}`, 404);
  const client = data.clients[0];
  if (data.deals.length) {
    throw new MoveError(`${clientId} has ${data.deals.length} referral deal(s). Clients with referral records are not moved from the app - ask the developer.`);
  }
  const dst = cols(dbFor(to));
  if (await dst.clients.countDocuments({ clientId })) {
    throw new MoveError(`${COMPANIES[to].shortName} already has a client with ID ${clientId}. Nothing was moved.`, 409);
  }
  const clash = await dst.clients.countDocuments({ _id: client._id })
    + await dst.entries.countDocuments({ $or: [{ clientId }, { _id: { $in: ids(data.entries) } }] })
    + await dst.activity.countDocuments({ _id: { $in: ids(data.activity) } });
  if (clash) throw new MoveError(`${COMPANIES[to].shortName} already holds ${clash} record(s) of ${clientId}. Nothing was moved.`, 409);

  const until = lockedUntil(client);
  const statement = await statementIn(from, clientId);
  const fixedAccount = COMPANIES[to].paymentAccount;
  return {
    clientId,
    name: client.name,
    from,
    to,
    entries: data.entries.length,
    activity: data.activity.length,
    months: statement ? statement.lines.length : 0,
    closing: statement ? statement.closing : 0,
    paymentAccountBefore: client.paymentAccount || '',
    paymentAccountAfter: fixedAccount || client.paymentAccount || '',
    lastMove: client.movedFrom?.at ? { from: client.movedFrom.company, at: client.movedFrom.at, by: client.movedFrom.by || '' } : null,
    lockedUntil: until,
    // A user is stopped by the 7-day rule; an admin never is.
    allowed: isAdmin || !until,
  };
}

async function takeLock(clientId, by) {
  const locks = sharedDb().collection('clientMoveLocks');
  const doc = { _id: clientId, at: new Date(), by };
  try {
    await locks.insertOne(doc);
  } catch (err) {
    if (err.code !== 11000) throw err;
    // Only a lock left behind by a crashed move (older than 10 minutes) is taken over.
    const stale = await locks.findOneAndReplace(
      { _id: clientId, at: { $lt: new Date(Date.now() - LOCK_STALE_MS) } }, doc,
    );
    if (!stale) throw new MoveError(`${clientId} is being moved by someone else right now. Try again in a few minutes.`, 409);
  }
  return () => locks.deleteOne({ _id: clientId, at: doc.at }).catch(() => {});
}

// Moves one client. `by` = who asked (email). Returns what was done.
async function moveClient({ clientId, from, to, by = '', isAdmin = false, fileBackup = false, log = () => {} }) {
  const release = await takeLock(clientId, by);
  try {
    const preview = await previewMove({ clientId, from, to, isAdmin });
    if (!preview.allowed) {
      throw new MoveError(`${clientId} was moved on ${new Date(preview.lastMove.at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}`
        + `${preview.lastMove.by ? ` by ${preview.lastMove.by}` : ''}. It can be moved again from `
        + `${preview.lockedUntil.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}, or by an admin.`, 403);
    }
    const src = cols(dbFor(from));
    const dst = cols(dbFor(to));
    const data = await readClient(from, clientId);
    const client = data.clients[0];
    const before = await statementIn(from, clientId);
    log(`  ${client.name} | ${data.entries.length} entries | ${data.activity.length} activity | payment account ${client.paymentAccount || '-'}`);
    log(`  statement in ${from}: ${before ? `${before.lines.length} months, closing ${before.closing}` : 'none'}`);

    // Backup first: in the database always, and as a file when asked (script).
    const backup = { createdAt: new Date(), clientId, from, to, by, ...data };
    let backupId = null;
    try {
      backupId = (await sharedDb().collection('clientMoveBackups').insertOne(backup)).insertedId;
    } catch (err) {
      throw new MoveError(`Could not save a backup of ${clientId} (${err.message}). Nothing was moved.`, 500);
    }
    let backupFile = null;
    if (fileBackup) {
      fs.mkdirSync(FILE_BACKUP_DIR, { recursive: true });
      const stamp = backup.createdAt.toISOString().replace(/[:.]/g, '-');
      backupFile = path.join(FILE_BACKUP_DIR, `${stamp}_${clientId.replace(/[^\w-]/g, '_')}_${from}-to-${to}.json`);
      const { by: _by, ...fileCopy } = backup;
      fs.writeFileSync(backupFile, EJSON.stringify(fileCopy, null, 1, { relaxed: false }));
    }
    log(`  backup: ${backupFile || `clientMoveBackups ${backupId}`}`);

    // Copy.
    const fixedAccount = COMPANIES[to].paymentAccount;
    const movedClient = {
      ...client,
      ...(fixedAccount ? { paymentAccount: fixedAccount } : {}),
      movedFrom: { company: from, at: new Date(), ...(by ? { by } : {}) },
    };
    const undoCopy = async () => {
      await dst.clients.deleteOne({ _id: client._id });
      if (data.entries.length) await dst.entries.deleteMany({ _id: { $in: ids(data.entries) } });
      if (data.activity.length) await dst.activity.deleteMany({ _id: { $in: ids(data.activity) } });
    };

    try {
      await dst.clients.insertOne(movedClient);
      if (data.entries.length) await dst.entries.insertMany(data.entries, { ordered: true });
      if (data.activity.length) await dst.activity.insertMany(data.activity, { ordered: true });

      // Check the copies: every field the same, except the two this move sets
      // on purpose (a client moved before already carries a movedFrom, which is replaced).
      // Only the records this move wrote: the target may already hold this
      // client's "moved out" note from an earlier move the other way.
      const copied = {
        clients: await dst.clients.find({ clientId }).toArray(),
        entries: await dst.entries.find({ _id: { $in: ids(data.entries) } }).toArray(),
        activity: await dst.activity.find({ _id: { $in: ids(data.activity) } }).toArray(),
      };
      const { movedFrom, paymentAccount, ...copiedClient } = copied.clients[0] || {};
      const { movedFrom: _srcMoved, paymentAccount: _srcAccount, ...srcClient } = client;
      if (copied.clients.length !== 1 || !same(copiedClient, srcClient)
        || !same({ movedFrom, paymentAccount }, { movedFrom: movedClient.movedFrom, paymentAccount: movedClient.paymentAccount })) {
        throw new Error('client record differs after copy');
      }
      for (const [name, list] of [['entries', data.entries], ['activity', data.activity]]) {
        const got = byId(copied[name]);
        if (got.size !== list.length || list.some((d) => !same(got.get(String(d._id)), d))) {
          throw new Error(`${name} differ after copy`);
        }
      }
      const after = await statementIn(to, clientId);
      if (!same(after, before)) throw new Error('statement differs after copy');
      log(`  copied and checked: client, ${data.entries.length} entries, ${data.activity.length} activity; statement identical (closing ${after && after.closing})`);

      // Source unchanged since it was read?
      const now = await readClient(from, clientId);
      for (const name of ['clients', 'entries', 'activity', 'deals']) {
        const was = byId(data[name]);
        if (now[name].length !== data[name].length || now[name].some((d) => !same(was.get(String(d._id)), d))) {
          throw new Error(`${clientId} was edited in ${COMPANIES[from].shortName} during the move (${name}) - try again`);
        }
      }
    } catch (err) {
      await undoCopy();
      throw new MoveError(`${err.message}. Nothing was moved: ${COMPANIES[from].shortName} is untouched.`, 500);
    }

    const del = {
      entries: data.entries.length ? (await src.entries.deleteMany({ _id: { $in: ids(data.entries) } })).deletedCount : 0,
      activity: data.activity.length ? (await src.activity.deleteMany({ _id: { $in: ids(data.activity) } })).deletedCount : 0,
      clients: (await src.clients.deleteOne({ _id: client._id })).deletedCount,
    };
    const left = await readClient(from, clientId);
    log(`  removed from ${from}: client ${del.clients}, entries ${del.entries}, activity ${del.activity}; left there: ${left.clients.length + left.entries.length + left.activity.length}`);
    await sharedDb().collection('clientMoveBackups').updateOne({ _id: backupId }, { $set: { completedAt: new Date() } }).catch(() => {});
    return {
      clientId,
      name: client.name,
      from,
      to,
      entries: data.entries.length,
      activity: data.activity.length,
      closing: before ? before.closing : 0,
      paymentAccount: movedClient.paymentAccount || '',
      backupId: backupId && String(backupId),
      backupFile,
    };
  } finally {
    await release();
  }
}

module.exports = {
  MoveError,
  USER_MOVE_COOLDOWN_MS,
  previewMove,
  moveClient,
  readClient,
  lockedUntil,
  dbFor,
  cols,
};
