import React, { useMemo, useState } from 'react';
import { useApp } from '../contexts/AppContext';
import { clientApi } from '../services/api';
import { COMPANY, COMPANIES, COMPANY_LIST } from '../company';
import { PAYMENT_ACCOUNTS } from '../utils/paymentAccounts';
import { formatCurrency } from '../utils/format';

// Client Master > "Move to ...": moves a client, with every monthly entry and
// all its history, to the other company. The server does the move (and backs
// it up first); this screen picks the client, shows exactly what will happen,
// and makes the user type the client ID before anything changes.
//
// After a move, a user (not an admin) cannot move that client again for 7
// days; the server enforces it, this screen explains it.

const accountLabel = (key) => {
  const a = PAYMENT_ACCOUNTS.find((p) => p.key === key);
  return a ? `${a.label} (${a.account})` : 'Not set';
};
const when = (d) => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const errorText = (err) => err?.response?.data?.message || err?.message || 'Something went wrong';

function MoveClientModal({ onClose }) {
  const { clients } = useApp();
  const targets = COMPANY_LIST.filter((c) => c.key !== COMPANY.key);
  const [to, setTo] = useState(targets[0]?.key || '');
  const target = COMPANIES[to];
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(null);       // client chosen
  const [preview, setPreview] = useState(null);     // server's answer for it
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [moving, setMoving] = useState(false);
  const [done, setDone] = useState(null);

  const list = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = clients.filter((c) => c.clientId);
    if (!term) return all;
    return all.filter((c) => (c.name || '').toLowerCase().includes(term)
      || (c.clientId || '').toLowerCase().includes(term)
      || (c.phone || '').toLowerCase().includes(term)
      || (c.email || '').toLowerCase().includes(term));
  }, [clients, search]);

  const pick = async (client) => {
    setPicked(client);
    setPreview(null);
    setError('');
    setTyped('');
    setLoading(true);
    try {
      const res = await clientApi.movePreview(client.clientId, to);
      setPreview(res.data);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  };

  const back = () => {
    if (moving) return;
    setPicked(null);
    setPreview(null);
    setError('');
    setTyped('');
  };

  const confirmed = picked && typed.trim().toUpperCase() === picked.clientId.toUpperCase();

  const move = async () => {
    if (!confirmed || !preview?.allowed || moving) return;
    setMoving(true);
    setError('');
    try {
      const res = await clientApi.move(picked.clientId, to, typed.trim());
      setDone(res.data);
      // The client has left this company: reload so no screen, total or
      // report in this tab still holds it.
      setTimeout(() => window.location.reload(), 4000);
    } catch (err) {
      setError(errorText(err));
      setMoving(false);
    }
  };

  const close = () => { if (!moving) onClose(); };

  let body;
  if (done) {
    body = (
      <div className="mv-done" role="status">
        <div className="mv-done-icon">✓</div>
        <h4>{done.name} ({done.clientId}) is now in {target.name}</h4>
        <p>{done.entries} monthly entries moved · balance {formatCurrency(done.closing)} unchanged.</p>
        <p className="mv-muted">Reloading the page…</p>
      </div>
    );
  } else if (!picked) {
    body = (
      <>
        {targets.length > 1 && (
          <label className="mv-field">
            Move to
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              {targets.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
            </select>
          </label>
        )}
        <p className="mv-intro">
          Choose the client to move from <b>{COMPANY.name}</b> to <b>{target.name}</b>.
          You will see exactly what will happen before anything changes.
        </p>
        <div className="client-search" style={{ marginBottom: 8 }}>
          <input
            type="text"
            placeholder={`Search by name, ${COMPANY.idPrefix} ID, phone or email...`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
          />
        </div>
        <div className="mv-count">{search.trim() ? `${list.length} of ${clients.length} clients match` : `${clients.length} clients`}</div>
        <div className="mv-list">
          {list.length === 0 ? <div className="empty-state"><p>No clients match</p></div> : list.map((c) => (
            <div key={c.clientId} className="mv-row">
              <div>
                <div className="mv-name">{c.name}</div>
                <div className="mv-id">{c.clientId}{c.type ? <span> • {c.type}</span> : null}</div>
              </div>
              <button className="btn btn-secondary mv-pick" onClick={() => pick(c)}>Move to {target.badge}</button>
            </div>
          ))}
        </div>
      </>
    );
  } else {
    body = (
      <>
        <button type="button" className="cf-link mv-back" onClick={back} disabled={moving}>← Choose another client</button>
        <h4 className="mv-title">
          Move <b>{picked.name}</b> ({picked.clientId}) from {COMPANY.badge} to {target.badge}?
        </h4>
        {loading && <p className="mv-muted">Checking this client…</p>}
        {preview && (
          <>
            <div className="mv-facts">
              <div><span>Monthly entries</span><b>{preview.entries}</b></div>
              <div><span>Balance now</span><b>{formatCurrency(preview.closing)}</b></div>
              <div><span>History records</span><b>{preview.activity}</b></div>
            </div>
            <div className="mv-warning" role="alert">
              <b>⚠ Please read before moving</b>
              <ul>
                <li>The client, <b>all {preview.entries} monthly entries</b>, receipts, payments and history leave <b>{COMPANY.name}</b> and will only be in <b>{target.name}</b>, under the same ID {picked.clientId}. Figures are not changed; the balance stays {formatCurrency(preview.closing)}.</li>
                <li>{COMPANY.badge} reports, outstanding totals and mails will no longer include this client. {target.badge} ones will.</li>
                <li>
                  Bank account: {preview.paymentAccountAfter === preview.paymentAccountBefore
                    ? <>stays <b>{accountLabel(preview.paymentAccountAfter)}</b>.</>
                    : <>changes from <b>{accountLabel(preview.paymentAccountBefore)}</b> to <b>{accountLabel(preview.paymentAccountAfter)}</b>. Statements will show the new account.</>}
                </li>
                <li>Statement links already sent to the client keep working.</li>
                <li><b>After this move, only an admin can move this client again for 7 days.</b></li>
              </ul>
            </div>
            {preview.lastMove && (
              <p className="mv-muted">
                Last moved here from {COMPANIES[preview.lastMove.from]?.badge || preview.lastMove.from} on {when(preview.lastMove.at)}
                {preview.lastMove.by ? ` by ${preview.lastMove.by}` : ''}.
              </p>
            )}
            {!preview.allowed ? (
              <div className="mv-blocked" role="alert">
                🔒 This client was moved less than 7 days ago, so it can be moved again from <b>{when(preview.lockedUntil)}</b>. Ask an admin if it has to move sooner.
              </div>
            ) : (
              <>
                {preview.lockedUntil && preview.isAdmin && (
                  <div className="mv-admin-note">You are an admin, so the 7-day rule does not stop you. Make sure this move is wanted.</div>
                )}
                <label className="mv-field">
                  Type <b>{picked.clientId}</b> to confirm
                  <input
                    type="text"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    placeholder={picked.clientId}
                    disabled={moving}
                    autoFocus
                    onKeyDown={(e) => { if (e.key === 'Enter') move(); }}
                  />
                </label>
              </>
            )}
          </>
        )}
        {error && <div className="mv-error" role="alert">{error}</div>}
        {moving && <p className="mv-muted">Moving and checking every record… this can take up to a minute. Please don't close this window.</p>}
      </>
    );
  }

  return (
    <div className="modal-overlay show" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="modal move-client-modal" role="dialog" aria-modal="true" aria-labelledby="move-client-title">
        <div className="modal-header">
          <h3 id="move-client-title">Move Client to {target?.name}</h3>
          <button className="modal-close" onClick={close} disabled={moving} aria-label="Close">
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div className="modal-body">{body}</div>
        <div className="modal-footer">
          {done ? (
            <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload now</button>
          ) : (
            <>
              <button className="btn btn-secondary" onClick={close} disabled={moving}>Cancel</button>
              {picked && preview?.allowed && (
                <button className="btn btn-danger" onClick={move} disabled={!confirmed || moving}>
                  {moving ? 'Moving…' : `Move to ${target.badge}`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default MoveClientModal;
