import { useState, useEffect, useRef } from 'react';
import api from './api';

export default function Login({ onLoginSuccess }) {
  const [step, setStep] = useState(1); // 1: Email, 2: OTP
  const [email, setEmail] = useState('');
  const [otpValues, setOtpValues] = useState(['', '', '', '', '', '']);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [devNotice, setDevNotice] = useState('');
  const [cooldown, setCooldown] = useState(0);

  const otpInputsRef = useRef([]);

  // Cooldown countdown timer for OTP resend
  useEffect(() => {
    let timer;
    if (cooldown > 0) {
      timer = setInterval(() => {
        setCooldown((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [cooldown]);

  // Handle Send OTP (Step 1)
  const handleSendOtp = async (e) => {
    if (e) e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    setDevNotice('');

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setErrorMsg('Please enter your email address.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await api.post('/auth/send-otp', { email: trimmedEmail });
      setSuccessMsg(res.data.message || 'Verification code sent to your email.');
      if (res.data.dev_notice) {
        setDevNotice(res.data.dev_notice);
      }
      setCooldown(res.data.cooldown_seconds || 60);
      setStep(2);
      // Clear previous OTP inputs
      setOtpValues(['', '', '', '', '', '']);
      setTimeout(() => {
        if (otpInputsRef.current[0]) {
          otpInputsRef.current[0].focus();
        }
      }, 100);
    } catch (err) {
      const msg = err?.response?.data?.error || err.message || 'Failed to send OTP. Please try again.';
      setErrorMsg(msg);
      if (err?.response?.data?.cooldown_remaining) {
        setCooldown(err.response.data.cooldown_remaining);
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Verify OTP (Step 2)
  const handleVerifyOtp = async (e) => {
    if (e) e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    const fullOtp = otpValues.join('').trim();
    if (fullOtp.length !== 6) {
      setErrorMsg('Please enter the full 6-digit verification code.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await api.post('/auth/verify-otp', {
        email: email.trim().toLowerCase(),
        otp: fullOtp,
      });

      const { token, user } = res.data;
      if (token && user) {
        localStorage.setItem('auth_token', token);
        localStorage.setItem('auth_user', JSON.stringify(user));
        if (onLoginSuccess) {
          onLoginSuccess(token, user);
        }
      } else {
        setErrorMsg('Authentication succeeded but session token was missing.');
      }
    } catch (err) {
      setErrorMsg(err?.response?.data?.error || err.message || 'Invalid or expired OTP code.');
    } finally {
      setIsLoading(false);
    }
  };

  // Handle typing inside individual OTP boxes
  const handleOtpChange = (index, value) => {
    const cleanVal = value.replace(/\D/g, '');
    
    // Support multi-character paste
    if (cleanVal.length > 1) {
      const digits = cleanVal.slice(0, 6).split('');
      const updated = [...otpValues];
      digits.forEach((d, i) => {
        if (index + i < 6) updated[index + i] = d;
      });
      setOtpValues(updated);
      const nextFocus = Math.min(index + digits.length, 5);
      if (otpInputsRef.current[nextFocus]) {
        otpInputsRef.current[nextFocus].focus();
      }
      return;
    }

    const updated = [...otpValues];
    updated[index] = cleanVal;
    setOtpValues(updated);

    if (cleanVal && index < 5 && otpInputsRef.current[index + 1]) {
      otpInputsRef.current[index + 1].focus();
    }
  };

  const handleOtpKeyDown = (index, e) => {
    if (e.key === 'Backspace' && !otpValues[index] && index > 0) {
      otpInputsRef.current[index - 1].focus();
    }
  };

  const handleBackToEmail = () => {
    setStep(1);
    setErrorMsg('');
    setSuccessMsg('');
    setDevNotice('');
  };

  return (
    <div className="login-wrapper">
      <div className="login-card">
        {/* Brand Header */}
        <div className="login-brand">
          <div className="login-brand-icon">✉</div>
          <h2 className="login-brand-title">Email Automation</h2>
          <p className="login-brand-subtitle">AI-Powered Mailbox Management & Automated Triage</p>
        </div>

        {/* Alerts */}
        {errorMsg && (
          <div className="login-alert error">
            <span className="alert-icon">⚠</span>
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="login-alert success">
            <span className="alert-icon">✓</span>
            <span>{successMsg}</span>
          </div>
        )}

        {devNotice && (
          <div className="login-alert info">
            <span className="alert-icon">ℹ</span>
            <span>{devNotice}</span>
          </div>
        )}

        {/* STEP 1: Email Form */}
        {step === 1 && (
          <div className="login-step-container">
            <form className="login-form" onSubmit={handleSendOtp}>
              <div className="form-group">
                <label htmlFor="login-email" className="form-label">
                  Email Address
                </label>
                <div className="input-with-icon">
                  <span className="input-icon">@</span>
                  <input
                    id="login-email"
                    type="email"
                    className="form-input"
                    placeholder="user@company.com or user@outlook.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isLoading}
                    autoFocus
                    required
                  />
                </div>
                <p className="input-hint">
                  Enter your email address to receive a secure 6-digit verification code.
                </p>
              </div>

              <button
                type="submit"
                className="login-btn primary"
                disabled={isLoading || !email.trim()}
              >
                {isLoading ? (
                  <>
                    <span className="spinner"></span>
                    <span>Sending Code...</span>
                  </>
                ) : (
                  <>
                    <span>Send OTP Code</span>
                    <span>→</span>
                  </>
                )}
              </button>
            </form>
          </div>
        )}

        {/* STEP 2: OTP Verification Form */}
        {step === 2 && (
          <form className="login-form" onSubmit={handleVerifyOtp}>
            <div className="otp-step-header">
              <div className="email-badge-container">
                <span className="email-badge">{email}</span>
                <button
                  type="button"
                  className="change-email-btn"
                  onClick={handleBackToEmail}
                  disabled={isLoading}
                >
                  Change
                </button>
              </div>
              <p className="otp-instructions">
                Enter the 6-digit code sent to your email. The code expires in 5 minutes.
              </p>
            </div>

            {/* 6 Digit Input Boxes */}
            <div className="otp-boxes">
              {otpValues.map((val, idx) => (
                <input
                  key={idx}
                  ref={(el) => (otpInputsRef.current[idx] = el)}
                  type="text"
                  inputMode="numeric"
                  maxLength={1}
                  className={`otp-digit-input ${val ? 'filled' : ''}`}
                  value={val}
                  onChange={(e) => handleOtpChange(idx, e.target.value)}
                  onKeyDown={(e) => handleOtpKeyDown(idx, e.target.value)}
                  disabled={isLoading}
                />
              ))}
            </div>

            <button
              type="submit"
              className="login-btn primary"
              disabled={isLoading || otpValues.join('').length !== 6}
            >
              {isLoading ? (
                <>
                  <span className="spinner"></span>
                  <span>Verifying...</span>
                </>
              ) : (
                <>
                  <span>Verify & Login</span>
                  <span>✓</span>
                </>
              )}
            </button>

            {/* Resend Cooldown Section */}
            <div className="resend-container">
              {cooldown > 0 ? (
                <span className="cooldown-text">
                  Resend code in <strong>{cooldown}s</strong>
                </span>
              ) : (
                <button
                  type="button"
                  className="resend-btn"
                  onClick={handleSendOtp}
                  disabled={isLoading}
                >
                  Didn't receive code? Resend OTP
                </button>
              )}
            </div>
          </form>
        )}

        {/* Footer */}
        <div className="login-footer">
          <span>Protected by Felamity Cloud & Multi-Tenant Authentication</span>
        </div>
      </div>
    </div>
  );
}
