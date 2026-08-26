import { useState, useEffect, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from './api'

function App() {
  const queryClient = useQueryClient()
  const [selectedEmail, setSelectedEmail] = useState(null)
  const [editedDraft, setEditedDraft] = useState({ to: '', subject: '', body: '', cc: [] })
  const [sendSuccessMsg, setSendSuccessMsg] = useState('')
  const [sendErrorMsg, setSendErrorMsg] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [sortConfig, setSortConfig] = useState({ key: 'received_at', direction: 'desc' })
  const [currentPage, setCurrentPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = useState(10)
  const [isDark, setIsDark] = useState(() => {
    return localStorage.getItem('emailDashboardTheme') === 'dark'
  })

  // Synchronize editedDraft when selectedEmail changes
  useEffect(() => {
    if (selectedEmail && selectedEmail.draft_reply) {
      setEditedDraft({
        to: selectedEmail.draft_reply.to || selectedEmail.sender || '',
        subject: selectedEmail.draft_reply.subject || `Re: ${selectedEmail.subject}`,
        body: selectedEmail.draft_reply.body || '',
        cc: selectedEmail.draft_reply.cc || []
      })
    } else {
      setEditedDraft({ to: '', subject: '', body: '', cc: [] })
    }
    setSendSuccessMsg('')
    setSendErrorMsg('')
  }, [selectedEmail])

  // Send reply mutation
  const sendReplyMutation = useMutation({
    mutationFn: async ({ emailId, payload }) => {
      const res = await api.post(`/emails/${emailId}/send-reply`, payload)
      return res.data
    },
    onSuccess: (data) => {
      setSendSuccessMsg('Email has been successfully sent!')
      queryClient.invalidateQueries({ queryKey: ['emails'] })
      // Update local state status
      setSelectedEmail((prev) => prev ? {
        ...prev,
        status: 'COMPLETED',
        draft_reply: prev.draft_reply ? { ...prev.draft_reply, status: 'SENT', ...editedDraft } : null
      } : null)
    },
    onError: (error) => {
      setSendErrorMsg(error?.response?.data?.error || error.message || 'Failed to send email.')
    }
  })

  // Apply theme class to body
  useEffect(() => {
    if (isDark) {
      document.body.classList.add('dark')
    } else {
      document.body.classList.remove('dark')
    }
    localStorage.setItem('emailDashboardTheme', isDark ? 'dark' : 'light')
  }, [isDark])

  // Fetch emails
  const { data, isLoading } = useQuery({
    queryKey: ['emails'],
    queryFn: async () => {
      const res = await api.get('/emails')
      return res.data
    },
    refetchInterval: 10000, // Poll every 10 seconds
  })

  const emails = data?.data || []

  // Filtered & sorted emails
  const filteredEmails = useMemo(() => {
    let result = emails

    // Search filter
    if (searchTerm) {
      const term = searchTerm.toLowerCase()
      result = result.filter(
        (email) =>
          email.subject?.toLowerCase().includes(term) ||
          email.sender?.toLowerCase().includes(term) ||
          email.category?.toLowerCase().includes(term)
      )
    }

    // Sort
    if (sortConfig.key) {
      result = [...result].sort((a, b) => {
        let aVal = a[sortConfig.key]
        let bVal = b[sortConfig.key]

        // Handle nulls
        if (aVal == null) aVal = ''
        if (bVal == null) bVal = ''

        // Numeric sort for urgency
        if (sortConfig.key === 'urgency') {
          aVal = Number(aVal) || 0
          bVal = Number(bVal) || 0
          return sortConfig.direction === 'asc' ? aVal - bVal : bVal - aVal
        }

        // String sort for everything else
        aVal = String(aVal).toLowerCase()
        bVal = String(bVal).toLowerCase()
        if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1
        if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1
        return 0
      })
    }

    return result
  }, [emails, searchTerm, sortConfig])

  // Sort handler
  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
    }))
  }

  const getSortIndicator = (key) => {
    if (sortConfig.key !== key) return ' ↕'
    return sortConfig.direction === 'asc' ? ' ↑' : ' ↓'
  }

  // Reset to page 1 when search or sort changes
  useEffect(() => {
    setCurrentPage(1)
  }, [searchTerm, sortConfig])

  // Pagination
  const totalPages = Math.max(1, Math.ceil(filteredEmails.length / rowsPerPage))
  const paginatedEmails = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return filteredEmails.slice(start, start + rowsPerPage)
  }, [filteredEmails, currentPage, rowsPerPage])

  const getPageNumbers = () => {
    const pages = []
    const maxVisible = 5
    let start = Math.max(1, currentPage - Math.floor(maxVisible / 2))
    let end = Math.min(totalPages, start + maxVisible - 1)
    if (end - start + 1 < maxVisible) {
      start = Math.max(1, end - maxVisible + 1)
    }
    for (let i = start; i <= end; i++) {
      pages.push(i)
    }
    return pages
  }

  // KPI calculations
  const pendingCount = emails.filter((e) => e.status === 'PENDING').length
  const criticalCount = emails.filter((e) => e.urgency >= 4).length
  const requiresReplyCount = emails.filter((e) => e.requires_reply === true).length
  const totalCount = emails.length || data?.total

  // Helpers
  const getUrgencyClass = (score) => {
    if (score >= 4) return 'urgency-high'
    if (score >= 3) return 'urgency-medium'
    return 'urgency-low'
  }

  const getStatusClass = (status) => {
    if (!status) return 'status-pending'
    return `status-${status.toLowerCase()}`
  }

  const getSenderInitials = (sender) => {
    if (!sender) return '??'
    // Try to extract a meaningful short label
    const match = sender.match(/^([^@<]+)/)
    if (match) {
      const name = match[1].trim()
      const words = name.split(/[\s.]+/).filter(Boolean)
      if (words.length >= 2) {
        return (words[0][0] + words[1][0]).toUpperCase()
      }
      return name.substring(0, 2).toUpperCase()
    }
    return sender.substring(0, 2).toUpperCase()
  }



  return (
    <div className="app">
      {/* ================= SIDEBAR ================= */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">✉</div>
          <div className="brand-name">Email Automation</div>
        </div>

        <div className="nav-title">Workspace</div>

        <div className="nav-item active">
          <span className="nav-icon">✉</span>
          <span>Inbox</span>
        </div>

        <div className="sidebar-bottom">
          <div className="profile">
            <div className="avatar">DK</div>
            <div className="profile-info">
              <div className="profile-name">Dhashyanth</div>
              <div className="profile-role">Administrator</div>
            </div>
            <span className="profile-chevron">⌄</span>
          </div>
        </div>
      </aside>

      {/* ================= MAIN ================= */}
      <main className="main">
        {/* HEADER */}
        <div className="topbar">
          <div>
            <h1 className="page-title">Enterprise Dashboard</h1>
            <p className="welcome">
              Welcome back, <strong>Dhashyanth</strong>
            </p>
          </div>

          <div className="top-actions">
            <button className="theme-toggle" onClick={() => setIsDark(!isDark)}>
              <span>{isDark ? '☀' : '☾'}</span>
              <span>{isDark ? 'Light Mode' : 'Dark Mode'}</span>
            </button>
          </div>
        </div>

        {/* KPI CARDS */}
        <section className="stats">
          {isLoading ? (
            <>
              {[0, 1, 2, 3].map((i) => (
                <div className="stat-card-skeleton" key={i}>
                  <div className="skeleton skeleton-icon"></div>
                  <div className="skeleton-stat-info">
                    <div className="skeleton skeleton-label"></div>
                    <div className="skeleton skeleton-value"></div>
                    <div className="skeleton skeleton-description"></div>
                  </div>
                </div>
              ))}
            </>
          ) : (
            <>
              <div className="stat-card">
                <div className="stat-icon">✉</div>
                <div className="stat-info">
                  <div className="stat-label">Pending Review</div>
                  <div className="stat-value">{pendingCount}</div>
                  <div className="stat-description">Require your attention</div>
                </div>
              </div>

              <div className="stat-card">
                <div className="stat-icon">⚠</div>
                <div className="stat-info">
                  <div className="stat-label">Critical Urgency</div>
                  <div className="stat-value">{criticalCount}</div>
                  <div className="stat-description">High priority items</div>
                </div>
              </div>

              <div className="stat-card">
                <div className="stat-icon">⚡</div>
                <div className="stat-info">
                  <div className="stat-label">Requires Reply</div>
                  <div className="stat-value">{requiresReplyCount}</div>
                  <div className="stat-description">AI drafts waiting</div>
                </div>
              </div>

              <div className="stat-card">
                <div className="stat-icon">✓</div>
                <div className="stat-info">
                  <div className="stat-label">Total Processed</div>
                  <div className="stat-value">{totalCount}</div>
                  <div className="stat-description">All emails processed</div>
                </div>
              </div>
            </>
          )}
        </section>

        {/* EMAIL TABLE */}
        <section className="table-card">
          <div className="table-header">
            <div className="table-title">
              <span className="table-title-icon">✉</span>
              Email Overview
            </div>

            <div className="table-actions">
              <div className="search-box">
                <span className="search-icon">⌕</span>
                <input
                  type="text"
                  placeholder="Search emails..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th className="sortable-th" onClick={() => handleSort('sender')}>Sender{getSortIndicator('sender')}</th>
                  <th className="sortable-th" onClick={() => handleSort('subject')}>Subject{getSortIndicator('subject')}</th>
                  <th className="sortable-th" onClick={() => handleSort('category')}>Category{getSortIndicator('category')}</th>
                  <th className="sortable-th" onClick={() => handleSort('urgency')}>Urgency{getSortIndicator('urgency')}</th>
                  <th className="sortable-th" onClick={() => handleSort('requires_reply')}>Require Reply{getSortIndicator('requires_reply')}</th>
                  <th className="sortable-th" onClick={() => handleSort('status')}>Status{getSortIndicator('status')}</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <>
                    {[0, 1, 2, 3, 4, 5].map((i) => (
                      <tr className="skeleton-row" key={i}>
                        <td>
                          <div className="skeleton-sender">
                            <div className="skeleton skeleton-sender-icon"></div>
                            <div className="skeleton skeleton-sender-text" style={{ width: `${120 + (i % 3) * 40}px` }}></div>
                          </div>
                        </td>
                        <td>
                          <div className="skeleton skeleton-subject" style={{ width: `${50 + (i % 4) * 10}%` }}></div>
                        </td>
                        <td>
                          <div className="skeleton skeleton-badge" style={{ width: `${65 + (i % 3) * 15}px` }}></div>
                        </td>
                        <td>
                          <div className="skeleton skeleton-badge"></div>
                        </td>
                        <td>
                          <div className="skeleton skeleton-badge" style={{ width: '60px' }}></div>
                        </td>
                        <td>
                          <div className="skeleton skeleton-status"></div>
                        </td>
                      </tr>
                    ))}
                  </>
                ) : filteredEmails.length === 0 ? (
                  <tr className="empty-row">
                    <td colSpan="6">
                      {searchTerm
                        ? 'No emails match your search.'
                        : 'No emails found.'}
                    </td>
                  </tr>
                ) : (
                  paginatedEmails.map((email) => (
                    <tr
                      key={email.id}
                      onClick={() => setSelectedEmail(email)}
                    >
                      <td>
                        <div className="sender">
                          <div className="sender-icon">
                            {getSenderInitials(email.sender)}
                          </div>
                          {email.sender}
                        </div>
                      </td>
                      <td className="subject">{email.subject}</td>
                      <td>
                        <span className="category">
                          {email.category || 'Uncategorized'}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`urgency ${getUrgencyClass(email.urgency)}`}
                        >
                          <span className="urgency-dot"></span>
                          {email.urgency
                            ? `Level ${email.urgency}`
                            : 'N/A'}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`reply-badge ${
                            email.requires_reply ? 'reply-yes' : 'reply-no'
                          }`}
                        >
                          {email.requires_reply ? 'YES' : 'NO'}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`status ${getStatusClass(email.status)}`}
                        >
                          {email.status === 'COMPLETED' ? '✓ ' : ''}
                          {email.status || 'PENDING'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="table-footer">
            <div className="entries">
              Showing {Math.min((currentPage - 1) * rowsPerPage + 1, filteredEmails.length)}–{Math.min(currentPage * rowsPerPage, filteredEmails.length)} of {filteredEmails.length} entries
            </div>
            <div className="pagination">
              <button
                className="page-button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
              >
                ‹
              </button>

              {getPageNumbers().map((page) => (
                <button
                  key={page}
                  className={`page-button ${currentPage === page ? 'active' : ''}`}
                  onClick={() => setCurrentPage(page)}
                >
                  {page}
                </button>
              ))}

              <button
                className="page-button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
              >
                ›
              </button>

              <select
                className="rows-select"
                value={rowsPerPage}
                onChange={(e) => {
                  setRowsPerPage(Number(e.target.value))
                  setCurrentPage(1)
                }}
              >
                <option value={10}>10 / page</option>
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>
          </div>
        </section>
      </main>

      {/* ================= EMAIL DETAIL MODAL ================= */}
      {selectedEmail && (
        <div className="modal-overlay" onClick={() => setSelectedEmail(null)}>
          <div
            className="modal-content"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="close-btn"
              onClick={() => setSelectedEmail(null)}
            >
              ×
            </button>

            <div className="modal-subject">{selectedEmail.subject}</div>
            <div className="modal-sender">
              From: {selectedEmail.sender}
            </div>

            <div className="modal-meta">
              <div className="meta-item">
                <div className="meta-label">Category</div>
                <div className="meta-value">
                  {selectedEmail.category || 'Uncategorized'}
                </div>
              </div>
              <div className="meta-item">
                <div className="meta-label">Urgency</div>
                <div className="meta-value">
                  {selectedEmail.urgency
                    ? `Level ${selectedEmail.urgency}`
                    : 'N/A'}
                </div>
              </div>
              <div className="meta-item">
                <div className="meta-label">Require Reply</div>
                <div
                  className={`meta-value ${
                    selectedEmail.requires_reply
                      ? 'action-yes'
                      : 'action-no'
                  }`}
                >
                  {selectedEmail.requires_reply ? 'YES' : 'NO'}
                </div>
              </div>
              <div className="meta-item">
                <div className="meta-label">Action Required</div>
                <div
                  className={`meta-value ${selectedEmail.action_required
                      ? 'action-yes'
                      : 'action-no'
                    }`}
                >
                  {selectedEmail.action_required ? 'YES' : 'NO'}
                </div>
              </div>
              <div className="meta-item">
                <div className="meta-label">Status</div>
                <div className="meta-value">
                  {selectedEmail.status || 'PENDING'}
                </div>
              </div>
            </div>

            {selectedEmail.summary && (
              <div className="modal-summary">
                <div className="modal-summary-label">AI Summary</div>
                {selectedEmail.summary}
              </div>
            )}

            {selectedEmail.draft_reply && (
              <div className="modal-draft-reply">
                <div className="draft-reply-header">
                  <div className="draft-reply-title">
                    <span>⚡</span> {selectedEmail.draft_reply.status === 'SENT' ? 'Sent Email Reply' : 'AI Drafted Reply (Editable)'}
                  </div>
                  <div className="draft-header-actions">
                    <button
                      className="copy-draft-btn"
                      onClick={() => {
                        navigator.clipboard.writeText(editedDraft.body)
                        alert('Draft reply copied to clipboard!')
                      }}
                    >
                      📋 Copy
                    </button>
                    {selectedEmail.draft_reply.status !== 'SENT' && (
                      <button
                        className="send-draft-btn"
                        disabled={sendReplyMutation.isPending}
                        onClick={() => {
                          if (!editedDraft.to) {
                            alert('Recipient (To) cannot be empty.')
                            return
                          }
                          sendReplyMutation.mutate({
                            emailId: selectedEmail.id,
                            payload: editedDraft
                          })
                        }}
                      >
                        {sendReplyMutation.isPending ? 'Sending...' : '🚀 Send Email'}
                      </button>
                    )}
                  </div>
                </div>

                {sendSuccessMsg && (
                  <div className="draft-alert-success">
                    ✓ {sendSuccessMsg}
                  </div>
                )}

                {sendErrorMsg && (
                  <div className="draft-alert-error">
                    ✕ {sendErrorMsg}
                  </div>
                )}

                <div className="draft-edit-fields">
                  <div className="draft-field-row">
                    <label>To:</label>
                    <input
                      type="email"
                      value={editedDraft.to}
                      disabled={selectedEmail.draft_reply.status === 'SENT'}
                      onChange={(e) => setEditedDraft({ ...editedDraft, to: e.target.value })}
                      placeholder="recipient@example.com"
                    />
                  </div>
                  <div className="draft-field-row">
                    <label>Subject:</label>
                    <input
                      type="text"
                      value={editedDraft.subject}
                      disabled={selectedEmail.draft_reply.status === 'SENT'}
                      onChange={(e) => setEditedDraft({ ...editedDraft, subject: e.target.value })}
                      placeholder="Subject line"
                    />
                  </div>
                  {selectedEmail.draft_reply.placeholders_detected && selectedEmail.draft_reply.placeholders_detected.length > 0 && selectedEmail.draft_reply.status !== 'SENT' && (
                    <div className="draft-placeholders-warning">
                      ⚠️ <strong>Review Placeholders:</strong> Please replace {selectedEmail.draft_reply.placeholders_detected.join(', ')} in the reply body before sending.
                    </div>
                  )}
                </div>

                <div className="draft-editor-wrapper">
                  <label className="draft-editor-label">Reply Message Body:</label>
                  <textarea
                    className="draft-textarea"
                    rows="8"
                    value={editedDraft.body}
                    disabled={selectedEmail.draft_reply.status === 'SENT'}
                    onChange={(e) => setEditedDraft({ ...editedDraft, body: e.target.value })}
                    placeholder="Write your email reply here..."
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default App
