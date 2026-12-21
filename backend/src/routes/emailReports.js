const express = require('express');
const supabase = require('../config/supabase');
const { requireAuth } = require('../middleware/auth');
const {
  isValidEmail,
  normalizeEmail,
  getSafeEmailStatus,
  updateEmailSettings,
  updateWeeklyScheduleEnabled,
  verifyEmailConnection,
} = require('../services/emailConfigService');
const {
  getReportingPeriod,
  generateWeeklyAttendanceReports,
} = require('../services/attendanceReportService');
const {
  startWeeklyEmailBatch,
  getBatchStatus,
  getActiveBatchStatus,
} = require('../services/weeklyEmailJobService');

const router = express.Router();

const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'IT@123';
const ALLOWED_ADMIN_EMAILS = (
  process.env.ALLOWED_ADMIN_EMAILS || 'pradeepvijay2k6@gmail.com,clutchforever999@gmail.com'
)
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

/**
 * Admin authorization middleware for Student Email Management & Settings.
 * Checks Supabase JWT role='admin' / ALLOWED_ADMIN_EMAILS, or explicit unlocked admin passcode session.
 */
const requireEmailAdmin = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const passcodeHeader = req.headers['x-admin-passcode'];
    const adminSessionHeader = req.headers['x-admin-authenticated'];

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      const { data: { user }, error } = await supabase.auth.getUser(token);
      if (!error && user) {
        const email = (user.email || '').toLowerCase().trim();
        const { data: profile } = await supabase
          .from('profiles')
          .select('id, role, full_name, email')
          .eq('id', user.id)
          .maybeSingle();

        const role = profile?.role || user.user_metadata?.role || 'teacher';
        const isAdminRole = role === 'admin' || ALLOWED_ADMIN_EMAILS.includes(email);
        const isPasscodeUnlockedSession =
          adminSessionHeader === 'true' && passcodeHeader === ADMIN_PASSCODE;

        if (isAdminRole || isPasscodeUnlockedSession) {
          req.user = {
            id: user.id,
            email: user.email,
            role: isAdminRole ? 'admin' : role,
            full_name: profile?.full_name || user.email,
          };
          return next();
        }

        return res.status(403).json({
          success: false,
          message: 'Forbidden: Only administrators can manage student email settings.',
        });
      }
    }

    // Fallback for non-browser admin API clients using explicit passcode header
    if (passcodeHeader === ADMIN_PASSCODE && adminSessionHeader === 'true') {
      req.user = { id: null, role: 'admin', email: 'admin-api' };
      return next();
    }

    return res.status(401).json({
      success: false,
      message: 'Unauthorized: Administrator sign-in required.',
    });
  } catch (err) {
    console.error('Admin email auth error:', err);
    return res.status(500).json({ success: false, message: 'Authentication verification failed.' });
  }
};

// ==============================================================================
// 1. ADMIN: STUDENT EMAIL MANAGEMENT
// ==============================================================================

/**
 * GET /api/email-reports/students
 * Lists all students with email configuration status and search/filter parameters.
 */
