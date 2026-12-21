const supabase = require('../config/supabase');

let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch {
  nodemailer = null;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return EMAIL_REGEX.test(trimmed);
}

function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function maskEmail(value) {
  if (!value || typeof value !== 'string') return '';
  const parts = value.split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

function getEnvEmailConfig() {
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').trim().toLowerCase();
  const port = parseInt(process.env.SMTP_PORT || '465', 10);
  const secureEnv = process.env.SMTP_SECURE;
  const secure = secureEnv !== undefined ? secureEnv === 'true' : port === 465;

  return {
    provider,
    smtpHost: (process.env.SMTP_HOST || '').trim(),
    smtpPort: Number.isFinite(port) ? port : 465,
    smtpSecure: secure,
    smtpUser: (process.env.SMTP_USER || '').trim(),
    smtpPass: process.env.SMTP_PASS || '',
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
    fromName: (process.env.EMAIL_FROM_NAME || 'College Attendance System').trim(),
    fromAddress: (process.env.EMAIL_FROM_ADDRESS || process.env.SMTP_USER || '').trim(),
    replyTo: (process.env.EMAIL_REPLY_TO || '').trim(),
    cronEnabled: process.env.WEEKLY_EMAIL_CRON_ENABLED !== 'false',
    cronSchedule: (process.env.WEEKLY_EMAIL_CRON_SCHEDULE || '0 8 * * 1').trim(),
    cronTimezone: (process.env.WEEKLY_EMAIL_TIMEZONE || 'Asia/Kolkata').trim(),
  };
}

function isProviderConfigured(envCfg) {
  if (envCfg.provider === 'resend') {
    return Boolean(envCfg.resendApiKey && envCfg.fromAddress);
  }
  return Boolean(
    nodemailer &&
    envCfg.smtpHost &&
    envCfg.smtpUser &&
    envCfg.smtpPass &&
    envCfg.fromAddress
  );
}

async function getStoredEmailSettings() {
  try {
    const { data, error } = await supabase
      .from('email_settings')
      .select('id, sender_name, reply_to_email, weekly_enabled, cron_day_label, updated_at')
      .eq('id', 'default')
      .maybeSingle();

    if (error) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function getEffectiveEmailConfig() {
  const envCfg = getEnvEmailConfig();
  const stored = await getStoredEmailSettings();

  return {
    ...envCfg,
    fromName: stored?.sender_name?.trim() || envCfg.fromName || 'College Attendance System',
    replyTo: stored?.reply_to_email !== undefined && stored?.reply_to_email !== null
      ? stored.reply_to_email.trim()
      : envCfg.replyTo,
    weeklyEnabled: stored?.weekly_enabled !== undefined ? stored.weekly_enabled : envCfg.cronEnabled,
    cronDayLabel: stored?.cron_day_label || 'Monday 08:00 AM IST',
    settingsUpdatedAt: stored?.updated_at || null,
    isConfigured: isProviderConfigured(envCfg),
  };
}

async function getSafeEmailStatus() {
  const cfg = await getEffectiveEmailConfig();
  return {
    provider: cfg.provider,
    is_configured: cfg.isConfigured,
    nodemailer_installed: Boolean(nodemailer),
    smtp_host: cfg.smtpHost || null,
    smtp_port: cfg.smtpPort,
    smtp_secure: cfg.smtpSecure,
    smtp_user_masked: cfg.smtpUser ? maskEmail(cfg.smtpUser) : null,
    from_address: cfg.fromAddress || null,
    sender_name: cfg.fromName,
    reply_to_email: cfg.replyTo || '',
    weekly_enabled: cfg.weeklyEnabled,
    cron_schedule: cfg.cronSchedule,
    cron_timezone: cfg.cronTimezone,
    cron_day_label: cfg.cronDayLabel,
    settings_updated_at: cfg.settingsUpdatedAt,
  };
}

async function updateEmailSettings({ sender_name, reply_to_email, weekly_enabled, updated_by }) {
  const cleanName = typeof sender_name === 'string' && sender_name.trim()
    ? sender_name.trim().slice(0, 120)
    : 'College Attendance System';

  const cleanReplyTo = typeof reply_to_email === 'string' ? reply_to_email.trim() : '';
  if (cleanReplyTo && !isValidEmail(cleanReplyTo)) {
    throw new Error('Reply-To email address format is invalid.');
  }

  const payload = {
    id: 'default',
    sender_name: cleanName,
    reply_to_email: cleanReplyTo || null,
    weekly_enabled: typeof weekly_enabled === 'boolean' ? weekly_enabled : true,
    updated_by: updated_by || null,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('email_settings')
    .upsert(payload)
    .select()
    .single();

  if (error) {
    throw new Error(error.message);
  }
  return data;
}

function createSmtpTransporter(cfg) {
  if (!nodemailer) {
    throw new Error('Email dependency "nodemailer" is not installed in backend. Run: cd backend && npm install');
  }
  if (!cfg.smtpHost || !cfg.smtpUser || !cfg.smtpPass) {
    throw new Error('SMTP credentials are not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS in backend environment variables.');
  }

  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpPass,
    },
  });
}

async function verifyEmailConnection() {
  const cfg = await getEffectiveEmailConfig();
  if (cfg.provider === 'resend') {
    if (!cfg.resendApiKey || !cfg.fromAddress) {
      throw new Error('Resend provider requires RESEND_API_KEY and EMAIL_FROM_ADDRESS environment variables.');
    }
    return { ok: true, provider: 'resend', message: 'Resend API configuration present.' };
  }

  const transporter = createSmtpTransporter(cfg);
  try {
    await transporter.verify();
    return { ok: true, provider: 'smtp', message: `SMTP connection verified (${cfg.smtpHost}:${cfg.smtpPort}).` };
  } finally {
    if (typeof transporter.close === 'function') transporter.close();
  }
}

async function sendViaResend(cfg, { to, subject, html, text }) {
  const fromHeader = `"${cfg.fromName.replace(/"/g, '')}" <${cfg.fromAddress}>`;
  const body = {
    from: fromHeader,
    to: [to],
    subject,
    html,
    text,
    ...(cfg.replyTo ? { reply_to: cfg.replyTo } : {}),
  };

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const err = new Error(`Resend API error (${response.status}): ${errText || response.statusText}`);
    err.statusCode = response.status;
    throw err;
  }

  return response.json();
}

