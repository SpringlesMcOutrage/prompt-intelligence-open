if (window.location.search.includes('onboard=true')) {
  if (!localStorage.getItem('onboardState')) {
    localStorage.setItem('onboardState', JSON.stringify({ step: 0, crmConnected: false, hasAsked: false }))
  }
  window.history.replaceState({}, '', '/app')
}

if (window.location.search.includes('connected=true')) {
  const _prevOb = JSON.parse(localStorage.getItem('onboardState') || 'null')
  if (_prevOb && !_prevOb.done) {
    localStorage.setItem('onboardState', JSON.stringify({ ..._prevOb, crmConnected: true, step: 2 }))
  }
  window.history.replaceState({}, '', '/app')
  setTimeout(() => { loadDashboard(); loadContacts(); loadCompanies(); }, 2000)
}

let token = localStorage.getItem('token')
let currentUser = JSON.parse(localStorage.getItem('user') || 'null')
let _obState = null
let allDeals = []
let allStages = []
let allActivities = []
let allContacts = []
let allCompanies = []
let _showDeletedContacts = false
let _showDeletedCompanies = false

if (token && currentUser) showApp()

async function handleInvite() {
  const hash = window.location.hash
  if (!hash.includes('type=invite')) return

  const params = new URLSearchParams(hash.substring(1))
  const accessToken = params.get('access_token')
  if (!accessToken) return

  try {
    const res = await fetch('/users/me-by-token', {
      headers: { Authorization: `Bearer ${accessToken}` }
    })
    const data = await res.json()

    token = accessToken
    localStorage.setItem('token', token)

    document.getElementById('authWrap').classList.remove('hidden')
    document.getElementById('appWrap').classList.add('hidden')
    document.getElementById('loginForm').innerHTML = `
      <div style="margin-bottom:16px; font-size:13px; color:#6B7280;">
        Welcome! Set a password to complete your account setup.
      </div>
      <div class="field">
        <label>New Password</label>
        <input id="newPass" type="password" placeholder="Min 8 characters">
      </div>
      <button class="btn-primary" onclick="setInvitePassword('${accessToken}')">Set password & enter →</button>
      <div id="inviteError" class="auth-error"></div>
    `
  } catch (err) {
    console.error(err)
  }
}

function showSetPasswordForm(accessToken) {
  document.getElementById('loginForm').innerHTML = `
    <div style="margin-bottom:16px; font-size:13px; color:#6B7280;">
      You've been invited. Set a password to complete your account.
    </div>
    <div class="field"><label>New Password</label>
      <input id="newPass" type="password" placeholder="Min 8 characters">
    </div>
    <button class="btn-primary" onclick="setInvitePassword('${accessToken}')">Set password & continue</button>
    <div id="inviteError" class="auth-error"></div>
  `
}

async function setInvitePassword(accessToken) {
  const password = document.getElementById('newPass').value
  if (password.length < 8) {
    document.getElementById('inviteError').textContent = 'Password must be at least 8 characters'
    return
  }

  try {
    const res = await fetch('/users/set-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ password })
    })
    const data = await res.json()
    if (!res.ok) { document.getElementById('inviteError').textContent = data.error; return }

    token = data.token
    currentUser = data.user
    localStorage.setItem('token', token)
    localStorage.setItem('user', JSON.stringify(currentUser))
    window.history.replaceState({}, '', '/app')
    showApp()
  } catch (err) {
    document.getElementById('inviteError').textContent = 'Something went wrong'
  }
}

handleInvite()

function showApp() {
  document.getElementById('authWrap').classList.add('hidden')
  document.getElementById('appWrap').classList.remove('hidden')
  document.getElementById('orgName').textContent = currentUser.org
  document.getElementById('userEmail').textContent = currentUser.email

  const initials = currentUser.email ? currentUser.email[0].toUpperCase() : '?'
  const avatarEl = document.getElementById('userAvatar')
  if (avatarEl) avatarEl.textContent = initials
  const headerAvatarEl = document.getElementById('headerUserAvatar')
  if (headerAvatarEl) headerAvatarEl.textContent = initials

  if (window.location.search.includes('onboard=true')) {
    window.history.replaceState({}, '', '/app')
  }

  loadDashboard()
  loadContacts()
  loadCompanies()
  loadUsers()
  loadDeals()
  loadTasks()
  loadActivities()
  loadNotes()
  loadPipeline()
  loadCalendar()

  const obState = _getObState()
  if (obState && !obState.done) {
    setTimeout(() => startOnboarding(), 700)
  }
}

function showTab(tab) {
  document.getElementById('loginForm').classList.toggle('hidden', tab !== 'login')
  document.getElementById('registerForm').classList.toggle('hidden', tab !== 'register')
  document.querySelectorAll('.auth-tab').forEach((el, i) => {
    el.classList.toggle('active', (i === 0 && tab === 'login') || (i === 1 && tab === 'register'))
  })
}

