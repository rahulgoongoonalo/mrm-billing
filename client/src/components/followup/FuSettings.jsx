import React, { useEffect, useState } from 'react';
import { followUpApi } from '../../services/api';
import { useFuToast } from './fuContext';
import { errMsg, fmtWhen } from './fuShared';

// Who does what, and the optional morning mail. Admins only.

const listText = (a) => (a || []).join(', ');
const textList = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

function FuSettings() {
  const notify = useFuToast();
  const [data, setData] = useState(null);
  const [f, setF] = useState(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const fill = (d) => {
    setData(d);
    const s = d.settings;
    setF({ defaultCaller: s.defaultCaller, accountsOwner: s.accountsOwner, escalationOwners: listText(s.escalationOwners),
      extraPeople: listText(s.extraPeople), minCallBalance: s.minCallBalance, morningMail: !!s.morningMail, morningMailTo: listText(s.morningMailTo) });
  };
  useEffect(() => {
    followUpApi.settings().then((r) => fill(r.data)).catch((e) => notify(errMsg(e, 'Could not load settings'), 'error'));
  }, [notify]);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await followUpApi.saveSettings({ ...f, escalationOwners: textList(f.escalationOwners), extraPeople: textList(f.extraPeople), morningMailTo: textList(f.morningMailTo) });
      fill(r.data);
      notify('Settings saved');
    } catch (err) { notify(errMsg(err, 'Could not save'), 'error'); } finally { setSaving(false); }
  };
  const testMail = async () => {
    setTesting(true);
    try {
      const r = await followUpApi.testMail();
      notify(r.data.sent ? `Test sent to ${r.data.to.join(', ')}` : `Not sent: ${r.data.reason}`, r.data.sent ? 'success' : 'error');
    } catch (err) { notify(errMsg(err, 'Could not send the test'), 'error'); } finally { setTesting(false); }
  };

  if (!data || !f) return <div className="fu-loading"><div className="spinner" /></div>;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const options = (cur) => [...new Set([cur, ...data.people])].map((p) => <option key={p}>{p}</option>);

  return (
    <form className="data-form fu-settings" onSubmit={save}>
      <div className="form-header"><div className="form-header-info"><h2>Settings</h2><span>Who does what in the follow-up</span></div></div>
      <div className="form-body">
        <div className="fu-set-grid">
          <label>Who calls clients<select value={f.defaultCaller} onChange={set('defaultCaller')}>{options(f.defaultCaller)}</select></label>
          <label>Who checks “says paid”<select value={f.accountsOwner} onChange={set('accountsOwner')}>{options(f.accountsOwner)}</select></label>
          <label>Who gets problems<input value={f.escalationOwners} onChange={set('escalationOwners')} /><small>Names, separated by commas. The first one is picked by default.</small></label>
          <label>Don’t call below ₹<input type="number" min="0" value={f.minCallBalance} onChange={set('minCallBalance')} /><small>Smaller balances stay out of “To call”.</small></label>
          <label className="fu-wide">People without a login<input value={f.extraPeople} onChange={set('extraPeople')} /><small>Shown next to the app users ({data.people.join(', ')}).</small></label>
        </div>

        <h4 className="fu-label">Morning mail</h4>
        <label className="fu-tick"><input type="checkbox" checked={f.morningMail} onChange={(e) => setF({ ...f, morningMail: e.target.checked })} /> Email the day’s call list every morning (Mon–Sat, 9:30 AM)</label>
        <div className="fu-set-grid">
          <label className="fu-wide">Send to<input value={f.morningMailTo} onChange={set('morningMailTo')} placeholder="name@example.com, other@example.com" /></label>
        </div>
        <p className="fu-muted">
          {data.settings.morningMailLastSent ? `Last sent ${fmtWhen(data.settings.morningMailLastSent)}. ` : ''}
          <button type="button" className="fu-link" onClick={testMail} disabled={testing}>{testing ? 'Sending…' : 'Send a test to my email'}</button>
        </p>

        <div className="fu-save">
          <span className="fu-muted">{data.settings.updatedBy ? `Last changed by ${data.settings.updatedBy}` : ''}</span>
          <button className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </form>
  );
}

export default FuSettings;
