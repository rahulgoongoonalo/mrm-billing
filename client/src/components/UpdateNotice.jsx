import React, { useEffect, useState } from 'react';
import { SNOOZE, runningBuild, watchForUpdate } from '../utils/appUpdate';

// "New update available" - shown to whoever has the app open when a newer
// build goes up, on every screen, the sign-in page included. Reload keeps them
// on the page they are on (the URL hash); "Later" puts it away for half an hour.
function UpdateNotice() {
  const [update, setUpdate] = useState(null);
  const [later, setLater] = useState(false);

  useEffect(() => watchForUpdate({ build: runningBuild(), onChange: setUpdate }), []);

  // A still newer build speaks up at once, whatever was put off before.
  useEffect(() => setLater(false), [update?.build]);
  useEffect(() => {
    if (!later) return undefined;
    const t = setTimeout(() => setLater(false), SNOOZE);
    return () => clearTimeout(t);
  }, [later]);

  if (!update || later) return null;
  return (
    <div className="update-notice" role="status" aria-live="polite">
      <svg className="un-icon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="23 4 23 10 17 10"></polyline>
        <polyline points="1 20 1 14 7 14"></polyline>
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
      </svg>
      <div className="un-text">
        <b>New update available</b>
        <span>Reload the page to get the latest changes. Save anything you are typing first.</span>
      </div>
      <div className="un-btns">
        <button type="button" className="btn btn-secondary un-btn" onClick={() => setLater(true)}>Later</button>
        <button type="button" className="btn btn-primary un-btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    </div>
  );
}

export default UpdateNotice;
