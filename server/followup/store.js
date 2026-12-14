// Money Follow Up keeps its own records - calls, promises, tasks, holds and
// settings - in a database of its own (money_followup by default). It never
// stores money: balances are read live from the billing companies (ledger.js).
//
// These models are NOT company models: they live on one fixed database whatever
// company a request is running as, so MRM and Kangabeats data is never touched.

const mongoose = require('mongoose');

const DB_NAME = process.env.FOLLOWUP_DB_NAME || 'money_followup';
const db = () => mongoose.connection.useDb(DB_NAME, { useCache: true });

const OUTCOMES = [
  'no-answer',        // no reply -> retry date
  'call-back',        // spoke, call again on a date
  'promised',         // promise amount + date
  'paid-claimed',     // client says paid -> accounts verify (hold)
  'next-royalty',     // will pay from next royalty -> review date (hold until then)
  'details-sent',     // invoice / statement / details shared -> next follow-up
  'dispute',          // disputes the bill -> accounts check (hold)
  'escalated',        // handed to someone senior (hold)
  'note',             // internal note only
];
const CHANNELS = ['call', 'whatsapp', 'email', 'meeting', 'other'];
const COMPANY_KEYS = ['mrm', 'kangabeats'];

// One contact attempt or note, written once and never edited (a correction is
// a new entry), so the history always shows what really happened.
const eventSchema = new mongoose.Schema({
  company: { type: String, enum: COMPANY_KEYS, required: true },
  clientId: { type: String, required: true },
  clientName: { type: String, default: '' },
  at: { type: Date, default: Date.now },            // when it was logged
  contactAt: { type: Date },                         // when the contact happened
  channel: { type: String, enum: CHANNELS, default: 'call' },
  spokeTo: { type: String, default: '' },
  outcome: { type: String, enum: OUTCOMES, required: true },
  feedback: { type: String, default: '' },
  promiseAmount: { type: Number },
  promiseDate: { type: String },                     // YYYY-MM-DD
  paymentRef: { type: String, default: '' },
  nextDate: { type: String, default: '' },           // YYYY-MM-DD
  nextOwner: { type: String, default: '' },
  balanceAtCall: { type: Number },                   // live balance when logged
  byName: { type: String, default: '' },
  byEmail: { type: String, default: '' },
  taskId: { type: mongoose.Schema.Types.ObjectId },
  legacy: { type: Boolean, default: false },         // imported old note
  source: { type: String, default: '' },             // where an imported note came from
  importKey: { type: String },                       // stops the same note being imported twice
}, { versionKey: false });
eventSchema.index({ importKey: 1 }, { unique: true, partialFilterExpression: { importKey: { $type: 'string' } } });
eventSchema.index({ company: 1, clientId: 1, at: -1 });
eventSchema.index({ at: -1 });

// Work for someone other than the caller: check a payment, settle a dispute,
// handle an escalation. While open it holds the client out of the call queue.
const taskSchema = new mongoose.Schema({
  company: { type: String, enum: COMPANY_KEYS, required: true },
  clientId: { type: String, required: true },
  clientName: { type: String, default: '' },
  kind: { type: String, enum: ['verify-payment', 'dispute', 'escalation', 'send-details', 'other'], required: true },
  owner: { type: String, required: true },           // person's name
  title: { type: String, required: true },
  detail: { type: String, default: '' },
  holdsCalls: { type: Boolean, default: true },
  status: { type: String, enum: ['open', 'done', 'cancelled'], default: 'open' },
  createdAt: { type: Date, default: Date.now },
  createdBy: { type: String, default: '' },
  dueDate: { type: String, default: '' },
  doneAt: { type: Date },
  doneBy: { type: String, default: '' },
  resolution: { type: String, default: '' },
  eventId: { type: mongoose.Schema.Types.ObjectId },
}, { versionKey: false });
taskSchema.index({ status: 1, owner: 1 });
taskSchema.index({ company: 1, clientId: 1, status: 1 });

// Standing working details per client: who follows it up, and any approved
// exclusion from calling (with the reason and who approved it).
const clientWorkSchema = new mongoose.Schema({
  company: { type: String, enum: COMPANY_KEYS, required: true },
  clientId: { type: String, required: true },
  owner: { type: String, default: '' },
  contactPerson: { type: String, default: '' },
  altContact: { type: String, default: '' },
  excluded: { type: Boolean, default: false },
  excludedReason: { type: String, default: '' },
  excludedBy: { type: String, default: '' },
  excludedAt: { type: Date },
  updatedAt: { type: Date, default: Date.now },
}, { versionKey: false });
clientWorkSchema.index({ company: 1, clientId: 1 }, { unique: true });

// One settings document (key 'main').
const settingsSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  cutoffDay: { type: Number, default: 20, min: 1, max: 28 },
  callStartDay: { type: Number, default: 21, min: 1, max: 31 },
  defaultCaller: { type: String, default: 'Aarti' },
  accountsOwner: { type: String, default: 'Poonam' },
  escalationOwners: { type: [String], default: ['Sherley', 'Devi'] },
  extraPeople: { type: [String], default: ['Sherley', 'Devi'] },  // people without a login
  minCallBalance: { type: Number, default: 1 },               // below this a client is not called
  // Morning mail: today's calls, sent to these addresses (off until switched on).
  morningMail: { type: Boolean, default: false },
  morningMailTo: { type: [String], default: [] },
  morningMailLastSent: { type: Date },
  updatedAt: { type: Date, default: Date.now },
  updatedBy: { type: String, default: '' },
}, { versionKey: false });

// When each person last opened the Updates list (so new ones can be counted).
// Older than updatesAt = read, unless marked unread; read / unread / hidden
// (deleted from their list) hold the ids of single updates.
const seenSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  updatesAt: { type: Date },
  read: { type: [String], default: [] },
  unread: { type: [String], default: [] },
  hidden: { type: [String], default: [] },
}, { versionKey: false });

// Society check: the team viewed a society's statement for a client in a
// month and nothing came. (Royalty that did come is read from the entries.)
const societyCheckSchema = new mongoose.Schema({
  company: { type: String, enum: COMPANY_KEYS, required: true },
  clientId: { type: String, required: true },
  society: { type: String, required: true },
  month: { type: String, required: true },          // YYYY-MM
  byName: { type: String, default: '' },
  byEmail: { type: String, default: '' },
  at: { type: Date, default: Date.now },
}, { versionKey: false });
societyCheckSchema.index({ month: 1, company: 1, clientId: 1, society: 1 }, { unique: true });

const model = (name, schema, collection) => {
  const conn = db();
  return conn.models[name] || conn.model(name, schema, collection);
};

const Event = () => model('FuEvent', eventSchema, 'followups');
const Task = () => model('FuTask', taskSchema, 'tasks');
const ClientWork = () => model('FuClientWork', clientWorkSchema, 'clientWork');
const FuSettings = () => model('FuSettings', settingsSchema, 'settings');
const Seen = () => model('FuSeen', seenSchema, 'seen');
const SocietyCheck = () => model('FuSocietyCheck', societyCheckSchema, 'societyChecks');

async function getSettings() {
  const S = FuSettings();
  return (await S.findOne({ key: 'main' }).lean()) || (await S.create({ key: 'main' })).toObject();
}

module.exports = { DB_NAME, OUTCOMES, CHANNELS, COMPANY_KEYS, Event, Task, ClientWork, FuSettings, Seen, SocietyCheck, getSettings };
