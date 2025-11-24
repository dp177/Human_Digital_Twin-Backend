const TwinState = require('../models/TwinState');
const User = require('../models/User');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const MAX_HISTORY = 50;
let globalActiveAlerts = []; 
const Alert = require('../models/Alert');
const { sendMail } = require('../utils/mailer');
// cooldowns and settings for alert throttling
const ALERT_COOLDOWN_MS = 60 * 1000; // 1 minute cooldown per user+vital
const alertCooldowns = {}; // mapping userId -> { vital: lastTs }

// Backend ML proxy disabled: all ML /predict requests should come from the frontend.
// Removed axios and FASTAPI_URL to avoid backend-origin ML calls.

// --- JWT GENERATION UTILITY ---
const generateToken = (userId, role) => {
    return jwt.sign({ userId, role }, process.env.JWT_SECRET, {
        expiresIn: '7d', 
    });
};

// --- INITIALIZATION LOGIC ---

const initializeDemoData = async () => {
    try {
        if (!await TwinState.findOne({ userId: 'user_A_123' })) {
            await TwinState.create({
                userId: 'user_A_123', username: 'patient_A', role: 'patient',
                heartRate: { current: 75, threshold: 100 },
                oxygen: { current: 98, threshold: 92 },
                bloodPressure: { current: '120/80', threshold: '160/100' },
                respiratoryRate: { current: 16, threshold: 20 },
                bodyTemperature: { current: 37.0, threshold: 38.0 }
            });
            console.log('Demo Patient A initialized.');
        }
        if (!await TwinState.findOne({ userId: 'user_B_456' })) {
            await TwinState.create({
                userId: 'user_B_456', username: 'patient_B', role: 'patient',
                heartRate: { current: 110, threshold: 100 },
                oxygen: { current: 90, threshold: 92 },
                bloodPressure: { current: '140/95', threshold: '160/100' },
                respiratoryRate: { current: 18, threshold: 20 },
                bodyTemperature: { current: 37.2, threshold: 38.0 }
            });
            console.log('Demo Patient B initialized.');
        }
    } catch (error) {
        console.error("Error initializing demo data:", error);
    }
};

// --- ALERT & RISK MITIGATION LOGIC ---

const checkAlerts = (twinState) => {
    let userAlerts = [];
    // ALERT 1: Heart Rate (upper thresholds)
    try {
        const hrCur = Number(twinState.heartRate.current);
        const hrThr = Number(twinState.heartRate.threshold);
        if (!isNaN(hrCur) && !isNaN(hrThr)) {
            if (hrCur > hrThr) {
                userAlerts.push({ vital: 'heartRate', level: 'CRITICAL', message: `CRITICAL: HR at ${hrCur}. Immediate review!`, mitigation: 'Seek urgent medical advice.', timestamp: new Date(), userId: twinState.userId });
            } else if (hrCur > Math.max(90, Math.round(hrThr * 0.9))) {
                userAlerts.push({ vital: 'heartRate', level: 'CAUTION', message: `Elevated Heart Rate trend detected (${hrCur} BPM).`, mitigation: 'Check hydration and rest for 15 minutes.', timestamp: new Date(), userId: twinState.userId });
            }
        }
    } catch (e) { /* ignore parsing issues */ }

    // ALERT 2: Oxygen Saturation (lower threshold)
    try {
        const oxCur = Number(twinState.oxygen.current);
        const oxThr = Number(twinState.oxygen.threshold);
        if (!isNaN(oxCur) && !isNaN(oxThr)) {
            if (oxCur < oxThr) {
                userAlerts.push({ vital: 'oxygen', level: 'CRITICAL', message: `SPO2 drop to ${oxCur}%. Emergency!`, mitigation: 'Seek emergency medical attention. Sit upright.', timestamp: new Date(), userId: twinState.userId });
            }
        }
    } catch (e) { }

    // (activity tracking removed)

    // ALERT 4: Blood Pressure - handle systolic/diastolic thresholds (threshold stored as 'sys/dia')
    try {
        const bpCur = twinState.bloodPressure.current; // string like '120/80' expected
        const bpThr = twinState.bloodPressure.threshold; // string like '160/100'
        if (typeof bpCur === 'string' && bpCur.includes('/') && bpThr && typeof bpThr === 'string' && bpThr.includes('/')) {
            const [sysCurStr, diaCurStr] = bpCur.split('/');
            const [sysThrStr, diaThrStr] = bpThr.split('/');
            const sysCur = Number(sysCurStr); const diaCur = Number(diaCurStr);
            const sysThr = Number(sysThrStr); const diaThr = Number(diaThrStr);
            if (!isNaN(sysCur) && !isNaN(diaCur) && !isNaN(sysThr) && !isNaN(diaThr)) {
                // critical if either exceeds threshold
                if (sysCur > sysThr || diaCur > diaThr) {
                    userAlerts.push({ vital: 'bloodPressure', level: 'CRITICAL', message: `High blood pressure ${sysCur}/${diaCur} mmHg exceeds threshold ${sysThr}/${diaThr}.`, mitigation: 'Consult clinician; consider rest and monitor.', timestamp: new Date(), userId: twinState.userId });
                } else if (sysCur > Math.round(sysThr * 0.9) || diaCur > Math.round(diaThr * 0.9)) {
                    userAlerts.push({ vital: 'bloodPressure', level: 'CAUTION', message: `Elevated blood pressure ${sysCur}/${diaCur} mmHg.`, mitigation: 'Monitor diet and activity; retest in 30 minutes.', timestamp: new Date(), userId: twinState.userId });
                }
            }
        }
    } catch (e) { }
    
    return userAlerts;
};

