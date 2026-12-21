const { getEffectiveEmailConfig } = require('../services/emailConfigService');
const { startWeeklyEmailBatch } = require('../services/weeklyEmailJobService');

let cron = null;
try {
  cron = require('node-cron');
} catch {
  cron = null;
}

let scheduledTask = null;

async function executeScheduledWeeklyEmails() {
  console.log('[WeeklyCron] Triggering automated Monday attendance email report job (Asia/Kolkata)...');
  try {
    const result = await startWeeklyEmailBatch({
      sendingType: 'automatic',
      periodMode: 'previous_week',
      triggeredBy: null,
      waitForCompletion: true,
    });
    if (result?.skipped_job) {
      console.log('[WeeklyCron] Job skipped:', result.message);
    } else {
      console.log(
        `[WeeklyCron] Completed: sent=${result.sent}, failed=${result.failed}, skipped=${result.skipped}`
      );
    }
    return result;
  } catch (err) {
    console.error('[WeeklyCron] Error executing automated weekly email job:', err.message);
    return { error: err.message };
  }
}

async function initWeeklyAttendanceCron() {
  if (!cron) {
    console.warn('[WeeklyCron] "node-cron" is not installed; skipping in-process scheduler.');
    return null;
  }

  const cfg = await getEffectiveEmailConfig();
  if (!cfg.cronEnabled) {
    console.log('[WeeklyCron] In-process scheduler disabled via WEEKLY_EMAIL_CRON_ENABLED=false.');
    return null;
  }

  const schedule = cfg.cronSchedule || '0 8 * * 1';
  const timezone = cfg.cronTimezone || 'Asia/Kolkata';

  if (!cron.validate(schedule)) {
    console.error(`[WeeklyCron] Invalid cron expression "${schedule}". Expected e.g. "0 8 * * 1".`);
    return null;
  }

  if (scheduledTask) {
    scheduledTask.stop();
  }

  scheduledTask = cron.schedule(
    schedule,
    () => {
      executeScheduledWeeklyEmails();
    },
    {
      timezone,
    }
  );

  console.log(`[WeeklyCron] Scheduled weekly attendance emails (${schedule} | ${timezone}).`);
  return scheduledTask;
}

module.exports = {
  initWeeklyAttendanceCron,
  executeScheduledWeeklyEmails,
};