router.get('/students', requireEmailAdmin, async (req, res) => {
  try {
    const { search = '', class_id = '', section_id = '', email_status = '' } = req.query;

    let query = supabase
      .from('students')
      .select(`
        id,
        register_no,
        roll_no,
        full_name,
        email,
        class_id,
        section_id,
        is_active,
        classes (id, name, code, departments (id, name, code)),
        sections (id, name)
      `)
      .order('roll_no', { ascending: true });

    if (class_id) query = query.eq('class_id', class_id);
    if (section_id) query = query.eq('section_id', section_id);

    const { data, error } = await query;
    if (error) throw error;

    const cleanSearch = String(search || '').trim().toLowerCase();

    const mapped = (data || [])
      .map((s) => {
        const emailVal = s.email ? s.email.trim() : '';
        const hasValidEmail = isValidEmail(emailVal);
        return {
          ...s,
          email: emailVal,
          email_configured: hasValidEmail,
          email_status: hasValidEmail ? 'configured' : 'missing',
        };
      })
      .filter((s) => {
        if (email_status === 'configured' && !s.email_configured) return false;
        if (email_status === 'missing' && s.email_configured) return false;
        if (cleanSearch) {
          const haystack = [
            s.full_name,
            s.register_no,
            s.roll_no,
            s.email,
            s.classes?.name,
            s.sections?.name,
            s.classes?.departments?.name,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return haystack.includes(cleanSearch);
        }
        return true;
      });

    const configuredCount = mapped.filter((s) => s.email_configured).length;
    const missingCount = mapped.length - configuredCount;

    res.json({
      success: true,
      summary: {
        total: mapped.length,
        configured: configuredCount,
        missing: missingCount,
      },
      students: mapped,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/email-reports/students/:id/email
 * Validates and updates an individual student's email address in place (no duplicates).
 */
router.patch('/students/:id/email', requireEmailAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const rawEmail = req.body?.email;
    const normalized = normalizeEmail(rawEmail);

    if (!normalized) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid email address before saving.',
      });
    }

    if (!isValidEmail(normalized)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid email address format (example: student@ssn.edu.in).',
      });
    }

    // Verify target student exists
    const { data: existingStudent, error: findErr } = await supabase
      .from('students')
      .select('id, full_name, register_no, email')
      .eq('id', id)
      .maybeSingle();

    if (findErr) throw findErr;
    if (!existingStudent) {
      return res.status(404).json({ success: false, message: 'Student record not found.' });
    }

    // Ensure no other student already owns this email address (prevents duplicates)
    const { data: conflicting, error: dupErr } = await supabase
      .from('students')
      .select('id, full_name, register_no')
      .ilike('email', normalized)
      .neq('id', id)
      .limit(1);

    if (dupErr) throw dupErr;
    if (conflicting && conflicting.length > 0) {
      return res.status(409).json({
        success: false,
        message: `This email is already assigned to ${conflicting[0].full_name} (${conflicting[0].register_no}).`,
      });
    }

    const { data: updated, error: updateErr } = await supabase
      .from('students')
      .update({ email: normalized })
      .eq('id', id)
      .select(`
        id,
        register_no,
        roll_no,
        full_name,
        email,
        class_id,
        section_id,
        is_active,
        classes (id, name, code, departments (id, name, code)),
        sections (id, name)
      `)
      .single();

    if (updateErr) throw updateErr;

    res.json({
      success: true,
      message: `Email saved for ${updated.full_name} (${updated.register_no}).`,
      student: {
        ...updated,
        email: updated.email || '',
        email_configured: isValidEmail(updated.email || ''),
        email_status: isValidEmail(updated.email || '') ? 'configured' : 'missing',
      },
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// ==============================================================================
// 2. ADMIN: EMAIL SETTINGS, CONNECTION TEST & DELIVERY LOGS
// ==============================================================================

router.get('/settings', requireEmailAdmin, async (req, res) => {
  try {
    const status = await getSafeEmailStatus();
    res.json({ success: true, settings: status });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/settings', requireEmailAdmin, async (req, res) => {
  try {
    const { sender_name, reply_to_email, weekly_enabled } = req.body || {};
    await updateEmailSettings({
      sender_name,
      reply_to_email,
      weekly_enabled,
      updated_by: req.user?.id || null,
    });
    const status = await getSafeEmailStatus();
    res.json({
      success: true,
      message: 'Sender email configuration updated successfully.',
      settings: status,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/test-connection', requireEmailAdmin, async (req, res) => {
  try {
    const result = await verifyEmailConnection();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/logs', requireEmailAdmin, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10) || 100, 500);
    const { sending_type = '', delivery_status = '' } = req.query;

    let query = supabase
      .from('email_delivery_logs')
      .select(`
        id,
        batch_id,
        student_id,
        student_email,
        reporting_period_start,
        reporting_period_end,
        reporting_period_label,
        sent_at,
        delivery_status,
        sending_type,
        attempt_count,
        failure_reason,
        students (register_no, roll_no, full_name)
      `)
      .order('sent_at', { ascending: false })
      .limit(limit);

    if (sending_type) query = query.eq('sending_type', sending_type);
    if (delivery_status) query = query.eq('delivery_status', delivery_status);

    const { data, error } = await query;
    if (error) {
      if (error.message?.includes('does not exist') || error.code === '42P01') {
        return res.json({
          success: true,
          migration_required: true,
          logs: [],
          message: 'Run the email reporting SQL migration in Supabase to enable delivery logs.',
        });
      }
      throw error;
    }

    res.json({ success: true, logs: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ==============================================================================
// 3. TEACHER & ADMIN: WEEKLY SCHEDULE TOGGLE & MANUAL INSTANT SEND
// ==============================================================================

/**
 * GET /api/email-reports/weekly-schedule
 * Allows teachers & admins to check whether Monday 8 AM IST automation is enabled or paused.
 */
router.get('/weekly-schedule', requireAuth(['teacher', 'admin']), async (req, res) => {
  try {
    const status = await getSafeEmailStatus();
    res.json({
      success: true,
      weekly_enabled: status.weekly_enabled,
      cron_day_label: status.cron_day_label,
      cron_timezone: status.cron_timezone,
      sender_configured: status.is_configured,
      settings_updated_at: status.settings_updated_at,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/email-reports/weekly-schedule
 * Allows teachers & admins to enable or pause the Monday 8 AM IST automatic schedule.
 */
router.patch('/weekly-schedule', requireAuth(['teacher', 'admin']), async (req, res) => {
  try {
    const { weekly_enabled } = req.body || {};
    if (typeof weekly_enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'weekly_enabled (true/false) is required.' });
    }
    await updateWeeklyScheduleEnabled({
      weekly_enabled,
      updated_by: req.user?.id || null,
    });
    const status = await getSafeEmailStatus();
    res.json({
      success: true,
      weekly_enabled: status.weekly_enabled,
      cron_day_label: status.cron_day_label,
      message: status.weekly_enabled
        ? 'Automated Monday 08:00 AM IST email reports are now ENABLED.'
        : 'Automated Monday 08:00 AM IST email reports are now PAUSED.',
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/email-reports/preview-summary
 * Returns reporting period & configured/missing counts for confirmation dialog.
 */
router.get('/preview-summary', requireAuth(['teacher', 'admin']), async (req, res) => {
  try {
    const periodMode = req.query.period_mode === 'current_week' ? 'current_week' : 'previous_week';
    const studentId = (req.query.student_id || '').trim();
    const period = getReportingPeriod(periodMode);
    const [reports, emailStatus] = await Promise.all([
      generateWeeklyAttendanceReports({ startDate: period.startDate, endDate: period.endDate }),
      getSafeEmailStatus(),
    ]);

    const scopedReports = studentId ? reports.filter((r) => r.student.id === studentId) : reports;
    const configuredCount = scopedReports.filter((r) => isValidEmail(r.student.email)).length;
    const missingCount = scopedReports.length - configuredCount;
    const activeBatch = getActiveBatchStatus();

    const studentOptions = reports.map((r) => ({
      id: r.student.id,
      full_name: r.student.full_name,
      roll_no: r.student.roll_no,
      register_no: r.student.register_no,
      email: r.student.email || '',
      section_name: r.student.section_name || '',
      has_valid_email: isValidEmail(r.student.email),
    }));

    res.json({
      success: true,
      period,
      total_students: scopedReports.length,
      configured_emails: configuredCount,
      missing_emails: missingCount,
      sender_configured: emailStatus.is_configured,
      sender_name: emailStatus.sender_name,
      students: studentOptions,
      active_batch: activeBatch
        ? {
            batch_id: activeBatch.batch_id,
            status: activeBatch.status,
            processed: activeBatch.processed,
            total: activeBatch.total,
          }
        : null,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/email-reports/send-now
 * Triggers an immediate manual attendance email dispatch (all students or single student for testing).
 * Completely independent of the Monday automated schedule.
 */
router.post('/send-now', requireAuth(['teacher', 'admin']), async (req, res) => {
  try {
    const periodMode = req.body?.period_mode === 'current_week' ? 'current_week' : 'previous_week';
    const studentId = req.body?.student_id ? String(req.body.student_id).trim() : null;
    const studentIds = Array.isArray(req.body?.student_ids)
      ? req.body.student_ids.map((id) => String(id).trim()).filter(Boolean)
      : null;
    const overrideEmail = req.body?.override_email ? String(req.body.override_email).trim() : null;

    const batch = await startWeeklyEmailBatch({
      sendingType: 'manual',
      periodMode,
      triggeredBy: req.user?.id || null,
      waitForCompletion: false,
      studentId,
      studentIds,
      overrideEmail,
    });

    const targetCount = batch?.total || 0;
    res.status(202).json({
      success: true,
      message: (studentId || (studentIds && studentIds.length > 0))
        ? `Targeted test attendance email dispatch started for ${targetCount} student(s).`
        : 'Manual attendance email dispatch started in the background.',
      batch,
    });
  } catch (err) {
    const status = err.statusCode || 400;
    res.status(status).json({
      success: false,
      message: err.message,
      active_batch: err.activeBatch || null,
    });
  }
});

/**
 * GET /api/email-reports/batch/:batchId
 * Returns real-time progress and final delivery summary for a manual or automatic batch.
 */
router.get('/batch/:batchId', requireAuth(['teacher', 'admin']), (req, res) => {
  const batch = getBatchStatus(req.params.batchId);
  if (!batch) {
    return res.status(404).json({
      success: false,
      message: 'Batch status not found or expired. Check Email Delivery Logs in Admin Dashboard.',
    });
  }
  res.json({ success: true, batch });
});

// ==============================================================================
// 4. PROTECTED CRON WEBHOOK (OPTIONAL EXTERNAL TRIGGER FOR RENDER FREE TIER)
// ==============================================================================

router.post('/cron-trigger', async (req, res) => {
  try {
    const expectedSecret = (process.env.CRON_SECRET || '').trim();
    const providedSecret = (req.headers['x-cron-secret'] || req.body?.cron_secret || '').trim();

    if (!expectedSecret || providedSecret !== expectedSecret) {
      return res.status(401).json({ success: false, message: 'Unauthorized cron trigger.' });
    }

    const result = await startWeeklyEmailBatch({
      sendingType: 'automatic',
      periodMode: 'previous_week',
      triggeredBy: null,
      waitForCompletion: true,
    });

    res.json({ success: true, result });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ success: false, message: err.message });
  }
});

module.exports = router;