// --- DATA SIMULATION & SOCKET EMISSION CORE ---

const startTwinSimulation = (io) => {
    // helper: simple random walk around previous value
    const randomWalk = (prev, minStep = -3, maxStep = 3, minVal = null, maxVal = null) => {
        const step = Math.random() * (maxStep - minStep) + minStep;
        let next = Number(prev) + step;
        if (minVal !== null) next = Math.max(next, minVal);
        if (maxVal !== null) next = Math.min(next, maxVal);
        return Math.round(next);
    };

    // sometimes force crossing threshold for testing
    const forceCross = (threshold, direction = 'above', amount = 5) => {
        if (direction === 'above') return Number(threshold) + Math.ceil(Math.random() * amount);
        return Number(threshold) - Math.ceil(Math.random() * amount);
    };

    // run more frequently so frontend gets quick updates
    setInterval(async () => {
        const now = new Date();
        globalActiveAlerts = [];

        const allUsers = await TwinState.find({});

        for (const twinState of allUsers) {
            let isModified = false;

            // ensure current values exist
            twinState.heartRate.current = twinState.heartRate.current ?? twinState.heartRate.threshold ?? 70;
            twinState.oxygen.current = twinState.oxygen.current ?? twinState.oxygen.threshold ?? 98;
            twinState.respiratoryRate = twinState.respiratoryRate || {};
            twinState.respiratoryRate.current = twinState.respiratoryRate.current ?? twinState.respiratoryRate.threshold ?? 16;
            twinState.bodyTemperature = twinState.bodyTemperature || {};
            twinState.bodyTemperature.current = twinState.bodyTemperature.current ?? twinState.bodyTemperature.threshold ?? 37.0;
            // activity removed
            // parse blood pressure as systolic/diastolic numbers
            let [sys, dia] = (typeof twinState.bloodPressure.current === 'string' ? twinState.bloodPressure.current.split('/') : [null, null]);
            sys = Number(sys) || 120; dia = Number(dia) || 80;

            // --- Improved realistic simulation: mostly-normal with occasional short bursts (2-3 ticks)
            // maintain per-twin simulation state to coordinate bursts
            twinState.__sim = twinState.__sim || {};
            const sim = twinState.__sim;
            sim.bursts = sim.bursts || {}; // map vital -> { remaining, direction }

            const maybeStartBurst = (vital, startProb, preferDirection = 'above') => {
                if (sim.bursts[vital] && sim.bursts[vital].remaining > 0) return; // already in burst
                if (Math.random() < startProb) {
                    const len = 2 + (Math.random() < 0.5 ? 0 : 1); // 2 or 3 ticks
                    const direction = Math.random() < 0.7 ? preferDirection : (preferDirection === 'above' ? 'below' : 'above');
                    sim.bursts[vital] = { remaining: len, direction };
                }
            };

            const applyBurstOrNormal = (vital, applyBurstFn, normalFn) => {
                const b = sim.bursts[vital];
                if (b && b.remaining > 0) {
                    applyBurstFn(b.direction);
                    b.remaining -= 1;
                    if (b.remaining <= 0) delete sim.bursts[vital];
                } else {
                    normalFn();
                }
            };

            // Heart rate: gentle baseline random walk; rare bursts of 2-3 spikes
            maybeStartBurst('heartRate', 0.02, 'above');
            applyBurstOrNormal('heartRate', (direction) => {
                if (direction === 'above') twinState.heartRate.current = forceCross(twinState.heartRate.threshold, 'above', 10 + Math.ceil(Math.random() * 10));
                else twinState.heartRate.current = Math.max(40, forceCross(twinState.heartRate.threshold, 'below', 6 + Math.ceil(Math.random() * 6)));
            }, () => {
                twinState.heartRate.current = randomWalk(twinState.heartRate.current, -2, 2, 40, 180);
            });

            // Oxygen: stable baseline, rare short dips
            maybeStartBurst('oxygen', 0.015, 'below');
            applyBurstOrNormal('oxygen', (direction) => {
                if (direction === 'below') twinState.oxygen.current = forceCross(twinState.oxygen.threshold, 'below', 4 + Math.ceil(Math.random() * 4));
                else twinState.oxygen.current = randomWalk(twinState.oxygen.current, -1, 1, 85, 100);
            }, () => {
                twinState.oxygen.current = randomWalk(twinState.oxygen.current, -1, 1, 85, 100);
            });

            // Respiratory rate: mostly stable with occasional 2-3 tick transients
            maybeStartBurst('respiratoryRate', 0.01, 'above');
            applyBurstOrNormal('respiratoryRate', (direction) => {
                if (direction === 'above') twinState.respiratoryRate.current = Math.max(8, Math.min(40, twinState.respiratoryRate.current + (2 + Math.round(Math.random() * 2))));
                else twinState.respiratoryRate.current = Math.max(8, Math.min(40, twinState.respiratoryRate.current - (1 + Math.round(Math.random() * 1))));
            }, () => {
                twinState.respiratoryRate.current = Math.max(8, Math.min(40, twinState.respiratoryRate.current + Math.round((Math.random() * 2) - 1)));
            });

            // Body temperature: subtle baseline, very rare short fevers
            maybeStartBurst('bodyTemperature', 0.008, 'above');
            applyBurstOrNormal('bodyTemperature', (direction) => {
                if (direction === 'above') twinState.bodyTemperature.current = Math.round((twinState.bodyTemperature.current + (0.6 + (Math.random() * 0.6))) * 10) / 10;
                else twinState.bodyTemperature.current = Math.round((twinState.bodyTemperature.current - (0.3 + (Math.random() * 0.3))) * 10) / 10;
            }, () => {
                twinState.bodyTemperature.current = Math.round((twinState.bodyTemperature.current + ((Math.random() * 0.12) - 0.06)) * 10) / 10;
            });

            // Blood pressure: occasional short transients
            maybeStartBurst('bloodPressure', 0.01, 'above');
            applyBurstOrNormal('bloodPressure', (direction) => {
                if (direction === 'above') { sys += 8 + Math.round(Math.random() * 8); dia += 4 + Math.round(Math.random() * 4); }
                else { sys = Math.max(90, sys - (6 + Math.round(Math.random() * 4))); dia = Math.max(50, dia - (3 + Math.round(Math.random() * 3))); }
            }, () => {
                sys = Math.max(90, Math.min(200, sys + Math.round((Math.random() * 4) - 2)));
                dia = Math.max(50, Math.min(130, dia + Math.round((Math.random() * 3) - 1)));
            });
            twinState.bloodPressure.current = `${sys}/${dia}`;

            isModified = true;

            // 2. UPDATE HISTORY (PAST DATA)
            ['heartRate', 'oxygen', 'bloodPressure', 'respiratoryRate', 'bodyTemperature'].forEach(vitalKey => {
                const vital = twinState[vitalKey];
                // store numeric values where possible; bloodPressure as string
                vital.history.push({ time: now, value: vital.current });
                if (vital.history.length > MAX_HISTORY) vital.history.shift();
            });

            // 3. COMPUTE DERIVED FEATURES LOCALLY (no ML call from backend)
            let userAlerts = [];
            try {
                // parse blood pressure numbers
                const [sysStr, diaStr] = ('' + twinState.bloodPressure.current).split('/');
                const SystolicBP = Number(sysStr) || 120;
                const DiastolicBP = Number(diaStr) || 80;

                const Weight = twinState.weight || 70; // fallback
                const Height = twinState.height || 1.75; // fallback

                const Derived_MAP = (SystolicBP + 2 * DiastolicBP) / 3;
                const Derived_BMI = Weight / (Height * Height);
                const Derived_HRV = (Math.random() * 0.07) + 0.05;

                // Attach derived to twinState so frontend receives them
                twinState.derived = twinState.derived || {};
                twinState.derived.Derived_MAP = Derived_MAP;
                twinState.derived.Derived_BMI = Derived_BMI;
                twinState.derived.Derived_HRV = Derived_HRV;

                // Backend will NOT call external ML service; frontend will call the deployed ML endpoint directly.
                userAlerts = [];
            } catch (err) {
                console.error('Derived computation error for user', twinState.userId, err?.message || err);
                userAlerts = [];
            }

            // We'll only add to the globalActiveAlerts the alerts we actually persist (and respect per-user cap)
            const createdAlertsForUser = [];

            // persist new alerts and notify with cooldown to avoid flooding
            for (const a of userAlerts) {
                try {
                    // initialize cooldowns structure
                    alertCooldowns[a.userId] = alertCooldowns[a.userId] || {};
                    const nowMs = Date.now();
                    const lastTs = alertCooldowns[a.userId][a.vital] || 0;

                    const existing = await Alert.findOne({ userId: a.userId, vital: a.vital, active: true });
                    if (existing) {
                        // already an active alert for this vital; skip
                        continue;
                    }

                    // check per-user active alert cap (max 4)
                    const activeCountForUser = await Alert.countDocuments({ userId: a.userId, active: true });
                    if (activeCountForUser >= 4) {
                        // skip creating additional alerts for this user to avoid unbounded growth
                        // update cooldown to avoid repeated checks overwhelming logs
                        alertCooldowns[a.userId][a.vital] = nowMs;
                        continue;
                    }

                    // if within cooldown window, skip creating a new alert
                    if (nowMs - lastTs < ALERT_COOLDOWN_MS) {
                        // suppressed by cooldown
                        alertCooldowns[a.userId][a.vital] = lastTs; // no-op but keep structure
                        continue;
                    }

                    const created = await Alert.create({ userId: a.userId, vital: a.vital, level: a.level, message: a.message, mitigation: a.mitigation, timestamp: a.timestamp, active: true });
                    // do not log every persist to console (removed noisy console.log)
                    alertCooldowns[a.userId][a.vital] = nowMs;
                    createdAlertsForUser.push(created);

                    if (a.level === 'CRITICAL') {
                        const user = await User.findOne({ username: twinState.username });
                        if (user && user.email) {
                            try {
                                // delegate to mailer utility (nodemailer) which will handle configuration
                                await sendMail({ to: user.email, subject: `CRITICAL Alert: ${a.vital}`, text: `${a.message}\nMitigation: ${a.mitigation}` });
                            } catch (mailErr) {
                                console.error('Error sending email for critical alert:', mailErr);
                            }
                        }
                    }
                } catch (err) {
                    console.error('Error persisting/sending alert:', err);
                }
            }

            // append created alerts for this user to the global list (keeps only actually persisted alerts)
            if (createdAlertsForUser.length) globalActiveAlerts.push(...createdAlertsForUser);

            // Resolve alerts that are no longer active for this user
            try {
                const activeAlerts = await Alert.find({ userId: twinState.userId, active: true });
                for (const act of activeAlerts) {
                    const vitalKey = act.vital;
                    const currentVal = twinState[vitalKey] && twinState[vitalKey].current;
                    const thresholdVal = twinState[vitalKey] && twinState[vitalKey].threshold;
                    if (currentVal !== undefined && thresholdVal !== undefined) {
                        let stillBreached = false;
                        if (vitalKey === 'heartRate') {
                            stillBreached = Number(currentVal) > Number(thresholdVal);
                        } else if (vitalKey === 'oxygen') {
                            stillBreached = Number(currentVal) < Number(thresholdVal);
                        } else if (vitalKey === 'bloodPressure') {
                            // parse both current and threshold
                            try {
                                const [curSys, curDia] = ('' + currentVal).split('/').map(Number);
                                const [thrSys, thrDia] = ('' + thresholdVal).split('/').map(Number);
                                if (!isNaN(curSys) && !isNaN(curDia) && !isNaN(thrSys) && !isNaN(thrDia)) {
                                    stillBreached = (curSys > thrSys) || (curDia > thrDia);
                                }
                            } catch (e) { stillBreached = false; }
                        }

                        if (!stillBreached) {
                            try {
                                act.active = false;
                                act.resolvedAt = new Date();
                                await act.save();
                            } catch (actErr) {
                                const VersionError = require('mongoose').Error.VersionError;
                                if (actErr instanceof VersionError) {
                                    try {
                                        await Alert.findByIdAndUpdate(act._id, { active: false, resolvedAt: new Date() });
                                    } catch (innerActErr) {
                                        console.error('Failed fallback update for alert:', innerActErr);
                                    }
                                } else {
                                    console.error('Error saving alert resolution:', actErr);
                                }
                            }
                        }
                    }
                }
            } catch (err) {
                console.error('Error resolving alerts:', err);
            }

            // 4. SAVE TO DB & BROADCAST
            if (isModified) {
                twinState.lastUpdated = now;
                try {
                    await twinState.save();
                } catch (saveErr) {
                    // Handle mongoose VersionError by refetching and applying updates atomically
                    const VersionError = require('mongoose').Error.VersionError;
                    if (saveErr instanceof VersionError) {
                        try {
                            const fresh = await TwinState.findById(twinState._id).lean();
                            if (fresh) {
                                // build update document from current twinState fields we modified
                                const update = {
                                    heartRate: twinState.heartRate,
                                    oxygen: twinState.oxygen,
                                    bloodPressure: twinState.bloodPressure,
                                    derived: twinState.derived,
                                    lastUpdated: twinState.lastUpdated
                                };
                                await TwinState.findByIdAndUpdate(twinState._id, update, { new: true });
                            } else {
                                console.warn('TwinState disappeared before save, skipping update for', twinState._id);
                            }
                        } catch (inner) {
                            console.error('Failed fallback update after VersionError:', inner);
                        }
                    } else {
                        console.error('Failed saving twinState:', saveErr);
                    }
                }
            }

            // Real-Time Broadcast: Scoped to the individual user
            io.to(twinState.userId).emit('twinStateUpdate', twinState);
            // also send per-user alerts so frontends in that room can update quickly
            if (userAlerts && userAlerts.length) io.to(twinState.userId).emit('alertsUpdate', userAlerts);
        }

        // Broadcast aggregated active alerts globally (useful for admin views)
        io.emit('alertsUpdate', globalActiveAlerts);
    }, 2000);
};


