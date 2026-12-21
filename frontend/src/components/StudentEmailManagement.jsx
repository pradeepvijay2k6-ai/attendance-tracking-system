import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  getStudentEmailsListApi,
  updateStudentEmailApi,
  getEmailSettingsApi,
  updateEmailSettingsApi,
  testEmailConnectionApi,
  getEmailDeliveryLogsApi,
  toggleWeeklyEmailScheduleApi
} from '../services/api';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function StudentEmailManagement({ classesList = [], sectionsList = [], onFeedback }) {
  const [subView, setSubView] = useState('directory'); // 'directory' | 'settings' | 'logs'
  const [loading, setLoading] = useState(true);
  const [students, setStudents] = useState([]);

  // Filters
  const [search, setSearch] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [filterSection, setFilterSection] = useState('');
  const [filterStatus, setFilterStatus] = useState(''); // '', 'configured', 'missing'

  // Inline email draft map: { [studentId]: string }
  const [emailDrafts, setEmailDrafts] = useState({});
  const [rowErrors, setRowErrors] = useState({});
  const [savingRowId, setSavingRowId] = useState(null);
  const [savedRowId, setSavedRowId] = useState(null);

  // Sender Settings State
  const [settings, setSettings] = useState({
    sender_name: 'College Attendance System',
    reply_to_email: '',
    weekly_enabled: true,
    is_configured: false,
    provider: 'smtp',
    smtp_host: null,
    smtp_port: 465,
    smtp_user_masked: null,
    from_address: null,
    cron_day_label: 'Monday 08:00 AM IST'
  });
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [togglingSchedule, setTogglingSchedule] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState(null);

  // Delivery Logs State
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logFilterType, setLogFilterType] = useState('');
  const [logFilterStatus, setLogFilterStatus] = useState('');
  const [migrationRequired, setMigrationRequired] = useState(false);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getStudentEmailsListApi();
      const list = res.students || [];
      setStudents(list);
      const drafts = {};
      list.forEach((s) => {
        drafts[s.id] = s.email || '';
      });
      setEmailDrafts(drafts);
    } catch (err) {
      onFeedback?.({ type: 'error', message: err.message || 'Failed to load student email list.' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await getEmailDeliveryLogsApi({
        sending_type: logFilterType,
        delivery_status: logFilterStatus,
        limit: 150
      });
      setLogs(res.logs || []);
      setMigrationRequired(Boolean(res.migration_required));
    } catch (err) {
      onFeedback?.({ type: 'error', message: err.message || 'Failed to load delivery logs.' });
    } finally {
      setLogsLoading(false);
    }
  }, [logFilterType, logFilterStatus, onFeedback]);

  useEffect(() => {
    let active = true;
    Promise.all([
      getStudentEmailsListApi(),
      getEmailSettingsApi().catch(() => null)
    ])
      .then(([studentsRes, settingsRes]) => {
        if (!active) return;
        const list = studentsRes?.students || [];
        setStudents(list);
        const drafts = {};
        list.forEach((s) => {
          drafts[s.id] = s.email || '';
        });
        setEmailDrafts(drafts);
        if (settingsRes?.settings) {
          setSettings((prev) => ({ ...prev, ...settingsRes.settings }));
        }
      })
      .catch((err) => {
        if (!active) return;
        onFeedback?.({ type: 'error', message: err.message || 'Failed to load student email list.' });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [onFeedback]);

  useEffect(() => {
    if (subView !== 'logs') return;
    let active = true;
    getEmailDeliveryLogsApi({
      sending_type: logFilterType,
      delivery_status: logFilterStatus,
      limit: 150
    })
      .then((res) => {
        if (!active) return;
        setLogs(res.logs || []);
        setMigrationRequired(Boolean(res.migration_required));
      })
      .catch((err) => {
        if (!active) return;
        onFeedback?.({ type: 'error', message: err.message || 'Failed to load delivery logs.' });
      })
      .finally(() => {
        if (active) setLogsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [subView, logFilterType, logFilterStatus, onFeedback]);

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      if (filterClass && s.class_id !== filterClass) return false;
      if (filterSection && s.section_id !== filterSection) return false;
      if (filterStatus === 'configured' && !s.email_configured) return false;
      if (filterStatus === 'missing' && s.email_configured) return false;
      if (q) {
        const hay = [
          s.full_name,
          s.register_no,
          s.roll_no,
          s.email,
          s.classes?.name,
          s.sections?.name,
          s.classes?.departments?.name
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [students, search, filterClass, filterSection, filterStatus]);

  const totalCount = students.length;
  const configuredCount = useMemo(
    () => students.filter((s) => s.email_configured).length,
    [students]
  );
  const missingCount = totalCount - configuredCount;

  const handleDraftChange = (studentId, val) => {
    setEmailDrafts((prev) => ({ ...prev, [studentId]: val }));
    setRowErrors((prev) => {
      if (!prev[studentId]) return prev;
      const copy = { ...prev };
      delete copy[studentId];
      return copy;
    });
  };

  const handleSaveEmail = async (student) => {
    const draft = (emailDrafts[student.id] || '').trim().toLowerCase();
    if (!draft) {
      setRowErrors((prev) => ({ ...prev, [student.id]: 'Email address is required.' }));
      return;
    }
    if (!EMAIL_PATTERN.test(draft)) {
      setRowErrors((prev) => ({ ...prev, [student.id]: 'Enter a valid email (e.g. name@ssn.edu.in).' }));
      return;
    }

    try {
      setSavingRowId(student.id);
      const res = await updateStudentEmailApi(student.id, draft);
      const updated = res.student;

      setStudents((prev) =>
        prev.map((item) => (item.id === student.id ? updated : item))
      );
      setEmailDrafts((prev) => ({ ...prev, [student.id]: updated.email || draft }));
      setSavedRowId(student.id);
      setTimeout(() => {
        setSavedRowId((curr) => (curr === student.id ? null : curr));
      }, 2500);
      onFeedback?.({
        type: 'success',
        message: res.message || `Saved email for ${student.full_name}.`
      });
    } catch (err) {
      const msg = err.message || 'Could not update email.';
      setRowErrors((prev) => ({ ...prev, [student.id]: msg }));
      onFeedback?.({ type: 'error', message: msg });
    } finally {
      setSavingRowId(null);
    }
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    if (settings.reply_to_email && !EMAIL_PATTERN.test(settings.reply_to_email.trim())) {
      onFeedback?.({ type: 'error', message: 'Reply-To email format is invalid.' });
      return;
    }
    try {
      setSettingsSaving(true);
      const res = await updateEmailSettingsApi({
        sender_name: settings.sender_name,
        reply_to_email: settings.reply_to_email,
        weekly_enabled: settings.weekly_enabled
      });
      if (res?.settings) {
        setSettings((prev) => ({ ...prev, ...res.settings }));
      }
      onFeedback?.({ type: 'success', message: res.message || 'Email configuration saved.' });
    } catch (err) {
      onFeedback?.({ type: 'error', message: err.message || 'Failed to save email settings.' });
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setConnResult(null);
    try {
      const res = await testEmailConnectionApi();
      setConnResult({ ok: true, message: res.message || 'Sender connection verified successfully.' });
    } catch (err) {
      setConnResult({ ok: false, message: err.message });
    } finally {
      setTestingConn(false);
    }
  };

  const handleToggleMondaySchedule = async () => {
    const nextEnabled = !settings.weekly_enabled;
    if (
      nextEnabled &&
      !window.confirm('Enable automated Monday 08:00 AM IST weekly attendance emails for all configured students?')
    ) {
      return;
    }
    try {
      setTogglingSchedule(true);
      const res = await toggleWeeklyEmailScheduleApi(nextEnabled);
      setSettings((prev) => ({ ...prev, weekly_enabled: Boolean(res.weekly_enabled) }));
      onFeedback?.({ type: 'success', message: res.message });
    } catch (err) {
      onFeedback?.({ type: 'error', message: err.message || 'Failed to update Monday schedule.' });
    } finally {
      setTogglingSchedule(false);
    }
  };

  return (
    <div className="admin-section-card">
      {/* Section Header & Sub-Navigation */}
      <div className="section-toolbar" style={{ alignItems: 'flex-start', marginBottom: '1.25rem' }}>
        <div>
          <h2>Student Email Management</h2>
          <p style={{ color: '#64748b', fontSize: '0.85rem', marginTop: '4px' }}>
            Manage individual student email addresses for Automated Weekly Attendance Reports (sent Mondays 08:00 AM IST).
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`terminal-btn ${subView === 'directory' ? 'primary' : 'secondary'}`}
            onClick={() => setSubView('directory')}
          >
            Student Emails ({totalCount})
          </button>
          <button
            type="button"
            className={`terminal-btn ${subView === 'settings' ? 'primary' : 'secondary'}`}
            onClick={() => setSubView('settings')}
          >
            Sender Configuration
          </button>
          <button
            type="button"
            className={`terminal-btn ${subView === 'logs' ? 'primary' : 'secondary'}`}
            onClick={() => {
              setLogsLoading(true);
              setSubView('logs');
            }}
          >
            Delivery Logs
          </button>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <div className="stats-grid" style={{ marginBottom: '1.5rem' }}>
        <div className="stat-card" style={{ padding: '14px 18px' }}>
          <div className="stat-val" style={{ fontSize: '1.6rem' }}>{totalCount}</div>
          <div className="stat-lbl">Registered Students</div>
        </div>
        <div className="stat-card" style={{ padding: '14px 18px', borderColor: '#bbf7d0' }}>
          <div className="stat-val" style={{ fontSize: '1.6rem', color: '#15803d' }}>{configuredCount}</div>
          <div className="stat-lbl">Configured Emails</div>
        </div>
        <div className="stat-card" style={{ padding: '14px 18px', borderColor: missingCount > 0 ? '#fde68a' : '#e2e8f0' }}>
          <div className="stat-val" style={{ fontSize: '1.6rem', color: missingCount > 0 ? '#b45309' : '#334155' }}>
            {missingCount}
          </div>
          <div className="stat-lbl">Missing / Invalid Emails</div>
        </div>
        <div className="stat-card" style={{ padding: '14px 18px', borderColor: settings.weekly_enabled ? '#bbf7d0' : '#fde68a' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div>
              <div className="stat-val" style={{ fontSize: '1.05rem', color: settings.is_configured ? '#15803d' : '#b45309' }}>
                {settings.is_configured ? 'Email Ready' : 'Env Setup Needed'}
              </div>
              <div className="stat-lbl">
                Monday 8 AM IST: <strong>{settings.weekly_enabled ? 'Active' : 'Paused'}</strong>
              </div>
            </div>
            <button
              type="button"
              disabled={togglingSchedule}
              onClick={handleToggleMondaySchedule}
              style={{
                padding: '6px 10px',
                borderRadius: '6px',
                border: 'none',
                cursor: 'pointer',
                fontSize: '0.75rem',
                fontWeight: '700',
                background: settings.weekly_enabled ? '#fef3c7' : '#dcfce7',
                color: settings.weekly_enabled ? '#92400e' : '#166534',
                whiteSpace: 'nowrap'
              }}
            >
              {togglingSchedule ? 'Updating...' : settings.weekly_enabled ? 'Pause Mon' : 'Enable Mon'}
            </button>
          </div>
        </div>
      </div>

      {/* SUBVIEW 1: STUDENT EMAIL DIRECTORY */}
      {subView === 'directory' && (
        <>
          <div className="section-toolbar">
            <div className="search-filters">
              <input
                type="text"
                placeholder="Search student name, register no, roll no, or email..."
                className="search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select className="filter-select" value={filterClass} onChange={(e) => setFilterClass(e.target.value)}>
                <option value="">All Classes</option>
                {classesList.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <select className="filter-select" value={filterSection} onChange={(e) => setFilterSection(e.target.value)}>
                <option value="">All Sections</option>
                {sectionsList.map((sec) => (
                  <option key={sec.id} value={sec.id}>{sec.name}</option>
                ))}
              </select>
              <select className="filter-select" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
                <option value="">All Email Statuses</option>
                <option value="configured">Configured Only</option>
                <option value="missing">Missing Only</option>
              </select>
            </div>

            <button type="button" className="terminal-btn secondary" onClick={loadStudents} disabled={loading}>
              {loading ? 'Refreshing...' : 'Refresh List'}
            </button>
          </div>

          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Student Name</th>
                  <th>Register No / Roll No</th>
                  <th>Department &amp; Class</th>
                  <th>Email Status</th>
                  <th style={{ minWidth: '280px' }}>Registered Email Address</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="6" style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                      Loading registered students...
                    </td>
                  </tr>
                ) : filteredStudents.length === 0 ? (
                  <tr>
                    <td colSpan="6" style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                      No students match your current search or filter criteria.
                    </td>
                  </tr>
                ) : (
                  filteredStudents.map((s) => {
                    const draft = emailDrafts[s.id] ?? '';
                    const isDirty = draft.trim().toLowerCase() !== (s.email || '').trim().toLowerCase();
                    const isSaving = savingRowId === s.id;
                    const justSaved = savedRowId === s.id;
                    const errMsg = rowErrors[s.id];

                    return (
                      <tr key={s.id}>
                        <td>
                          <strong>{s.full_name}</strong>
                        </td>
                        <td>
                          <div><code>{s.register_no}</code></div>
                          <small style={{ color: '#64748b' }}>Roll: {s.roll_no}</small>
                        </td>
                        <td>
                          <div style={{ fontWeight: '600', color: '#0f172a', fontSize: '0.86rem' }}>
                            {s.classes?.departments?.name || 'Information Technology'}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                            {s.classes?.name || 'Class'} {s.sections?.name ? `· ${s.sections.name}` : ''}
                          </div>
                        </td>
                        <td>
                          <span className={`status-badge ${s.email_configured ? 'status-safe' : 'status-warning'}`}>
                            {s.email_configured ? 'Configured' : 'Missing'}
                          </span>
                        </td>
                        <td>
                          <input
                            type="email"
                            value={draft}
                            onChange={(e) => handleDraftChange(s.id, e.target.value)}
                            placeholder="Enter student email (e.g. name@ssn.edu.in)"
                            aria-label={`Email address for ${s.full_name}`}
                            style={{
                              width: '100%',
                              padding: '7px 10px',
                              borderRadius: '6px',
                              border: errMsg ? '1px solid #ef4444' : '1px solid #cbd5e1',
                              fontSize: '0.85rem',
                              background: '#ffffff',
                              color: '#0f172a'
                            }}
                          />
                          {errMsg && (
                            <div style={{ color: '#b91c1c', fontSize: '0.74rem', marginTop: '4px', fontWeight: '600' }}>
                              {errMsg}
                            </div>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="terminal-btn primary"
                            disabled={isSaving || (!isDirty && s.email_configured && !errMsg)}
                            onClick={() => handleSaveEmail(s)}
                            style={{
                              padding: '6px 12px',
                              fontSize: '0.8rem',
                              minWidth: '92px',
                              opacity: isSaving || (!isDirty && s.email_configured && !errMsg) ? 0.65 : 1
                            }}
                          >
                            {isSaving
                              ? 'Saving...'
                              : justSaved
                              ? 'Saved'
                              : s.email_configured
                              ? 'Update'
                              : 'Save'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* SUBVIEW 2: SENDER EMAIL CONFIGURATION */}
      {subView === 'settings' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.5rem' }}>
          <form onSubmit={handleSaveSettings} style={{ background: '#f8fafc', padding: '20px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <h3 style={{ marginBottom: '6px', color: '#0f172a' }}>Sender Profile &amp; Weekly Automation</h3>
            <p style={{ color: '#64748b', fontSize: '0.83rem', marginBottom: '16px' }}>
              Configure display details for student weekly attendance emails. Passwords and API keys stay exclusively in server environment variables.
            </p>

            <div className="form-group">
              <label>Sender Display Name</label>
              <input
                type="text"
                required
                value={settings.sender_name || ''}
                onChange={(e) => setSettings({ ...settings, sender_name: e.target.value })}
                placeholder="College Attendance System"
              />
            </div>

            <div className="form-group">
              <label>Reply-To Email Address (Optional)</label>
              <input
                type="email"
                value={settings.reply_to_email || ''}
                onChange={(e) => setSettings({ ...settings, reply_to_email: e.target.value })}
                placeholder="advisor@ssn.edu.in"
              />
            </div>

            <div className="form-group" style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '12px' }}>
              <input
                id="weekly-enabled-toggle"
                type="checkbox"
                checked={Boolean(settings.weekly_enabled)}
                onChange={(e) => setSettings({ ...settings, weekly_enabled: e.target.checked })}
                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
              />
              <label htmlFor="weekly-enabled-toggle" style={{ margin: 0, cursor: 'pointer', fontWeight: '600' }}>
                Enable Automated Monday Weekly Emails (08:00 AM IST)
              </label>
            </div>

            <div style={{ marginTop: '16px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button type="submit" className="terminal-btn primary" disabled={settingsSaving}>
                {settingsSaving ? 'Saving...' : 'Save Configuration'}
              </button>
              <button type="button" className="terminal-btn secondary" onClick={handleTestConnection} disabled={testingConn}>
                {testingConn ? 'Testing SMTP...' : 'Test Sender Connection'}
              </button>
            </div>

            {connResult && (
              <div
                className={`feedback-alert ${connResult.ok ? 'success' : 'error'}`}
                style={{ marginTop: '12px', padding: '10px 12px', fontSize: '0.84rem' }}
              >
                <span>{connResult.message}</span>
              </div>
            )}
          </form>

          <div style={{ background: '#ffffff', padding: '20px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <h3 style={{ marginBottom: '10px', color: '#0f172a' }}>Server Credential Status</h3>
            <p style={{ color: '#64748b', fontSize: '0.83rem', marginBottom: '14px' }}>
              Credentials are never exposed to client code. Configure these in <code>backend/.env</code> or your hosting dashboard:
            </p>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.85rem' }}>
              <li>
                <strong>Provider:</strong> <code>{(settings.provider || 'smtp').toUpperCase()}</code>
              </li>
              <li>
                <strong>Credential Status:</strong>{' '}
                <span className={`status-badge ${settings.is_configured ? 'status-safe' : 'status-warning'}`}>
                  {settings.is_configured ? 'Configured on Server' : 'Missing Server Credentials'}
                </span>
              </li>
              <li>
                <strong>SMTP Host / Port:</strong>{' '}
                <code>{settings.smtp_host ? `${settings.smtp_host}:${settings.smtp_port}` : 'Not set'}</code>
              </li>
              <li>
                <strong>Authenticated User:</strong>{' '}
                <code>{settings.smtp_user_masked || 'Not set'}</code>
              </li>
              <li>
                <strong>From Address:</strong>{' '}
                <code>{settings.from_address || 'Not set'}</code>
              </li>
              <li>
                <strong>Cron Schedule:</strong>{' '}
                <code>{settings.cron_schedule || '0 8 * * 1'} ({settings.cron_timezone || 'Asia/Kolkata'})</code>
              </li>
            </ul>
          </div>
        </div>
      )}

      {/* SUBVIEW 3: EMAIL DELIVERY LOGS */}
      {subView === 'logs' && (
        <>
          <div className="section-toolbar">
            <div className="search-filters">
              <select className="filter-select" value={logFilterType} onChange={(e) => setLogFilterType(e.target.value)}>
                <option value="">All Sending Types</option>
                <option value="automatic">Automatic (Monday Weekly)</option>
                <option value="manual">Manual (Test / Verification)</option>
              </select>
              <select className="filter-select" value={logFilterStatus} onChange={(e) => setLogFilterStatus(e.target.value)}>
                <option value="">All Delivery Statuses</option>
                <option value="success">Success</option>
                <option value="failed">Failed</option>
                <option value="skipped">Skipped</option>
              </select>
            </div>
            <button type="button" className="terminal-btn secondary" onClick={loadLogs} disabled={logsLoading}>
              {logsLoading ? 'Refreshing...' : 'Refresh Logs'}
            </button>
          </div>

          {migrationRequired && (
            <div className="feedback-alert warning" style={{ marginBottom: '1rem' }}>
              <span>
                Run <code>backend/src/db/migrations/add_weekly_email_reporting.sql</code> in Supabase SQL Editor to enable delivery logs.
              </span>
            </div>
          )}

          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Date &amp; Time</th>
                  <th>Student</th>
                  <th>Email Address</th>
                  <th>Reporting Period</th>
                  <th>Sending Type</th>
                  <th>Status</th>
                  <th>Details / Failure Reason</th>
                </tr>
              </thead>
              <tbody>
                {logsLoading ? (
                  <tr>
                    <td colSpan="7" style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                      Loading email delivery logs...
                    </td>
                  </tr>
                ) : logs.length === 0 ? (
                  <tr>
                    <td colSpan="7" style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                      No email delivery records logged yet.
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => {
                    const statusClass =
                      log.delivery_status === 'success'
                        ? 'status-safe'
                        : log.delivery_status === 'failed'
                        ? 'status-critical'
                        : 'status-warning';

                    return (
                      <tr key={log.id}>
                        <td style={{ whiteSpace: 'nowrap', fontSize: '0.8rem', color: '#475569' }}>
                          {log.sent_at
                            ? new Date(log.sent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                            : '—'}
                        </td>
                        <td>
                          <strong>{log.students?.full_name || 'Student'}</strong>
                          {log.students?.register_no && (
                            <div><code style={{ fontSize: '0.75rem' }}>{log.students.register_no}</code></div>
                          )}
                        </td>
                        <td>
                          {log.student_email ? <code>{log.student_email}</code> : <span style={{ color: '#94a3b8' }}>Not Configured</span>}
                        </td>
                        <td style={{ fontSize: '0.82rem' }}>{log.reporting_period_label}</td>
                        <td>
                          <span className={`badge ${log.sending_type === 'automatic' ? 'role-admin' : 'role-teacher'}`}>
                            {log.sending_type === 'automatic' ? 'Automatic' : 'Manual Test'}
                          </span>
                        </td>
                        <td>
                          <span className={`status-badge ${statusClass}`}>
                            {log.delivery_status.toUpperCase()}
                          </span>
                        </td>
                        <td style={{ fontSize: '0.8rem', color: '#475569', maxWidth: '260px' }}>
                          {log.failure_reason ? (
                            <span style={{ color: '#b91c1c' }}>{log.failure_reason}</span>
                          ) : (
                            <span>Sent ({log.attempt_count || 1} attempt)</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
