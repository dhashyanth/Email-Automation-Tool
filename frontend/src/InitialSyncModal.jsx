import { useState, useMemo } from 'react';
import api from './api';

export default function InitialSyncModal({ isOpen, onClose, currentUser, onSyncComplete }) {
  if (!isOpen) return null;

  // Compute date limits (today and 30 days ago)
  const todayStr = useMemo(() => {
    const d = new Date();
    return d.toISOString().split('T')[0];
  }, []);

  const minAllowedDateStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 29); // 30 days inclusive of today
    return d.toISOString().split('T')[0];
  }, []);

  // Default to past 30 days (maximum limit requested)
  const [fromDate, setFromDate] = useState(minAllowedDateStr);
  const [toDate, setToDate] = useState(todayStr);
  const [isSyncing, setIsSyncing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Calculate selected interval in days
  const { daysSelected, isValidInterval, validationError } = useMemo(() => {
    if (!fromDate || !toDate) {
      return { daysSelected: 0, isValidInterval: false, validationError: 'Please select both From and To dates.' };
    }

    const fromTime = new Date(fromDate + 'T00:00:00').getTime();
    const toTime = new Date(toDate + 'T00:00:00').getTime();

    if (fromTime > toTime) {
      return { daysSelected: 0, isValidInterval: false, validationError: 'From date cannot be after To date.' };
    }

    const minAllowedTime = new Date(minAllowedDateStr + 'T00:00:00').getTime();
    if (fromTime < minAllowedTime) {
      return { daysSelected: 0, isValidInterval: false, validationError: 'From date cannot be earlier than 30 days ago from today.' };
    }

    const todayTime = new Date(todayStr + 'T00:00:00').getTime();
    if (toTime > todayTime) {
      return { daysSelected: 0, isValidInterval: false, validationError: 'To date cannot be in the future.' };
    }

    const diffDays = Math.round((toTime - fromTime) / (1000 * 60 * 60 * 24)) + 1;
    if (diffDays > 30) {
      return { 
        daysSelected: diffDays, 
        isValidInterval: false, 
        validationError: `Selected interval is ${diffDays} days. The maximum allowed limit is 30 days.` 
      };
    }

    return { daysSelected: diffDays, isValidInterval: true, validationError: '' };
  }, [fromDate, toDate, minAllowedDateStr, todayStr]);

  // Quick Preset Handlers (inclusive of today)
  const handlePreset = (days) => {
    const d = new Date();
    d.setDate(d.getDate() - (days - 1));
    setFromDate(d.toISOString().split('T')[0]);
    setToDate(todayStr);
    setErrorMsg('');
  };

  // Perform Initial Sync
  const handleStartSync = async () => {
    if (!isValidInterval) return;
    setIsSyncing(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const startIso = new Date(fromDate + 'T00:00:00.000Z').toISOString();
      const endIso = new Date(toDate + 'T23:59:59.999Z').toISOString();

      await api.post('/emails/sync', {
        start_date: startIso,
        end_date: endIso,
      });

      // Mark initial setup as complete in localStorage for this user
      if (currentUser?.email) {
        localStorage.setItem(`initial_sync_done_${currentUser.email.toLowerCase()}`, 'true');
      }

      setSuccessMsg('Historical sync started successfully! Importing emails in the background...');
      
      setTimeout(() => {
        setIsSyncing(false);
        if (onSyncComplete) {
          onSyncComplete({ fromDate, toDate });
        }
        if (onClose) {
          onClose();
        }
      }, 1200);

    } catch (err) {
      setIsSyncing(false);
      setErrorMsg(err.response?.data?.error || err.message || 'Failed to start email sync.');
    }
  };

  const handleSkip = () => {
    if (currentUser?.email) {
      localStorage.setItem(`initial_sync_done_${currentUser.email.toLowerCase()}`, 'true');
    }
    if (onClose) {
      onClose();
    }
  };

  return (
    <div className="modal-overlay initial-sync-overlay" onClick={handleSkip}>
      <div className="modal-content initial-sync-modal" onClick={(e) => e.stopPropagation()}>
        <div className="initial-sync-header">
          <div className="initial-sync-badge">
            <span className="sync-icon">📬</span> Initial Mailbox Setup
          </div>
          <h2 className="initial-sync-title">Import Historical Emails</h2>
          <p className="initial-sync-desc">
            Welcome, <strong>{currentUser?.name || currentUser?.email || 'User'}</strong>! Select a time interval to import your past emails. You can fetch up to the past <strong>30 days</strong> from today.
          </p>
        </div>

        {errorMsg && (
          <div className="sync-alert error">
            <span>⚠️</span> {errorMsg}
          </div>
        )}

        {successMsg && (
          <div className="sync-alert success">
            <span>✓</span> {successMsg}
          </div>
        )}

        {validationError && (
          <div className="sync-alert warning">
            <span>ℹ️</span> {validationError}
          </div>
        )}

        {/* Quick Range Presets */}
        <div className="preset-chips-container">
          <div className="preset-label">Quick Intervals:</div>
          <div className="preset-chips">
            <button
              type="button"
              className={`preset-chip ${daysSelected === 7 && toDate === todayStr ? 'active' : ''}`}
              onClick={() => handlePreset(7)}
              disabled={isSyncing}
            >
              Past 7 Days
            </button>
            <button
              type="button"
              className={`preset-chip ${daysSelected === 14 && toDate === todayStr ? 'active' : ''}`}
              onClick={() => handlePreset(14)}
              disabled={isSyncing}
            >
              Past 14 Days
            </button>
            <button
              type="button"
              className={`preset-chip ${daysSelected === 30 && toDate === todayStr ? 'active' : ''}`}
              onClick={() => handlePreset(30)}
              disabled={isSyncing}
            >
              Past 30 Days (Max)
            </button>
          </div>
        </div>

        {/* Date Inputs Grid */}
        <div className="sync-date-grid">
          <div className="date-input-box">
            <label className="input-label" htmlFor="sync-from-date">
              From Date <span className="label-req">*</span>
            </label>
            <input
              id="sync-from-date"
              type="date"
              className="sync-date-field"
              value={fromDate}
              min={minAllowedDateStr}
              max={toDate || todayStr}
              onChange={(e) => setFromDate(e.target.value)}
              disabled={isSyncing}
            />
            <span className="field-hint">Min allowed: {minAllowedDateStr}</span>
          </div>

          <div className="date-input-arrow">→</div>

          <div className="date-input-box">
            <label className="input-label" htmlFor="sync-to-date">
              To Date <span className="label-req">*</span>
            </label>
            <input
              id="sync-to-date"
              type="date"
              className="sync-date-field"
              value={toDate}
              min={fromDate || minAllowedDateStr}
              max={todayStr}
              onChange={(e) => setToDate(e.target.value)}
              disabled={isSyncing}
            />
            <span className="field-hint">Max allowed: Today ({todayStr})</span>
          </div>
        </div>

        {/* Selected Duration Summary */}
        <div className="duration-summary">
          <span className="duration-icon">⏱️</span>
          <span>Selected range: <strong>{daysSelected} {daysSelected === 1 ? 'day' : 'days'}</strong></span>
          {daysSelected > 0 && daysSelected <= 30 && (
            <span className="duration-tag ok">Within 30-day limit</span>
          )}
          {daysSelected > 30 && (
            <span className="duration-tag exceeded">Exceeds 30-day limit</span>
          )}
        </div>

        {/* Action Buttons */}
        <div className="initial-sync-actions">
          <button
            type="button"
            className="sync-skip-btn"
            onClick={handleSkip}
            disabled={isSyncing}
          >
            Skip for Now
          </button>
          <button
            type="button"
            className="sync-start-btn"
            onClick={handleStartSync}
            disabled={!isValidInterval || isSyncing}
          >
            {isSyncing ? (
              <>
                <span className="spinner"></span> Syncing Mailbox...
              </>
            ) : (
              `Import Emails (${daysSelected} ${daysSelected === 1 ? 'Day' : 'Days'})`
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