// --- EXPRESS ROUTE HANDLERS ---

// POST /api/auth/register
// Expected body: { username, password, email? }
const registerUser = async (req, res) => {
    const { username, password, email } = req.body;
    if (!username || !password || !email) return res.status(400).json({ success: false, message: 'username, password and email are required.' });

    // Basic server-side validation
    if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ success: false, message: 'Password must be at least 8 characters.' });
    const emailRegex = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
    if (!emailRegex.test(email)) return res.status(400).json({ success: false, message: 'Invalid email address.' });

    try {
        // Check uniqueness for username and email
        const [usernameExists, emailExists] = await Promise.all([
            User.findOne({ username }),
            User.findOne({ email })
        ]);
        if (usernameExists) return res.status(409).json({ success: false, message: 'Username already taken.' });
        if (emailExists) return res.status(409).json({ success: false, message: 'Email already registered.' });

        // generate a stable userId
        const userId = `${username}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`;

        // Create user with userId
        const user = await User.create({ userId, username, password, email });

        // create TwinState for this user
            const twin = await TwinState.create({
                userId,
                username,
                role: user.role,
                heartRate: { current: 70, threshold: 100 },
                oxygen: { current: 98, threshold: 92 },
                bloodPressure: { current: '120/80', threshold: '160/100' },
                respiratoryRate: { current: 16, threshold: 20 },
                bodyTemperature: { current: 37.0, threshold: 38.0 }
            });

        const token = generateToken(twin.userId, user.role);
        res.status(201).json({ success: true, userId: twin.userId, username: user.username, role: user.role, token });
    } catch (err) {
        console.error('Register error:', err);
        // handle duplicate key errors gracefully
        if (err.code === 11000) {
            return res.status(409).json({ success: false, message: 'Duplicate value detected.' });
        }
        res.status(500).json({ success: false, message: 'Server error.' });
    }
};