async function login() {
  const email = document.getElementById('loginEmail').value
  const password = document.getElementById('loginPass').value
  document.getElementById('loginError').textContent = ''
  try {
    const res = await fetch('/users/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    })
    const data = await res.json()
    if (!res.ok) { document.getElementById('loginError').textContent = data.error; return }
    token = data.token
    currentUser = data.user
    localStorage.setItem('token', token)
    localStorage.setItem('user', JSON.stringify(currentUser))
    showApp()
  } catch { document.getElementById('loginError').textContent = 'Something went wrong' }
}

async function register() {
  const orgName = document.getElementById('regOrg').value
  const email = document.getElementById('regEmail').value
  const password = document.getElementById('regPass').value
  document.getElementById('regError').textContent = ''
  const btn = document.querySelector('#registerForm .btn-primary')
  if (btn) { btn.disabled = true; btn.textContent = 'Creating account…' }
  try {
    const res = await fetch('/users/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, orgName })
    })
    const data = await res.json()
    if (!res.ok) {
      document.getElementById('regError').textContent = data.error
      if (btn) { btn.disabled = false; btn.textContent = 'Create account' }
      return
    }

    const loginRes = await fetch('/users/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    })
    const loginData = await loginRes.json()
    if (loginRes.ok) {
      token = loginData.token
      currentUser = loginData.user
      localStorage.setItem('token', token)
      localStorage.setItem('user', JSON.stringify(currentUser))
      localStorage.setItem('onboardState', JSON.stringify({ step: 0, crmConnected: false, hasAsked: false }))
      window.location.href = '/app?onboard=true'
      return
    }

    localStorage.setItem('onboardState', JSON.stringify({ step: 0, crmConnected: false, hasAsked: false }))
    document.getElementById('regError').style.color = '#16a34a'
    document.getElementById('regError').textContent = 'Account created! Please sign in.'
    showTab('login')
  } catch {
    document.getElementById('regError').textContent = 'Something went wrong'
    if (btn) { btn.disabled = false; btn.textContent = 'Create account' }
  }
}

function logout() {
  localStorage.clear()
  token = null
  currentUser = null
  document.getElementById('authWrap').classList.remove('hidden')
  document.getElementById('appWrap').classList.add('hidden')
}

function _getObState() {
  if (!_obState) _obState = JSON.parse(localStorage.getItem('onboardState') || 'null')
  return _obState
}

function _saveObState(updates) {
  _obState = { ..._getObState(), ...updates }
  localStorage.setItem('onboardState', JSON.stringify(_obState))
}

function startOnboarding() {
  const state = _getObState()
  if (!state || state.done) return
  if (state.step === 0) {
    document.getElementById('obWelcomeBg').classList.remove('hidden')
  } else {
    _showObStep(state.step)
  }
}

function beginOnboarding() {
  document.getElementById('obWelcomeBg').classList.add('hidden')
  _saveObState({ step: 1 })
  _showObStep(1)
}

function skipOnboarding() {
  _saveObState({ done: true })
  _hideObUI()
}

function _hideObUI() {
  document.getElementById('obWelcomeBg').classList.add('hidden')
  document.getElementById('obTooltip').classList.add('hidden')
  document.getElementById('obPulse').classList.add('hidden')
}

function _showObStep(step) {
  _hideObUI()
  if (step === 1) {
    setTimeout(() => {
      const target = document.getElementById('obHubspotBtn')
      if (!target) return
      _positionObPulse(target, 6)
      _showObTooltip({
        badge: 'Step 1 of 2 · Setup',
        title: 'Connect your CRM',
        desc: 'Click here to connect HubSpot and import your contacts, deals, and activities.',
        nextLabel: null,
        target,
        side: 'below'
      })
    }, 400)
  } else if (step === 2) {
    setTimeout(() => {
      const target = document.querySelector('.nav-item[data-page="query"]')
      if (!target) return
      _positionObPulse(target, 4)
      _showObTooltip({
        badge: 'Step 2 of 2 · Try it',
        title: 'Ask your first question',
        desc: '"Who should I contact today?" · "Which deals are slipping?" · "What changed this week?"',
        nextLabel: 'Open Ask AI →',
        onNext: () => {
          _hideObUI()
          _saveObState({ step: 3 })
          showPage('query')
          setTimeout(() => {
            const inp = document.getElementById('chatInput')
            if (inp && !inp.value) inp.value = 'Who should I contact today?'
          }, 300)
        },
        target,
        side: 'right'
      })
    }, 400)
  }
}

function _positionObPulse(el, pad) {
  const r = el.getBoundingClientRect()
  const pulse = document.getElementById('obPulse')
  pulse.style.top    = (r.top    - pad) + 'px'
  pulse.style.left   = (r.left   - pad) + 'px'
  pulse.style.width  = (r.width  + pad * 2) + 'px'
  pulse.style.height = (r.height + pad * 2) + 'px'
  pulse.classList.remove('hidden')
}

function _showObTooltip({ badge, title, desc, nextLabel, onNext, target, side }) {
  const tt = document.getElementById('obTooltip')
  document.getElementById('obTtBadge').textContent = badge
  document.getElementById('obTtTitle').textContent = title
  document.getElementById('obTtDesc').textContent  = desc

  const nextBtn = document.getElementById('obTtNext')
  if (nextLabel) {
    nextBtn.textContent = nextLabel
    nextBtn.classList.remove('hidden')
    nextBtn.onclick = onNext
  } else {
    nextBtn.classList.add('hidden')
  }

  tt.className = 'ob-tooltip hidden'
  document.body.appendChild(tt)
  tt.classList.remove('hidden')

  const r = target.getBoundingClientRect()
  const ttW = tt.offsetWidth

  if (side === 'below') {
    tt.style.top  = (r.bottom + 14) + 'px'
    tt.style.left = Math.max(12, Math.min(r.left, window.innerWidth - ttW - 12)) + 'px'
    tt.classList.add('ob-below')
  } else if (side === 'right') {
    tt.style.top  = Math.max(12, r.top) + 'px'
    tt.style.left = (r.right + 14) + 'px'
    tt.classList.add('ob-right')
  }
}

let _lastTotals = null

function updateChecklist(totals) {
  if (localStorage.getItem('checklistDismissed')) return
  if (totals) _lastTotals = totals
  const t = totals || _lastTotals

  const state = _getObState()
  const crmConnected = (state && state.crmConnected) || (t && t.totalContacts > 0)
  const hasSynced    = !!(t && t.totalContacts > 0)
  const hasAsked     = state && state.hasAsked

  const panel = document.getElementById('setupChecklistPanel')
  if (!panel) return

  const allDone = crmConnected && hasSynced && hasAsked
  if (!allDone || !localStorage.getItem('checklistDismissed')) {
    panel.style.display = ''
  }

  _setScpStep('scp-account', true)
  _setScpStep('scp-crm',     !!crmConnected)
  _setScpStep('scp-sync',    !!hasSynced)
  _setScpStep('scp-ask',     !!hasAsked)

  const doneCount = 1 + (crmConnected ? 1 : 0) + (hasSynced ? 1 : 0) + (hasAsked ? 1 : 0)
  const fillEl = document.getElementById('scpFill')
  const textEl = document.getElementById('scpText')
  if (fillEl) fillEl.style.width = (doneCount / 4 * 100) + '%'
  if (textEl) textEl.textContent = `${doneCount} of 4 complete`

  if (state && !state.done && state.step === 1 && crmConnected) {
    _saveObState({ step: 2 })
    _showObStep(2)
  }
}

function _setScpStep(id, done) {
  const el = document.getElementById(id)
  if (!el) return
  el.classList.toggle('done', done)
  const icon = el.querySelector('.scp-step-icon')
  if (!icon) return
  if (done) {
    icon.classList.remove('scp-pending-icon')
    icon.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
  } else {
    icon.classList.add('scp-pending-icon')
    icon.innerHTML = ''
  }
}

function dismissChecklist() {
  localStorage.setItem('checklistDismissed', '1')
  const panel = document.getElementById('setupChecklistPanel')
  if (panel) panel.style.display = 'none'
}

const PAGE_TITLES = {
  dashboard: 'Dashboard',
  query: 'Ask AI',
  contacts: 'Contacts',
  companies: 'Companies',
  deals: 'Deals',
  pipeline: 'Pipeline',
  tasks: 'Tasks',
  activities: 'Activities',
  notes: 'Notes',
  users: 'Team',
  calendar: 'Calendar'
}

function showPage(page) {
  document.querySelectorAll('.page').forEach(el => el.classList.remove('active'))
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'))
  document.getElementById(`page-${page}`).classList.add('active')
  const navEl = document.querySelector(`.nav-item[data-page="${page}"]`)
  if (navEl) navEl.classList.add('active')
  const headerEl = document.getElementById('headerTitle')
  if (headerEl) headerEl.textContent = PAGE_TITLES[page] || page
  if (page === 'query') initChat()
}

async function loadDashboard() {
  try {
    const res = await fetch('/auth/health-score', { headers: { Authorization: `Bearer ${token}` } })
    const data = await res.json()

    document.getElementById('lastSync').textContent = `Data health score: ${data.overall}/100`

    document.getElementById('dashCards').innerHTML = `
      <div class="card"><div class="card-label">Total Deals</div><div class="card-value">${data.totals.totalDeals}</div></div>
      <div class="card"><div class="card-label">Total Contacts</div><div class="card-value">${data.totals.totalContacts}</div></div>
      <div class="card"><div class="card-label">Total Companies</div><div class="card-value">${data.totals.totalCompanies}</div></div>
      <div class="card"><div class="card-label">Health Score</div><div class="card-value">${data.overall}<span style="font-size:16px;color:#9CA3AF">/100</span></div></div>
    `

    document.getElementById('healthOverall').textContent = `${data.overall}/100`

    const labels = {
      dealsWithValue: 'Deals with value',
      dealsWithOwner: 'Deals with owner',
      contactsWithEmail: 'Contacts with email',
      contactsActive: 'Contacts active (30d)',
      companiesWithData: 'Companies with industry',
    }

    document.getElementById('healthBars').innerHTML = Object.entries(data.scores).map(([key, val]) => `
      <div class="health-row">
        <div class="health-label">${labels[key] || key}</div>
        <div class="health-bar"><div class="health-fill ${val >= 70 ? 'good' : val >= 40 ? 'mid' : 'bad'}" style="width:${val}%"></div></div>
        <div class="health-pct">${val}%</div>
      </div>
    `).join('')

    document.getElementById('healthRecs').innerHTML = data.recommendations.length
      ? data.recommendations.map(r => `<div style="color:#D97706; font-size:12px; margin-bottom:4px;">⚠ ${r}</div>`).join('')
      : '<div style="color:#16a34a; font-size:12px;">✓ Your data looks clean</div>'

    document.getElementById('dashCards').innerHTML += `
      <div style="grid-column:1/-1; background:#fff; box-shadow:0 1px 3px rgba(0,0,0,0.07); border-radius:10px; padding:20px 24px; margin-top:4px;">
        <div style="font-size:13px; font-weight:600; margin-bottom:14px; color:#111827;">Connect CRM</div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <a id="obHubspotBtn" href="/auth/hubspot?tenantId=${currentUser.tenantId}" style="padding:8px 16px; background:#FF7A59; color:#fff; border-radius:6px; font-size:12px; font-weight:500; text-decoration:none;">+ HubSpot</a>
          <a href="/auth/pipedrive?tenantId=${currentUser.tenantId}" style="padding:8px 16px; background:#17a35a; color:#fff; border-radius:6px; font-size:12px; font-weight:500; text-decoration:none;">+ Pipedrive</a>
          <a href="/auth/salesforce?tenantId=${currentUser.tenantId}" style="padding:8px 16px; background:#00A1E0; color:#fff; border-radius:6px; font-size:12px; font-weight:500; text-decoration:none;">+ Salesforce</a>
          <a href="/auth/google?tenantId=${currentUser.tenantId}" style="padding:8px 16px; background:#4285F4; color:#fff; border-radius:6px; font-size:12px; font-weight:500; text-decoration:none;">+ Google Calendar</a>
        </div>
      </div>
    `

    updateChecklist(data.totals)

    const obState = _getObState()
    if (obState && !obState.done && obState.step === 1) {
      setTimeout(() => {
        const target = document.getElementById('obHubspotBtn')
        if (target && !document.getElementById('obPulse').classList.contains('hidden') === false) {
          _positionObPulse(target, 6)
        }
      }, 50)
    }

  } catch (err) { console.error(err) }
}

async function loadContacts() {
  try {
    const url = `/crm/contacts${_showDeletedContacts ? '?showDeleted=true' : ''}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    allContacts = await res.json()
    renderContacts(allContacts)
  } catch (err) { console.error(err) }
}

function renderContacts(data) {
  document.getElementById('contactsTable').innerHTML = data.map(c => `
    <tr class="${c.isDeleted ? 'row-deleted' : ''}">
      <td style="font-weight:500; color:#111827;">${[c.firstName, c.lastName].filter(Boolean).join(' ') || '—'}</td>
      <td>${c.email || '—'}</td>
      <td>${c.jobTitle || '—'}</td>
      <td><span class="badge badge-blue">${c.lifecycleStage || '—'}</span></td>
      <td>${c.activities?.[0]?.occurredAt ? new Date(c.activities[0].occurredAt).toLocaleDateString() : (c.lastContactedAt ? new Date(c.lastContactedAt).toLocaleDateString() : '—')}</td>
      <td>
        <div class="row-actions">
          ${c.isDeleted
            ? `<button class="row-action-btn restore" onclick="restoreContact('${c.id}')" title="Restore">↩</button>`
            : `<button class="row-action-btn" onclick="showContactModal('${c.id}')" title="Edit">✏️</button>
               <button class="row-action-btn delete" onclick="deleteContact('${c.id}')" title="Delete">🗑</button>`
          }
        </div>
      </td>
    </tr>
  `).join('')
}

function toggleShowDeleted(section) {
  if (section === 'contacts') {
    _showDeletedContacts = !_showDeletedContacts
    document.getElementById('contactsDeletedLabel').textContent = _showDeletedContacts ? 'Hide deleted' : 'Show deleted'
    loadContacts()
  } else if (section === 'companies') {
    _showDeletedCompanies = !_showDeletedCompanies
    document.getElementById('companiesDeletedLabel').textContent = _showDeletedCompanies ? 'Hide deleted' : 'Show deleted'
    loadCompanies()
  }
  toggleMenu(section === 'contacts' ? 'contactsMenu' : 'companiesMenu')
}

function toggleMenu(id) {
  const menu = document.getElementById(id)
  menu.classList.toggle('hidden')
}

document.addEventListener('click', e => {
  if (!e.target.closest('.section-dots-wrap')) {
    document.querySelectorAll('.section-dots-menu').forEach(m => m.classList.add('hidden'))
  }
})

function showContactModal(id) {
  const modal = document.getElementById('contactModal')
  document.getElementById('contactModalTitle').textContent = id ? 'Edit Contact' : 'Add Contact'
  document.getElementById('contactEditId').value = id || ''
  const sel = document.getElementById('contactCompanyId')
  sel.innerHTML = '<option value="">— None —</option>' +
    allCompanies.filter(c => !c.isDeleted).map(c => `<option value="${c.id}">${c.name}</option>`).join('')
  if (id) {
    const c = allContacts.find(x => x.id === id)
    if (c) {
      document.getElementById('contactFirstName').value = c.firstName || ''
      document.getElementById('contactLastName').value = c.lastName || ''
      document.getElementById('contactEmail').value = c.email || ''
      document.getElementById('contactPhone').value = c.phone || ''
      document.getElementById('contactJobTitle').value = c.jobTitle || ''
      document.getElementById('contactDept').value = c.department || ''
      document.getElementById('contactCompanyId').value = c.companyId || ''
      document.getElementById('contactLifecycle').value = c.lifecycleStage || ''
      document.getElementById('contactLinkedin').value = c.linkedinUrl || ''
    }
  } else {
    ['contactFirstName','contactLastName','contactEmail','contactPhone','contactJobTitle','contactDept','contactLinkedin'].forEach(f => document.getElementById(f).value = '')
    document.getElementById('contactCompanyId').value = ''
    document.getElementById('contactLifecycle').value = ''
  }
  modal.style.display = 'flex'
}

function closeContactModal() { document.getElementById('contactModal').style.display = 'none' }

async function saveContact() {
  const id = document.getElementById('contactEditId').value
  const payload = {
    firstName: document.getElementById('contactFirstName').value.trim() || null,
    lastName: document.getElementById('contactLastName').value.trim() || null,
    email: document.getElementById('contactEmail').value.trim() || null,
    phone: document.getElementById('contactPhone').value.trim() || null,
    jobTitle: document.getElementById('contactJobTitle').value.trim() || null,
    department: document.getElementById('contactDept').value.trim() || null,
    companyId: document.getElementById('contactCompanyId').value || null,
    lifecycleStage: document.getElementById('contactLifecycle').value || null,
    linkedinUrl: document.getElementById('contactLinkedin').value.trim() || null,
  }
  try {
    const res = await fetch(id ? `/crm/contacts/${id}` : '/crm/contacts', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    })
    if (res.ok) { closeContactModal(); loadContacts() }
    else { const d = await res.json(); alert(d.error) }
  } catch (err) { console.error(err) }
}

async function deleteContact(id) {
  if (!confirm('Mark this contact as deleted? It will be hidden from the CRM and AI but can be restored.')) return
  try {
    await fetch(`/crm/contacts/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    loadContacts()
  } catch (err) { console.error(err) }
}

async function restoreContact(id) {
  try {
    await fetch(`/crm/contacts/${id}/restore`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}` } })
    loadContacts()
  } catch (err) { console.error(err) }
}

async function loadCompanies() {
  try {
    const url = `/crm/companies${_showDeletedCompanies ? '?showDeleted=true' : ''}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    allCompanies = await res.json()
    renderCompanies(allCompanies)
  } catch (err) { console.error(err) }
}

function renderCompanies(data) {
  document.getElementById('companiesTable').innerHTML = data.map(c => `
    <tr class="${c.isDeleted ? 'row-deleted' : ''}">
      <td style="font-weight:500; color:#111827;">${c.name}</td>
      <td>${c.industry || '—'}</td>
      <td>${c.country || '—'}</td>
      <td>${c.revenue ? '$' + Number(c.revenue).toLocaleString() : '—'}</td>
      <td>
        <div class="row-actions">
          ${c.isDeleted
            ? `<button class="row-action-btn restore" onclick="restoreCompany('${c.id}')" title="Restore">↩</button>`
            : `<button class="row-action-btn" onclick="showCompanyModal('${c.id}')" title="Edit">✏️</button>
               <button class="row-action-btn delete" onclick="deleteCompany('${c.id}')" title="Delete">🗑</button>`
          }
        </div>
      </td>
    </tr>
  `).join('')
}

function showCompanyModal(id) {
  const modal = document.getElementById('companyModal')
  document.getElementById('companyModalTitle').textContent = id ? 'Edit Company' : 'Add Company'
  document.getElementById('companyEditId').value = id || ''
  if (id) {
    const c = allCompanies.find(x => x.id === id)
    if (c) {
      document.getElementById('companyName').value = c.name || ''
      document.getElementById('companyDomain').value = c.domain || ''
      document.getElementById('companyWebsite').value = c.website || ''
      document.getElementById('companyIndustry').value = c.industry || ''
      document.getElementById('companySize').value = c.size || ''
      document.getElementById('companyCountry').value = c.country || ''
      document.getElementById('companyCity').value = c.city || ''
      document.getElementById('companyPhone').value = c.phone || ''
      document.getElementById('companyLinkedin').value = c.linkedinUrl || ''
      document.getElementById('companyDesc').value = c.description || ''
    }
  } else {
    ['companyName','companyDomain','companyWebsite','companyIndustry','companyCountry','companyCity','companyPhone','companyLinkedin','companyDesc'].forEach(f => document.getElementById(f).value = '')
    document.getElementById('companySize').value = ''
  }
  modal.style.display = 'flex'
}

function closeCompanyModal() { document.getElementById('companyModal').style.display = 'none' }

async function saveCompany() {
  const id = document.getElementById('companyEditId').value
  const name = document.getElementById('companyName').value.trim()
  if (!name) return alert('Company name is required')
  const payload = {
    name,
    domain: document.getElementById('companyDomain').value.trim() || null,
    website: document.getElementById('companyWebsite').value.trim() || null,
    industry: document.getElementById('companyIndustry').value.trim() || null,
    size: document.getElementById('companySize').value || null,
    country: document.getElementById('companyCountry').value.trim() || null,
    city: document.getElementById('companyCity').value.trim() || null,
    phone: document.getElementById('companyPhone').value.trim() || null,
    linkedinUrl: document.getElementById('companyLinkedin').value.trim() || null,
    description: document.getElementById('companyDesc').value.trim() || null,
  }
  try {
    const res = await fetch(id ? `/crm/companies/${id}` : '/crm/companies', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    })
    if (res.ok) { closeCompanyModal(); loadCompanies() }
    else { const d = await res.json(); alert(d.error) }
  } catch (err) { console.error(err) }
}

