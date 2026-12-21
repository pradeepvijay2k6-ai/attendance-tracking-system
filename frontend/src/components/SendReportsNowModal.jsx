import { useState, useEffect, useRef, useCallback } from 'react';
import {
  getEmailReportPreviewApi,
  sendAttendanceReportsNowApi,
  getEmailBatchStatusApi
} from '../services/api';

export default function SendReportsNowModal({ isOpen, onClose }) {
  const [periodMode, setPeriodMode] = useState('previous_week');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');

  const [isSending, setIsSending] = useState(false);
  const [batch, setBatch] = useState(null);
  const pollTimerRef = useRef(null);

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

    let cancelled = false;
    async function loadPreview() {
      setPreviewLoading(true);
      setError('');
      try {
        const res = await getEmailReportPreviewApi(periodMode);
        if (!cancelled) {
          setPreview(res);
          if (res.active_batch && res.active_batch.status === 'processing') {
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

    if (!batch || batch.status !== 'completed') {
      loadPreview();
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, periodMode, batch, stopPolling, startPollingBatch]);

  const handleConfirmSend = async () => {
    if (isSending) return;
    setError('');
    setIsSending(true);
    try {
      const res = await sendAttendanceReportsNowApi(periodMode);
      if (res?.batch) {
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
        setBatch(err.activeBatch);
        startPollingBatch(err.activeBatch.batch_id);
      } else {
        setIsSending(false);
        setError(err.message || 'Failed to trigger attendance emails.');
      }
    }
  };

  const handleResetAndClose = () => {
    if (isSending) return;
    stopPolling();
    setBatch(null);
    setError('');
    onClose();
  };

  if (!isOpen) return null;

  const isCompleted = batch?.status === 'completed';
  const issueItems = (batch?.items || []).filter((item) => item.status !== 'success');

  return (
    <div className="modal-overlay" onClick={!isSending ? handleResetAndClose : undefined}>
      <div className="modal-content" style={{ maxWidth: '540px' }} onClick={(e) => e.stopPropagation()}>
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
          Generates individual weekly attendance emails for every registered student and sends them immediately.
          This manual run is logged separately and <strong>does not affect or reset</strong> the automated Monday 08:00 AM IST schedule.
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
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#0f172a' }}>{preview.total_students}</div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Total Students</div>
                  </div>
                  <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px 6px' }}>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#15803d' }}>{preview.configured_emails}</div>
                    <div style={{ fontSize: '0.72rem', color: '#166534' }}>Will Be Sent</div>
                  </div>
                  <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '10px 6px' }}>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#b45309' }}>{preview.missing_emails}</div>
                    <div style={{ fontSize: '0.72rem', color: '#92400e' }}>Will Be Skipped</div>
                  </div>
                </div>

                {!preview.sender_configured && (
                  <div style={{ marginTop: '10px', fontSize: '0.8rem', color: '#b91c1c', fontWeight: '600' }}>
                    Warning: Backend SMTP / email sender credentials are not configured yet.
                  </div>
                )}
              </div>
            ) : null}

            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={handleResetAndClose} disabled={isSending}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-confirm"
                disabled={previewLoading || isSending || !preview || !preview.sender_configured}
                onClick={handleConfirmSend}
              >
                {isSending ? 'Starting Dispatch...' : 'Confirm & Send Emails'}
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
              {isCompleted && (
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => setBatch(null)}
                >
                  Send Another Test
                </button>
              )}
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
