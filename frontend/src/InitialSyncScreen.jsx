import { useState, useMemo } from 'react';
import api from './api';

export default function InitialSyncScreen({ currentUser, onComplete, onSkip, onLogout }) {
  // Compute date limits (today and 30 days ago)
  const todayStr = useMemo(() => {
    const d = new Date();
    return d.toISOString().split('T')[0];
  }, []);

  const minAllowedDateStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 29); // 30 days inclusive of today (today + 29 previous days)
    return d.toISOString().split('T')[0];
  }, []);

  // Default to past 30 days (maximum requested limit)
  const [fromDate, setFromDate] = useState(minAllowedDateStr);
  const [toDate, setToDate] = useState(todayStr);
  const [isSyncing, setIsSyncing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Calculate selected interval in days & validate limits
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

  // Trigger sync and navigate to dashboard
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

      // Mark setup as complete and persist selected date filter for dashboard
      const presetType = daysSelected === 7 ? '7days' : daysSelected === 14 ? '14days' : daysSelected === 30 ? '30days' : 'custom';
      try {
        localStorage.setItem('email_date_preset', presetType);
        localStorage.setItem('email_start_date', fromDate);
        localStorage.setItem('email_end_date', toDate);
      } catch (e) {}

      if (currentUser?.email) {
        localStorage.setItem(`initial_sync_done_${currentUser.email.toLowerCase()}`, 'true');
      }

      setSuccessMsg(`Importing past ${daysSelected} days of emails in background...`);
      
      setTimeout(() => {
        setIsSyncing(false);
        if (onComplete) {
          onComplete({ fromDate, toDate, preset: presetType, daysSelected });
        }
      }, 900);

    } catch (err) {
      setIsSyncing(false);
      setErrorMsg(err.response?.data?.error || err.message || 'Failed to start email sync.');
    }
  };

  const handleSkipSync = () => {
    if (currentUser?.email) {
      localStorage.setItem(`initial_sync_done_${currentUser.email.toLowerCase()}`, 'true');
    }
    if (onSkip) {
      onSkip();
    }
  };

  const userName = currentUser?.name || currentUser?.email?.split('@')[0] || 'User';

  return (
    <div className="login-wrapper sync-screen-wrapper">
      <div className="login-card sync-screen-card">
        {/* Onboarding Header */}
        <div className="sync-screen-header">
          <div className="sync-screen-badge">
            <span className="sync-badge-dot"></span>
            <span>First-Time Mailbox Setup (Step 2 of 2)</span>
          </div>

          <div className="sync-screen-icon-box">
            <span className="sync-screen-icon">📬</span>
          </div>

          <h1 className="sync-screen-title">Import Historical Emails</h1>
          
          <p className="sync-screen-subtitle">
            Welcome, <strong>{userName}</strong>! Choose how far back to import your emails.
            You can fetch up to the past <strong>30 days</strong> from today.
          </p>

          <div className="sync-account-pill" title={currentUser?.email || ''}>
            <span className="account-dot"></span>
            <span className="account-text">{currentUser?.email}</span>
          </div>
        </div>

        {/* Feedback alerts */}
        {errorMsg && (
          <div className="sync-alert error">
            <span className="alert-icon">⚠️</span>
            <span>{errorMsg}</span>
          </div>
        )}

        {validationError && (
          <div className="sync-alert warning">
            <span className="alert-icon">ℹ️</span>
            <span>{validationError}</span>
          </div>
        )}

        {successMsg && (
          <div className="sync-alert success">
            <span className="alert-icon">✓</span>
            <span>{successMsg}</span>
          </div>
        )}

        {/* Presets */}
        <div className="sync-preset-group">
          <label className="sync-section-label">Quick Interval Presets:</label>
          <div className="sync-preset-buttons">
            <button
              type="button"
              className={`sync-preset-btn ${daysSelected === 7 ? 'active' : ''}`}
              onClick={() => handlePreset(7)}
              disabled={isSyncing}
            >
              Last 7 Days
            </button>
            <button
              type="button"
              className={`sync-preset-btn ${daysSelected === 14 ? 'active' : ''}`}
              onClick={() => handlePreset(14)}
              disabled={isSyncing}
            >
              Last 14 Days
            </button>
            <button
              type="button"
              className={`sync-preset-btn ${daysSelected === 30 ? 'active' : ''}`}
              onClick={() => handlePreset(30)}
              disabled={isSyncing}
            >
              Last 30 Days <span className="preset-pill-tag">Max</span>
            </button>
          </div>
        </div>

        {/* Date Inputs Grid */}
        <div className="sync-date-grid">
          <div className="date-input-box">
            <label className="input-label" htmlFor="screen-from-date">
              From Date <span className="label-req">*</span>
            </label>
            <input
              id="screen-from-date"
              type="date"
              className="sync-date-field"
              value={fromDate}
              min={minAllowedDateStr}
              max={toDate || todayStr}
              onChange={(e) => setFromDate(e.target.value)}
              disabled={isSyncing}
            />
            <span className="field-hint">Earliest: {minAllowedDateStr}</span>
          </div>

          <div className="date-input-arrow">→</div>

          <div className="date-input-box">
            <label className="input-label" htmlFor="screen-to-date">
              To Date <span className="label-req">*</span>
            </label>
            <input
              id="screen-to-date"
              type="date"
              className="sync-date-field"
              value={toDate}
              min={fromDate || minAllowedDateStr}
              max={todayStr}
              onChange={(e) => setToDate(e.target.value)}
              disabled={isSyncing}
            />
            <span className="field-hint">Latest: Today ({todayStr})</span>
          </div>
        </div>

        {/* Selected Duration Summary */}
        <div className="duration-summary">
          <span className="duration-icon">⏱️</span>
          <span>Selected range: <strong>{daysSelected} {daysSelected === 1 ? 'day' : 'days'}</strong></span>
          {daysSelected > 0 && daysSelected <= 30 && (
            <span className="duration-tag ok">✓ Within 30-day limit</span>
          )}
          {daysSelected > 30 && (
            <span className="duration-tag exceeded">Exceeds 30-day limit</span>
          )}
        </div>

        {/* Feature Highlights Card */}
        <div className="sync-features-banner">
          <div className="feature-item">
            <span className="feature-icon">⚡</span>
            <span>Automated AI category classification</span>
          </div>
          <div className="feature-item">
            <span className="feature-icon">✉</span>
            <span>Thread conversation grouping & instant smart draft replies</span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="sync-screen-actions">
          <button
            type="button"
            className="sync-screen-primary-btn"
            onClick={handleStartSync}
            disabled={!isValidInterval || isSyncing}
          >
            {isSyncing ? (
              <>
                <span className="spinner"></span>
                <span>Starting Import & Loading Dashboard...</span>
              </>
            ) : (
              <>
                <span>Start Import & Go to Dashboard</span>
                <span>→</span>
              </>
            )}
          </button>

          <button
            type="button"
            className="sync-screen-skip-btn"
            onClick={handleSkipSync}
            disabled={isSyncing}
          >
            Skip for Now & Go Directly to Dashboard
          </button>
        </div>

        {/* Sign out link */}
        {onLogout && (
          <div className="sync-screen-footer">
            <button
              type="button"
              className="sync-screen-logout-btn"
              onClick={onLogout}
              disabled={isSyncing}
            >
              Sign in with a different account
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