async function deleteCompany(id) {
  if (!confirm('Mark this company as deleted?')) return
  try {
    await fetch(`/crm/companies/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    loadCompanies()
  } catch (err) { console.error(err) }
}

async function restoreCompany(id) {
  try {
    await fetch(`/crm/companies/${id}/restore`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}` } })
    loadCompanies()
  } catch (err) { console.error(err) }
}

async function loadDeals() {
  try {
    const res = await fetch('/crm/deals', { headers: { Authorization: `Bearer ${token}` } })
    const data = await res.json()
    allDeals = data.deals
    allStages = data.stages

    const stageFilter = document.getElementById('dealStageFilter')
    stageFilter.innerHTML = '<option value="">All stages</option>' +
      allStages.map(s => `<option value="${s}">${s}</option>`).join('')

    renderDeals(allDeals)
  } catch (err) { console.error(err) }
}

function renderDeals(deals) {
  document.getElementById('dealsTable').innerHTML = deals.map(d => `
    <tr class="${d.isDeleted ? 'row-deleted' : ''}">
      <td style="font-weight:500; color:#111827; cursor:pointer;" onclick="openDealDetail('${d.id}')">${d.title}</td>
      <td>${d.company?.name || '—'}</td>
      <td><span class="badge badge-blue">${d.stage || '—'}</span></td>
      <td>${d.value ? '$' + Number(d.value).toLocaleString() : '—'}</td>
      <td>${d.priority ? `<span class="badge ${d.priority === 'high' ? 'badge-orange' : d.priority === 'medium' ? 'badge-gray' : 'badge-green'}">${d.priority}</span>` : '—'}</td>
      <td>${d.expectedCloseAt ? new Date(d.expectedCloseAt).toLocaleDateString() : '—'}</td>
      <td><span class="badge badge-gray">${d.crmSource === 'native' ? 'Manual' : d.crmSource}</span></td>
      <td>
        <div class="row-actions">
          ${!d.isDeleted
            ? `<button class="row-action-btn" onclick="showEditDealModal('${d.id}')" title="Edit">✏️</button>
               <button class="row-action-btn delete" onclick="deleteDeal('${d.id}')" title="Delete">🗑</button>`
            : ''
          }
        </div>
      </td>
    </tr>
  `).join('')
}

function filterDeals() {
  const search = document.getElementById('dealSearch').value.toLowerCase()
  const stage = document.getElementById('dealStageFilter').value
  let filtered = allDeals
  if (search) filtered = filtered.filter(d => d.title.toLowerCase().includes(search))
  if (stage) filtered = filtered.filter(d => d.stage === stage)
  renderDeals(filtered)
}

function _populateDealCompanyDropdown() {
  const sel = document.getElementById('dealCompanyId')
  sel.innerHTML = '<option value="">— None —</option>' +
    allCompanies.filter(c => !c.isDeleted).map(c => `<option value="${c.id}">${c.name}</option>`).join('')
}

function showAddDealModal() {
  document.getElementById('dealModalTitle').textContent = 'Add Deal'
  document.getElementById('dealEditId').value = ''
  document.getElementById('dealTitle').value = ''
  document.getElementById('dealValue').value = ''
  document.getElementById('dealCloseDate').value = ''
  document.getElementById('dealStage').value = 'New'
  document.getElementById('dealPriority').value = 'medium'
  _populateDealCompanyDropdown()
  document.getElementById('dealCompanyId').value = ''
  document.getElementById('dealModal').style.display = 'flex'
}

function showAddDealForStage(stage) {
  showAddDealModal()
  document.getElementById('dealStage').value = stage
}

function showEditDealModal(id) {
  const d = allDeals.find(x => x.id === id)
  if (!d) return
  document.getElementById('dealModalTitle').textContent = 'Edit Deal'
  document.getElementById('dealEditId').value = id
  document.getElementById('dealTitle').value = d.title
  document.getElementById('dealValue').value = d.value || ''
  document.getElementById('dealCloseDate').value = d.expectedCloseAt ? d.expectedCloseAt.split('T')[0] : ''
  document.getElementById('dealStage').value = d.stage || 'New'
  document.getElementById('dealPriority').value = d.priority || 'medium'
  _populateDealCompanyDropdown()
  document.getElementById('dealCompanyId').value = d.companyId || ''
  document.getElementById('dealModal').style.display = 'flex'
}

function closeDealModal() { document.getElementById('dealModal').style.display = 'none' }

