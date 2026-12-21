import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  getEmailReportPreviewApi,
  sendAttendanceReportsNowApi,
  getEmailBatchStatusApi
} from '../services/api';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function SendReportsNowModal({ isOpen, onClose }) {
  const [targetScope, setTargetScope] = useState('selected'); // 'selected' | 'all'
  const [selectedStudentIds, setSelectedStudentIds] = useState([]);
  const [studentSearch, setStudentSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [overrideEmail, setOverrideEmail] = useState('');

  const [periodMode, setPeriodMode] = useState('previous_week');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');

  const [isSending, setIsSending] = useState(false);
  const [batch, setBatch] = useState(null);
  const pollTimerRef = useRef(null);
  const activeBatchRef = useRef(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startPollingBatch = useCallback((batchId) => {
    stopPolling();
    pollTimerRef.current = setInterval(async () => {
      try {
        const res = await getEmailBatchStatusApi(batchId);
        if (res?.batch) {
          activeBatchRef.current = res.batch;
          setBatch(res.batch);
          if (res.batch.status === 'completed' || res.batch.status === 'failed') {
            stopPolling();
            setIsSending(false);
            if (res.batch.status === 'failed' && res.batch.error) {
              setError(res.batch.error);
            }
          }
        }
      } catch (err) {
        stopPolling();
        setIsSending(false);
        setError(err.message || 'Lost connection while tracking email batch.');
      }
    }, 1500);
  }, [stopPolling]);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  useEffect(() => {
    if (!isOpen) {
      stopPolling();
      return;
    }

    if (activeBatchRef.current && activeBatchRef.current.status === 'processing') {
      return;
    }

    let cancelled = false;
    async function loadPreview() {
      setPreviewLoading(true);
      setError('');
      try {
        const res = await getEmailReportPreviewApi(periodMode);
        if (!cancelled) {
          setPreview(res);
          if (res.active_batch && res.active_batch.status === 'processing') {
            activeBatchRef.current = res.active_batch;
            setBatch(res.active_batch);
            setIsSending(true);
            startPollingBatch(res.active_batch.batch_id);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Could not load report preview summary.');
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }

    loadPreview();

    return () => {
      cancelled = true;
    };
  }, [isOpen, periodMode, stopPolling, startPollingBatch]);

  const studentOptions = useMemo(() => preview?.students || [], [preview]);

  const availableSections = useMemo(() => {
    const set = new Set();
    studentOptions.forEach((s) => {
      if (s.section_name) set.add(s.section_name);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [studentOptions]);

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return studentOptions.filter((s) => {
      if (sectionFilter && s.section_name !== sectionFilter) return false;
      if (!q) return true;
      return [s.full_name, s.roll_no, s.register_no, s.email, s.section_name]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [studentOptions, studentSearch, sectionFilter]);

  const selectedSet = useMemo(() => new Set(selectedStudentIds), [selectedStudentIds]);

  const toggleStudentSelection = (id) => {
    setSelectedStudentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectFiltered = () => {
    const ids = new Set(selectedStudentIds);
    filteredStudents.forEach((s) => ids.add(s.id));
    setSelectedStudentIds(Array.from(ids));
  };

  const handleClearSelected = () => {
    setSelectedStudentIds([]);
  };

  const effectiveCounts = useMemo(() => {
    if (!preview) return { total: 0, willSend: 0, willSkip: 0 };
    if (targetScope === 'all') {
      return {
        total: preview.total_students,
        willSend: preview.configured_emails,
        willSkip: preview.missing_emails
      };
    }

    const picked = studentOptions.filter((s) => selectedSet.has(s.id));
    const cleanCustom = overrideEmail.trim();
    if (cleanCustom) {
      const validCustom = EMAIL_PATTERN.test(cleanCustom);
      return {
        total: picked.length,
        willSend: validCustom ? picked.length : 0,
        willSkip: validCustom ? 0 : picked.length
      };
    }

    const validCount = picked.filter((s) => s.has_valid_email).length;
    return {
      total: picked.length,
      willSend: validCount,
      willSkip: picked.length - validCount
    };
  }, [preview, targetScope, studentOptions, selectedSet, overrideEmail]);

  const handleConfirmSend = async () => {
    if (isSending) return;
    if (targetScope === 'selected' && selectedStudentIds.length === 0) {
      setError('Select at least one student from the list to send a test email.');
      return;
    }
    const cleanOverride = overrideEmail.trim();
    if (targetScope === 'selected' && cleanOverride && !EMAIL_PATTERN.test(cleanOverride)) {
      setError('Please enter a valid custom test recipient email address.');
      return;
    }

    setError('');
    setIsSending(true);
    try {
      const res = await sendAttendanceReportsNowApi({
        periodMode,
        studentIds: targetScope === 'selected' ? selectedStudentIds : [],
        overrideEmail: targetScope === 'selected' ? cleanOverride : ''
      });
      if (res?.batch) {
        activeBatchRef.current = res.batch;
        setBatch(res.batch);
        if (res.batch.status === 'processing') {
          startPollingBatch(res.batch.batch_id);
        } else {
          setIsSending(false);
        }
      } else {
        setIsSending(false);
      }
    } catch (err) {
      if (err.activeBatch) {
        activeBatchRef.current = err.activeBatch;
        setBatch(err.activeBatch);
        startPollingBatch(err.activeBatch.batch_id);
      } else {
        setIsSending(false);
        setError(err.message || 'Failed to trigger attendance emails.');
      }
    }
  };

  const handleResetAndClose = () => {
    stopPolling();
    activeBatchRef.current = null;
    setIsSending(false);
    setBatch(null);
    setError('');
    onClose();
  };

  if (!isOpen) return null;

  const isCompleted = batch?.status === 'completed';
  const issueItems = (batch?.items || []).filter((item) => item.status !== 'success');

  return (
    <div className="modal-overlay" onClick={!isSending ? handleResetAndClose : undefined}>
      <div className="modal-content" style={{ maxWidth: '580px', maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '10px' }}>
          <div>
            <span
              className="badge role-admin"
              style={{ background: '#eff6ff', color: '#1d4ed8', marginBottom: '6px', display: 'inline-block' }}
            >
              MANUAL TEST / VERIFICATION DISPATCH
            </span>
            <h3 style={{ margin: 0 }}>Send Attendance Reports Now</h3>
          </div>
          {!isSending && (
            <button
              type="button"
              onClick={handleResetAndClose}
              style={{
                background: '#f1f5f9',
                border: 'none',
                borderRadius: '6px',
                width: '30px',
                height: '30px',
                cursor: 'pointer',
                fontWeight: '700',
                color: '#475569'
              }}
            >
              ✕
            </button>
          )}
        </div>

        <p style={{ color: '#475569', fontSize: '0.86rem', lineHeight: 1.5, marginBottom: '14px' }}>
          Select specific students (1 or more) for safe testing, or send to the full roster.
          This manual run is logged separately and <strong>does not affect or reset</strong> the Monday 08:00 AM IST schedule.
        </p>

        {error && (
          <div className="feedback-alert error" style={{ marginBottom: '14px', fontSize: '0.85rem' }}>
            <span>{error}</span>
          </div>
        )}

        {/* STEP 1: CONFIRMATION PREVIEW */}
        {!batch && (
          <>
            <div className="form-group">
              <label>Recipient Scope</label>
              <select
                value={targetScope}
                disabled={previewLoading || isSending}
                onChange={(e) => {
                  setTargetScope(e.target.value);
                  setError('');
                }}
              >
                <option value="selected">Select Particular Students (1 or more · Safe Test)</option>
                <option value="all">All Registered Students ({preview?.total_students || 0} Students)</option>
              </select>
            </div>

            {targetScope === 'selected' && (
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 14px', marginBottom: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '0.84rem', color: '#0f172a' }}>
                    Choose Students ({selectedStudentIds.length} selected)
                  </strong>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={handleSelectFiltered}
                      style={{ fontSize: '0.74rem', padding: '4px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', background: '#ffffff', cursor: 'pointer', fontWeight: '600' }}
                    >
                      Select Filtered ({filteredStudents.length})
                    </button>
                    <button
                      type="button"
                      onClick={handleClearSelected}
                      style={{ fontSize: '0.74rem', padding: '4px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', background: '#ffffff', cursor: 'pointer', fontWeight: '600' }}
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px', marginBottom: '8px' }}>
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Search by name, roll no, or register no..."
                    style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                  />
                  <select
                    value={sectionFilter}
                    onChange={(e) => setSectionFilter(e.target.value)}
                    style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem', background: '#ffffff' }}
                  >
                    <option value="">All Sections</option>
                    {availableSections.map((sec) => (
                      <option key={sec} value={sec}>{sec}</option>
                    ))}
                  </select>
                </div>

                <div style={{ maxHeight: '165px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#ffffff', marginBottom: '10px' }}>
                  {filteredStudents.length === 0 ? (
                    <div style={{ padding: '14px', textAlign: 'center', color: '#64748b', fontSize: '0.82rem' }}>
                      {previewLoading ? 'Loading students...' : 'No matching students found.'}
                    </div>
                  ) : (
                    filteredStudents.map((s) => {
                      const isChecked = selectedSet.has(s.id);
                      return (
                        <label
                          key={s.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            padding: '8px 10px',
                            borderBottom: '1px solid #f1f5f9',
                            cursor: 'pointer',
                            background: isChecked ? '#eff6ff' : '#ffffff',
                            margin: 0
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleStudentSelection(s.id)}
                            style={{ width: '16px', height: '16px', flexShrink: 0 }}
                          />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: '0.83rem', fontWeight: '600', color: '#0f172a' }}>
                              {s.roll_no} · {s.full_name} {s.section_name ? `(${s.section_name})` : ''}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: s.has_valid_email ? '#475569' : '#b45309' }}>
                              {s.register_no} · {s.email || 'Missing email'}
                            </div>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Custom Test Recipient Email (Optional)</label>
                  <input
                    type="email"
                    value={overrideEmail}
                    onChange={(e) => setOverrideEmail(e.target.value)}
                    placeholder="Leave empty to send to each selected student's registered email"
                  />
                  <small style={{ color: '#64748b', display: 'block', marginTop: '4px', fontSize: '0.75rem' }}>
                    Enter your own email (e.g. pradeepvijay2k6@gmail.com) to send selected students&apos; reports to your inbox for inspection without emailing students.
                  </small>
                </div>
              </div>
            )}

            <div className="form-group">
              <label>Reporting Period</label>
              <select
                value={periodMode}
                disabled={previewLoading || isSending}
                onChange={(e) => setPeriodMode(e.target.value)}
              >
                <option value="previous_week">Previous Week (Monday – Sunday · Standard Weekly Report)</option>
                <option value="current_week">Current Week to Date (Monday – Today · Live Verification)</option>
              </select>
            </div>

            {previewLoading ? (
              <div style={{ padding: '18px', textAlign: 'center', color: '#64748b', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                Calculating student attendance summary...
              </div>
            ) : preview ? (
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '14px 16px', marginBottom: '16px' }}>
                <div style={{ fontSize: '0.84rem', color: '#334155', marginBottom: '10px' }}>
                  <strong>Period:</strong> {preview.period?.label} ({preview.period?.timezone})
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', textAlign: 'center' }}>
                  <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '10px 6px' }}>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#0f172a' }}>{effectiveCounts.total}</div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                      {targetScope === 'selected' ? 'Selected Students' : 'Total Students'}
                    </div>
                  </div>
                  <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px 6px' }}>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#15803d' }}>{effectiveCounts.willSend}</div>
                    <div style={{ fontSize: '0.72rem', color: '#166534' }}>Will Be Sent</div>
                  </div>
                  <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '10px 6px' }}>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#b45309' }}>{effectiveCounts.willSkip}</div>
                    <div style={{ fontSize: '0.72rem', color: '#92400e' }}>Will Be Skipped</div>
                  </div>
                </div>

                {preview.backend_unreachable ? (
                  <div style={{ marginTop: '10px', fontSize: '0.8rem', color: '#b91c1c', fontWeight: '600', lineHeight: 1.4 }}>
                    <div>
                      {preview.backend_diagnostic ||
                        'Backend email server is not connected yet. Set VITE_BACKEND_URL in Vercel to your Render backend URL.'}
                    </div>
                  </div>
                ) : !preview.sender_configured ? (
                  <div style={{ marginTop: '10px', fontSize: '0.8rem', color: '#b91c1c', fontWeight: '600' }}>
                    Warning: Backend SMTP credentials are not configured yet on the deployed backend server.
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={handleResetAndClose} disabled={isSending}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-confirm"
                disabled={
                  previewLoading ||
                  isSending ||
                  !preview ||
                  !preview.sender_configured ||
                  (targetScope === 'selected' && selectedStudentIds.length === 0)
                }
                onClick={handleConfirmSend}
              >
                {isSending
                  ? 'Starting Dispatch...'
                  : targetScope === 'selected'
                  ? `Send to ${selectedStudentIds.length} Selected Student${selectedStudentIds.length === 1 ? '' : 's'}`
                  : 'Confirm & Send to All'}
              </button>
            </div>
          </>
        )}

        {/* STEP 2: PROCESSING / DELIVERY SUMMARY */}
        {batch && (
          <div>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '16px', marginBottom: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <strong style={{ color: '#0f172a', fontSize: '0.92rem' }}>
                  {isCompleted ? 'Delivery Summary' : 'Sending Individual Reports...'}
                </strong>
                <span className={`status-badge ${isCompleted ? 'status-safe' : 'status-warning'}`}>
                  {isCompleted ? 'COMPLETED' : `${batch.processed} / ${batch.total}`}
                </span>
              </div>

              {/* Progress Bar */}
              <div style={{ width: '100%', height: '8px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden', marginBottom: '14px' }}>
                <div
                  style={{
                    width: `${batch.total > 0 ? Math.round((batch.processed / batch.total) * 100) : 100}%`,
                    height: '100%',
                    background: batch.status === 'failed' ? '#ef4444' : '#2563eb',
                    transition: 'width 0.3s ease'
                  }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', textAlign: 'center' }}>
                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px 6px' }}>
                  <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#15803d' }}>{batch.sent}</div>
                  <div style={{ fontSize: '0.74rem', color: '#166534', fontWeight: '600' }}>Sent</div>
                </div>
                <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', padding: '10px 6px' }}>
                  <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#b91c1c' }}>{batch.failed}</div>
                  <div style={{ fontSize: '0.74rem', color: '#991b1b', fontWeight: '600' }}>Failed</div>
                </div>
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '10px 6px' }}>
                  <div style={{ fontSize: '1.25rem', fontWeight: '800', color: '#b45309' }}>{batch.skipped}</div>
                  <div style={{ fontSize: '0.74rem', color: '#92400e', fontWeight: '600' }}>Skipped</div>
                </div>
              </div>
            </div>

            {isCompleted && issueItems.length > 0 && (
              <div style={{ marginBottom: '14px' }}>
                <div style={{ fontSize: '0.8rem', fontWeight: '700', color: '#475569', marginBottom: '6px' }}>
                  Skipped / Failed Details ({issueItems.length}):
                </div>
                <div style={{ maxHeight: '140px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px 10px', fontSize: '0.78rem', background: '#ffffff' }}>
                  {issueItems.map((item) => (
                    <div key={item.student_id} style={{ padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
                      <strong>{item.full_name}</strong> ({item.register_no}) —{' '}
                      <span style={{ color: item.status === 'failed' ? '#b91c1c' : '#b45309', fontWeight: '600' }}>
                        {item.status.toUpperCase()}
                      </span>
                      {item.reason ? `: ${item.reason}` : ''}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="btn-cancel"
                onClick={() => {
                  stopPolling();
                  activeBatchRef.current = null;
                  setIsSending(false);
                  setBatch(null);
                }}
              >
                {isCompleted ? 'Send Another Test' : 'Close / Reset View'}
              </button>
              <button
                type="button"
                className="btn-confirm"
                disabled={isSending}
                onClick={handleResetAndClose}
              >
                {isSending ? 'Sending in Progress...' : 'Done'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
