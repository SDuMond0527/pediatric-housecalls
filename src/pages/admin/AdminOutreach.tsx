import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, ChevronRight, AlertCircle, Handshake } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { getOutreachAccounts, createOutreachAccount, createTurnedAwayRequest } from '../../lib/api'

const MARKETS = ['Charlotte','Raleigh','Leesburg/NOVA','Greenville (SC)','Charleston (SC)','Winston-Salem','Greensboro'] as const
const TYPES = ['pediatric_office','urgent_care','school','daycare','ob_lactation','other'] as const
const STATUSES = ['not_contacted','visited','interested','referring'] as const
const ACTIVITY_TYPES = ['in_person','phone','email','other'] as const
const TURNED_AWAY_REASONS = ['no_clinician','outside_service_area','under_weight_minimum','other'] as const

const TYPE_LABELS: Record<string, string> = {
  pediatric_office: 'Pediatric office',
  urgent_care: 'Urgent care',
  school: 'School',
  daycare: 'Daycare',
  ob_lactation: 'OB / Lactation',
  other: 'Other',
}
const STATUS_LABELS: Record<string, string> = {
  not_contacted: 'Not contacted',
  visited: 'Visited',
  interested: 'Interested',
  referring: 'Referring',
}
const STATUS_COLORS: Record<string, string> = {
  not_contacted: 'bg-[#F1EFE8] text-[#888]',
  visited: 'bg-[#EEF1F8] text-[#31447A]',
  interested: 'bg-[#FEF3C7] text-[#92400E]',
  referring: 'bg-[#E1F5EE] text-[#085041]',
}
const REASON_LABELS: Record<string, string> = {
  no_clinician: 'No clinician available',
  outside_service_area: 'Outside service area',
  under_weight_minimum: 'Under weight minimum',
  other: 'Other',
}

function isOverdue(nextStepDate: string | null): boolean {
  if (!nextStepDate) return false
  return new Date(nextStepDate) < new Date(new Date().toDateString())
}