async function saveDeal() {
  const id = document.getElementById('dealEditId').value
  const title = document.getElementById('dealTitle').value.trim()
  if (!title) return alert('Title is required')
  const payload = {
    title,
    stage: document.getElementById('dealStage').value,
    value: document.getElementById('dealValue').value,
    expectedCloseAt: document.getElementById('dealCloseDate').value,
    priority: document.getElementById('dealPriority').value,
    companyId: document.getElementById('dealCompanyId').value || null,
  }
  try {
    const res = await fetch(id ? `/crm/deals/${id}` : '/crm/deals', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    })
    if (res.ok) { closeDealModal(); loadDeals() }
    else { const d = await res.json(); alert(d.error) }
  } catch (err) { console.error(err) }
}

async function deleteDeal(id) {
  if (!confirm('Delete this deal?')) return
  try {
    await fetch(`/crm/deals/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    loadDeals()
  } catch (err) { console.error(err) }
}

let allTasks = []

async function loadTasks() {
  try {
    const res = await fetch('/crm/tasks', { headers: { Authorization: `Bearer ${token}` } })
    allTasks = await res.json()
    document.getElementById('tasksTable').innerHTML = allTasks.map(t => `
      <tr class="${t.isDeleted ? 'row-deleted' : ''}">
        <td style="font-weight:500; color:#111827;">${t.title}</td>
        <td><span class="badge badge-gray">${t.type || '—'}</span></td>
        <td>${t.deal?.title || '—'}</td>
        <td>${t.contact ? [t.contact.firstName, t.contact.lastName].filter(Boolean).join(' ') : '—'}</td>
        <td>${t.dueAt ? new Date(t.dueAt).toLocaleDateString() : '—'}</td>
        <td>${t.priority ? `<span class="badge ${t.priority === 'high' ? 'badge-orange' : 'badge-gray'}">${t.priority}</span>` : '—'}</td>
        <td>
          ${t.status === 'open'
            ? `<button class="fb" onclick="completeTask('${t.id}')" style="color:#16a34a; border-color:#16a34a;">Complete</button>`
            : `<span class="badge badge-green">Done</span>`}
        </td>
        <td>
          <div class="row-actions">
            ${!t.isDeleted
              ? `<button class="row-action-btn" onclick="showEditTaskModal('${t.id}')" title="Edit">✏️</button>
                 <button class="row-action-btn delete" onclick="deleteTask('${t.id}')" title="Delete">🗑</button>`
              : ''
            }
          </div>
        </td>
      </tr>
    `).join('')
  } catch (err) { console.error(err) }
}

function _populateTaskDropdowns() {
  const ds = document.getElementById('taskDealId')
  ds.innerHTML = '<option value="">— None —</option>' +
    allDeals.filter(d => !d.isDeleted).map(d => `<option value="${d.id}">${d.title}</option>`).join('')
  const cs = document.getElementById('taskContactId')
  cs.innerHTML = '<option value="">— None —</option>' +
    allContacts.filter(c => !c.isDeleted).map(c => `<option value="${c.id}">${[c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || c.id}</option>`).join('')
}

function showAddTaskModal() {
  document.getElementById('taskModalTitle').textContent = 'Add Task'
  document.getElementById('taskEditId').value = ''
  document.getElementById('taskTitle').value = ''
  document.getElementById('taskType').value = 'follow_up'
  document.getElementById('taskStatus').value = 'open'
  document.getElementById('taskDue').value = ''
  document.getElementById('taskPriority').value = 'medium'
  document.getElementById('taskBody').value = ''
  _populateTaskDropdowns()
  document.getElementById('taskDealId').value = ''
  document.getElementById('taskContactId').value = ''
  document.getElementById('taskModal').style.display = 'flex'
}

function showEditTaskModal(id) {
  const t = allTasks.find(x => x.id === id)
  if (!t) return
  document.getElementById('taskModalTitle').textContent = 'Edit Task'
  document.getElementById('taskEditId').value = id
  document.getElementById('taskTitle').value = t.title
  document.getElementById('taskType').value = t.type || 'follow_up'
  document.getElementById('taskStatus').value = t.status || 'open'
  document.getElementById('taskDue').value = t.dueAt ? t.dueAt.split('T')[0] : ''
  document.getElementById('taskPriority').value = t.priority || 'medium'
  document.getElementById('taskBody').value = t.body || ''
  _populateTaskDropdowns()
  document.getElementById('taskDealId').value = t.dealId || ''
  document.getElementById('taskContactId').value = t.contactId || ''
  document.getElementById('taskModal').style.display = 'flex'
}

function closeTaskModal() { document.getElementById('taskModal').style.display = 'none' }

async function saveTask() {
  const id = document.getElementById('taskEditId').value
  const title = document.getElementById('taskTitle').value.trim()
  if (!title) return alert('Title is required')
  const payload = {
    title,
    type: document.getElementById('taskType').value,
    status: document.getElementById('taskStatus').value,
    dealId: document.getElementById('taskDealId').value || null,
    contactId: document.getElementById('taskContactId').value || null,
    dueAt: document.getElementById('taskDue').value,
    priority: document.getElementById('taskPriority').value,
    body: document.getElementById('taskBody').value,
  }
  try {
    const res = await fetch(id ? `/crm/tasks/${id}` : '/crm/tasks', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    })
    if (res.ok) { closeTaskModal(); loadTasks(); _maybeRefreshCanvas() }
    else { const d = await res.json(); alert(d.error) }
  } catch (err) { console.error(err) }
}

async function completeTask(taskId) {
  try {
    await fetch(`/crm/tasks/${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: 'completed' })
    })
    loadTasks()
  } catch (err) { console.error(err) }
}

async function deleteTask(id) {
  if (!confirm('Delete this task?')) return
  try {
    await fetch(`/crm/tasks/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    loadTasks()
  } catch (err) { console.error(err) }
}

async function loadUsers() {
  try {
    const res = await fetch('/users/org/users', { headers: { Authorization: `Bearer ${token}` } })
    const data = await res.json()
    document.getElementById('usersTable').innerHTML = data.map(u => `
      <tr>
        <td>${u.email}</td>
        <td>${u.name || '—'}</td>
        <td><span class="badge ${u.role === 'admin' ? 'badge-blue' : 'badge-gray'}">${u.role}</span></td>
        <td>${new Date(u.createdAt).toLocaleDateString()}</td>
        <td>
          ${u.id !== currentUser.id && currentUser.role === 'admin'
            ? `<button class="fb" onclick="deleteUser('${u.id}')" style="color:#DC2626; border-color:#DC2626;">Remove</button>`
            : '—'}
        </td>
      </tr>
    `).join('')
  } catch (err) { console.error(err) }
}

async function deleteUser(userId) {
  if (!confirm('Remove this user from the organization?')) return
  try {
    const res = await fetch(`/users/${userId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    })
    if (res.ok) loadUsers()
    else {
      const data = await res.json()
      alert(data.error)
    }
  } catch (err) { console.error(err) }
}

async function inviteUser() {
  const email = document.getElementById('inviteEmail').value
  const role = document.getElementById('inviteRole').value
  try {
    const res = await fetch('/users/invite', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ email, role })
    })
    const data = await res.json()
    if (res.ok) { document.getElementById('inviteEmail').value = ''; loadUsers() }
    else alert(data.error)
  } catch (err) { console.error(err) }
}

async function loadPipeline() {
  try {
    const res = await fetch('/crm/deals', { headers: { Authorization: `Bearer ${token}` } })
    const data = await res.json()
    renderKanban(data.deals, data.stages)
  } catch (err) { console.error(err) }
}

