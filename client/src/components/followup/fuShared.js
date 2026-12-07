// Shared words and formatting for Money Follow Up.

export const COMPANY_BADGE = { mrm: 'MRM', kangabeats: 'KB' };

// The five answers a caller picks from (plain words, one tap each).
// tone = its colour when picked; keys 1-5 pick them.
export const CHOICES = [
  { key: 'no-answer', label: 'No reply', icon: 'message', tone: 'orange' },
  { key: 'promised', label: 'Will pay', icon: 'check', tone: 'green' },
  { key: 'paid-claimed', label: 'Says paid', icon: 'wallet', tone: 'blue' },
  { key: 'call-back', label: 'Follow up later', icon: 'calendar', tone: 'purple' },
  { key: 'escalated', label: 'Problem', icon: 'alert', tone: 'red' },
];
export const OUTCOME_TONE = {
  'no-answer': 'orange', 'call-back': 'purple', promised: 'green', 'paid-claimed': 'blue', 'next-royalty': 'purple',
  'details-sent': 'blue', dispute: 'red', escalated: 'red', note: 'grey',
};

// How each saved entry reads in the history (older entries may use more kinds).
export const OUTCOME_LABEL = {
  'no-answer': 'No reply',
  'call-back': 'Follow up later',
  promised: 'Will pay',
  'paid-claimed': 'Says paid',
  'next-royalty': 'Will pay from next royalty',
  'details-sent': 'Details sent',
  dispute: 'Problem',
  escalated: 'Problem',
  note: 'Note',
};

export const inr = (n, decimals = 0) => `${Number(n) < 0 ? '−' : ''}₹${Math.abs(Number(n || 0)).toLocaleString('en-IN', {
  minimumFractionDigits: decimals, maximumFractionDigits: decimals,
})}`;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// 'YYYY-MM-DD' -> '4 Dec'
export const fmtDay = (s) => {
  if (!s) return '';
  const [, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return m && d ? `${d} ${MON[m - 1]}` : s;
};
export const fmtWhen = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return `${d.getDate()} ${MON[d.getMonth()]}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
};
// Today in India time, as YYYY-MM-DD (what date inputs use).
export const todayIST = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
export const addDays = (s, n) => new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
export const monthName = (s) => new Date(`${s}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', timeZone: 'UTC' });

// Phone numbers as typed in Client Master ("98..., 022-...") -> a list.
export const phoneList = (raw) => String(raw || '')
  .split(/[,/;]|\s{2,}/)
  .map((p) => p.trim())
  .filter((p) => p.replace(/\D/g, '').length >= 8);
export const errMsg = (e, fallback) => e?.response?.data?.message || e?.message || fallback;

// One line saying where a client stands, and its colour.
export function standing(r) {
  if (r.group === 'off') return { text: r.excluded ? `Not calling${r.excludedReason ? ` – ${r.excludedReason}` : ''}` : 'Small balance – not called', tone: 'grey' };
  if (r.group === 'team') return { text: `With ${r.hold.owner} – ${r.hold.kind === 'verify-payment' ? 'checking payment' : 'problem'}`, tone: 'purple' };
  if (r.group === 'waiting') {
    return r.promise ? { text: `Will pay by ${fmtDay(r.promise.date)}`, tone: 'green' } : { text: `Follow up on ${fmtDay(r.nextDate)}`, tone: 'grey' };
  }
  if (r.promise?.status === 'missed') return { text: `Promised by ${fmtDay(r.promise.date)} – not paid`, tone: 'red' };
  if (r.status === 'overdue') return { text: `Follow-up was due ${fmtDay(r.nextDate)}`, tone: 'red' };
  if (r.promise?.status === 'due') return { text: 'Promised to pay today', tone: 'orange' };
  if (r.promise?.status === 'kept') return { text: 'Paid something – confirm the rest', tone: 'orange' };
  if (r.status === 'new') return { text: 'Not contacted yet', tone: 'blue' };
  return { text: 'Follow up today', tone: 'orange' };
}

// '2026-12-03T…' -> 'today' / 'yesterday' / '3 days ago' / '2 weeks ago' / '4 Oct'
export function ago(v) {
  if (!v) return '';
  const day = (d) => new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(0, 10);
  const n = Math.round((new Date(`${todayIST()}T00:00:00Z`) - new Date(`${day(v)}T00:00:00Z`)) / 86400000);
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 14) return `${n} days ago`;
  if (n < 60) return `${Math.floor(n / 7)} weeks ago`;
  return fmtDay(day(v));
}

// What saving this answer will do, in one line (so nobody wonders where the client went).
export function nextStep(form, settings) {
  switch (form.outcome) {
    case 'no-answer':
    case 'call-back':
      if (!form.nextDate) return 'Pick a date';
      return form.nextDate <= todayIST() ? 'Stays in To call' : `Goes to Waiting · back in To call on ${fmtDay(form.nextDate)}`;
    case 'promised':
      return form.promiseDate ? `Goes to Waiting · back in To call on ${fmtDay(form.promiseDate)} if not paid` : 'Pick the date';
    case 'paid-claimed':
      return `Goes to With team · ${settings.accountsOwner} checks the payment`;
    case 'escalated':
      return `Goes to With team · ${form.nextOwner || 'a senior'} sorts it out`;
    default:
      return '';
  }
}
