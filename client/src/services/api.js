import axios from 'axios';
import { COMPANY } from '../company';

const API_BASE_URL = process.env.REACT_APP_API_URL || '/api';

// Create axios instance with default config
const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('accessToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // Which company's data this request is about (fixed for the tab).
    config.headers['X-Company'] = COMPANY.apiCompany || COMPANY.key;
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Endpoints that are called while signed out. A 401 from these means "wrong
// credentials" or "bad link", never "session expired", so they must reach the
// caller untouched instead of triggering a token refresh and a page reload.
const PUBLIC_AUTH_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/verify-email',
  '/auth/forgot-password',
  '/auth/reset-password',
];
const isPublicAuthRequest = (url = '') => PUBLIC_AUTH_PATHS.some((p) => url.includes(p));

// Signing out on an expired session removes only our own keys.
const clearSession = () => {
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('user');
};

// Response interceptor
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // Don't retry if it's already a refresh token request or already retried
    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !originalRequest.url?.includes('/auth/refresh-token') &&
      !isPublicAuthRequest(originalRequest.url)
    ) {
      originalRequest._retry = true;

      try {
        const refreshToken = localStorage.getItem('refreshToken');
        if (!refreshToken) {
          throw new Error('No refresh token available');
        }

        const res = await api.post('/auth/refresh-token', { refreshToken });
        const { accessToken } = res.data;

        localStorage.setItem('accessToken', accessToken);
        originalRequest.headers.Authorization = `Bearer ${accessToken}`;

        return api(originalRequest);
      } catch (refreshError) {
        // Refresh failed, clear the session and reload
        clearSession();
        window.location.href = '/';
        return Promise.reject(refreshError);
      }
    }

    // For refresh token failures or other errors, just clear and reload
    if (error.response?.status === 401 && originalRequest.url?.includes('/auth/refresh-token')) {
      clearSession();
      window.location.href = '/';
    }

    console.error('API Error:', error.response?.data || error.message);
    return Promise.reject(error);
  }
);

// Client API
export const clientApi = {
  getAll: (search = '') => api.get(`/clients${search ? `?search=${search}` : ''}`),
  getById: (clientId) => api.get(`/clients/${clientId}`),
  create: (clientData) => api.post('/clients', clientData),
  update: (clientId, clientData) => api.put(`/clients/${clientId}`, clientData),
  delete: (clientId, permanent = false) => 
    api.delete(`/clients/${clientId}${permanent ? '?permanent=true' : ''}`),
  bulkImport: (clients) => api.post('/clients/bulk', { clients }),
  // Move a client to the other company (Client Master > Move). The preview
  // changes nothing; the move needs the client ID typed as confirmation.
  movePreview: (clientId, to) => api.get(`/clients/${encodeURIComponent(clientId)}/move-preview`, { params: { to } }),
  move: (clientId, to, confirm) => api.post(`/clients/${encodeURIComponent(clientId)}/move`, { to, confirm }, { timeout: 120000 }),
};

// Royalty Accounting API
export const royaltyApi = {
  getAll: (filters = {}) => {
    const params = new URLSearchParams(filters).toString();
    return api.get(`/royalty-accounting${params ? `?${params}` : ''}`);
  },
  getEntry: (clientId, month, financialYear) =>
    api.get(`/royalty-accounting/${clientId}/${month}${financialYear ? `?financialYear=${financialYear}` : ''}`),
  saveEntry: (entryData) => api.post('/royalty-accounting', entryData),
  updateEntry: (id, entryData) => api.put(`/royalty-accounting/${id}`, entryData),
  deleteEntry: (clientId, month, financialYear) =>
    api.delete(`/royalty-accounting/${clientId}/${month}${financialYear ? `?financialYear=${financialYear}` : ''}`),
  getSummary: (financialYear) => {
    const params = new URLSearchParams();
    if (financialYear) params.append('financialYear', financialYear);
    return api.get(`/royalty-accounting/reports/summary?${params.toString()}`);
  },
  getClientReport: (clientId, financialYear) =>
    api.get(`/royalty-accounting/reports/client/${clientId}${financialYear ? `?financialYear=${financialYear}` : ''}`),
  // Per-client royalty / commission / outstanding, same shape the daily email uses.
  // mode: 'latest' | 'period' | 'year'
  getOutstandingSummary: ({ mode = 'latest', from, to, year } = {}) => {
    const params = new URLSearchParams({ mode });
    if (mode === 'period') { params.set('from', from); params.set('to', to); }
    if (mode === 'year') params.set('year', year);
    return api.get(`/royalty-accounting/reports/outstanding-summary?${params.toString()}`);
  },
  getPreviousOutstanding: (clientId, month, financialYear) =>
    api.get(`/royalty-accounting/previous-outstanding/${clientId}/${month}${financialYear ? `?financialYear=${financialYear}` : ''}`),
  getPrevFyOutstanding: (financialYear) =>
    api.get(`/royalty-accounting/reports/prev-fy-outstanding${financialYear ? `?financialYear=${financialYear}` : ''}`),
};

