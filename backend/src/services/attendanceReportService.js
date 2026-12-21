const supabase = require('../config/supabase');

const IST_TIMEZONE = 'Asia/Kolkata';

const MONTH_NAMES_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Returns current calendar date parts in Asia/Kolkata (IST) regardless of server host timezone.
 */
function getIstDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const map = {};
  parts.forEach((p) => {
    if (p.type !== 'literal') map[p.type] = p.value;
  });
  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10);
  const day = parseInt(map.day, 10);
  const utcMid = new Date(Date.UTC(year, month - 1, day));
  const dayOfWeek = utcMid.getUTCDay(); // 0=Sun .. 6=Sat

  return {
    year,
    month,
    day,
    dayOfWeek,
    isoDate: `${map.year}-${map.month}-${map.day}`,
  };
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatReadableDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = WEEKDAY_SHORT[dt.getUTCDay()];
  const monthLabel = MONTH_NAMES_SHORT[m - 1];
  return `${weekday}, ${String(d).padStart(2, '0')} ${monthLabel} ${y}`;
}

function formatShortDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map((n) => parseInt(n, 10));
  return `${String(d).padStart(2, '0')} ${MONTH_NAMES_SHORT[m - 1]} ${y}`;
}

/**
 * Computes the reporting period in Asia/Kolkata (IST).
 * - 'previous_week' (default for Monday cron & standard manual verification):
 *   Previous Monday to Previous Sunday.
 * - 'current_week' (optional for mid-week manual testing):
 *   This week's Monday through today (IST).
 */
function getReportingPeriod(mode = 'previous_week', referenceDate = new Date()) {
  const todayIst = getIstDateParts(referenceDate);
  const mondayOffset = (todayIst.dayOfWeek + 6) % 7; // Mon=0 .. Sun=6
  const currentWeekMonday = addDaysIso(todayIst.isoDate, -mondayOffset);

  let startDate;
  let endDate;
  if (mode === 'current_week') {
    startDate = currentWeekMonday;
    endDate = todayIst.isoDate;
  } else {
    startDate = addDaysIso(currentWeekMonday, -7);
    endDate = addDaysIso(currentWeekMonday, -1);
  }

  return {
    mode: mode === 'current_week' ? 'current_week' : 'previous_week',
    startDate,
    endDate,
    label: `${formatShortDate(startDate)} – ${formatShortDate(endDate)}`,
    timezone: IST_TIMEZONE,
  };
}

/**
 * Fetches all rows from a Supabase query builder using pagination so 1000-row REST limits never truncate records.
 */
async function fetchAllPaginated(buildQuery, pageSize = 1000) {
  const rows = [];
  let from = 0;
  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

/**
 * Generates individual weekly attendance reports for every active student
 * using the existing students, attendance_sessions, and attendance_records tables.
 */
async function generateWeeklyAttendanceReports({ startDate, endDate }) {
  // 1. Fetch all active students with class & section metadata
  const students = await fetchAllPaginated(() =>
    supabase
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
        classes (id, name, code, departments (name)),
        sections (id, name)
      `)
      .eq('is_active', true)
      .order('roll_no', { ascending: true })
  );

  // Sort in exact institutional attendance register order: Section (IT A, IT B) -> numeric Roll No -> Register No
  students.sort((a, b) => {
    const secA = a.sections?.name || '';
    const secB = b.sections?.name || '';
    const secCmp = secA.localeCompare(secB, undefined, { numeric: true });
    if (secCmp !== 0) return secCmp;
    const rollCmp = String(a.roll_no || '').localeCompare(String(b.roll_no || ''), undefined, { numeric: true });
    if (rollCmp !== 0) return rollCmp;
    return String(a.register_no || '').localeCompare(String(b.register_no || ''), undefined, { numeric: true });
  });

  // 2. Fetch non-cancelled attendance sessions inside the reporting period
  const sessions = await fetchAllPaginated(() =>
    supabase
      .from('attendance_sessions')
      .select(`
        id,
        class_id,
        section_id,
        subject_id,
        attendance_date,
        period_number,
        status,
        subjects (id, name, code)
      `)
      .gte('attendance_date', startDate)
      .lte('attendance_date', endDate)
      .neq('status', 'cancelled')
      .order('attendance_date', { ascending: true })
      .order('period_number', { ascending: true })
  );

  const sessionMap = new Map();
  const sessionIds = [];
  sessions.forEach((sess) => {
    sessionMap.set(sess.id, sess);
    sessionIds.push(sess.id);
  });

  // 3. Fetch attendance records for those sessions in safe chunks
  const recordsByStudent = new Map();
  const chunkSize = 150;
  for (let i = 0; i < sessionIds.length; i += chunkSize) {
    const chunkIds = sessionIds.slice(i, i + chunkSize);
    const recordsChunk = await fetchAllPaginated(() =>
      supabase
        .from('attendance_records')
        .select('id, attendance_session_id, student_id, status, remarks')
        .in('attendance_session_id', chunkIds)
    );

    recordsChunk.forEach((rec) => {
      if (!recordsByStudent.has(rec.student_id)) {
        recordsByStudent.set(rec.student_id, []);
      }
      recordsByStudent.get(rec.student_id).push(rec);
    });
  }

  // 4. Build strictly isolated individual report per student
  return students.map((student) => {
    const studentRecords = recordsByStudent.get(student.id) || [];

    // Align records with session details and sort chronologically
    const details = [];
    let presentCount = 0;
    let absentCount = 0;

    studentRecords.forEach((rec) => {
      const sess = sessionMap.get(rec.attendance_session_id);
      if (!sess) return;

      const normalizedStatus = String(rec.status || '').toLowerCase();
      // Matches existing calculation rule in reports.js & api.js: 'present' and 'od' count as attended
      const isPresent = normalizedStatus === 'present' || normalizedStatus === 'od';

      if (isPresent) {
        presentCount += 1;
      } else {
        absentCount += 1;
      }

      let displayStatus = 'Absent';
      if (normalizedStatus === 'present') displayStatus = 'Present';
      else if (normalizedStatus === 'od') displayStatus = 'Present (OD)';
      else if (normalizedStatus === 'late') displayStatus = 'Late';

      details.push({
        date: sess.attendance_date,
        formattedDate: formatReadableDate(sess.attendance_date),
        periodNumber: sess.period_number,
        subjectName: sess.subjects?.name || 'Subject',
        subjectCode: sess.subjects?.code || '',
        status: normalizedStatus,
        displayStatus,
        isPresent,
        remarks: rec.remarks || '',
      });
    });

    details.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.periodNumber || 0) - (b.periodNumber || 0);
    });

    const totalConducted = details.length;
    const attendancePercentage = totalConducted > 0
      ? Number(((presentCount / totalConducted) * 100).toFixed(1))
      : null;

    return {
      student: {
        id: student.id,
        register_no: student.register_no,
        roll_no: student.roll_no,
        full_name: student.full_name,
        email: student.email ? student.email.trim() : '',
        class_name: student.classes?.name || '',
        section_name: student.sections?.name || '',
        department_name: student.classes?.departments?.name || 'Information Technology',
      },
      summary: {
        totalConducted,
        presentCount,
        absentCount,
        attendancePercentage,
      },
      dateWiseDetails: details,
    };
  });
}

module.exports = {
  IST_TIMEZONE,
  getIstDateParts,
  getReportingPeriod,
  generateWeeklyAttendanceReports,
};