// POST /api/auth/login
// Expected body: { username, password }

const loginUser = async (req, res) => {
    const { identifier, password } = req.body; // identifier can be username or email
    if (!identifier || !password) return res.status(400).json({ success: false, message: 'identifier and password are required.' });

    try {
        const user = await User.findOne({ $or: [{ username: identifier }, { email: identifier }] });
        if (!user) return res.status(401).json({ success: false, message: 'Invalid credentials.' });

        const isMatch = await user.matchPassword(password);
        if (!isMatch) return res.status(401).json({ success: false, message: 'Invalid credentials.' });

        // Find corresponding TwinState (use the actual user.username)
        const username = user.username;
        let twin = await TwinState.findOne({ username });
        if (!twin) {
            // create one if missing
            const userId = `${username}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`;
            twin = await TwinState.create({
                userId,
                username,
                role: user.role,
                heartRate: { current: 70, threshold: 100 },
                oxygen: { current: 98, threshold: 92 },
                bloodPressure: { current: '120/80', threshold: '160/100' },
                respiratoryRate: { current: 16, threshold: 20 },
                bodyTemperature: { current: 37.0, threshold: 38.0 }
            });
        }

        const token = generateToken(twin.userId, user.role);
        res.json({ success: true, userId: twin.userId, username: user.username, role: user.role, token });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ success: false, message: 'Server error.' });
    }
};