function renderKanban(deals, stages) {
  const board = document.getElementById('kanbanBoard')

  const grouped = {}
  stages.forEach(s => grouped[s] = [])
  deals.forEach(d => {
    if (!grouped[d.stage]) grouped[d.stage] = []
    grouped[d.stage].push(d)
  })

  deals.forEach(d => {
    if (!grouped[d.stage]) grouped[d.stage] = [d]
  })

  board.innerHTML = Object.entries(grouped).map(([stage, stageDeals]) => {
    const totalValue = stageDeals.reduce((sum, d) => sum + (d.value || 0), 0)

    const cards = stageDeals.map(d => `
      <div class="kanban-card" onclick="openDealDetail('${d.id}')">
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px; margin-bottom:4px;">
          <div class="kanban-card-title">${d.title}</div>
          ${d.priority ? `<div class="kanban-card-priority priority-${d.priority}" style="margin-top:4px;"></div>` : ''}
        </div>
        ${d.company?.name ? `<div class="kanban-card-company">${d.company.name}</div>` : ''}
        <div class="kanban-card-footer">
          <div class="kanban-card-value">${d.value ? '$' + Number(d.value).toLocaleString() : '—'}</div>
          <div class="kanban-card-date">${d.expectedCloseAt ? new Date(d.expectedCloseAt).toLocaleDateString('en', { month: 'short', day: 'numeric' }) : ''}</div>
        </div>
      </div>
    `).join('')

    const safeStage = stage.replace(/'/g, "\\'")
    return `
      <div class="kanban-col">
        <div class="kanban-col-header">
          <div class="kanban-col-title">${stage}</div>
          <div style="display:flex; align-items:center; gap:6px;">
            <div class="kanban-col-count">${stageDeals.length}</div>
            <button class="kanban-add-btn" onclick="showAddDealForStage('${safeStage}')" title="Add deal to this stage">+</button>
          </div>
        </div>
        <div class="kanban-col-cards">
          ${cards || '<div style="font-size:12px; color:#D1D5DB; padding:12px 4px; text-align:center;">No deals</div>'}
        </div>
        ${totalValue > 0 ? `<div class="kanban-col-total">$${Number(totalValue).toLocaleString()} total</div>` : ''}
      </div>
    `
  }).join('')
}

const FLOW = {
  W: 3000, H: 2200,
  CX: 1500, CY: 1050,
  DEAL_W: 268, DEAL_H: 118,
  HDR_W: 162, HDR_H: 38,
  ITEM_W: 208, ITEM_H: 76,
  GAP: 11,
  MAX_ITEMS: 5,
  branches: {
    notes:    { label: 'Notes',    icon: '📝', color: '#2563EB', hx:  880, hy: 1280, dir: 1, dash: '6,6', side: 'left'   },
    tasks:    { label: 'Tasks',    icon: '✓',  color: '#6B7280', hx: 2120, hy: 1280, dir: 1, dash: '6,6', side: 'right'  },
    emails:   { label: 'Emails',   icon: '✉️', color: '#EA580C', hx: 1150, hy: 1520, dir: 1, dash: '6,6', side: 'bottom' },
    calls:    { label: 'Calls',    icon: '📞', color: '#16A34A', hx: 1500, hy: 1560, dir: 1, dash: '6,6', side: 'bottom' },
    meetings: { label: 'Meetings', icon: '📅', color: '#7C3AED', hx: 1850, hy: 1520, dir: 1, dash: '6,6', side: 'bottom' },
  }
}

let _fs = 0.75
let _ftx = 0
let _fty = 0
let _fdrag = false
let _fdragO = { x: 0, y: 0 }
let _fpzInit = false
let _fDealId = null

function _fApply() {
  const c = document.getElementById('flowCanvas')
  if (c) c.style.transform = `translate(${_ftx}px,${_fty}px) scale(${_fs})`
  const l = document.getElementById('flowZoomVal')
  if (l) l.textContent = Math.round(_fs * 100) + '%'
}

function _fCenter() {
  const vp = document.getElementById('flowViewport')
  if (!vp) return
  _ftx = vp.clientWidth  / 2 - FLOW.CX * _fs
  _fty = vp.clientHeight / 2 - FLOW.CY * _fs
  _fApply()
}

function flowZoom(d) {
  _fs = Math.max(0.25, Math.min(2.0, _fs + d))
  _fApply()
}

function flowZoomReset() {
  _fs = 0.75
  _fCenter()
}

function flowFilterType(el, type) {
  document.querySelectorAll('.flow-filter').forEach(b => b.classList.remove('active'))
  el.classList.add('active')
  document.querySelectorAll('#flowCanvas [data-branch]').forEach(node => {
    const match = type === 'all' || node.dataset.branch === type
    node.style.opacity = match ? '1' : '0.08'
  })
  document.querySelectorAll('#flowSvg [data-branch]').forEach(line => {
    line.style.opacity = (type === 'all' || line.dataset.branch === type) ? '1' : '0.06'
  })
}

function showFlowAddPanel(type) {
  if (!_fDealId) return
  if (type === 'notes') {
    showAddNoteModal()
    const sel = document.getElementById('noteDealId')
    if (sel) sel.value = _fDealId
  } else if (type === 'tasks') {
    showAddTaskModal()
    const sel = document.getElementById('taskDealId')
    if (sel) sel.value = _fDealId
  } else {
    const typeMap = { calls: 'call', meetings: 'meeting', emails: 'email' }
    showActivityModal()
    const tSel = document.getElementById('activityType')
    if (tSel) tSel.value = typeMap[type] || 'call'
    const dSel = document.getElementById('activityDealId')
    if (dSel) dSel.value = _fDealId
  }
}

function closeFlowAddPanel() { }
function toggleFlowNotePanel() { }

function _maybeRefreshCanvas() {
  if (_fDealId && document.getElementById('dealDetailModal').style.display !== 'none') {
    openDealDetail(_fDealId)
  }
}

async function saveFlowNote() { }
async function addDealNote() { }

function _fInitPanZoom() {
  if (_fpzInit) return
  _fpzInit = true
  const vp = document.getElementById('flowViewport')
  if (!vp) return

  vp.addEventListener('mousedown', e => {
    if (e.button !== 0) return
    if (e.target.closest('.fn-deal,.fn-header,.fn-item,.flow-note-panel,#flowAddPanel')) return
    _fdrag = true
    _fdragO = { x: e.clientX - _ftx, y: e.clientY - _fty }
    vp.classList.add('is-panning')
  })
  window.addEventListener('mousemove', e => {
    if (!_fdrag) return
    _ftx = e.clientX - _fdragO.x
    _fty = e.clientY - _fdragO.y
    const margin = 80
    _ftx = Math.min(_ftx, vp.clientWidth  - margin)
    _ftx = Math.max(_ftx, margin - FLOW.W * _fs)
    _fty = Math.min(_fty, vp.clientHeight - margin)
    _fty = Math.max(_fty, margin - FLOW.H * _fs)
    _fApply()
  })
  window.addEventListener('mouseup', () => {
    _fdrag = false
    document.getElementById('flowViewport')?.classList.remove('is-panning')
  })
  vp.addEventListener('wheel', e => {
    e.preventDefault()
    const step = e.deltaY > 0 ? -0.08 : 0.08
    const rect = vp.getBoundingClientRect()
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const prevScale = _fs
    _fs = Math.max(0.25, Math.min(2.0, _fs + step))
    _ftx = mx - (_fs / prevScale) * (mx - _ftx)
    _fty = my - (_fs / prevScale) * (my - _fty)
    _fApply()
  }, { passive: false })
}

const _ORTHO_R = 48

function _svgPath(svg, d, color, dash, w, branch) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  el.setAttribute('d', d)
  el.setAttribute('stroke', color)
  el.setAttribute('stroke-width', w || 2.5)
  el.setAttribute('stroke-dasharray', dash || '6,6')
  el.setAttribute('stroke-linecap', 'round')
  el.setAttribute('stroke-linejoin', 'round')
  el.setAttribute('fill', 'none')
  if (branch) el.dataset.branch = branch
  svg.appendChild(el)
}

function _svgOrthoHVH(svg, x1, y1, x2, y2, mx, color, dash, w, branch) {
  const dy = y2 - y1
  let d
  if (Math.abs(dy) < 2) {
    d = `M ${x1} ${y1} H ${x2}`
  } else {
    const sy = Math.sign(dy), sh1 = Math.sign(mx - x1), sh2 = Math.sign(x2 - mx)
    const r1 = Math.min(_ORTHO_R, Math.abs(mx - x1) * 0.45, Math.abs(dy) * 0.45)
    const r2 = Math.min(_ORTHO_R, Math.abs(x2 - mx) * 0.45, Math.abs(dy) * 0.45)
    d = `M ${x1} ${y1}` +
        ` H ${mx - sh1 * r1} Q ${mx} ${y1} ${mx} ${y1 + sy * r1}` +
        ` V ${y2 - sy * r2} Q ${mx} ${y2} ${mx + sh2 * r2} ${y2}` +
        ` H ${x2}`
  }
  _svgPath(svg, d, color, dash, w, branch)
}

function _svgOrthoVHV(svg, x1, y1, x2, y2, my, color, dash, w, branch) {
  const dx = x2 - x1
  let d
  if (Math.abs(dx) < 2) {
    d = `M ${x1} ${y1} V ${y2}`
  } else {
    const sx = Math.sign(dx), sy1 = Math.sign(my - y1), sy2 = Math.sign(y2 - my)
    const r1 = Math.min(_ORTHO_R, Math.abs(my - y1) * 0.45, Math.abs(dx) * 0.45)
    const r2 = Math.min(_ORTHO_R, Math.abs(y2 - my) * 0.45, Math.abs(dx) * 0.45)
    d = `M ${x1} ${y1}` +
        ` V ${my - sy1 * r1} Q ${x1} ${my} ${x1 + sx * r1} ${my}` +
        ` H ${x2 - sx * r2} Q ${x2} ${my} ${x2} ${my + sy2 * r2}` +
        ` V ${y2}`
  }
  _svgPath(svg, d, color, dash, w, branch)
}

function _svgLine(svg, x1, y1, x2, y2, color, dash, w, branch) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'line')
  el.setAttribute('x1', x1); el.setAttribute('y1', y1)
  el.setAttribute('x2', x2); el.setAttribute('y2', y2)
  el.setAttribute('stroke', color)
  el.setAttribute('stroke-width', w || 1.5)
  el.setAttribute('stroke-dasharray', dash || '4,4')
  el.setAttribute('stroke-linecap', 'round')
  if (branch) el.dataset.branch = branch
  svg.appendChild(el)
}

function _fd(d) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('en', { month: 'short', day: 'numeric', year: '2-digit' })
}
function _tr(s, n) { if (!s) return ''; return s.length > n ? s.slice(0, n) + '…' : s }

function _fItemHTML(type, item) {
  switch (type) {
    case 'notes':
      return `<div class="fn-item-date">${_fd(item.createdAt)}</div>
              <div class="fn-item-text">${_tr(item.body, 75)}</div>
              <div class="fn-item-src">${item.crmSource === 'native' ? 'Manual' : 'HubSpot'}</div>`

    case 'emails':
      return `<div class="fn-item-date">${_fd(item.sentAt)}</div>
              <div class="fn-item-text">${_tr(item.subject, 55) || 'Email'}</div>
              <div class="fn-item-src">${[item.opens ? item.opens+' opens' : '', item.replies ? item.replies+' replies' : ''].filter(Boolean).join(' · ') || '—'}</div>`

    case 'calls':
      return `<div class="fn-item-date">${_fd(item.occurredAt)}</div>
              <div class="fn-item-text">${_tr(item.subject, 55) || 'Call'}</div>
              <div class="fn-item-src">${item.duration ? Math.round(item.duration/60)+' min' : '—'}</div>`

    case 'meetings':
      return `<div class="fn-item-date">${_fd(item.occurredAt)}</div>
              <div class="fn-item-text">${_tr(item.subject, 55) || 'Meeting'}</div>
              <div class="fn-item-src">${item.duration ? Math.round(item.duration/60)+' min' : '—'}</div>`

    case 'tasks':
      return `<div class="fn-item-date">${_fd(item.occurredAt || item.dueAt)}</div>
              <div class="fn-item-text">${_tr(item.subject || item.title, 55) || 'Task'}</div>
              <div class="fn-item-src">${item.status || '—'}</div>`

    default: return ''
  }
}

