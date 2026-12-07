import { createContext, useContext } from 'react';

// Toast for the Money Follow Up pages: notify(message, 'success' | 'error').
export const ToastCtx = createContext(() => {});
export const useFuToast = () => useContext(ToastCtx);

// Move to another Money Follow Up page (#/queue, #/client/mrm/MRM-8 ...).
export const go = (hash) => { window.location.hash = hash; };