// GET /api/twin/live 
const getLiveTwinData = async (req, res) => {
    // User ID is securely taken from the validated token payload
    const userId = req.user.userId; 
    
    const twinState = await TwinState.findOne({ userId }).select('-history');
    
    if (twinState) {
        res.json(twinState);
    } else {
        res.status(404).send({ message: 'Live data not found.' });
    }
};

// GET /api/twin/history/:vitalName
const getHistoryData = async (req, res) => {
    const userId = req.user.userId; // User ID from the token
    const { vitalName } = req.params;
    
    const twinState = await TwinState.findOne({ userId });
    
    if (twinState && twinState[vitalName] && twinState[vitalName].history) {
        res.json(twinState[vitalName].history); 
    } else {
        res.status(404).send({ message: 'History data not found.' });
    }
};

// GET /api/alerts?page=1&limit=20
const getAlerts = async (req, res) => {
    const userId = req.user.userId;
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 20;
    const skip = (page - 1) * limit;

    const [total, items] = await Promise.all([
        Alert.countDocuments({ userId }),
        Alert.find({ userId }).sort({ timestamp: -1 }).skip(skip).limit(limit)
    ]);

    res.json({ total, page, limit, items });
};

// GET /api/alerts/filter?from=YYYY-MM-DD&to=YYYY-MM-DD&vital=heartRate&level=CRITICAL
const getAlertsFiltered = async (req, res) => {
    const userId = req.user.userId;
    const { from, to, vital, level } = req.query;
    const q = { userId };
    if (from || to) {
        const start = from ? new Date(from) : new Date(0);
        const end = to ? new Date(to) : new Date(); end.setHours(23,59,59,999);
        q.timestamp = { $gte: start, $lte: end };
    }
    if (vital) q.vital = vital;
    if (level) q.level = level;

    const items = await Alert.find(q).sort({ timestamp: -1 });
    res.json({ total: items.length, items });
};

// GET /api/alerts/active - list currently active alerts for the user
const getActiveAlerts = async (req, res) => {
    const userId = req.user.userId;
    const items = await Alert.find({ userId, active: true }).sort({ timestamp: -1 });
    res.json({ total: items.length, items });
};

// GET /api/analytics/detailed?days=7
const getDetailedAnalytics = async (req, res) => {
    const userId = req.user.userId;
    const days = parseInt(req.query.days, 10) || 7;
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days-1));
    start.setHours(0,0,0,0);

    // group alerts by day, vital, level
    const pipeline = [
        { $match: { userId, timestamp: { $gte: start, $lte: now } } },
        { $project: { day: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } }, vital: '$vital', level: '$level' } },
        { $group: { _id: { day: '$day', vital: '$vital', level: '$level' }, count: { $sum: 1 } } },
        { $sort: { '_id.day': 1 } }
    ];
    const results = await Alert.aggregate(pipeline);

    // build structure: days -> vitals -> levels
    const out = {};
    for (const r of results) {
        const day = r._id.day;
        const vital = r._id.vital;
        const level = r._id.level;
        out[day] = out[day] || {};
        out[day][vital] = out[day][vital] || {};
        out[day][vital][level] = r.count;
    }

    // also return total active alerts
    const activeCount = await Alert.countDocuments({ userId, active: true });

    res.json({ start: start.toISOString().slice(0,10), days, activeCount, data: out });
};

// GET /api/analytics
const getAnalytics = async (req, res) => {
    const userId = req.user.userId;
    // Count alerts grouped by vital and level
    const pipeline = [
        { $match: { userId } },
        { $group: { _id: { vital: '$vital', level: '$level' }, count: { $sum: 1 } } }
    ];
    const results = await Alert.aggregate(pipeline);
    // reshape
    const summary = {};
    for (const r of results) {
        if (!summary[r._id.vital]) summary[r._id.vital] = {};
        summary[r._id.vital][r._id.level] = r.count;
    }
    res.json({ summary });
};

// GET /api/twin/history-range?from=YYYY-MM-DD&to=YYYY-MM-DD
const getHistoryRange = async (req, res) => {
    const userId = req.user.userId;
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ message: 'from and to required (YYYY-MM-DD)' });

    const twin = await TwinState.findOne({ userId });
    if (!twin) return res.status(404).json({ message: 'Twin not found' });

    const start = new Date(from);
    const end = new Date(to);
    end.setHours(23,59,59,999);

    const result = {};
    ['heartRate','oxygen','bloodPressure','respiratoryRate','bodyTemperature'].forEach(key => {
        result[key] = (twin[key].history || []).filter(h => {
            const t = new Date(h.time);
            return t >= start && t <= end;
        });
    });

    res.json({ from, to, result });
};