function renderDealCanvas(deal) {
  const canvas = document.getElementById('flowCanvas')
  const svg    = document.getElementById('flowSvg')
  svg.innerHTML = ''
  Array.from(canvas.children).forEach(c => { if (c !== svg) c.remove() })

  const { CX, CY, DEAL_W, DEAL_H, HDR_W, HDR_H, ITEM_W, ITEM_H, GAP, MAX_ITEMS } = FLOW

  const avHtml = (deal.contacts || []).slice(0, 4).map(dc => {
    const c  = dc.contact
    const nm = [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || '?'
    const in2 = nm.trim().split(/\s+/).map(w => w[0]).join('').substring(0, 2).toUpperCase()
    return `<div class="fn-deal-av" title="${nm}">${in2}</div>`
  }).join('')

  const dealEl = document.createElement('div')
  dealEl.className = 'fn-deal'
  dealEl.style.cssText = `left:${CX-DEAL_W/2}px;top:${CY-DEAL_H/2}px;width:${DEAL_W}px;min-height:${DEAL_H}px`
  dealEl.innerHTML = `
    <div class="fn-deal-title">${deal.title}</div>
    <div class="fn-deal-row">
      ${deal.stage  ? `<span class="fn-badge fn-badge-blue">${deal.stage}</span>` : ''}
      ${deal.value  ? `<span class="fn-badge fn-badge-gray">$${Number(deal.value).toLocaleString()}</span>` : ''}
      ${deal.priority ? `<span class="fn-badge fn-badge-gray">${deal.priority}</span>` : ''}
    </div>
    ${deal.company?.name ? `<div class="fn-deal-co">🏢 ${deal.company.name}</div>` : ''}
    ${avHtml ? `<div class="fn-deal-avs">${avHtml}</div>` : ''}
  `
  canvas.appendChild(dealEl)

  const acts = deal.activities || []
  const data = {
    notes:    deal.notes || [],
    emails:   deal.emailEvents || [],
    calls:    acts.filter(a => /^call$/i.test(a.type)),
    meetings: acts.filter(a => /^meeting$/i.test(a.type)),
    tasks:    acts.filter(a => /^task$/i.test(a.type)),
  }

  Object.entries(FLOW.branches).forEach(([type, b]) => {
    const items = data[type] || []
    const { hx, hy, dir, color, label, icon, dash, side } = b

    if (side === 'bottom') {
      const exitX = type === 'emails' ? CX - 50 : type === 'meetings' ? CX + 50 : CX
      _svgOrthoVHV(svg, exitX, CY + DEAL_H / 2, hx, hy - HDR_H / 2, 1330, color, dash, 2.5, type)
    } else {
      const isLeft = side === 'left'
      const x1 = isLeft ? CX - DEAL_W / 2 : CX + DEAL_W / 2
      const x2 = isLeft ? hx + HDR_W / 2 : hx - HDR_W / 2
      const mx = isLeft ? 1130 : 1870
      _svgOrthoHVH(svg, x1, CY, x2, hy, mx, color, dash, 2.5, type)
    }

    const hdrEl = document.createElement('div')
    hdrEl.className = 'fn-header'
    hdrEl.dataset.branch = type
    hdrEl.style.cssText = `left:${hx-HDR_W/2}px;top:${hy-HDR_H/2}px;width:${HDR_W}px;height:${HDR_H}px;border-color:${color};color:${color};background:${color}10`
    hdrEl.innerHTML = `<span class="fn-hdr-icon">${icon}</span><span class="fn-hdr-label">${label}</span><span class="fn-hdr-count" style="background:${color}20;color:${color}">${items.length}</span>`
    canvas.appendChild(hdrEl)

    if (items.length === 0) {
      const ey = hy + HDR_H/2 + GAP + 28
      _svgLine(svg, hx, hy + HDR_H/2, hx, hy + HDR_H/2 + GAP, color, '4,5', 1.5, type)
      const emEl = document.createElement('div')
      emEl.className = 'fn-item fn-item-empty'
      emEl.dataset.branch = type
      emEl.style.cssText = `left:${hx-ITEM_W/2}px;top:${ey-22}px;width:${ITEM_W}px;border-color:${color}45;color:${color}75`
      emEl.textContent = `No ${label.toLowerCase()} yet`
      canvas.appendChild(emEl)
      const addEl = document.createElement('div')
      addEl.className = 'fn-add-note'
      addEl.dataset.branch = type
      addEl.style.cssText = `left:${hx-ITEM_W/2}px;top:${ey+34}px;width:${ITEM_W}px`
      addEl.onclick = () => showFlowAddPanel(type)
      addEl.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align:-2px"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Add ${label.replace(/s$/, '')}`
      canvas.appendChild(addEl)
      return
    }

    const shown    = items.slice(0, MAX_ITEMS)
    const trackLen = shown.length * (ITEM_H + GAP)
    _svgLine(svg, hx, hy + HDR_H/2, hx, hy + HDR_H/2 + trackLen, color, '4,4', 1.5, type)

    shown.forEach((item, idx) => {
      const itemTop = hy + HDR_H/2 + GAP + idx * (ITEM_H + GAP)
      const itemEl = document.createElement('div')
      itemEl.className = 'fn-item'
      itemEl.dataset.branch = type
      itemEl.style.cssText = `left:${hx-ITEM_W/2}px;top:${itemTop}px;width:${ITEM_W}px;height:${ITEM_H}px;border-top-color:${color}`
      itemEl.innerHTML = _fItemHTML(type, item)
      canvas.appendChild(itemEl)
    })

    const hasMore = items.length > MAX_ITEMS
    if (hasMore) {
      const moreTop = hy + HDR_H/2 + GAP + MAX_ITEMS * (ITEM_H + GAP)
      const mEl = document.createElement('div')
      mEl.className = 'fn-item fn-item-more'
      mEl.dataset.branch = type
      mEl.style.cssText = `left:${hx-ITEM_W/2}px;top:${moreTop}px;width:${ITEM_W}px;border-color:${color}40;color:${color}`
      mEl.textContent = `+${items.length - MAX_ITEMS} more`
      canvas.appendChild(mEl)
    }

    const shownCount = Math.min(items.length, MAX_ITEMS)
    let addTop = hy + HDR_H/2 + GAP + shownCount * (ITEM_H + GAP)
    if (hasMore) addTop += 36 + GAP
    const addEl = document.createElement('div')
    addEl.className = 'fn-add-note'
    addEl.dataset.branch = type
    addEl.style.cssText = `left:${hx-ITEM_W/2}px;top:${addTop}px;width:${ITEM_W}px`
    addEl.onclick = () => showFlowAddPanel(type)
    addEl.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align:-2px"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Add ${label.replace(/s$/, '')}`
    canvas.appendChild(addEl)
  })
}

async function openDealDetail(dealId) {
  _fDealId = dealId
  document.getElementById('dealDetailModal').style.display = 'flex'
  document.getElementById('flowTopbarTitle').textContent = 'Loading…'

  const canvas = document.getElementById('flowCanvas')
  const svg    = document.getElementById('flowSvg')
  svg.innerHTML = ''
  Array.from(canvas.children).forEach(c => { if (c !== svg) c.remove() })

  _fInitPanZoom()

  try {
    const res  = await fetch(`/crm/deals/${dealId}`, { headers: { Authorization: `Bearer ${token}` } })
    const deal = await res.json()
    document.getElementById('flowTopbarTitle').textContent = deal.title
    renderDealCanvas(deal)
    _fs = 0.75
    _fCenter()
  } catch (err) {
    console.error(err)
    document.getElementById('flowTopbarTitle').textContent = 'Error loading deal'
  }
}

function closeDealDetail() {
  document.getElementById('dealDetailModal').style.display = 'none'
  closeFlowAddPanel()
}

async function loadActivities() {
  try {
    const [actRes, emailRes] = await Promise.all([
      fetch('/crm/activities', { headers: { Authorization: `Bearer ${token}` } }),
      fetch('/crm/email-events', { headers: { Authorization: `Bearer ${token}` } })
    ])
    allActivities = await actRes.json()
    const emails = await emailRes.json()

    renderActivities(allActivities)

    document.getElementById('emailsTable').innerHTML = emails.map(e => `
      <tr>
        <td>${e.subject || '—'}</td>
        <td>${e.contact ? [e.contact.firstName, e.contact.lastName].filter(Boolean).join(' ') : '—'}</td>
        <td>${e.deal?.title || '—'}</td>
        <td>${e.opens || 0}</td>
        <td>${e.clicks || 0}</td>
        <td>${e.replies || 0}</td>
        <td>${e.sentAt ? new Date(e.sentAt).toLocaleDateString() : '—'}</td>
      </tr>
    `).join('')
  } catch (err) { console.error(err) }
}

function renderActivities(activities) {
  const icons = { call: '📞', meeting: '📅', email: '✉️', note: '📝' }
  document.getElementById('activitiesTable').innerHTML = activities.map(a => `
    <tr class="${a.isDeleted ? 'row-deleted' : ''}">
      <td><span class="badge badge-gray">${icons[a.type] || '•'} ${a.type}</span></td>
      <td>${a.subject || '—'}</td>
      <td>${a.contact ? [a.contact.firstName, a.contact.lastName].filter(Boolean).join(' ') : '—'}</td>
      <td>${a.deal?.title || '—'}</td>
      <td>${a.duration ? Math.round(a.duration / 60) + ' min' : '—'}</td>
      <td>${a.occurredAt ? new Date(a.occurredAt).toLocaleDateString() : '—'}</td>
      <td>
        <div class="row-actions">
          ${!a.isDeleted
            ? `<button class="row-action-btn" onclick="showEditActivityModal('${a.id}')" title="Edit">✏️</button>
               <button class="row-action-btn delete" onclick="deleteActivity('${a.id}')" title="Delete">🗑</button>`
            : ''
          }
        </div>
      </td>
    </tr>
  `).join('')
}

function filterActivities(type) {
  document.querySelectorAll('[id^="act-"]').forEach(btn => btn.classList.remove('active'))
  document.getElementById(`act-${type}`).classList.add('active')
  const filtered = type === 'all' ? allActivities : allActivities.filter(a => a.type === type)
  renderActivities(filtered)
}

function _populateActivityDropdowns() {
  const ds = document.getElementById('activityDealId')
  ds.innerHTML = '<option value="">— None —</option>' +
    allDeals.filter(d => !d.isDeleted).map(d => `<option value="${d.id}">${d.title}</option>`).join('')
  const cs = document.getElementById('activityContactId')
  cs.innerHTML = '<option value="">— None —</option>' +
    allContacts.filter(c => !c.isDeleted).map(c => `<option value="${c.id}">${[c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || c.id}</option>`).join('')
}

function showActivityModal() {
  document.getElementById('activityModalTitle').textContent = 'Add Activity'
  document.getElementById('activityEditId').value = ''
  document.getElementById('activityType').value = 'call'
  document.getElementById('activitySubject').value = ''
  document.getElementById('activityDirection').value = ''
  document.getElementById('activityOutcome').value = ''
  document.getElementById('activityBody').value = ''
  document.getElementById('activityDate').value = new Date().toISOString().slice(0,16)
  _populateActivityDropdowns()
  document.getElementById('activityDealId').value = ''
  document.getElementById('activityContactId').value = ''
  document.getElementById('activityModal').style.display = 'flex'
}

function showEditActivityModal(id) {
  const a = allActivities.find(x => x.id === id)
  if (!a) return
  document.getElementById('activityModalTitle').textContent = 'Edit Activity'
  document.getElementById('activityEditId').value = id
  document.getElementById('activityType').value = a.type || 'call'
  document.getElementById('activitySubject').value = a.subject || ''
  document.getElementById('activityDirection').value = a.direction || ''
  document.getElementById('activityOutcome').value = a.outcome || ''
  document.getElementById('activityBody').value = a.body || ''
  document.getElementById('activityDate').value = a.occurredAt ? a.occurredAt.slice(0,16) : ''
  _populateActivityDropdowns()
  document.getElementById('activityDealId').value = a.dealId || ''
  document.getElementById('activityContactId').value = a.contactId || ''
  document.getElementById('activityModal').style.display = 'flex'
}

function closeActivityModal() { document.getElementById('activityModal').style.display = 'none' }

async function saveActivity() {
  const id = document.getElementById('activityEditId').value
  const type = document.getElementById('activityType').value
  if (!type) return alert('Type is required')
  const payload = {
    type,
    subject: document.getElementById('activitySubject').value.trim() || null,
    dealId: document.getElementById('activityDealId').value || null,
    contactId: document.getElementById('activityContactId').value || null,
    direction: document.getElementById('activityDirection').value || null,
    outcome: document.getElementById('activityOutcome').value || null,
    body: document.getElementById('activityBody').value.trim() || null,
    occurredAt: document.getElementById('activityDate').value || null,
  }
  try {
    const res = await fetch(id ? `/crm/activities/${id}` : '/crm/activities', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    })
    if (res.ok) { closeActivityModal(); loadActivities(); _maybeRefreshCanvas() }
    else { const d = await res.json(); alert(d.error) }
  } catch (err) { console.error(err) }
}