export function AdminOutreach() {
  const { provider } = useAuth()
  const navigate = useNavigate()
  const isAdmin = !!(provider?.is_admin || provider?.is_super_admin)

  const [accounts, setAccounts] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [filterMarket, setFilterMarket] = useState('')
  const [filterStatus, setFilterStatus] = useState('')

  // New account modal state
  const [showNew, setShowNew] = useState(false)
  const [newForm, setNewForm] = useState({ name: '', type: 'pediatric_office', market: '', status: 'not_contacted', contact_name: '', contact_role: '', phone: '', address: '', city: '', state: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')

  // Turned-away modal state
  const [showTurnedAway, setShowTurnedAway] = useState(false)
  const [taForm, setTaForm] = useState({ request_date: new Date().toISOString().slice(0, 10), market: '', reason: 'no_clinician', notes: '', referral_account_id: '' })
  const [taSaving, setTaSaving] = useState(false)
  const [taErr, setTaErr] = useState('')
  const [taDone, setTaDone] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await getOutreachAccounts()
      setAccounts(rows)
    } catch (e: any) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const visible = accounts
    .filter(a => !filterMarket || a.market === filterMarket)
    .filter(a => !filterStatus || a.status === filterStatus)
    .sort((a, b) => {
      // Overdue next-step first
      const aOver = isOverdue(a.next_step_date) ? 0 : 1
      const bOver = isOverdue(b.next_step_date) ? 0 : 1
      if (aOver !== bOver) return aOver - bOver
      return (a.name ?? '').localeCompare(b.name ?? '')
    })

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault()
    if (!newForm.name.trim()) { setSaveErr('Name is required'); return }
    setSaving(true); setSaveErr('')
    try {
      await createOutreachAccount(newForm)
      setShowNew(false)
      setNewForm({ name: '', type: 'pediatric_office', market: '', status: 'not_contacted', contact_name: '', contact_role: '', phone: '', address: '', city: '', state: '', notes: '' })
      await load()
    } catch (e: any) { setSaveErr(e.message) }
    finally { setSaving(false) }
  }

  async function handleTurnedAway(e: React.FormEvent) {
    e.preventDefault()
    setTaSaving(true); setTaErr('')
    try {
      await createTurnedAwayRequest({ ...taForm, referral_account_id: taForm.referral_account_id || undefined })
      setTaDone(true)
      setTimeout(() => { setShowTurnedAway(false); setTaDone(false); setTaForm({ request_date: new Date().toISOString().slice(0, 10), market: '', reason: 'no_clinician', notes: '', referral_account_id: '' }) }, 1500)
    } catch (e: any) { setTaErr(e.message) }
    finally { setTaSaving(false) }
  }

  return (
    <div className="p-5 md:p-8 max-w-3xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6 gap-3">
        <div className="flex items-center gap-2.5">
          <Handshake size={22} className="text-[#7F77DD]" />
          <h1 className="text-[22px] font-semibold text-[#1A1A2E]">Outreach accounts</h1>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setShowTurnedAway(true)} className="px-3 py-2 rounded-lg border border-[#E8E8E4] text-[13px] text-[#555] hover:bg-[#F8F8F6] transition-colors">
            Log turned away
          </button>
          <button onClick={() => setShowNew(true)} className="flex items-center gap-1.5 px-3 py-2 bg-[#7F77DD] text-white rounded-lg text-[13px] font-medium hover:bg-[#6B63C8] transition-colors">
            <Plus size={15} /> New account
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-2 flex-wrap mb-5">
        <select value={filterMarket} onChange={e => setFilterMarket(e.target.value)} className="text-[13px] border border-[#E8E8E4] rounded-lg px-3 py-2 bg-white text-[#1A1A2E]">
          <option value="">All markets</option>
          {MARKETS.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
        <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} className="text-[13px] border border-[#E8E8E4] rounded-lg px-3 py-2 bg-white text-[#1A1A2E]">
          <option value="">All statuses</option>
          {STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </select>
      </div>

      {/* Account list */}
      {loading ? (
        <div className="text-center py-16 text-[#888] text-[14px]">Loading…</div>
      ) : visible.length === 0 ? (
        <div className="text-center py-16 text-[#888] text-[14px]">No accounts yet. Tap "New account" to add one.</div>
      ) : (
        <div className="space-y-2">
          {visible.map(acct => (
            <button key={acct.id} onClick={() => navigate(`/admin/outreach/${acct.id}`)}
              className="w-full bg-white border border-[#E8E8E4] rounded-xl p-4 text-left hover:border-[#7F77DD]/40 transition-colors flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[15px] font-medium text-[#1A1A2E]">{acct.name}</span>
                  <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${STATUS_COLORS[acct.status]}`}>
                    {STATUS_LABELS[acct.status]}
                  </span>
                  {isOverdue(acct.next_step_date) && (
                    <span className="flex items-center gap-1 text-[11px] text-[#DC2626] font-medium">
                      <AlertCircle size={11} /> Follow-up overdue
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-[#888]">
                  <span>{TYPE_LABELS[acct.type] ?? acct.type}</span>
                  {acct.market && <span>{acct.market}</span>}
                  {isAdmin && acct.owner_name && <span>Owner: {acct.owner_name}</span>}
                  {acct.last_activity_date && <span>Last activity: {new Date(acct.last_activity_date).toLocaleDateString()}</span>}
                  {acct.next_step_date && <span className={isOverdue(acct.next_step_date) ? 'text-[#DC2626]' : ''}>
                    Next step: {new Date(acct.next_step_date).toLocaleDateString()}
                  </span>}
                  {acct.referred_visit_count > 0 && <span className="text-[#085041] font-medium">{acct.referred_visit_count} referred visit{acct.referred_visit_count !== 1 ? 's' : ''}</span>}
                </div>
                {/* Referral link */}
                <div className="mt-1.5 text-[11px] text-[#7F77DD] font-mono truncate">
                  {window.location.origin}/family/book?ref={acct.referral_code}
                </div>
              </div>
              <ChevronRight size={16} className="text-[#CCC] flex-shrink-0" />
            </button>
          ))}
        </div>
      )}

      {/* ── New account modal ─────────────────────────────────────────── */}
      {showNew && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="p-5 border-b border-[#E8E8E4] flex items-center justify-between">
              <h2 className="text-[17px] font-semibold text-[#1A1A2E]">New outreach account</h2>
              <button onClick={() => setShowNew(false)} className="text-[#888] hover:text-[#1A1A2E] text-[22px] leading-none">&times;</button>
            </div>
            <form onSubmit={handleCreateAccount} className="p-5 space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Office / school / daycare name *</label>
                <input autoFocus value={newForm.name} onChange={e => setNewForm(f => ({ ...f, name: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="St. John's Pediatrics" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Type *</label>
                  <select value={newForm.type} onChange={e => setNewForm(f => ({ ...f, type: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] bg-white">
                    {TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Market</label>
                  <select value={newForm.market} onChange={e => setNewForm(f => ({ ...f, market: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] bg-white">
                    <option value="">Select…</option>
                    {MARKETS.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Contact name</label>
                  <input value={newForm.contact_name} onChange={e => setNewForm(f => ({ ...f, contact_name: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="Jane Smith" />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Contact role</label>
                  <input value={newForm.contact_role} onChange={e => setNewForm(f => ({ ...f, contact_role: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="Office manager" />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Phone</label>
                <input type="tel" value={newForm.phone} onChange={e => setNewForm(f => ({ ...f, phone: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="704-555-0100" />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Address</label>
                <input value={newForm.address} onChange={e => setNewForm(f => ({ ...f, address: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="123 Main St" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">City</label>
                  <input value={newForm.city} onChange={e => setNewForm(f => ({ ...f, city: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">State</label>
                  <input value={newForm.state} onChange={e => setNewForm(f => ({ ...f, state: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="NC" maxLength={2} />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Notes</label>
                <textarea value={newForm.notes} onChange={e => setNewForm(f => ({ ...f, notes: e.target.value }))} rows={2}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] resize-none" />
              </div>
              {saveErr && <p className="text-[13px] text-[#DC2626]">{saveErr}</p>}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setShowNew(false)} className="flex-1 py-3 rounded-xl border border-[#E8E8E4] text-[14px] text-[#555]">Cancel</button>
                <button type="submit" disabled={saving} className="flex-1 py-3 rounded-xl bg-[#7F77DD] text-white text-[14px] font-medium disabled:opacity-50">
                  {saving ? 'Saving…' : 'Create account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Turned-away modal ─────────────────────────────────────────── */}
      {showTurnedAway && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md">
            <div className="p-5 border-b border-[#E8E8E4] flex items-center justify-between">
              <h2 className="text-[17px] font-semibold text-[#1A1A2E]">Log turned-away request</h2>
              <button onClick={() => setShowTurnedAway(false)} className="text-[#888] hover:text-[#1A1A2E] text-[22px] leading-none">&times;</button>
            </div>
            {taDone ? (
              <div className="p-8 text-center text-[#085041] font-medium text-[15px]">Logged ✓</div>
            ) : (
              <form onSubmit={handleTurnedAway} className="p-5 space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Date</label>
                    <input type="date" value={taForm.request_date} onChange={e => setTaForm(f => ({ ...f, request_date: e.target.value }))}
                      className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
                  </div>
                  <div>
                    <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Market</label>
                    <select value={taForm.market} onChange={e => setTaForm(f => ({ ...f, market: e.target.value }))}
                      className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] bg-white">
                      <option value="">Select…</option>
                      {MARKETS.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Reason *</label>
                  <div className="grid grid-cols-2 gap-2">
                    {TURNED_AWAY_REASONS.map(r => (
                      <button key={r} type="button" onClick={() => setTaForm(f => ({ ...f, reason: r }))}
                        className={`py-2.5 px-3 rounded-lg border text-[13px] text-left transition-colors ${taForm.reason === r ? 'border-[#7F77DD] bg-[#7F77DD]/8 text-[#7F77DD] font-medium' : 'border-[#E8E8E4] text-[#555]'}`}>
                        {REASON_LABELS[r]}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Referred by (if any)</label>
                  <select value={taForm.referral_account_id} onChange={e => setTaForm(f => ({ ...f, referral_account_id: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] bg-white">
                    <option value="">None / unknown</option>
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Notes</label>
                  <textarea value={taForm.notes} onChange={e => setTaForm(f => ({ ...f, notes: e.target.value }))} rows={2}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] resize-none" />
                </div>
                {taErr && <p className="text-[13px] text-[#DC2626]">{taErr}</p>}
                <div className="flex gap-2 pt-1">
                  <button type="button" onClick={() => setShowTurnedAway(false)} className="flex-1 py-3 rounded-xl border border-[#E8E8E4] text-[14px] text-[#555]">Cancel</button>
                  <button type="submit" disabled={taSaving} className="flex-1 py-3 rounded-xl bg-[#7F77DD] text-white text-[14px] font-medium disabled:opacity-50">
                    {taSaving ? 'Saving…' : 'Log it'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