// GET /api/analytics/daily?date=YYYY-MM-DD
const getDailyAnalytics = async (req, res) => {
    const userId = req.user.userId;
    const { date } = req.query;
    if (!date) return res.status(400).json({ message: 'date required' });
    const start = new Date(date);
    const end = new Date(date); end.setHours(23,59,59,999);

    // Count alerts in day grouped by vital and level
    const results = await Alert.aggregate([
        { $match: { userId, timestamp: { $gte: start, $lte: end } } },
        { $group: { _id: { vital: '$vital', level: '$level' }, count: { $sum: 1 } } }
    ]);

    const summary = {};
    for (const r of results) {
        if (!summary[r._id.vital]) summary[r._id.vital] = {};
        summary[r._id.vital][r._id.level] = r.count;
    }
    res.json({ date, summary });
};

// GET /api/email-log?page=1&limit=20
const getEmailLogs = async (req, res) => {
    const page = parseInt(req.query.page,10) || 1; const limit = parseInt(req.query.limit,10) || 20; const skip = (page-1)*limit;
    const EmailLog = require('../models/EmailLog');
    const [total, items] = await Promise.all([
        EmailLog.countDocuments({}),
        EmailLog.find({}).sort({ sentAt: -1 }).skip(skip).limit(limit)
    ]);
    res.json({ total, page, limit, items });
};

// POST /api/notify  (protected) body: { to, subject, text, html }
const notify = async (req, res) => {
    const { to, subject, text, html } = req.body;
    if (!to || !subject) return res.status(400).json({ message: 'to and subject required' });
    try {
        const result = await sendMail({ to, subject, text, html });
        res.json({ success: true, info: result });
    } catch (err) {
        console.error('Notify error', err);
        res.status(500).json({ success: false, message: 'Send failed' });
    }
};

const predict = async (req, res) => {
    // Backend-side predict/proxy is intentionally disabled to enforce
    // that ML predictions are requested directly from the frontend
    // (so the client talks to the deployed FastAPI at
    // https://human-digital-twin-api.onrender.com/predict).
    res.status(501).json({
        error: 'Backend predict disabled. Call the deployed ML endpoint directly from the frontend at https://human-digital-twin-api.onrender.com/predict'
    });
};