async function deleteActivity(id) {
  if (!confirm('Delete this activity?')) return
  try {
    await fetch(`/crm/activities/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    loadActivities()
  } catch (err) { console.error(err) }
}

let allNotes = []

async function loadNotes() {
  try {
    const res = await fetch('/crm/notes-all', { headers: { Authorization: `Bearer ${token}` } })
    allNotes = await res.json()
    renderNotes(allNotes)
  } catch (err) { console.error(err) }
}

function renderNotes(notes) {
  document.getElementById('notesList').innerHTML = notes.length
    ? notes.map(n => `
      <div class="note-card">
        <div class="row-actions">
          ${!n.isDeleted
            ? `<button class="row-action-btn" onclick="showEditNoteModal('${n.id}')" title="Edit">✏️</button>
               <button class="row-action-btn delete" onclick="deleteNote('${n.id}')" title="Delete">🗑</button>`
            : ''
          }
        </div>
        <div style="font-size:13px; line-height:1.7; color:${n.isDeleted ? '#9CA3AF' : '#374151'};">${n.body}</div>
        <div style="margin-top:12px; display:flex; gap:14px; align-items:center; flex-wrap:wrap;">
          ${n.deal ? `<span style="font-size:11px; color:#9CA3AF;">Deal: ${n.deal.title}</span>` : ''}
          ${n.contact ? `<span style="font-size:11px; color:#9CA3AF;">Contact: ${[n.contact.firstName, n.contact.lastName].filter(Boolean).join(' ')}</span>` : ''}
          <span style="font-size:11px; color:#9CA3AF;">${new Date(n.createdAt).toLocaleDateString()}</span>
          <span class="badge badge-gray">${n.crmSource === 'native' ? 'Manual' : n.crmSource}</span>
          ${n.isDeleted ? '<span class="badge" style="background:#FEF2F2;color:#DC2626;">Deleted</span>' : ''}
        </div>
      </div>
    `).join('')
    : '<div style="color:#9CA3AF; font-size:14px; padding:24px 0;">No notes yet</div>'
}

function _populateNoteDropdowns() {
  const ds = document.getElementById('noteDealId')
  ds.innerHTML = '<option value="">— None —</option>' +
    allDeals.filter(d => !d.isDeleted).map(d => `<option value="${d.id}">${d.title}</option>`).join('')
  const cs = document.getElementById('noteContactId')
  cs.innerHTML = '<option value="">— None —</option>' +
    allContacts.filter(c => !c.isDeleted).map(c => `<option value="${c.id}">${[c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || c.id}</option>`).join('')
}

function showAddNoteModal() {
  document.getElementById('noteModalTitle').textContent = 'Add Note'
  document.getElementById('noteEditId').value = ''
  document.getElementById('noteBody').value = ''
  _populateNoteDropdowns()
  document.getElementById('noteDealId').value = ''
  document.getElementById('noteContactId').value = ''
  document.getElementById('noteModal').style.display = 'flex'
}

function showEditNoteModal(id) {
  const n = allNotes.find(x => x.id === id)
  if (!n) return
  document.getElementById('noteModalTitle').textContent = 'Edit Note'
  document.getElementById('noteEditId').value = id
  document.getElementById('noteBody').value = n.body
  _populateNoteDropdowns()
  document.getElementById('noteDealId').value = n.dealId || ''
  document.getElementById('noteContactId').value = n.contactId || ''
  document.getElementById('noteModal').style.display = 'flex'
}

function closeNoteModal() { document.getElementById('noteModal').style.display = 'none' }

async function saveNote() {
  const id = document.getElementById('noteEditId').value
  const body = document.getElementById('noteBody').value.trim()
  if (!body) return alert('Note cannot be empty')
  const payload = {
    body,
    dealId: document.getElementById('noteDealId').value || null,
    contactId: document.getElementById('noteContactId').value || null,
  }
  try {
    const res = await fetch(id ? `/crm/notes/${id}` : '/crm/notes', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    })
    if (res.ok) { closeNoteModal(); loadNotes(); _maybeRefreshCanvas() }
    else { const d = await res.json(); alert(d.error) }
  } catch (err) { console.error(err) }
}

async function deleteNote(id) {
  if (!confirm('Delete this note?')) return
  try {
    await fetch(`/crm/notes/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
    loadNotes()
  } catch (err) { console.error(err) }
}

let _chatConvId = null
let _chatSending = false

async function initChat() {
  await loadConversations()
  const first = document.querySelector('.chat-conv-item')
  if (first) first.click()
}

async function loadConversations() {
  try {
    const res = await fetch('/auth/chat/conversations', { headers: { Authorization: `Bearer ${token}` } })
    const list = await res.json()
    renderConvList(list)
  } catch (err) { console.error(err) }
}

function renderConvList(list) {
  const el = document.getElementById('chatConvList')
  if (!list.length) {
    el.innerHTML = '<div class="chat-conv-empty">No chats yet</div>'
    return
  }
  el.innerHTML = list.map(c => `
    <div class="chat-conv-item${c.id === _chatConvId ? ' active' : ''}" onclick="selectConversation('${c.id}')">
      <div class="chat-conv-title">${escHtml(c.title)}</div>
      <button class="chat-conv-del" onclick="deleteConversation('${c.id}',event)" title="Delete">×</button>
    </div>
  `).join('')
}

function escHtml(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML }

async function newConversation() {
  try {
    const res = await fetch('/auth/chat/conversations', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    })
    const conv = await res.json()
    _chatConvId = conv.id
    await loadConversations()
    showChatMessages([])
    document.getElementById('chatInput').focus()
  } catch (err) { console.error(err) }
}

async function selectConversation(id) {
  _chatConvId = id
  document.querySelectorAll('.chat-conv-item').forEach(el => {
    el.classList.toggle('active', el.querySelector('.chat-conv-title') && el.onclick?.toString().includes(id))
  })
  await loadConversations()
  try {
    const res = await fetch(`/auth/chat/conversations/${id}`, { headers: { Authorization: `Bearer ${token}` } })
    const conv = await res.json()
    showChatMessages(conv.messages || [])
  } catch (err) { console.error(err) }
}

async function deleteConversation(id, e) {
  e.stopPropagation()
  await fetch(`/auth/chat/conversations/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
  if (_chatConvId === id) {
    _chatConvId = null
    document.getElementById('chatWelcome').style.display = ''
    document.getElementById('chatMessages').style.display = 'none'
  }
  await loadConversations()
}

function showChatMessages(messages) {
  const welcome = document.getElementById('chatWelcome')
  const msgEl = document.getElementById('chatMessages')
  welcome.style.display = 'none'
  msgEl.style.display = 'flex'
  msgEl.innerHTML = ''
  if (!messages.length) {
    msgEl.innerHTML = '<div style="color:#9CA3AF;font-size:13px;text-align:center;padding:40px 0;">Start the conversation below…</div>'
  } else {
    messages.forEach(m => appendMessageEl(msgEl, m.role, m.content, m.model, m.latencyMs))
  }
  msgEl.scrollTop = msgEl.scrollHeight
}

function appendMessageEl(container, role, content, model, latency) {
  const isUser = role === 'user'
  const initials = isUser
    ? (currentUser?.name || 'U').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase()
    : 'AI'
  const meta = !isUser && (model || latency)
    ? `<div class="chat-msg-meta">${model ? `<span>${model}</span>` : ''}${latency ? `<span>${latency}ms</span>` : ''}</div>`
    : ''
  const div = document.createElement('div')
  div.className = `chat-msg chat-msg-${isUser ? 'user' : 'ai'}`
  div.innerHTML = `
    <div class="chat-msg-avatar">${initials}</div>
    <div>
      <div class="chat-msg-bubble">${escHtml(content)}</div>
      ${meta}
    </div>`
  container.appendChild(div)
}

function showTyping() {
  const msgEl = document.getElementById('chatMessages')
  const div = document.createElement('div')
  div.className = 'chat-msg chat-msg-ai'
  div.id = 'chatTyping'
  div.innerHTML = `<div class="chat-msg-avatar">AI</div><div class="chat-msg-bubble"><div class="chat-typing"><span></span><span></span><span></span></div></div>`
  msgEl.appendChild(div)
  msgEl.scrollTop = msgEl.scrollHeight
}

function hideTyping() {
  document.getElementById('chatTyping')?.remove()
}

async function sendChatMessage() {
  const input = document.getElementById('chatInput')
  const msg = input.value.trim()
  if (!msg || _chatSending) return

  if (!_chatConvId) {
    try {
      const res = await fetch('/auth/chat/conversations', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      })
      const conv = await res.json()
      _chatConvId = conv.id
    } catch (err) { console.error(err); return }
  }

  document.getElementById('chatWelcome').style.display = 'none'
  const msgEl = document.getElementById('chatMessages')
  msgEl.style.display = 'flex'
  if (!msgEl.innerHTML.trim() || msgEl.innerHTML.includes('Start the conversation')) msgEl.innerHTML = ''

  appendMessageEl(msgEl, 'user', msg)
  msgEl.scrollTop = msgEl.scrollHeight

  input.value = ''
  input.style.height = 'auto'
  _chatSending = true
  document.getElementById('chatSendBtn').disabled = true
  showTyping()

  try {
    const res = await fetch('/auth/chat/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ conversationId: _chatConvId, message: msg }),
    })
    const data = await res.json()
    hideTyping()
    if (data.error) {
      appendMessageEl(msgEl, 'assistant', `Error: ${data.error}`)
    } else {
      appendMessageEl(msgEl, 'assistant', data.answer, data.model, data.latencyMs)
      const obState = _getObState()
      if (obState && !obState.hasAsked) {
        _saveObState({ hasAsked: true })
        updateChecklist(null)
      }
    }
    msgEl.scrollTop = msgEl.scrollHeight
    await loadConversations()
  } catch (err) {
    hideTyping()
    appendMessageEl(msgEl, 'assistant', 'Something went wrong. Please try again.')
    console.error(err)
  } finally {
    _chatSending = false
    document.getElementById('chatSendBtn').disabled = false
    input.focus()
  }
}

async function quickSend(text) {
  document.getElementById('chatInput').value = text
  await sendChatMessage()
}

async function loadCalendar() {
  try {
    const res = await fetch('/auth/calendar/upcoming', {
      headers: { Authorization: `Bearer ${token}` }
    })
    const events = await res.json()

    if (events.error) {
      document.getElementById('calendarList').innerHTML = `
        <div class="calendar-card" style="text-align:center; padding:40px 24px;">
          <div style="font-size:14px; color:#6B7280; margin-bottom:16px;">Connect Google Calendar to see your meetings</div>
          <a href="/auth/google?tenantId=${currentUser.tenantId}"
            style="display:inline-block; padding:10px 20px; background:#4285F4; color:#fff; border-radius:8px; font-size:13px; font-weight:500; text-decoration:none;">
            Connect Google Calendar
          </a>
        </div>
      `
      return
    }

    if (!events.length) {
      document.getElementById('calendarList').innerHTML = '<div style="color:#9CA3AF; font-size:14px; padding:20px 0;">No upcoming meetings in the next 7 days</div>'
      return
    }

    document.getElementById('calendarList').innerHTML = events.map(e => {
      const start = e.start?.dateTime ? new Date(e.start.dateTime) : new Date(e.start?.date)
      const end = e.end?.dateTime ? new Date(e.end.dateTime) : null
      const duration = end ? Math.round((end - start) / 60000) : null
      const attendees = e.attendees || []

      return `
        <div class="calendar-card">
          <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:16px; margin-bottom:12px;">
            <div>
              <div style="font-size:15px; font-weight:600; margin-bottom:5px; color:#111827;">${e.summary || 'No title'}</div>
              <div style="font-size:12px; color:#6B7280;">
                ${start.toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric' })} ·
                ${start.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}
                ${duration ? ' · ' + duration + ' min' : ''}
              </div>
            </div>
            <button onclick="showRescheduleModal('${e.id}', '${e.summary || ''}', '${e.start?.dateTime || ''}')"
              style="padding:7px 14px; border:1.5px solid #E5E7EB; border-radius:6px; font-size:12px; font-weight:500; cursor:pointer; background:#fff; white-space:nowrap; font-family:inherit; transition:border-color 0.15s;"
              onmouseover="this.style.borderColor='#2563EB'; this.style.color='#2563EB';"
              onmouseout="this.style.borderColor='#E5E7EB'; this.style.color='inherit';">
              Reschedule
            </button>
          </div>
          ${attendees.length > 0 ? `
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              ${attendees.slice(0, 5).map(a => `
                <span style="font-size:11px; color:#374151; background:#F3F4F6; padding:3px 9px; border-radius:100px;">
                  ${a.email}
                </span>
              `).join('')}
              ${attendees.length > 5 ? `<span style="font-size:11px; color:#9CA3AF;">+${attendees.length - 5} more</span>` : ''}
            </div>
          ` : ''}
          ${e.description ? `<div style="margin-top:10px; font-size:12px; color:#6B7280; line-height:1.6;">${e.description.substring(0, 150)}${e.description.length > 150 ? '...' : ''}</div>` : ''}
        </div>
      `
    }).join('')
  } catch (err) { console.error(err) }
}

function showRescheduleModal(eventId, title, currentStart) {
  const modal = document.createElement('div')
  modal.id = 'rescheduleModal'
  modal.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.45); backdrop-filter:blur(3px); z-index:1000; display:flex; align-items:center; justify-content:center; padding:24px;'
  modal.innerHTML = `
    <div style="background:#fff; border-radius:14px; padding:32px; width:100%; max-width:480px; box-shadow:0 10px 30px rgba(0,0,0,0.12);">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px;">
        <div style="font-size:16px; font-weight:600; color:#111827;">Reschedule Meeting</div>
        <button onclick="document.getElementById('rescheduleModal').remove()" style="background:none; border:none; font-size:20px; cursor:pointer; color:#9CA3AF; padding:2px 6px; border-radius:4px; line-height:1; font-family:inherit;">×</button>
      </div>
      <div style="font-size:13px; color:#6B7280; margin-bottom:20px;">${title}</div>
      <div class="field">
        <label>New date & time</label>
        <input id="newDateTime" type="datetime-local">
      </div>
      <div class="field">
        <label>Duration (minutes)</label>
        <input id="newDuration" type="number" value="60">
      </div>
      <div class="field">
        <label>Email message preview</label>
        <textarea id="rescheduleMessage" style="width:100%; padding:10px 12px; border:1.5px solid #E5E7EB; border-radius:6px; font-size:13px; outline:none; resize:none; height:100px; font-family:inherit; color:#111827; transition:border-color 0.15s;"
          onfocus="this.style.borderColor='#2563EB'" onblur="this.style.borderColor='#E5E7EB'">Hi, I'd like to reschedule our meeting. Would the new time work for you? Please let me know.</textarea>
      </div>
      <div style="display:flex; gap:8px; margin-top:4px;">
        <button onclick="previewReschedule('${eventId}')" style="flex:1; padding:10px; border:1.5px solid #E5E7EB; border-radius:6px; font-size:13px; font-weight:500; cursor:pointer; background:#fff; font-family:inherit; transition:all 0.15s;"
          onmouseover="this.style.borderColor='#2563EB'; this.style.color='#2563EB';" onmouseout="this.style.borderColor='#E5E7EB'; this.style.color='inherit';">
          Preview
        </button>
        <button onclick="confirmReschedule('${eventId}')" style="flex:1; padding:10px; background:#2563EB; color:#fff; border:none; border-radius:6px; font-size:13px; font-weight:500; cursor:pointer; font-family:inherit; transition:background 0.15s;"
          onmouseover="this.style.background='#1D4ED8'" onmouseout="this.style.background='#2563EB'">
          Reschedule & Notify
        </button>
      </div>
      <div id="reschedulePreview" style="margin-top:12px; display:none; padding:14px; background:#F9FAFB; border-radius:8px; font-size:12px; color:#374151; line-height:1.6; border-left:3px solid #2563EB;"></div>
    </div>
  `
  document.body.appendChild(modal)
}

async function previewReschedule(eventId) {
  const dateTime = document.getElementById('newDateTime').value
  const duration = parseInt(document.getElementById('newDuration').value) || 60
  const message = document.getElementById('rescheduleMessage').value

  if (!dateTime) return alert('Please select a new date and time')

  const newStart = new Date(dateTime).toISOString()

  const preview = document.getElementById('reschedulePreview')
  preview.style.display = 'block'
  preview.innerHTML = `
    <div style="font-weight:600; margin-bottom:8px;">Email Preview:</div>
    <div>${message}</div>
    <div style="margin-top:8px; color:#6B7280;">New time: ${new Date(newStart).toLocaleString()}</div>
  `
}

async function confirmReschedule(eventId) {
  const dateTime = document.getElementById('newDateTime').value
  const duration = parseInt(document.getElementById('newDuration').value) || 60

  if (!dateTime) return alert('Please select a new date and time')

  const newStart = new Date(dateTime).toISOString()
  const newEnd = new Date(new Date(dateTime).getTime() + duration * 60000).toISOString()

  try {
    const res = await fetch('/auth/calendar/reschedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        eventId,
        newStartTime: newStart,
        newEndTime: newEnd,
        sendEmail: true,
        emailPreview: document.getElementById('rescheduleMessage').value
      })
    })
    const data = await res.json()
    if (data.success) {
      document.getElementById('rescheduleModal').remove()
      loadCalendar()
      alert('Meeting rescheduled successfully!')
    } else {
      alert(data.error || 'Failed to reschedule')
    }
  } catch (err) { console.error(err) }
}

document.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('keydown', e => {
    if (e.target.id === 'chatInput') {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage() }
    }
  })
  document.addEventListener('input', e => {
    if (e.target.id === 'chatInput') {
      e.target.style.height = 'auto'
      e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px'
    }
  })
})
