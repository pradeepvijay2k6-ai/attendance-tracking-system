const { randomUUID } = require('crypto');
const supabase = require('../config/supabase');
const {
  isValidEmail,
  normalizeEmail,
  createMailDispatcher,
  getEffectiveEmailConfig,
} = require('./emailConfigService');
const {
  getReportingPeriod,
  generateWeeklyAttendanceReports,
} = require('./attendanceReportService');
const { buildWeeklyAttendanceEmail } = require('./emailTemplateService');

const MAX_SEND_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1000, 3000];
const INTER_EMAIL_DELAY_MS = 120;

let activeBatchId = null;
const batchStates = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientEmailError(err) {
  const status = err?.statusCode || err?.responseCode;
  if (status && status >= 500 && status < 600) return true;
  if (status === 429 || (status >= 400 && status < 500 && status !== 400 && status !== 401 && status !== 403)) {
    return true;
  }
  const code = String(err?.code || '').toUpperCase();
  return ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ESOCKET'].includes(code);
}

function sanitizeFailureReason(err) {
  const msg = String(err?.message || 'Unknown email delivery error');
  return msg.replace(/\s+/g, ' ').trim().slice(0, 300);
}

async function sendWithRetry(dispatcher, mailOptions) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
    try {
      await dispatcher.sendMail(mailOptions);
      return { success: true, attemptCount: attempt, failureReason: null };
    } catch (err) {
      lastError = err;
      const isTimeout = String(err?.code || '').toUpperCase() === 'ETIMEDOUT';
      const maxForError = isTimeout ? 2 : MAX_SEND_ATTEMPTS;
      if (attempt < maxForError && isTransientEmailError(err)) {
        await sleep(RETRY_DELAYS_MS[attempt - 1] || 1500);
        continue;
      }
      return {
        success: false,
        attemptCount: attempt,
        failureReason: sanitizeFailureReason(lastError),
      };
    }
  }
  return {
    success: false,
    attemptCount: MAX_SEND_ATTEMPTS,
    failureReason: sanitizeFailureReason(lastError),
  };
}

async function insertDeliveryLog(entry) {
  const { error } = await supabase.from('email_delivery_logs').insert([entry]);
  if (error) {
    // Handle race/duplicate automatic constraint gracefully without crashing batch
    if (error.code === '23505') {
      return { duplicate: true };
    }
    console.warn('Email delivery log write warning:', error.message);
  }
  return { duplicate: false };
}

async function getAlreadySentAutomaticStudentIds(startDate, endDate) {
  const sentIds = new Set();
  const { data, error } = await supabase
    .from('email_delivery_logs')
    .select('student_id')
    .eq('reporting_period_start', startDate)
    .eq('reporting_period_end', endDate)
    .eq('sending_type', 'automatic')
    .eq('delivery_status', 'success');

  if (error) {
    console.warn('Could not query existing automatic email logs:', error.message);
    return sentIds;
  }

  (data || []).forEach((row) => {
    if (row.student_id) sentIds.add(row.student_id);
  });
  return sentIds;
}

function getBatchStatus(batchId) {
  return batchStates.get(batchId) || null;
}

function getActiveBatchStatus() {
  return activeBatchId ? batchStates.get(activeBatchId) || null : null;
}

async function processBatchJob({
  batchId,
  sendingType,
  period,
  triggeredBy,
  dispatcher,
  reports,
  alreadySentIds,
  overrideEmail = null,
}) {
  const state = batchStates.get(batchId);
  const { cfg } = dispatcher;

  try {
    for (let i = 0; i < reports.length; i += 1) {
      const report = reports[i];
      const { student } = report;
      const rawEmail = overrideEmail || student.email || '';
      const cleanEmail = normalizeEmail(rawEmail);

      // 1. Skip students already sent in automatic mode for this exact week
      if (sendingType === 'automatic' && alreadySentIds.has(student.id)) {
        state.skipped += 1;
        state.already_sent += 1;
        state.processed += 1;
        continue;
      }

      // 2. Skip students with missing or invalid email addresses and record in delivery logs
      if (!cleanEmail || !isValidEmail(cleanEmail)) {
        const reason = !cleanEmail
          ? 'Missing student email address'
          : 'Invalid student email address format';

        await insertDeliveryLog({
          batch_id: batchId,
          student_id: student.id,
          student_email: cleanEmail || null,
          reporting_period_start: period.startDate,
          reporting_period_end: period.endDate,
          reporting_period_label: period.label,
          delivery_status: 'skipped',
          sending_type: sendingType,
          attempt_count: 0,
          failure_reason: reason,
          triggered_by: triggeredBy || null,
        });

        state.skipped += 1;
        state.processed += 1;
        state.items.push({
          student_id: student.id,
          register_no: student.register_no,
          full_name: student.full_name,
          status: 'skipped',
          reason,
        });
        continue;
      }

      // 3. Build strictly isolated individual email for this student only
      const mail = buildWeeklyAttendanceEmail({
        report,
        periodLabel: period.label,
        senderName: cfg.fromName,
        sendingType,
      });

      const outcome = await sendWithRetry(dispatcher, {
        to: cleanEmail,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      });

      if (outcome.success) {
        await insertDeliveryLog({
          batch_id: batchId,
          student_id: student.id,
          student_email: cleanEmail,
          reporting_period_start: period.startDate,
          reporting_period_end: period.endDate,
          reporting_period_label: period.label,
          delivery_status: 'success',
          sending_type: sendingType,
          attempt_count: outcome.attemptCount,
          failure_reason: null,
          triggered_by: triggeredBy || null,
        });

        state.sent += 1;
        state.items.push({
          student_id: student.id,
          register_no: student.register_no,
          full_name: student.full_name,
          status: 'success',
        });
      } else {
        await insertDeliveryLog({
          batch_id: batchId,
          student_id: student.id,
          student_email: cleanEmail,
          reporting_period_start: period.startDate,
          reporting_period_end: period.endDate,
          reporting_period_label: period.label,
          delivery_status: 'failed',
          sending_type: sendingType,
          attempt_count: outcome.attemptCount,
          failure_reason: outcome.failureReason,
          triggered_by: triggeredBy || null,
        });

        state.failed += 1;
        state.items.push({
          student_id: student.id,
          register_no: student.register_no,
          full_name: student.full_name,
          status: 'failed',
          reason: outcome.failureReason,
        });
      }

      state.processed += 1;
      if (i < reports.length - 1) {
        await sleep(INTER_EMAIL_DELAY_MS);
      }
    }

    state.status = 'completed';
    state.completed_at = new Date().toISOString();
    console.log(
      `[WeeklyEmailJob] Batch ${batchId} (${sendingType}) completed: sent=${state.sent}, failed=${state.failed}, skipped=${state.skipped}`
    );
  } catch (err) {
    state.status = 'failed';
    state.error = sanitizeFailureReason(err);
    state.completed_at = new Date().toISOString();
    console.error(`[WeeklyEmailJob] Batch ${batchId} fatal error:`, state.error);
  } finally {
    dispatcher.close();
    if (activeBatchId === batchId) {
      activeBatchId = null;
    }
    // Keep completed batch status cached for 30 minutes for frontend polling
    setTimeout(() => {
      batchStates.delete(batchId);
    }, 30 * 60 * 1000).unref?.();
  }
}

