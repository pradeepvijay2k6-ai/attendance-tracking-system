function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAttendanceAccent(pct) {
  if (pct === null || pct === undefined) {
    return { bg: '#f1f5f9', text: '#334155', label: 'No Classes Recorded' };
  }
  if (pct >= 75) {
    return { bg: '#dcfce7', text: '#166534', label: 'Good Standing (>= 75%)' };
  }
  if (pct >= 65) {
    return { bg: '#fef3c7', text: '#92400e', label: 'Attendance Warning (65% - 74%)' };
  }
  return { bg: '#fee2e2', text: '#991b1b', label: 'Critical Shortage (< 65%)' };
}

/**
 * Builds the individual student Weekly Attendance Report email (HTML + plain text).
 * Strictly includes only the target student's own attendance information.
 */
function buildWeeklyAttendanceEmail({
  report,
  periodLabel,
  senderName = 'College Attendance System',
  sendingType = 'automatic',
}) {
  const { student, summary, dateWiseDetails } = report;
  const pctDisplay = summary.attendancePercentage !== null
    ? `${summary.attendancePercentage}%`
    : 'N/A';

  const accent = getAttendanceAccent(summary.attendancePercentage);
  const subject = `Weekly Attendance Report – ${periodLabel}`;

  const classSectionLabel = [student.class_name, student.section_name]
    .filter(Boolean)
    .join(' · ') || 'Department Roster';

  const rowsHtml = dateWiseDetails.length > 0
    ? dateWiseDetails.map((item) => {
        const statusColor = item.isPresent ? '#166534' : '#991b1b';
        const statusBg = item.isPresent ? '#dcfce7' : '#fee2e2';
        const subjectLabel = item.subjectCode
          ? `${escapeHtml(item.subjectCode)} — ${escapeHtml(item.subjectName)}`
          : escapeHtml(item.subjectName);

        return `
          <tr>
            <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;white-space:nowrap;">${escapeHtml(item.formattedDate)}</td>
            <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#334155;text-align:center;">P${escapeHtml(item.periodNumber)}</td>
            <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">${subjectLabel}</td>
            <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-align:right;">
              <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${statusBg};color:${statusColor};">
                ${escapeHtml(item.displayStatus)}
              </span>
            </td>
          </tr>
        `;
      }).join('')
    : `
      <tr>
        <td colspan="4" style="padding:20px 12px;text-align:center;color:#64748b;font-size:13px;">
          No attendance sessions were conducted during this reporting period.
        </td>
      </tr>
    `;

  const modeNoteHtml = sendingType === 'manual'
    ? `<p style="margin:8px 0 0;font-size:11px;color:#64748b;">Delivery mode: Manual verification dispatch</p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="background-color:#0f172a;padding:24px 28px;color:#ffffff;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#94a3b8;">
                ${escapeHtml(senderName)}
              </div>
              <h1 style="margin:6px 0 4px;font-size:20px;font-weight:700;color:#ffffff;">
                Weekly Attendance Report
              </h1>
              <div style="font-size:13px;color:#cbd5e1;">
                Reporting Period: <strong style="color:#ffffff;">${escapeHtml(periodLabel)}</strong>
              </div>
            </td>
          </tr>

          <!-- Student Info -->
          <tr>
            <td style="padding:24px 28px 12px;">
              <p style="margin:0 0 14px;font-size:14px;color:#334155;">
                Dear <strong>${escapeHtml(student.full_name)}</strong>, here is your individual attendance summary for the week <strong>${escapeHtml(periodLabel)}</strong>.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
                <tr>
                  <td style="padding:12px 16px;font-size:13px;color:#475569;width:50%;">
                    <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;">Student Name</div>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px;">${escapeHtml(student.full_name)}</div>
                  </td>
                  <td style="padding:12px 16px;font-size:13px;color:#475569;width:50%;">
                    <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;">Register Number</div>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px;">${escapeHtml(student.register_no)}</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 16px 12px;font-size:13px;color:#475569;">
                    <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;">Class &amp; Section</div>
                    <div style="font-weight:600;color:#0f172a;margin-top:2px;">${escapeHtml(classSectionLabel)}</div>
                  </td>
                  <td style="padding:0 16px 12px;font-size:13px;color:#475569;">
                    <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;">Status</div>
                    <div style="margin-top:3px;">
                      <span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:${accent.bg};color:${accent.text};">
                        ${escapeHtml(accent.label)}
                      </span>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- KPI Summary -->
          <tr>
            <td style="padding:12px 28px 20px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="25%" style="padding:4px;">
                    <div style="border:1px solid #e2e8f0;border-radius:8px;padding:12px 8px;text-align:center;">
                      <div style="font-size:20px;font-weight:800;color:#0f172a;">${summary.totalConducted}</div>
                      <div style="font-size:11px;color:#64748b;margin-top:2px;">Conducted</div>
                    </div>
                  </td>
                  <td width="25%" style="padding:4px;">
                    <div style="border:1px solid #bbf7d0;background:#f0fdf4;border-radius:8px;padding:12px 8px;text-align:center;">
                      <div style="font-size:20px;font-weight:800;color:#166534;">${summary.presentCount}</div>
                      <div style="font-size:11px;color:#15803d;margin-top:2px;">Present</div>
                    </div>
                  </td>
                  <td width="25%" style="padding:4px;">
                    <div style="border:1px solid #fecaca;background:#fef2f2;border-radius:8px;padding:12px 8px;text-align:center;">
                      <div style="font-size:20px;font-weight:800;color:#991b1b;">${summary.absentCount}</div>
                      <div style="font-size:11px;color:#b91c1c;margin-top:2px;">Absent</div>
                    </div>
                  </td>
                  <td width="25%" style="padding:4px;">
                    <div style="border:1px solid #e2e8f0;background:${accent.bg};border-radius:8px;padding:12px 8px;text-align:center;">
                      <div style="font-size:20px;font-weight:800;color:${accent.text};">${escapeHtml(pctDisplay)}</div>
                      <div style="font-size:11px;color:${accent.text};margin-top:2px;">Percentage</div>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Date-wise Attendance Details -->
          <tr>
            <td style="padding:0 28px 24px;">
              <h2 style="margin:0 0 10px;font-size:14px;font-weight:700;color:#0f172a;text-transform:uppercase;letter-spacing:0.04em;">
                Date-Wise Attendance Details
              </h2>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:8px;border-collapse:collapse;">
                <thead>
                  <tr style="background-color:#f1f5f9;">
                    <th align="left" style="padding:10px 12px;font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;border-bottom:1px solid #e2e8f0;">Date</th>
                    <th align="center" style="padding:10px 12px;font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;border-bottom:1px solid #e2e8f0;">Period</th>
                    <th align="left" style="padding:10px 12px;font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;border-bottom:1px solid #e2e8f0;">Subject</th>
                    <th align="right" style="padding:10px 12px;font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;border-bottom:1px solid #e2e8f0;">Status</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHtml}
                </tbody>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
              <p style="margin:0;">
                This is an automated attendance report generated by <strong>${escapeHtml(senderName)}</strong>.
                If you notice any discrepancy, please contact your class advisor or department office.
              </p>
              ${modeNoteHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines = [
    `${senderName} - Weekly Attendance Report`,
    `Reporting Period: ${periodLabel}`,
    `Student Name: ${student.full_name}`,
    `Register Number: ${student.register_no}`,
    `Class & Section: ${classSectionLabel}`,
    '',
    `Total Classes Conducted: ${summary.totalConducted}`,
    `Present Count: ${summary.presentCount}`,
    `Absent Count: ${summary.absentCount}`,
    `Attendance Percentage: ${pctDisplay}`,
    '',
    'Date-Wise Attendance Details:',
    ...(dateWiseDetails.length > 0
      ? dateWiseDetails.map(
          (d) => `- ${d.formattedDate} | Period ${d.periodNumber} | ${d.subjectCode ? `${d.subjectCode} - ` : ''}${d.subjectName}: ${d.displayStatus}`
        )
      : ['- No attendance sessions were conducted during this reporting period.']),
  ];

  return {
    subject,
    html,
    text: textLines.join('\n'),
  };
}

module.exports = {
  buildWeeklyAttendanceEmail,
};
