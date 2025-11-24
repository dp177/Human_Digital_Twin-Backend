const mongoose = require('mongoose');

// Schema for a single vital sign data point (for history arrays)
const VitalHistorySchema = new mongoose.Schema({
    time: { type: Date, default: Date.now },
    // Mixed type allows storing numbers (HR, O2) or strings (BP)
    value: { type: mongoose.Schema.Types.Mixed, required: true },
});

// Schema for a single patient's Digital Twin state
const TwinStateSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true, index: true },
    username: { type: String, required: true },
    role: { type: String, enum: ['patient', 'doctor'], default: 'patient' },
    
    // Core Vitals Structure
    heartRate: {
        current: { type: Number, default: 70 },
        threshold: { type: Number, default: 100 },
        unit: { type: String, default: 'BPM' },
        history: [VitalHistorySchema]
    },
    oxygen: {
        current: { type: Number, default: 98 },
        threshold: { type: Number, default: 92 },
        unit: { type: String, default: '%' },
        history: [VitalHistorySchema]
    },
    bloodPressure: {
        current: { type: String, default: '120/80' },
        threshold: { type: String, default: '160/100' },
        unit: { type: String, default: 'mmHg' },
        history: [VitalHistorySchema]
    },
    respiratoryRate: {
        current: { type: Number, default: 16 },
        threshold: { type: Number, default: 20 },
        unit: { type: String, default: 'breaths/min' },
        history: [VitalHistorySchema]
    },
    bodyTemperature: {
        current: { type: Number, default: 37.0 },
        threshold: { type: Number, default: 38.0 },
        unit: { type: String, default: '°C' },
        history: [VitalHistorySchema]
    },
    // derived metrics and their history (computed client-side or server-side)
    derived: {
        Derived_MAP: { type: Number },
        Derived_BMI: { type: Number },
        Derived_HRV: { type: Number },
        history: [VitalHistorySchema]
    },
    // prediction snapshots saved when ML indicates high risk
    predictions: [{ time: { type: Date, default: Date.now }, values: { type: mongoose.Schema.Types.Mixed } }],
    
    lastUpdated: { type: Date, default: Date.now }
});

module.exports = mongoose.model('TwinState', TwinStateSchema);
