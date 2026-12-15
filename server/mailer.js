// Email delivery via SMTP (nodemailer). Configure with environment variables or a .env file
// (see .env.example). With no SMTP_HOST set, emails are NOT sent: they are printed to the
// console and appended to data/outbox.log so you can develop safely.
const fs = require('fs');
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* no .env file: fine */ }
const nodemailer = require('nodemailer');

const APP_URL = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
const FROM = process.env.MAIL_FROM || 'GoalMakers <no-reply@goalmakers.local>';
const live = !!process.env.SMTP_HOST;

const transport = live
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: +(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',            // true for port 465
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function render(message, link) {
  const url = link ? `${APP_URL}/${link}` : APP_URL;
  return {
    text: `${message}\n\nOpen: ${url}\n\n— GoalMakers\nTurn off emails from the bell menu on the site.`,
    html: `<div style="font-family:system-ui,Arial,sans-serif;max-width:520px;margin:auto;padding:24px;border:1px solid #e1e6ec;border-radius:12px">
      <h2 style="margin:0 0 12px;color:#066247">GoalMakers</h2><p style="font-size:16px;line-height:1.5">${esc(message)}</p>
      <p><a href="${esc(url)}" style="display:inline-block;background:#0a7d5a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">View on GoalMakers</a></p>
      <p style="color:#66707d;font-size:12px">You can turn off these emails from the 🔔 menu on the site.</p></div>`,
  };
}

// Fire-and-forget: a mail failure must never break the request that triggered it.
async function sendMail(to, subject, message, link) {
  const body = render(message, link);
  try {
    if (!live) {
      const line = `[${new Date().toISOString()}] TO: ${to} | ${subject}\n${body.text}\n---\n`;
      fs.appendFileSync(path.join(__dirname, '..', 'data', 'outbox.log'), line);
      console.log(`✉  (dev, not sent) to ${to}: ${subject}`);
      return;
    }
    await transport.sendMail({ from: FROM, to, subject, ...body });
  } catch (e) {
    console.error('Email failed:', e.message);
  }
}

module.exports = { sendMail, live };