// Client mail wizard: check the client, preview a letter, send it.
export const clientMailApi = {
  check: (clientId) => api.get(`/client-mail/${encodeURIComponent(clientId)}/check`),
  preview: (clientId, body) => api.post(`/client-mail/${encodeURIComponent(clientId)}/preview`, body),
  send: (clientId, body) => api.post(`/client-mail/${encodeURIComponent(clientId)}/send`, body),
  // Every mail sent, newest first, with the entry it was sent from.
  history: () => api.get('/client-mail/history'),
  // The body of one sent mail, as it went out.
  historyBody: (entryId, index) => api.get(`/client-mail/history/${entryId}/${index}`),
};

// Who did what: entry saves, client changes, clients opened, mails, sign-ins.
export const activityApi = {
  list: (params = {}) => api.get('/activity', { params }),
  summary: (params = {}) => api.get('/activity/summary', { params }),
  // Fire and forget - a missed view is not worth bothering anyone about.
  view: (clientId, where) => api.post('/activity/view', { clientId, where }).catch(() => {}),
};

// Referrals: who brought which client, their share of its payments, payouts.
export const referralApi = {
  summary: ({ from, to } = {}) => api.get('/referrals/summary', { params: { ...(from ? { from } : {}), ...(to ? { to } : {}) } }),
  deals: () => api.get('/referrals/deals'),
  createDeal: (deal) => api.post('/referrals/deals', deal),
  updateDeal: (id, deal) => api.put(`/referrals/deals/${id}`, deal),
  deleteDeal: (id) => api.delete(`/referrals/deals/${id}`),
  payouts: () => api.get('/referrals/payouts'),
  changeRate: (id, body) => api.post(`/referrals/deals/${id}/change-rate`, body),
  preview: (params) => api.get('/referrals/preview', { params }),
  referrers: () => api.get('/referrals/referrers'),
  saveReferrer: (key, profile) => api.put(`/referrals/referrers/${encodeURIComponent(key)}`, profile),
  createPayout: (payout) => api.post('/referrals/payouts', payout),
  updatePayout: (id, payout) => api.put(`/referrals/payouts/${id}`, payout),
  deletePayout: (id) => api.delete(`/referrals/payouts/${id}`),
};

// Money Follow Up (collections workspace). Reads MRM + Kangabeats balances;
// writes only its own records (calls, promises, tasks, settings).
const fuClient = (company, clientId) => `/followup/clients/${company}/${encodeURIComponent(clientId)}`;
export const followUpApi = {
  home: (params = {}) => api.get('/followup/home', { params }),
  dashboard: (params = {}) => api.get('/followup/dashboard', { params }),
  updates: (params = {}) => api.get('/followup/updates', { params }),
  updatesCount: () => api.get('/followup/updates/count'),
  updatesSeen: () => api.post('/followup/updates/seen'),
  updatesMark: (ids, action) => api.post('/followup/updates/mark', { ids, action }),
  client: (company, clientId) => api.get(fuClient(company, clientId)),
  logEvent: (company, clientId, body) => api.post(`${fuClient(company, clientId)}/events`, body),
  saveWork: (company, clientId, body) => api.put(`${fuClient(company, clientId)}/work`, body),
  updateTask: (id, body) => api.put(`/followup/tasks/${id}`, body),
  settings: () => api.get('/followup/settings'),
  saveSettings: (body) => api.put('/followup/settings', body),
  testMail: () => api.post('/followup/settings/test-mail'),
  societies: (params = {}) => api.get('/followup/societies', { params }),
  societiesCheck: (body) => api.post('/followup/societies/check', body),
};

// Settings API
export const settingsApi = {
  getAll: () => api.get('/settings'),
  get: (key) => api.get(`/settings/${key}`),
  update: (key, value, description) => api.put(`/settings/${key}`, { value, description }),
  updateFinancialYear: (startYear) => api.put('/settings/financial-year', { startYear }),
  updateExchangeRate: (rate) => api.put('/settings/exchange-rate', { rate }),
  updateUsdExchangeRate: (rate) => api.put('/settings/usd-exchange-rate', { rate }),
  initialize: () => api.post('/settings/initialize'),
};

// Auth API
export const authApi = {
  register: (data) => api.post('/auth/register', data),
  login: (data) => api.post('/auth/login', data),
  logout: (refreshToken) => api.post('/auth/logout', { refreshToken }),
  verifyEmail: (token) => api.post('/auth/verify-email', { verificationToken: token }),
  forgotPassword: (email) => api.post('/auth/forgot-password', { email }),
  resetPassword: (token, password) => api.post('/auth/reset-password', { resetPasswordToken: token, newPassword: password }),
  refreshToken: (refreshToken) => api.post('/auth/refresh-token', { refreshToken }),
  getCurrentUser: () => api.get('/auth/me')
};

export default api;
