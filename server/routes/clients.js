const express = require('express');
const router = express.Router();
const { currentCompany, currentCompanyKey, runWithCompany } = require('../config/tenant');
const { COMPANIES } = require('../config/companies');
const clientMove = require('../services/clientMove');
const Client = require('../models/Client');
const RoyaltyAccounting = require('../models/RoyaltyAccounting');
const ReferralDeal = require('../models/ReferralDeal');
const ActivityEvent = require('../models/ActivityEvent');
const Settings = require('../models/Settings');
const { authenticateToken } = require('../middleware/auth');
const activity = require('../services/activity');
const { SOCIETIES, SOCIETY_FIELDS, isBeforeJoining, monthOrderOf } = require('../utils/clientProfile');

const monthOrder = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];

function getYearForMonth(month, financialYear) {
  return ['jan', 'feb', 'mar'].includes(month) ? financialYear.endYear : financialYear.startYear;
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Field-level problems (bad email, unknown society...) are the caller's to fix, not a server fault.
function sendSaveError(res, error, action) {
  if (error.name === 'ValidationError') {
    const message = Object.values(error.errors).map((e) => e.message).join('; ');
    return res.status(400).json({ message });
  }
  console.error(`Error ${action} client:`, error);
  if (error.code === 11000) return res.status(400).json({ message: 'Client ID already exists' });
  return res.status(500).json({ message: 'Server error', error: error.message });
}

// Copy the client-master fields present in the request body onto the document.
function applyProfileFields(client, body) {
  const { clientType, societies, phone, email, gstId, commissionMode, societyCommissions, paymentAccount, joiningDate } = body;
  if (joiningDate !== undefined) client.joiningDate = joiningDate || '';
  if (clientType !== undefined) client.clientType = clientType;
  if (societies !== undefined) client.societies = Array.isArray(societies) ? societies : [];
  if (phone !== undefined) client.phone = phone;
  if (email !== undefined) client.email = email;
  if (gstId !== undefined) client.gstId = gstId;
  if (paymentAccount !== undefined) client.paymentAccount = paymentAccount || '';
  // A company with one fixed account (Kangabeats: Without GST) stores it on
  // every client, whatever was sent.
  const fixedAccount = currentCompany().paymentAccount;
  if (fixedAccount) client.paymentAccount = fixedAccount;
  if (commissionMode !== undefined) client.commissionMode = commissionMode;
  if (societyCommissions !== undefined) {
    client.societyCommissions = Array.isArray(societyCommissions) ? societyCommissions : [];
  }
}

// Months a joining date would hide that still hold figures. Only empty months
// (the zero placeholders entered before joining dates existed) may be hidden;
// anything else means the date is wrong, or the figures belong somewhere.
const ENTRY_MONEY_FIELDS = [
  ...SOCIETIES.map((s) => SOCIETY_FIELDS[s].amount),
  'extraAmount', 'currentMonthGstBase', 'previousOutstandingGstBase',
  'currentMonthReceipt', 'currentMonthTds', 'previousMonthReceipt', 'previousMonthTds',
  'previousMonthOutstanding', 'totalOutstanding',
];
async function monthsHiddenByJoining(clientId, joiningDate) {
  if (!joiningDate) return [];
  const probe = { joiningDate };
  const entries = await RoyaltyAccounting.find({ clientId }).lean();
  return entries
    .filter((e) => isBeforeJoining(probe, e))
    .filter((e) => ENTRY_MONEY_FIELDS.some((f) => Math.abs(Number(e[f]) || 0) >= 0.01))
    .sort((a, b) => monthOrderOf(a.month, a.year) - monthOrderOf(b.month, b.year))
    .map((e) => `${e.month.charAt(0).toUpperCase()}${e.month.slice(1)} ${e.year}`);
}

// 400 with the months, or null when the date is safe to save.
async function joiningConflict(res, clientId, joiningDate) {
  const months = await monthsHiddenByJoining(clientId, joiningDate);
  if (!months.length) return null;
  return res.status(400).json({
    message: `Joining date ${joiningDate} would lock months that already have figures: ${months.join(', ')}. Choose a date on or before ${months[0]}, or clear those months first.`,
  });
}

// Protect all client routes
router.use(authenticateToken);

// @route   GET /api/clients
// @desc    Get all active clients
// @access  Public
router.get('/', async (req, res) => {
  try {
    const { search, includeInactive } = req.query;
    
    let query = {};
    
    // Filter inactive clients unless specifically requested
    if (includeInactive !== 'true') {
      query.isActive = true;
    }
    
    // Search functionality
    if (search) {
      const term = { $regex: escapeRegex(search), $options: 'i' };
      query.$or = [
        { name: term },
        { clientId: term },
        { phone: term },
        { email: term }
      ];
    }
    
    const clients = await Client.find(query);
    clients.sort((a, b) => (parseInt(a.clientId?.match(/(\d+)/)?.[1], 10) || 0) - (parseInt(b.clientId?.match(/(\d+)/)?.[1], 10) || 0));
    res.json(clients);
  } catch (error) {
    console.error('Error fetching clients:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   GET /api/clients/:id
// @desc    Get client by ID
// @access  Public
router.get('/:id', async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.id });
    
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }
    
    res.json(client);
  } catch (error) {
    console.error('Error fetching client:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   POST /api/clients
// @desc    Create a new client
// @access  Public
router.post('/', async (req, res) => {
  try {
    const { clientId, name, type, fee, commissionRate, gstRate, previousBalance, iprs, prs, isamra, societies, clientType } = req.body;
    // Older callers send only the label and the three society flags.
    const sendsProfile = societies !== undefined || clientType !== undefined;

    // Check if client ID already exists
    const existingClient = await Client.findOne({ clientId });
    if (existingClient) {
      if (existingClient.isActive !== false) {
        return res.status(400).json({ message: 'Client ID already exists' });
      }
      // The ID belongs to a client removed under the old soft delete. Bringing
      // that record back used to revive its old months under the new client,
      // so it is never reused while it still holds entries.
      const oldEntries = await RoyaltyAccounting.countDocuments({ clientId });
      if (oldEntries > 0) {
        return res.status(409).json({
          message: `${clientId} belonged to the removed client "${existingClient.name}", which still has ${oldEntries} monthly entries. Use another ID, or delete that client permanently first.`,
        });
      }
      // Nothing of the old client's money is left, so clear its leftovers and
      // start the ID afresh.
      await purgeClientRecords(clientId);
    } else if (await RoyaltyAccounting.exists({ clientId })) {
      // Months left behind under this ID with no client: never hand them to a new one.
      return res.status(409).json({ message: `${clientId} still has monthly entries from an earlier client. Use another ID.` });
    }

    const client = new Client({
      clientId,
      name,
      type: sendsProfile ? undefined : (type || 'Other'),
      fee: parseFloat(fee) || 0.10,
      commissionRate: parseFloat(commissionRate) || 0,
      gstRate: gstRate !== undefined ? parseFloat(gstRate) : 18,
      previousBalance: previousBalance || 0,
      iprs: iprs || false,
      prs: prs || false,
      isamra: isamra || false
    });
    applyProfileFields(client, req.body);

    await client.save();
    await activity.record(req, { action: 'client.created', clientId: client.clientId, clientName: client.name });
    res.status(201).json(client);
  } catch (error) {
    sendSaveError(res, error, 'creating');
  }
});

// @route   PUT /api/clients/:id
// @desc    Update a client
// @access  Public
router.put('/:id', async (req, res) => {
  try {
    const { name, type, fee, commissionRate, gstRate, previousBalance, iprs, prs, isamra, isActive, contracts, societies, clientType } = req.body;
    // Older callers send only the label and the three society flags.
    const sendsProfile = societies !== undefined || clientType !== undefined;

    const client = await Client.findOne({ clientId: req.params.id });

    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    if (req.body.joiningDate && req.body.joiningDate !== client.joiningDate
      && await joiningConflict(res, client.clientId, req.body.joiningDate)) return;

    const before = activity.clientSnapshot(client);

    // Update fields
    const oldName = client.name;
    const oldType = client.type;
    const oldCommissionRate = client.commissionRate;
    // Compared as a string so a reordered or reworded rate list is not mistaken
    // for a change - re-saving every entry is expensive and marks them all edited.
    const commissionKey = (c) => JSON.stringify([
      c.commissionMode || 'flat',
      (c.societyCommissions || []).map((r) => [r.society, Number(r.rate)]).sort(),
    ]);
    const oldCommissionKey = commissionKey(client);
    if (name) client.name = name;
    if (type && !sendsProfile) client.type = type;
    if (fee !== undefined) client.fee = parseFloat(fee);
    if (commissionRate !== undefined) client.commissionRate = parseFloat(commissionRate);
    // commissionMode and societyCommissions are applied by applyProfileFields below.
    if (gstRate !== undefined && gstRate !== '') client.gstRate = parseFloat(gstRate);
    if (previousBalance !== undefined) client.previousBalance = previousBalance;
    if (!sendsProfile) {
      if (iprs !== undefined) client.iprs = iprs;
      if (prs !== undefined) client.prs = prs;
      if (isamra !== undefined) client.isamra = isamra;
    }
    if (isActive !== undefined) client.isActive = isActive;
    if (contracts !== undefined) client.contracts = contracts;
    applyProfileFields(client, req.body);

    await client.save();

    const changes = activity.diffClient(before, activity.clientSnapshot(client));
    if (changes.length) {
      const flipped = changes.find((c) => c.field === 'isActive');
      await activity.record(req, {
        action: flipped ? (client.isActive === false ? 'client.deactivated' : 'client.reactivated') : 'client.updated',
        clientId: client.clientId,
        clientName: client.name,
        changes,
      });
    }

    // The monthly entries mirror the client's name and royalty label. These are
    // relabels, not edits, so they leave each entry's updatedAt alone.
    if (client.name !== oldName) {
      await RoyaltyAccounting.updateMany(
        { clientId: req.params.id },
        { $set: { clientName: client.name } },
        { timestamps: false }
      );
    }
    if (client.type !== oldType) {
      await RoyaltyAccounting.updateMany(
        { clientId: req.params.id },
        { $set: { royaltyType: client.type } },
        { timestamps: false }
      );
    }

    // Cascade a commission rate change to all RoyaltyAccounting entries (in chronological order).
    // Only when the rate really changed - re-saving every entry for a phone edit would
    // re-chain outstanding balances and mark every month as edited today.
    const rateChanged = commissionRate !== undefined && client.commissionRate !== oldCommissionRate;
    const structureChanged = commissionKey(client) !== oldCommissionKey;
    if (rateChanged || structureChanged) {
      const entries = await RoyaltyAccounting.find({ clientId: req.params.id });

      // Chronological position: FY-apr = 0..FY-mar = 11.
      // For a given entry, its FY startYear = (month in jan/feb/mar) ? year-1 : year.
      const fyStart = (e) => (['jan', 'feb', 'mar'].includes(e.month) ? e.year - 1 : e.year);
      const chronoKey = (e) => fyStart(e) * 12 + monthOrder.indexOf(e.month);

      entries.sort((a, b) => chronoKey(a) - chronoKey(b));

      // Update commission rate and save in chronological order, cascading previousMonthOutstanding
      // across month boundaries AND across FY boundaries (March -> next April).
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (rateChanged) entry.commissionRate = parseFloat(commissionRate);
        // Re-snapshot the rate structure so each entry recomputes under the
        // client's current setup.
        entry.commissionMode = client.commissionMode || 'flat';
        entry.societyCommissions = client.commissionMode === 'per-society'
          ? (client.societyCommissions || []).map(({ society, rate }) => ({ society, rate }))
          : [];

        if (i > 0) {
          const prevEntry = entries[i - 1];
          // Chain only if this entry is the immediate chronological successor,
          // and never from a month before joining into the joining month.
          if (chronoKey(entry) === chronoKey(prevEntry) + 1 && !isBeforeJoining(client, prevEntry)) {
            entry.previousMonthOutstanding = Math.round((prevEntry.totalOutstanding + Number.EPSILON) * 100) / 100;
          }
        }

        await entry.save(); // pre-save hook recomputes commissions & outstanding
      }
    }

    res.json(client);
  } catch (error) {
    sendSaveError(res, error, 'updating');
  }
});

// @route   DELETE /api/clients/:id
// @desc    Soft delete a client (mark as inactive)
// @access  Public
// Everything stored under one client ID: its monthly entries (with their mail
// log), referral deals and activity history. Payouts already made to a
// referrer stay - that money was paid. Every query is an exact clientId match,
// so no other client is touched.
async function purgeClientRecords(clientId) {
  const [entries, deals] = await Promise.all([
    RoyaltyAccounting.deleteMany({ clientId }),
    ReferralDeal.deleteMany({ clientId }),
    ActivityEvent.deleteMany({ clientId }),
    Client.deleteMany({ clientId, isActive: false }),
  ]);
  return { entries: entries.deletedCount || 0, deals: deals.deletedCount || 0 };
}

router.delete('/:id', async (req, res) => {
  try {
    const { permanent } = req.query;

    if (permanent === 'true') {
      // Permanent delete - the client and every entry it owns are removed for good
      const result = await Client.findOneAndDelete({ clientId: req.params.id });
      if (!result) {
        return res.status(404).json({ message: 'Client not found' });
      }
      const { entries, deals } = await purgeClientRecords(req.params.id);
      await activity.record(req, {
        action: 'client.deleted',
        clientId: result.clientId,
        clientName: result.name,
        meta: { entriesRemoved: entries, referralDealsRemoved: deals },
      });
      res.json({ message: 'Client permanently deleted' });
    } else {
      // Soft delete - hide the client but keep its entries, so the removal
      // can be reversed by setting isActive back to true
      const client = await Client.findOne({ clientId: req.params.id });
      if (!client) {
        return res.status(404).json({ message: 'Client not found' });
      }
      client.isActive = false;
      await client.save();
      await activity.record(req, { action: 'client.deactivated', clientId: client.clientId, clientName: client.name });
      res.json({ message: 'Client deactivated', client });
    }
  } catch (error) {
    console.error('Error deleting client:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   POST /api/clients/bulk
// @desc    Import multiple clients
// @access  Public
router.post('/bulk', async (req, res) => {
  try {
    const { clients } = req.body;
    
    if (!Array.isArray(clients)) {
      return res.status(400).json({ message: 'Clients must be an array' });
    }
    
    const results = {
      created: [],
      errors: []
    };
    
    for (const clientData of clients) {
      try {
        const existingClient = await Client.findOne({ clientId: clientData.clientId });
        if (existingClient) {
          results.errors.push({ clientId: clientData.clientId, error: 'Already exists' });
          continue;
        }
        
        const client = new Client(clientData);
        await client.save();
        results.created.push(client);
      } catch (error) {
        results.errors.push({ clientId: clientData.clientId, error: error.message });
      }
    }
    
    if (results.created.length) {
      await activity.record(req, {
        action: 'client.imported',
        meta: { count: results.created.length, clientIds: results.created.map((c) => c.clientId).slice(0, 50) },
      });
    }

    res.status(201).json(results);
  } catch (error) {
    console.error('Error bulk importing clients:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Move a client to another company (Client Master > Move to ...).
// Everything the client has goes with it, unchanged, under the same client ID
// (services/clientMove.js). After a move, a user (not an admin) cannot move
// that client again for 7 days.
// ---------------------------------------------------------------------------
const isAdmin = (req) => req.user?.role === 'admin';
const sendMoveError = (res, err) => {
  if (err instanceof clientMove.MoveError) return res.status(err.status).json({ message: err.message });
  console.error('Client move failed:', err);
  return res.status(500).json({ message: `Move failed: ${err.message}` });
};

// @route   GET /api/clients/:id/move-preview?to=kangabeats
// @desc    What a move would do (for the warning screen); changes nothing
router.get('/:id/move-preview', async (req, res) => {
  try {
    const preview = await clientMove.previewMove({
      clientId: req.params.id, from: currentCompanyKey(), to: String(req.query.to || ''), isAdmin: isAdmin(req),
    });
    res.json({ ...preview, isAdmin: isAdmin(req) });
  } catch (err) {
    sendMoveError(res, err);
  }
});

// @route   POST /api/clients/:id/move   { to, confirm }
// @desc    Move the client, its entries and its history to another company
router.post('/:id/move', async (req, res) => {
  const clientId = req.params.id;
  const from = currentCompanyKey();
  const to = String(req.body?.to || '');
  // The warning screen makes the user type the client ID; the server checks it too.
  if (String(req.body?.confirm || '').trim().toUpperCase() !== clientId.toUpperCase()) {
    return res.status(400).json({ message: `Type ${clientId} to confirm the move.` });
  }
  try {
    const result = await clientMove.moveClient({
      clientId, from, to, by: req.user?.email || '', isAdmin: isAdmin(req),
    });
    // Recorded in both companies: the target's record travels with the client,
    // the source's keeps a trace of where it went.
    const event = (where) => ({ action: 'client.moved', clientId, clientName: result.name, meta: { from, to, where, entries: result.entries } });
    await runWithCompany(to, () => activity.record(req, event('in')));
    await runWithCompany(from, () => activity.record(req, event('out')));
    res.json({
      ...result,
      message: `${result.name} (${clientId}) moved to ${COMPANIES[to].name}`,
    });
  } catch (err) {
    sendMoveError(res, err);
  }
});

module.exports = router;
