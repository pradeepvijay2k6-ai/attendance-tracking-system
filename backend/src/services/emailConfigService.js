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
    brevoApiKey: (process.env.BREVO_API_KEY || '').trim(),
    appsScriptUrl: (process.env.EMAIL_APPS_SCRIPT_URL || '').trim(),
    appsScriptSecret: (process.env.EMAIL_APPS_SCRIPT_SECRET || process.env.CRON_SECRET || '').trim(),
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
  if (envCfg.provider === 'brevo') {
    return Boolean(envCfg.brevoApiKey && envCfg.fromAddress);
  }
  if (envCfg.provider === 'apps_script') {
    return Boolean(envCfg.appsScriptUrl);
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

async function updateWeeklyScheduleEnabled({ weekly_enabled, updated_by }) {
  if (typeof weekly_enabled !== 'boolean') {
    throw new Error('weekly_enabled must be a boolean.');
  }

  const existing = await getStoredEmailSettings();
  if (existing) {
    const { data, error } = await supabase
      .from('email_settings')
      .update({
        weekly_enabled,
        updated_by: updated_by || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 'default')
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  }

  const { data, error } = await supabase
    .from('email_settings')
    .insert([{
      id: 'default',
      sender_name: 'College Attendance System',
      weekly_enabled,
      updated_by: updated_by || null,
      updated_at: new Date().toISOString(),
    }])
    .select()
    .single();

  if (error) throw new Error(error.message);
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
    pool: false,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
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
    return { ok: true, provider: 'resend', message: 'Resend API configuration present (HTTPS).' };
  }
  if (cfg.provider === 'brevo') {
    if (!cfg.brevoApiKey || !cfg.fromAddress) {
      throw new Error('Brevo provider requires BREVO_API_KEY and EMAIL_FROM_ADDRESS environment variables.');
    }
    const resp = await fetch('https://api.brevo.com/v3/account', {
      headers: { 'api-key': cfg.brevoApiKey },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      throw new Error(`Brevo API verification failed (${resp.status}). Check BREVO_API_KEY.`);
    }
    return { ok: true, provider: 'brevo', message: 'Brevo HTTPS Email API verified.' };
  }
  if (cfg.provider === 'apps_script') {
    if (!cfg.appsScriptUrl) {
      throw new Error('Apps Script provider requires EMAIL_APPS_SCRIPT_URL environment variable.');
    }
    return { ok: true, provider: 'apps_script', message: 'Google Apps Script HTTPS Email Relay configured.' };
  }

  const transporter = createSmtpTransporter(cfg);
  try {
    await transporter.verify();
    return { ok: true, provider: 'smtp', message: `SMTP connection verified (${cfg.smtpHost}:${cfg.smtpPort}).` };
  } catch (err) {
    const code = String(err?.code || '').toUpperCase();
    if (code === 'ETIMEDOUT' || String(err?.message || '').toLowerCase().includes('timeout')) {
      throw new Error(
        `SMTP connection timed out (${cfg.smtpHost}:${cfg.smtpPort}). Render Free Tier blocks outbound SMTP ports 465/587 — set EMAIL_PROVIDER=brevo or EMAIL_PROVIDER=apps_script (HTTPS) in Render.`
      );
    }
    throw err;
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
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const err = new Error(`Resend API error (${response.status}): ${errText || response.statusText}`);
    err.statusCode = response.status;
    throw err;
  }

  return response.json();
}

async function sendViaBrevo(cfg, { to, subject, html, text }) {
  const body = {
    sender: {
      name: cfg.fromName || 'College Attendance System',
      email: cfg.fromAddress,
    },
    to: [{ email: to }],
    subject,
    htmlContent: html,
    textContent: text,
    ...(cfg.replyTo ? { replyTo: { email: cfg.replyTo } } : {}),
  };

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': cfg.brevoApiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const err = new Error(`Brevo API error (${response.status}): ${errText || response.statusText}`);
    err.statusCode = response.status;
    throw err;
  }

  return response.json();
}

async function sendViaAppsScript(cfg, { to, subject, html, text }) {
  const response = await fetch(cfg.appsScriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'SEND_ATTENDANCE_EMAIL',
      secret: cfg.appsScriptSecret || undefined,
      to,
      subject,
      html,
      text,
      sender_name: cfg.fromName || 'College Attendance System',
      reply_to: cfg.replyTo || undefined,
    }),
    signal: AbortSignal.timeout(20000),
  });

  const rawText = await response.text().catch(() => '');
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }

  if (!response.ok || (parsed && parsed.success === false)) {
    const msg = parsed?.message || parsed?.error || rawText || response.statusText;
    const err = new Error(`Apps Script email relay error (${response.status}): ${String(msg).slice(0, 220)}`);
    err.statusCode = response.status >= 400 ? response.status : 502;
    throw err;
  }

  return parsed || { ok: true };
}

async function createMailDispatcher() {
  const cfg = await getEffectiveEmailConfig();
  if (!cfg.isConfigured) {
    throw new Error(
      cfg.provider === 'resend'
        ? 'Email sender is not configured. Set RESEND_API_KEY and EMAIL_FROM_ADDRESS in backend environment variables.'
        : cfg.provider === 'brevo'
        ? 'Email sender is not configured. Set BREVO_API_KEY and EMAIL_FROM_ADDRESS in backend environment variables.'
        : cfg.provider === 'apps_script'
        ? 'Email sender is not configured. Set EMAIL_APPS_SCRIPT_URL in backend environment variables.'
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

  if (cfg.provider === 'brevo') {
    return {
      cfg,
      sendMail: async (mailOptions) => sendViaBrevo(cfg, mailOptions),
      close: () => {},
    };
  }

  if (cfg.provider === 'apps_script') {
    return {
      cfg,
      sendMail: async (mailOptions) => sendViaAppsScript(cfg, mailOptions),
      close: () => {},
    };
  }

  const transporter = createSmtpTransporter(cfg);
  const fromHeader = `"${cfg.fromName.replace(/"/g, '')}" <${cfg.fromAddress}>`;

  return {
    cfg,
    sendMail: async ({ to, subject, html, text }) => {
      try {
        return await Promise.race([
          transporter.sendMail({
            from: fromHeader,
            to,
            subject,
            html,
            text,
            ...(cfg.replyTo ? { replyTo: cfg.replyTo } : {}),
          }),
          new Promise((_, reject) =>
            setTimeout(() => {
              const err = new Error('SMTP connection timed out (Render Free Tier blocks ports 465/587; switch EMAIL_PROVIDER to apps_script or brevo).');
              err.code = 'ETIMEDOUT';
              reject(err);
            }, 11000)
          ),
        ]);
      } catch (err) {
        const code = String(err?.code || '').toUpperCase();
        if (code === 'ETIMEDOUT' && !String(err.message).includes('Render Free Tier')) {
          err.message = `SMTP timeout (${cfg.smtpHost}:${cfg.smtpPort}). Render Free Tier blocks SMTP ports 465/587; use EMAIL_PROVIDER=apps_script or brevo.`;
        }
        throw err;
      }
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
  updateWeeklyScheduleEnabled,
  verifyEmailConnection,
  createMailDispatcher,
};