async function createMailDispatcher() {
  const cfg = await getEffectiveEmailConfig();
  if (!cfg.isConfigured) {
    throw new Error(
      cfg.provider === 'resend'
        ? 'Email sender is not configured. Set RESEND_API_KEY and EMAIL_FROM_ADDRESS in backend environment variables.'
        : 'Email sender is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS, and EMAIL_FROM_ADDRESS in backend environment variables.'
    );
  }

  if (cfg.provider === 'resend') {
    return {
      cfg,
      sendMail: async (mailOptions) => sendViaResend(cfg, mailOptions),
      close: () => {},
    };
  }

  const transporter = createSmtpTransporter(cfg);
  const fromHeader = `"${cfg.fromName.replace(/"/g, '')}" <${cfg.fromAddress}>`;

  return {
    cfg,
    sendMail: async ({ to, subject, html, text }) => {
      return transporter.sendMail({
        from: fromHeader,
        to,
        subject,
        html,
        text,
        ...(cfg.replyTo ? { replyTo: cfg.replyTo } : {}),
      });
    },
    close: () => {
      if (typeof transporter.close === 'function') transporter.close();
    },
  };
}

module.exports = {
  isValidEmail,
  normalizeEmail,
  getEffectiveEmailConfig,
  getSafeEmailStatus,
  updateEmailSettings,
  verifyEmailConnection,
  createMailDispatcher,
};
