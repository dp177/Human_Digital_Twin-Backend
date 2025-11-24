const mongoose = require('mongoose');

const EmailLogSchema = new mongoose.Schema({
  to: { type: String, required: true },
  subject: { type: String },
  text: { type: String },
  html: { type: String },
  sentAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('EmailLog', EmailLogSchema);