/**
 * Starts a bulk weekly attendance email batch.
 * Supports background execution (for UI trigger) or awaited execution (for cron).
 */
async function startWeeklyEmailBatch({
  sendingType = 'manual',
  periodMode = 'previous_week',
  triggeredBy = null,
  waitForCompletion = false,
  studentId = null,
  studentIds = null,
  overrideEmail = null,
} = {}) {
  if (activeBatchId) {
    const active = batchStates.get(activeBatchId);
    const err = new Error('An attendance email dispatch is already in progress. Please wait for it to finish.');
    err.statusCode = 409;
    err.activeBatch = active;
    throw err;
  }

  const targetStudentIds = Array.isArray(studentIds) && studentIds.length > 0
    ? studentIds.map((id) => String(id).trim()).filter(Boolean)
    : studentId
    ? [String(studentId).trim()]
    : [];

  let cleanOverrideEmail = null;
  if (sendingType === 'manual' && overrideEmail && String(overrideEmail).trim()) {
    if (targetStudentIds.length === 0) {
      const err = new Error('Select at least one specific student before specifying a custom test recipient email.');
      err.statusCode = 400;
      throw err;
    }
    cleanOverrideEmail = normalizeEmail(String(overrideEmail));
    if (!isValidEmail(cleanOverrideEmail)) {
      const err = new Error('Custom test recipient email address format is invalid.');
      err.statusCode = 400;
      throw err;
    }
  }

  if (sendingType === 'automatic') {
    const cfg = await getEffectiveEmailConfig();
    if (!cfg.weeklyEnabled) {
      return {
        skipped_job: true,
        message: 'Weekly automatic email reporting is currently disabled in settings.',
      };
    }
  }

  const dispatcher = await createMailDispatcher();
  const period = getReportingPeriod(sendingType === 'automatic' ? 'previous_week' : periodMode);

  let reports;
  let alreadySentIds = new Set();
  try {
    reports = await generateWeeklyAttendanceReports({
      startDate: period.startDate,
      endDate: period.endDate,
    });

    if (sendingType === 'manual' && targetStudentIds.length > 0) {
      const targetSet = new Set(targetStudentIds);
      reports = reports.filter((r) => targetSet.has(r.student.id));
      if (reports.length === 0) {
        const err = new Error('None of the selected students were found or active.');
        err.statusCode = 404;
        throw err;
      }
    }

    if (sendingType === 'automatic') {
      alreadySentIds = await getAlreadySentAutomaticStudentIds(period.startDate, period.endDate);
    }
  } catch (err) {
    dispatcher.close();
    throw err;
  }

  const batchId = randomUUID();
  activeBatchId = batchId;

  const initialState = {
    batch_id: batchId,
    sending_type: sendingType,
    target_mode: sendingType === 'manual' && targetStudentIds.length > 0 ? 'selected' : 'all',
    period,
    status: 'processing',
    total: reports.length,
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    already_sent: 0,
    started_at: new Date().toISOString(),
    completed_at: null,
    error: null,
    items: [],
  };

  batchStates.set(batchId, initialState);

  const jobPromise = processBatchJob({
    batchId,
    sendingType,
    period,
    triggeredBy,
    dispatcher,
    reports,
    alreadySentIds,
    overrideEmail: cleanOverrideEmail,
  });

  if (waitForCompletion) {
    await jobPromise;
    return batchStates.get(batchId) || initialState;
  }

  return initialState;
}

module.exports = {
  startWeeklyEmailBatch,
  getBatchStatus,
  getActiveBatchStatus,
};
