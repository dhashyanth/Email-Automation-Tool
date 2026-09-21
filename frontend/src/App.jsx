import { useState, useEffect, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from './api'
import Login from './Login'
import InitialSyncScreen from './InitialSyncScreen'
import InitialSyncModal from './InitialSyncModal'

const parseUtcDate = (isoString) => {
  if (!isoString) return null
  const str = String(isoString).trim()
  const hasTimezone = str.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(str)
  return new Date(hasTimezone ? str : `${str}Z`)
}

function App() {
  const queryClient = useQueryClient()

  // Authentication State
  const [token, setToken] = useState(() => localStorage.getItem('auth_token'))
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const stored = localStorage.getItem('auth_user')
      return stored ? JSON.parse(stored) : null
    } catch {
      return null
    }
  })

  // Handle Logout
  const handleLogout = () => {
    if (currentUser?.email) {
      try {
        localStorage.removeItem(`initial_sync_done_${currentUser.email.toLowerCase()}`)
      } catch (e) {
        console.error('Failed to clear initial sync flag:', e)
      }
    }
    localStorage.removeItem('auth_token')
    localStorage.removeItem('auth_user')
    setToken(null)
    setCurrentUser(null)
    setSelectedEmail(null)
    setInitialSyncFinished(false)
  }

  // Listen for auto-logout event from api interceptor
  useEffect(() => {
    const onAuthLogout = () => handleLogout()
    window.addEventListener('auth_logout', onAuthLogout)
    return () => window.removeEventListener('auth_logout', onAuthLogout)
  }, [])

  const handleLoginSuccess = (newToken, newUser) => {
    setToken(newToken)
    setCurrentUser(newUser)
  }

  const [selectedEmail, setSelectedEmail] = useState(null)
  const [editedDraft, setEditedDraft] = useState({ to: '', subject: '', body: '', cc: [] })
  const [sendSuccessMsg, setSendSuccessMsg] = useState('')
  const [sendErrorMsg, setSendErrorMsg] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('All')
  const [activeTab, setActiveTab] = useState('focused')
  const [dateFilterPreset, setDateFilterPreset] = useState(() => {
    return localStorage.getItem('email_date_preset') || '7days'
  })
  const [startDate, setStartDate] = useState(() => {
    return localStorage.getItem('email_start_date') || ''
  })
  const [endDate, setEndDate] = useState(() => {
    return localStorage.getItem('email_end_date') || ''
  })
  const [sortConfig, setSortConfig] = useState({ key: 'received_at', direction: 'desc' })
  const [currentPage, setCurrentPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = useState(10)
  const [isDark, setIsDark] = useState(() => {
    return localStorage.getItem('emailDashboardTheme') === 'dark'
  })

  // Historical interval sync state (modal for dashboard topbar, session flag for intermediate screen)
  const [showInitialSyncModal, setShowInitialSyncModal] = useState(false)
  const [initialSyncFinished, setInitialSyncFinished] = useState(false)

  const handleInitialSyncComplete = ({ fromDate, toDate, preset }) => {
    const activePreset = preset || 'custom'
    setDateFilterPreset(activePreset)
    setStartDate(fromDate)
    setEndDate(toDate)
    try {
      localStorage.setItem('email_date_preset', activePreset)
      localStorage.setItem('email_start_date', fromDate)
      localStorage.setItem('email_end_date', toDate)
    } catch (e) {}
    queryClient.invalidateQueries({ queryKey: ['emails'] })
    refetch()
  }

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

  // Handle clicking an email line item (opens detail and marks unread email as read)
  const handleEmailClick = (email) => {
    setSelectedEmail(email)
    if (!email.is_read) {
      // 1. Instantly update React Query cache so the bold line item transforms to normal immediately
      queryClient.setQueryData(
        ['emails', dateFilterPreset, startDate, endDate, currentUser?.email],
        (old) => {
          if (!old || !old.data) return old
          return {
            ...old,
            data: old.data.map((item) =>
              item.id === email.id ? { ...item, is_read: true } : item
            )
          }
        }
      )

      // 2. Also update currently open email in local state
      setSelectedEmail((prev) => (prev ? { ...prev, is_read: true } : prev))

      // 3. Persist read status to backend database
      api.post(`/emails/${email.id}/read`).catch((err) => {
        console.error('Failed to persist read status on backend:', err)
      })
    }
  }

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
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['emails', dateFilterPreset, startDate, endDate, currentUser?.email],
    queryFn: async () => {
      const params = {}
      if (dateFilterPreset !== 'all') {
         if (dateFilterPreset === '7days') {
             const d = new Date()
             d.setDate(d.getDate() - 6) // Past 7 days inclusive of today
             d.setHours(0, 0, 0, 0)
             params.start_date = d.toISOString()
         } else if (dateFilterPreset === '14days') {
             const d = new Date()
             d.setDate(d.getDate() - 13) // Past 14 days inclusive of today
             d.setHours(0, 0, 0, 0)
             params.start_date = d.toISOString()
         } else if (dateFilterPreset === '30days') {
             const d = new Date()
             d.setDate(d.getDate() - 29) // Past 30 days inclusive of today
             d.setHours(0, 0, 0, 0)
             params.start_date = d.toISOString()
         } else if (dateFilterPreset === 'custom') {
             if (startDate) {
                 const sd = new Date(startDate + 'T00:00:00')
                 params.start_date = sd.toISOString()
             }
             if (endDate) {
                 const ed = new Date(endDate + 'T23:59:59.999')
                 params.end_date = ed.toISOString()
             }
         }
      }
      const res = await api.get('/emails', { params })
      return res.data
    },
    enabled: !!token,
    refetchInterval: 10000, // Poll every 10 seconds
  })

  // Sync Unread Emails Mutation
  const syncMutation = useMutation({
    mutationFn: async () => {
      const payload = {}
      if (dateFilterPreset !== 'all') {
         if (dateFilterPreset === '7days') {
             const d = new Date()
             d.setDate(d.getDate() - 6)
             d.setHours(0, 0, 0, 0)
             payload.start_date = d.toISOString()
         } else if (dateFilterPreset === '14days') {
             const d = new Date()
             d.setDate(d.getDate() - 13)
             d.setHours(0, 0, 0, 0)
             payload.start_date = d.toISOString()
         } else if (dateFilterPreset === '30days') {
             const d = new Date()
             d.setDate(d.getDate() - 29)
             d.setHours(0, 0, 0, 0)
             payload.start_date = d.toISOString()
         } else if (dateFilterPreset === 'custom') {
             if (startDate) {
                 const sd = new Date(startDate + 'T00:00:00')
                 payload.start_date = sd.toISOString()
             }
             if (endDate) {
                 const ed = new Date(endDate + 'T23:59:59.999')
                 payload.end_date = ed.toISOString()
             }
         }
      }
      const res = await api.post('/emails/sync', payload)
      return res.data
    },
    onSuccess: () => {
      alert('Sync started successfully! Emails will be processed in the background.')
      refetch()
    },
    onError: (err) => {
      alert('Failed to sync emails: ' + (err.response?.data?.error || err.message))
    }
  })

  const emails = data?.data || []
  
  const FOCUSED_CATEGORIES = ['enquiry', 'sales', 'marketing', 'finance', 'hr']
  
  // Counts for tabs
  const focusedCount = emails.filter(e => e.category && FOCUSED_CATEGORIES.includes(e.category.toLowerCase())).length
  const othersCount = emails.filter(e => !e.category || !FOCUSED_CATEGORIES.includes(e.category.toLowerCase())).length

  // Filtered & sorted emails
  const filteredEmails = useMemo(() => {
    let result = emails

    // Tab filter
    if (activeTab === 'focused') {
      result = result.filter((email) => email.category && FOCUSED_CATEGORIES.includes(email.category.toLowerCase()))
    } else {
      result = result.filter((email) => !email.category || !FOCUSED_CATEGORIES.includes(email.category.toLowerCase()))
    }

    // Category filter
    if (categoryFilter !== 'All') {
      result = result.filter((email) => email.category === categoryFilter)
    }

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

        // Timestamp sort for received date / latest thread date
        if (sortConfig.key === 'received_at') {
          const aDate = a.latest_thread_date || a.received_at
          const bDate = b.latest_thread_date || b.received_at
          const aTime = aDate ? (parseUtcDate(aDate)?.getTime() || 0) : 0
          const bTime = bDate ? (parseUtcDate(bDate)?.getTime() || 0) : 0
          return sortConfig.direction === 'asc' ? aTime - bTime : bTime - aTime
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
  }, [emails, activeTab, searchTerm, categoryFilter, sortConfig])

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

  // Reset to page 1 when filters or sort changes
  useEffect(() => {
    setCurrentPage(1)
  }, [searchTerm, categoryFilter, sortConfig, dateFilterPreset, startDate, endDate, activeTab])

  // Reset category filter when active tab changes
  useEffect(() => {
    setCategoryFilter('All')
  }, [activeTab])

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



  const getUserInitials = (user) => {
    if (!user) return 'U'
    if (user.name) {
      const words = user.name.trim().split(/[\s.]+/)
      if (words.length >= 2) {
        return (words[0][0] + words[1][0]).toUpperCase()
      }
      return user.name.substring(0, 2).toUpperCase()
    }
    if (user.email) {
      return user.email.substring(0, 2).toUpperCase()
    }
    return 'U'
  }

  const formatReceivedDate = (isoString) => {
    if (!isoString) return '—'
    try {
      const d = parseUtcDate(isoString)
      if (!d || isNaN(d.getTime())) return '—'
      
      const now = new Date()
      const isToday = d.toDateString() === now.toDateString()
      
      const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      if (isToday) {
        return `Today, ${timeStr}`
      }
      
      const isThisYear = d.getFullYear() === now.getFullYear()
      const dateStr = d.toLocaleDateString([], { 
        month: 'short', 
        day: 'numeric', 
        year: isThisYear ? undefined : 'numeric' 
      })
      return `${dateStr}, ${timeStr}`
    } catch {
      return '—'
    }
  }

  // 1. If not authenticated, show the Login page
  if (!token || !currentUser) {
    return <Login onLoginSuccess={handleLoginSuccess} />
  }

  // 2. Intermediate screen: Only for users who log in for the first time
  const syncKey = currentUser?.email ? `initial_sync_done_${currentUser.email.toLowerCase()}` : null
  const isFirstTimeUser = Boolean(syncKey && !localStorage.getItem(syncKey) && !initialSyncFinished)

  if (isFirstTimeUser) {
    return (
      <InitialSyncScreen
        currentUser={currentUser}
        onComplete={({ fromDate, toDate }) => {
          setInitialSyncFinished(true)
          handleInitialSyncComplete({ fromDate, toDate })
        }}
        onSkip={() => {
          setInitialSyncFinished(true)
        }}
        onLogout={handleLogout}
      />
    )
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
            <div className="avatar">{getUserInitials(currentUser)}</div>
            <div className="profile-info">
              <div className="profile-name" title={currentUser?.name || ''}>
                {currentUser?.name || 'User'}
              </div>
              <div className="profile-role" title={currentUser?.email || ''}>
                {currentUser?.email || 'Mailbox Account'}
              </div>
            </div>
            <button
              className="profile-action-btn"
              onClick={handleLogout}
              title="Sign out of mailbox"
            >
              <span>Logout</span>
            </button>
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
              Welcome back, <strong>{currentUser?.name || currentUser?.email || 'User'}</strong>
            </p>
          </div>

          <div className="top-actions">
            <button
              className="sync-history-btn"
              onClick={() => setShowInitialSyncModal(true)}
              title="Import past historical emails (up to past 30 days)"
            >
              <span>📬</span>
              <span>Import History</span>
            </button>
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
              <div className="date-filter">
                <select
                  value={dateFilterPreset}
                  onChange={(e) => {
                    const val = e.target.value
                    setDateFilterPreset(val)
                    try {
                      localStorage.setItem('email_date_preset', val)
                    } catch (err) {}
                  }}
                  className="preset-select"
                >
                  <option value="all">All Time</option>
                  <option value="7days">Past 7 Days</option>
                  <option value="14days">Past 14 Days</option>
                  <option value="30days">Past 30 Days</option>
                  <option value="custom">Custom Range</option>
                </select>
                {dateFilterPreset === 'custom' && (
                  <div className="custom-dates">
                    <input 
                      type="date" 
                      value={startDate}
                      onChange={(e) => {
                        const val = e.target.value
                        setStartDate(val)
                        try {
                          localStorage.setItem('email_start_date', val)
                        } catch (err) {}
                      }}
                      max={endDate || undefined}
                    />
                    <span> - </span>
                    <input 
                      type="date" 
                      value={endDate}
                      onChange={(e) => {
                        const val = e.target.value
                        setEndDate(val)
                        try {
                          localStorage.setItem('email_end_date', val)
                        } catch (err) {}
                      }}
                      min={startDate || undefined}
                    />
                  </div>
                )}
                <button 
                  className="sync-btn"
                  onClick={() => syncMutation.mutate()}
                  disabled={syncMutation.isPending}
                >
                  {syncMutation.isPending ? 'Syncing...' : 'Sync Emails'}
                </button>
              </div>

              <div className="search-box">
                <span className="search-icon">⌕</span>
                <input
                  type="text"
                  placeholder="Search emails..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
              <select
                className="category-filter"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
              >
                <option value="All">All Categories</option>
                {activeTab === 'focused' ? (
                  <>
                    <option value="Enquiry">Enquiry</option>
                    <option value="Sales">Sales</option>
                    <option value="Marketing">Marketing</option>
                    <option value="Finance">Finance</option>
                    <option value="HR">HR</option>
                  </>
                ) : (
                  <>
                    <option value="Advertisement">Advertisement</option>
                    <option value="Other">Other</option>
                  </>
                )}
              </select>
            </div>
          </div>

          <div className="email-tabs">
            <button 
              className={`email-tab ${activeTab === 'focused' ? 'active' : ''}`}
              onClick={() => setActiveTab('focused')}
            >
              Focused <span className="tab-badge">{focusedCount}</span>
            </button>
            <button 
              className={`email-tab ${activeTab === 'others' ? 'active' : ''}`}
              onClick={() => setActiveTab('others')}
            >
              Others <span className="tab-badge">{othersCount}</span>
            </button>
          </div>

          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th className="sortable-th" onClick={() => handleSort('sender')}>Sender{getSortIndicator('sender')}</th>
                  <th className="sortable-th" onClick={() => handleSort('subject')}>Subject{getSortIndicator('subject')}</th>
                  <th className="sortable-th" onClick={() => handleSort('received_at')}>Date{getSortIndicator('received_at')}</th>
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
                          <div className="skeleton skeleton-badge" style={{ width: '75px' }}></div>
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
                    <td colSpan="7">
                      {searchTerm || categoryFilter !== 'All'
                        ? 'No emails match your filters.'
                        : activeTab === 'focused' 
                          ? 'No focused emails found in this date range.' 
                          : 'No other emails found.'}
                    </td>
                  </tr>
                ) : (
                  paginatedEmails.map((email) => {
                    const isUnread = !email.is_read
                    return (
                      <tr
                        key={email.id}
                        className={`email-row ${isUnread ? 'unread-row' : 'read-row'}`}
                        onClick={() => handleEmailClick(email)}
                      >
                        <td>
                          <div className="sender">
                            {isUnread && <span className="unread-dot" title="Unread email"></span>}
                            <div className="sender-icon">
                              {getSenderInitials(email.sender)}
                            </div>
                            <span className="sender-name">{email.sender}</span>
                          </div>
                        </td>
                        <td className="subject">{email.subject}</td>
                        <td className="date-cell-container">
                          <div className="date-display">
                            <span className="date-main" title={`Received: ${email.received_at ? new Date(email.received_at).toLocaleString() : 'N/A'}`}>
                              {formatReceivedDate(email.latest_thread_date || email.received_at)}
                            </span>
                            {email.latest_thread_date && email.received_at && email.latest_thread_date !== email.received_at && (
                              <span 
                                className="thread-indicator-badge"
                                title={`Latest in thread: ${new Date(email.latest_thread_date).toLocaleString()}\nOriginal email: ${new Date(email.received_at).toLocaleString()}`}
                              >
                                Thread
                              </span>
                            )}
                          </div>
                        </td>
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
                    )
                  })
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
                <div className="meta-label">Received Date</div>
                <div className="meta-value">
                  {formatReceivedDate(selectedEmail.received_at)}
                </div>
              </div>
              {selectedEmail.latest_thread_date && selectedEmail.latest_thread_date !== selectedEmail.received_at && (
                <div className="meta-item">
                  <div className="meta-label">Latest in Thread</div>
                  <div className="meta-value">
                    {formatReceivedDate(selectedEmail.latest_thread_date)}
                  </div>
                </div>
              )}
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
      {/* ================= INITIAL HISTORICAL SYNC MODAL ================= */}
      <InitialSyncModal
        isOpen={showInitialSyncModal}
        onClose={() => setShowInitialSyncModal(false)}
        currentUser={currentUser}
        onSyncComplete={handleInitialSyncComplete}
      />
    </div>
  )
}

export default App
