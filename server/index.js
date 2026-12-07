require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const connectDB = require('./config/db');
const { companyMiddleware, runWithCompany } = require('./config/tenant');
const { COMPANIES, COMPANY_KEYS } = require('./config/companies');

// Import routes
const authRoutes = require('./routes/auth');
const clientRoutes = require('./routes/clients');
const royaltyAccountingRoutes = require('./routes/royaltyAccounting');
const settingsRoutes = require('./routes/settings');
const statementRoutes = require('./routes/statements');
const clientMailRoutes = require('./routes/clientMail');
const activityRoutes = require('./routes/activity');
const referralRoutes = require('./routes/referrals');
const followupRoutes = require('./routes/followup');
const path = require('path');

// Import models for initialization
const Settings = require('./models/Settings');

// Import notification service
const { sendOutstandingNotification, monthlyRecipients } = require('./services/outstandingNotification');
const { sendDailyTeamReports, sendWeeklyTeamReport } = require('./services/teamReportNotification');
const { sendLowRoyaltyReport } = require('./services/lowRoyaltyNotification');

const app = express();

// Connect to MongoDB
connectDB();

// Middleware
app.use(cors({
  origin: process.env.NODE_ENV === 'production'
    ? ['https://billing.musicrightsmanagement.in', 'https://mrm-billing.vercel.app']
    : true
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logging middleware (development)
if (process.env.NODE_ENV !== 'production') {
  app.use((req, res, next) => {
    console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
    next();
  });
}

// Every API request runs as one company (X-Company header; MRM when absent).
app.use('/api', companyMiddleware);

// The companies a signed-in user can switch between.
app.get('/api/companies', (req, res) => {
  res.json(COMPANY_KEYS.map((key) => ({
    key,
    name: COMPANIES[key].name,
    shortName: COMPANIES[key].shortName,
  })));
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/royalty-accounting', royaltyAccountingRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/client-mail', clientMailRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/referrals', referralRoutes);
// Money Follow Up (collections workspace): reads MRM + Kangabeats, writes only its own database.
app.use('/api/followup', followupRoutes);

// The logo in client mail signatures (mail clients block inline data: images).
app.get('/mail-assets/mrm-logo.png', (req, res) => {
  res.set('Cache-Control', 'public, max-age=604800');
  res.sendFile(path.join(__dirname, 'assets/mrm-mail-logo.png'));
});

// Public statement pages linked from the outstanding email (HMAC-guarded, no JWT)
app.use('/statements', companyMiddleware, statementRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development'
  });
});

// Manual trigger for outstanding notification email (for testing)
app.post('/api/trigger-outstanding-email', async (req, res) => {
  // The outstanding mail goes to MRM's recipients - never send another
  // company's figures to them.
  if (!req.company.scheduledMail) {
    return res.status(403).json({ success: false, message: `Scheduled mail is not set up for ${req.company.name}.` });
  }
  try {
    await sendOutstandingNotification();
    res.json({ success: true, message: 'Outstanding notification email sent' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Initialize default settings on startup
const initializeApp = async () => {
  try {
    // Every company gets its own default settings (FY, rates, ...).
    for (const key of COMPANY_KEYS) {
      await runWithCompany(key, () => Settings.initializeDefaults());
    }
    console.log('Default settings initialized');
  } catch (error) {
    console.error('Error initializing settings:', error);
  }
};

// Error handling middleware
app.use((err, req, res, next) => {
  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ message: 'Invalid token' });
  }
  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({ message: 'Token expired' });
  }

  console.error('Error:', err.stack);
  res.status(500).json({
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'production' ? {} : err.message
  });
});

// Handle 404
app.use((req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

const PORT = process.env.PORT || 5001;

app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  await initializeApp();

  // Schedule daily outstanding email at 7:00 PM IST
  cron.schedule('0 19 * * *', () => {
    console.log('Running daily outstanding notification...');
    sendOutstandingNotification();
  }, { timezone: 'Asia/Kolkata' });
  console.log('Outstanding notification scheduled daily at 7:00 PM IST');

  // Outstanding report to the managers — monthly, on the 1st at 10:00 AM IST
  cron.schedule('0 10 1 * *', () => {
    console.log('Running monthly outstanding notification...');
    sendOutstandingNotification({ to: monthlyRecipients });
  }, { timezone: 'Asia/Kolkata' });
  console.log('Monthly outstanding notification scheduled on the 1st at 10:00 AM IST');

  // Each team member's own work report — daily at 8:00 PM IST
  cron.schedule('0 20 * * *', () => {
    console.log('Running daily work reports...');
    sendDailyTeamReports();
  }, { timezone: 'Asia/Kolkata' });
  console.log('Daily work reports scheduled at 8:00 PM IST');

  // Weekly work tracker for the managers — Mondays at 9:30 AM IST, last Mon–Sun
  cron.schedule('30 9 * * 1', () => {
    console.log('Running weekly work tracker...');
    sendWeeklyTeamReport();
  }, { timezone: 'Asia/Kolkata' });
  console.log('Weekly work tracker scheduled Mondays at 9:30 AM IST');

  // Low Royalty Report — monthly, on the 19th at 9:00 AM IST
  cron.schedule('0 9 19 * *', () => {
    console.log('Running monthly Low Royalty Report...');
    sendLowRoyaltyReport();
  }, { timezone: 'Asia/Kolkata' });
  console.log('Low Royalty Report scheduled monthly on the 19th at 9:00 AM IST');

  // Money Follow Up morning mail — Mon to Sat at 9:30 AM IST, only if switched on in its Settings
  cron.schedule('30 9 * * 1-6', () => {
    require('./followup/morningMail').sendMorningMail()
      .then((r) => console.log('Follow-up morning mail:', r.sent ? `sent to ${r.to.join(', ')}` : r.reason))
      .catch((error) => console.error('Follow-up morning mail failed:', error.message));
  }, { timezone: 'Asia/Kolkata' });
});

module.exports = app;