// POST /api/twin/prediction
// Body: { Predicted_Risk_Category?: string, alerts?: [{ vital, level, message, mitigation, timestamp }], Derived_MAP?, Derived_BMI?, Derived_HRV? }
const savePrediction = async (req, res) => {
    const userId = req.user.userId;
    const io = req.app.get('io');
    const payload = req.body || {};
        // Validate payload shape minimally
        if (payload.Derived_MAP !== undefined && isNaN(Number(payload.Derived_MAP))) return res.status(400).json({ message: 'Derived_MAP must be a number' });
        if (payload.Derived_BMI !== undefined && isNaN(Number(payload.Derived_BMI))) return res.status(400).json({ message: 'Derived_BMI must be a number' });
        if (payload.Derived_HRV !== undefined && isNaN(Number(payload.Derived_HRV))) return res.status(400).json({ message: 'Derived_HRV must be a number' });
        if (payload.alerts !== undefined && !Array.isArray(payload.alerts)) return res.status(400).json({ message: 'alerts must be an array' });
    try {
        const twin = await TwinState.findOne({ userId });
        if (!twin) return res.status(404).json({ message: 'Twin not found' });

        // Attach derived metrics if provided
        const now = new Date();
        twin.derived = twin.derived || {};
        const { Derived_MAP, Derived_BMI, Derived_HRV } = payload;
        if (Derived_MAP !== undefined) twin.derived.Derived_MAP = Number(Derived_MAP);
        if (Derived_BMI !== undefined) twin.derived.Derived_BMI = Number(Derived_BMI);
        if (Derived_HRV !== undefined) twin.derived.Derived_HRV = Number(Derived_HRV);

        // push to derived.history for graphing
        twin.derived.history = twin.derived.history || [];
        twin.derived.history.push({ time: now, value: { Derived_MAP: twin.derived.Derived_MAP, Derived_BMI: twin.derived.Derived_BMI, Derived_HRV: twin.derived.Derived_HRV } });
        if (twin.derived.history.length > MAX_HISTORY) twin.derived.history.shift();

        // Prepare structures for atomic updates (we'll merge extra pushes below)
        const extraPushes = {}; // may hold per-vital history pushes and prediction snapshot
        const extraSets = {};

        // Persist predictive alerts passed from ML
        const incomingAlerts = Array.isArray(payload.alerts) ? payload.alerts : [];
        const createdAlerts = [];
        // If the ML returned a high/critical risk category, create a CRITICAL predictive alert
        try {
            const riskCat = (payload.Predicted_Risk_Category || payload.predicted_category || '').toString();
            if (riskCat && /high|critical|severe/i.test(riskCat)) {
                // Build a snapshot of current vital values to persist alongside the alert
                const snapshot = {
                    time: now,
                    values: {
                        heartRate: twin.heartRate?.current,
                        oxygen: twin.oxygen?.current,
                        bloodPressure: twin.bloodPressure?.current,
                        respiratoryRate: twin.respiratoryRate?.current,
                        bodyTemperature: twin.bodyTemperature?.current,
                        derived: {
                            Derived_MAP: twin.derived?.Derived_MAP,
                            Derived_BMI: twin.derived?.Derived_BMI,
                            Derived_HRV: twin.derived?.Derived_HRV
                        }
                    }
                };

                // Add snapshot to extra pushes (predictions history)
                extraPushes['predictions'] = { $each: [snapshot], $slice: -MAX_HISTORY };

                // Also push each vital's current value into their history (so the exact values are saved)
                ['heartRate','oxygen','bloodPressure','respiratoryRate','bodyTemperature'].forEach(vk => {
                    const val = twin[vk] && twin[vk].current !== undefined ? twin[vk].current : null;
                    extraPushes[`${vk}.history`] = { $each: [{ time: now, value: val }], $slice: -MAX_HISTORY };
                });

                const a = {
                    vital: 'predict',
                    level: 'CRITICAL',
                    message: `High risk predicted by model: ${riskCat}. Snapshot: HR=${snapshot.values.heartRate}, O2=${snapshot.values.oxygen}, BP=${snapshot.values.bloodPressure}, RR=${snapshot.values.respiratoryRate}, Temp=${snapshot.values.bodyTemperature}`,
                    mitigation: 'Contact care team immediately and follow emergency protocols.',
                    timestamp: now,
                    userId
                };

                // Create specific per-vital predictive alerts for any vitals breaching thresholds now
                try {
                    const predictiveVitals = [];
                    // Heart rate breach
                    if (twin.heartRate && !isNaN(Number(twin.heartRate.current)) && !isNaN(Number(twin.heartRate.threshold))) {
                        if (Number(twin.heartRate.current) > Number(twin.heartRate.threshold)) predictiveVitals.push({ vital: 'heartRate', level: 'CRITICAL', message: `Predicted high risk: Heart Rate ${twin.heartRate.current} > ${twin.heartRate.threshold}`, mitigation: 'Immediate review', timestamp: now, userId });
                    }
                    // Oxygen breach
                    if (twin.oxygen && !isNaN(Number(twin.oxygen.current)) && !isNaN(Number(twin.oxygen.threshold))) {
                        if (Number(twin.oxygen.current) < Number(twin.oxygen.threshold)) predictiveVitals.push({ vital: 'oxygen', level: 'CRITICAL', message: `Predicted high risk: SPO2 ${twin.oxygen.current}% < ${twin.oxygen.threshold}%`, mitigation: 'Emergency attention', timestamp: now, userId });
                    }
                    // Blood pressure breach
                    try {
                        const curBP = ('' + (twin.bloodPressure && twin.bloodPressure.current)).split('/').map(Number);
                        const thrBP = ('' + (twin.bloodPressure && twin.bloodPressure.threshold)).split('/').map(Number);
                        if (curBP.length === 2 && thrBP.length === 2 && !isNaN(curBP[0]) && !isNaN(curBP[1]) && !isNaN(thrBP[0]) && !isNaN(thrBP[1])) {
                            if (curBP[0] > thrBP[0] || curBP[1] > thrBP[1]) predictiveVitals.push({ vital: 'bloodPressure', level: 'CRITICAL', message: `Predicted high risk: BP ${curBP[0]}/${curBP[1]} > ${thrBP[0]}/${thrBP[1]}`, mitigation: 'Monitor and consult', timestamp: now, userId });
                        }
                    } catch (e) { }
                    // Respiratory rate
                    if (twin.respiratoryRate && !isNaN(Number(twin.respiratoryRate.current)) && !isNaN(Number(twin.respiratoryRate.threshold))) {
                        if (Number(twin.respiratoryRate.current) > Number(twin.respiratoryRate.threshold)) predictiveVitals.push({ vital: 'respiratoryRate', level: 'CRITICAL', message: `Predicted high risk: RR ${twin.respiratoryRate.current} > ${twin.respiratoryRate.threshold}`, mitigation: 'Assess breathing', timestamp: now, userId });
                    }
                    // Body temperature
                    if (twin.bodyTemperature && !isNaN(Number(twin.bodyTemperature.current)) && !isNaN(Number(twin.bodyTemperature.threshold))) {
                        if (Number(twin.bodyTemperature.current) > Number(twin.bodyTemperature.threshold)) predictiveVitals.push({ vital: 'bodyTemperature', level: 'CRITICAL', message: `Predicted high risk: Temp ${twin.bodyTemperature.current}°C > ${twin.bodyTemperature.threshold}°C`, mitigation: 'Check for fever', timestamp: now, userId });
                    }

                    // Append predictive per-vital alerts to incomingAlerts so they are persisted via existing logic (cooldown/cap enforced)
                    if (predictiveVitals.length) {
                        predictiveVitals.forEach(pv => incomingAlerts.push(pv));
                    }
                } catch (pvErr) {
                    console.error('Error creating per-vital predictive alerts:', pvErr);
                }

                // apply cooldown/cap/duplicate checks similar to incomingAlerts
                alertCooldowns[userId] = alertCooldowns[userId] || {};
                const nowMs = Date.now();
                const lastTs = alertCooldowns[userId][a.vital] || 0;
                const activeCountForUser = await Alert.countDocuments({ userId, active: true });
                const existing = await Alert.findOne({ userId, vital: a.vital, active: true });
                if ((nowMs - lastTs) >= ALERT_COOLDOWN_MS && activeCountForUser < 4 && !existing) {
                    const created = await Alert.create({ userId, vital: a.vital, level: a.level, message: a.message, mitigation: a.mitigation, timestamp: a.timestamp, active: true });
                    alertCooldowns[userId][a.vital] = nowMs;
                    createdAlerts.push(created);
                    // send email notification for critical predictive alert
                    try {
                        const user = await User.findOne({ userId });
                        if (user && user.email) {
                            await sendMail({ to: user.email, subject: `CRITICAL Predictive Alert`, text: `${a.message}\nMitigation: ${a.mitigation}` });
                        }
                    } catch (mailErr) {
                        console.error('Email error sending predictive CRITICAL alert:', mailErr);
                    }
                }
            }
        } catch (e) {
            console.error('Error evaluating Predicted_Risk_Category for alerts:', e);
        }
        for (const a of incomingAlerts) {
            try {
                const vital = a.vital || 'predict';
                const level = a.level || 'PREDICTIVE';
                const message = a.message || '';
                const mitigation = a.mitigation || '';
                const timestamp = a.timestamp ? new Date(a.timestamp) : new Date();

                // cooldown + cap logic
                alertCooldowns[userId] = alertCooldowns[userId] || {};
                const nowMs = Date.now();
                const lastTs = alertCooldowns[userId][vital] || 0;
                if (nowMs - lastTs < ALERT_COOLDOWN_MS) continue;

                const activeCountForUser = await Alert.countDocuments({ userId, active: true });
                if (activeCountForUser >= 4) continue;

                const existing = await Alert.findOne({ userId, vital, active: true });
                if (existing) continue;

                const created = await Alert.create({ userId, vital, level, message, mitigation, timestamp, active: true });
                alertCooldowns[userId][vital] = nowMs;
                createdAlerts.push(created);

                // send email if critical
                if (level === 'CRITICAL') {
                    const user = await User.findOne({ userId });
                    if (user && user.email) {
                        try { await sendMail({ to: user.email, subject: `CRITICAL Alert: ${vital}`, text: `${message}\nMitigation: ${mitigation}` }); } catch (e) { console.error('Email error', e); }
                    }
                }
            } catch (e) { console.error('Error saving incoming alert', e); }
        }

        // Persist derived and snapshot updates atomically to avoid optimistic concurrency errors
        // Build $set and $push objects for atomic update
        const setObj = {};
        if (twin.derived) {
            if (twin.derived.Derived_MAP !== undefined) setObj['derived.Derived_MAP'] = twin.derived.Derived_MAP;
            if (twin.derived.Derived_BMI !== undefined) setObj['derived.Derived_BMI'] = twin.derived.Derived_BMI;
            if (twin.derived.Derived_HRV !== undefined) setObj['derived.Derived_HRV'] = twin.derived.Derived_HRV;
        }
        setObj.lastUpdated = now;

        // Build push commands using $each + $slice to cap history length server-side
        const pushCmd = {};
        if (twin.derived && Array.isArray(twin.derived.history) && twin.derived.history.length > 0) {
            pushCmd['derived.history'] = { $each: [twin.derived.history[twin.derived.history.length - 1]], $slice: -MAX_HISTORY };
        }

        // Merge any extraPushes (created earlier when ML predicted high risk)
        if (typeof extraPushes === 'object' && extraPushes) {
            for (const k of Object.keys(extraPushes)) {
                const v = extraPushes[k];
                if (pushCmd[k] && pushCmd[k].$each && v.$each) {
                    // concat arrays and ensure slice
                    pushCmd[k].$each = pushCmd[k].$each.concat(v.$each);
                    pushCmd[k].$slice = -MAX_HISTORY;
                } else {
                    pushCmd[k] = v;
                }
            }
        }

        // If extraSets were prepared, merge them into setObj
        if (typeof extraSets === 'object' && extraSets) Object.assign(setObj, extraSets);

        let updatedTwin = null;
        try {
            const updateCmd = {};
            if (Object.keys(setObj).length) updateCmd.$set = setObj;
            if (Object.keys(pushCmd).length) updateCmd.$push = pushCmd;

            if (Object.keys(updateCmd).length) {
                updatedTwin = await TwinState.findByIdAndUpdate(twin._id, updateCmd, { new: true, useFindAndModify: false });
            } else {
                // nothing to update, but update lastUpdated
                updatedTwin = await TwinState.findByIdAndUpdate(twin._id, { $set: { lastUpdated: now } }, { new: true, useFindAndModify: false });
            }
        } catch (updateErr) {
            console.error('Atomic update failed in savePrediction:', updateErr);
            // fallback: try a safe retry by fetching fresh doc and applying update with $set/$push
            try {
                const fresh = await TwinState.findById(twin._id).lean();
                if (fresh) {
                    const fallbackCmd = {};
                    if (Object.keys(setObj).length) fallbackCmd.$set = setObj;
                    if (Object.keys(pushCmd).length) fallbackCmd.$push = pushCmd;
                    if (Object.keys(fallbackCmd).length) {
                        updatedTwin = await TwinState.findByIdAndUpdate(twin._id, fallbackCmd, { new: true, useFindAndModify: false });
                    }
                }
            } catch (fbErr) {
                console.error('Fallback atomic update also failed in savePrediction:', fbErr);
            }
        }

        // emit updates to user's room
        // Prefer emitting the updated document from the atomic update, otherwise emit the in-memory twin
        const emitDoc = updatedTwin || twin;
        if (io) io.to(userId).emit('twinStateUpdate', emitDoc);
        if (io && createdAlerts.length) io.to(userId).emit('alertsUpdate', createdAlerts);

        // Production response: only surface created count (avoid verbose logs/PII)
        res.json({ success: true, created: createdAlerts.length });
    } catch (err) {
        console.error('savePrediction error', err);
        res.status(500).json({ success: false, message: 'Server error' });
    }
};

module.exports = {
    initializeDemoData,
    startTwinSimulation,
    loginUser,
    registerUser,
    getLiveTwinData,
    getHistoryData,
    getAlerts,
    getAnalytics,
    getHistoryRange,
    getDailyAnalytics,
    getEmailLogs,
    getAlertsFiltered,
    getActiveAlerts,
    getDetailedAnalytics,
    notify,
    predict,
    savePrediction
};

