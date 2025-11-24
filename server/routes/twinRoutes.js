const express = require('express');
const { loginUser, registerUser, getLiveTwinData, getHistoryData, getAlerts, getAnalytics, getHistoryRange, getDailyAnalytics, getEmailLogs, notify, getAlertsFiltered, getActiveAlerts, getDetailedAnalytics, predict, savePrediction } = require('../controllers/twinController');
const protect = require('../middleware/auth'); // JWT Middleware

const router = express.Router();

// --- AUTHENTICATION ROUTES (UNPROTECTED) ---
// POST /api/auth/register
router.post('/auth/register', registerUser);

// POST /api/auth/login 
router.post('/auth/login', loginUser);

// Proxy /predict to FastAPI (unprotected)
router.post('/predict', predict);

// --- DIGITAL TWIN DATA ROUTES (PROTECTED by JWT) ---

// GET /api/twin/live (Requires valid JWT)
// Retrieves live data for the user specified in the token.
router.get('/twin/live', protect, getLiveTwinData); 

// GET /api/twin/history/:vitalName (Requires valid JWT)
// Retrieves historical data for the user specified in the token.
router.get('/twin/history/:vitalName', protect, getHistoryData);

// GET /api/alerts (Requires valid JWT)
// Query params: page, limit
router.get('/alerts', protect, getAlerts);
// GET /api/alerts/filter - filter by date/vital/level
router.get('/alerts/filter', protect, getAlertsFiltered);
// GET /api/alerts/active - active alerts
router.get('/alerts/active', protect, getActiveAlerts);
// Back-compat routes: some clients call under /api/twin/alerts/...
// Provide aliases so both paths work.
router.get('/twin/alerts', protect, getAlerts);
router.get('/twin/alerts/filter', protect, getAlertsFiltered);
router.get('/twin/alerts/active', protect, getActiveAlerts);

// GET /api/analytics
router.get('/analytics', protect, getAnalytics);

// History for a date range
router.get('/twin/history-range', protect, getHistoryRange);

// POST /api/twin/prediction - accept ML prediction results from frontend
router.post('/twin/prediction', protect, savePrediction);

// Daily analytics
router.get('/analytics/daily', protect, getDailyAnalytics);
// Detailed analytics per day for last N days
router.get('/analytics/detailed', protect, getDetailedAnalytics);

// Email logs (admin/ops)
router.get('/email-log', protect, getEmailLogs);

// Send custom notification (protected)
router.post('/notify', protect, notify);

module.exports = router;
