const mongoose = require('mongoose');

const AlertSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  vital: { type: String, required: true },
  level: { type: String, enum: ['CRITICAL','CAUTION','PREDICTIVE'], required: true },
  message: { type: String },
  mitigation: { type: String },
  timestamp: { type: Date, default: Date.now },
  active: { type: Boolean, default: true },
  resolvedAt: { type: Date }
});

module.exports = mongoose.model('Alert', AlertSchema);
