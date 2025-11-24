const nodemailer = require('nodemailer');

const createTransporter = async () => {
  // If SMTP host provided, use that transport
  if (process.env.SMTP_HOST) {
    const port = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 587;
    const secure = (process.env.SMTP_SECURE === 'true');
    const opts = { host: process.env.SMTP_HOST, port, secure };
    if (process.env.SMTP_USER) opts.auth = { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS };
    return nodemailer.createTransport(opts);
  }

  // Fallback: create an Ethereal test account so sending works without configuring SMTP
  try {
    const testAccount = await nodemailer.createTestAccount();
    const transporter = nodemailer.createTransport({
      host: testAccount.smtp.host,
      port: testAccount.smtp.port,
      secure: testAccount.smtp.secure,
      auth: { user: testAccount.user, pass: testAccount.pass }
    });
    // attach a marker so callers can detect ethereal and get preview URL via nodemailer.getTestMessageUrl
    transporter._isEthereal = true;
    return transporter;
  } catch (e) {
    console.debug('Failed to create ethereal test account for mailer:', e.message);
    return null;
  }
};

/**
 * sendMail
 * - Uses SMTP via nodemailer when SMTP_HOST present.
 * - If SMTP not configured, returns null (no-op).
 * - Logs email attempts to EmailLog model if available (non-fatal).
 */
const sendMail = async ({ to, subject, text, html }) => {
  if (!to || !subject) throw new Error('sendMail requires to and subject');

  const transporter = await createTransporter();
  if (!transporter) {
    console.debug('No mail transporter available; sendMail is a no-op.');
    return null;
  }

  const from = process.env.SMTP_FROM || process.env.SMTP_USER || `no-reply@${process.env.SMTP_HOST || 'localhost'}`;

  try {
    const info = await transporter.sendMail({ from, to, subject, text, html });

    // if ethereal, include preview URL in info for debugging
    if (transporter._isEthereal) {
      try {
        const preview = nodemailer.getTestMessageUrl(info);
        info.previewUrl = preview;
        console.debug('Ethereal email preview URL:', preview);
      } catch (e) { /* ignore preview failures */ }
    }

    // best-effort DB log
    try {
      const EmailLog = require('../models/EmailLog');
      await EmailLog.create({ to, subject, text, html, sentAt: new Date(), info: JSON.stringify(info) });
    } catch (e) {
      console.debug('Email sent but failed to log to DB:', e.message);
    }

    return info;
  } catch (err) {
    throw err;
  }
};

module.exports = { sendMail };
