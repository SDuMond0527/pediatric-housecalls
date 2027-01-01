import { useState, useEffect, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { ArrowLeft, Plus, Copy, Check, AlertCircle } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { getOutreachAccount, updateOutreachAccount, createOutreachActivity } from '../../lib/api'

const MARKETS = ['Charlotte','Raleigh','Leesburg/NOVA','Greenville (SC)','Charleston (SC)','Winston-Salem','Greensboro'] as const
const TYPES = ['pediatric_office','urgent_care','school','daycare','ob_lactation','other'] as const
const STATUSES = ['not_contacted','visited','interested','referring'] as const
const ACTIVITY_TYPES = ['in_person','phone','email','other'] as const

const TYPE_LABELS: Record<string, string> = { pediatric_office:'Pediatric office', urgent_care:'Urgent care', school:'School', daycare:'Daycare', ob_lactation:'OB / Lactation', other:'Other' }
const STATUS_LABELS: Record<string, string> = { not_contacted:'Not contacted', visited:'Visited', interested:'Interested', referring:'Referring' }
const STATUS_COLORS: Record<string, string> = { not_contacted:'bg-[#F1EFE8] text-[#888]', visited:'bg-[#EEF1F8] text-[#31447A]', interested:'bg-[#FEF3C7] text-[#92400E]', referring:'bg-[#E1F5EE] text-[#085041]' }
const ACTIVITY_LABELS: Record<string, string> = { in_person:'In-person stop', phone:'Phone call', email:'Email', other:'Other' }

function isOverdue(d: string | null) { return !!d && new Date(d) < new Date(new Date().toDateString()) }

export function AdminOutreachAccount() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { provider } = useAuth()
  const isAdmin = !!(provider?.is_admin || provider?.is_super_admin)

  const [account, setAccount] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState(false)

  // Edit mode
  const [editing, setEditing] = useState(false)
  const [editForm, setEditForm] = useState<any>({})
  const [editSaving, setEditSaving] = useState(false)
  const [editErr, setEditErr] = useState('')

  // Log activity modal
  const [showActivity, setShowActivity] = useState(false)
  const [actForm, setActForm] = useState({ activity_date: new Date().toISOString().slice(0,10), type: 'in_person', contact_person: '', note: '', next_step_date: '' })
  const [actSaving, setActSaving] = useState(false)
  const [actErr, setActErr] = useState('')

  const load = useCallback(async () => {
    if (!id) return
    setLoading(true)
    try {
      const data = await getOutreachAccount(id)
      setAccount(data)
      setEditForm({
        name: data.name, type: data.type, market: data.market ?? '', status: data.status,
        contact_name: data.contact_name ?? '', contact_role: data.contact_role ?? '',
        phone: data.phone ?? '', address: data.address ?? '', city: data.city ?? '',
        state: data.state ?? '', notes: data.notes ?? '',
      })
    } catch { navigate('/admin/outreach') }
    finally { setLoading(false) }
  }, [id, navigate])

  useEffect(() => { load() }, [load])

  const referralLink = `${window.location.origin}/family/book?ref=${account?.referral_code ?? ''}`

  async function copyLink() {
    await navigator.clipboard.writeText(referralLink)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    setEditSaving(true); setEditErr('')
    try {
      const updated = await updateOutreachAccount(id!, editForm)
      setAccount((prev: any) => ({ ...prev, ...updated }))
      setEditing(false)
    } catch (e: any) { setEditErr(e.message) }
    finally { setEditSaving(false) }
  }

  async function logActivity(e: React.FormEvent) {
    e.preventDefault()
    setActSaving(true); setActErr('')
    try {
      const row = await createOutreachActivity({ account_id: id, ...actForm, next_step_date: actForm.next_step_date || undefined })
      setAccount((prev: any) => ({
        ...prev,
        activities: [{ ...row, logged_by_name: provider?.name }, ...(prev.activities ?? [])],
      }))
      setShowActivity(false)
      setActForm({ activity_date: new Date().toISOString().slice(0,10), type: 'in_person', contact_person: '', note: '', next_step_date: '' })
    } catch (e: any) { setActErr(e.message) }
    finally { setActSaving(false) }
  }

  async function changeStatus(status: string) {
    try {
      const updated = await updateOutreachAccount(id!, { status })
      setAccount((prev: any) => ({ ...prev, ...updated }))
    } catch {}
  }

  if (loading) return <div className="p-8 text-center text-[#888]">Loading…</div>
  if (!account) return null

  return (
    <div className="p-5 md:p-8 max-w-2xl mx-auto pb-32">
      {/* Back */}
      <button onClick={() => navigate('/admin/outreach')} className="flex items-center gap-1.5 text-[13px] text-[#888] hover:text-[#1A1A2E] mb-5 transition-colors">
        <ArrowLeft size={14} /> All accounts
      </button>

      {/* Account header */}
      <div className="bg-white border border-[#E8E8E4] rounded-2xl p-5 mb-4">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h1 className="text-[20px] font-semibold text-[#1A1A2E]">{account.name}</h1>
            <p className="text-[13px] text-[#888] mt-0.5">{TYPE_LABELS[account.type] ?? account.type}{account.market ? ` · ${account.market}` : ''}</p>
          </div>
          <button onClick={() => setEditing(true)} className="text-[13px] text-[#7F77DD] font-medium hover:underline flex-shrink-0">Edit</button>
        </div>

        {/* Status pills — tap to change */}
        <div className="flex gap-2 flex-wrap mb-4">
          {STATUSES.map(s => (
            <button key={s} onClick={() => changeStatus(s)}
              className={`px-3 py-1.5 rounded-full text-[12px] font-medium transition-colors border ${account.status === s ? STATUS_COLORS[s] + ' border-transparent' : 'border-[#E8E8E4] text-[#888] bg-white'}`}>
              {STATUS_LABELS[s]}
            </button>
          ))}
        </div>

        {/* Details */}
        <div className="space-y-1.5 text-[13px] text-[#555]">
          {account.contact_name && <p><span className="text-[#888]">Contact:</span> {account.contact_name}{account.contact_role ? ` — ${account.contact_role}` : ''}</p>}
          {account.phone && <p><span className="text-[#888]">Phone:</span> <a href={`tel:${account.phone}`} className="text-[#7F77DD]">{account.phone}</a></p>}
          {(account.address || account.city) && <p><span className="text-[#888]">Address:</span> {[account.address, account.city, account.state].filter(Boolean).join(', ')}</p>}
          {account.notes && <p><span className="text-[#888]">Notes:</span> {account.notes}</p>}
          {account.referred_visit_count > 0 && (
            <p className="text-[#085041] font-medium">{account.referred_visit_count} completed referred visit{account.referred_visit_count !== 1 ? 's' : ''}</p>
          )}
        </div>

        {/* Referral link */}
        <div className="mt-4 bg-[#F8F8F6] rounded-xl p-3 flex items-center gap-2">
          <span className="flex-1 text-[12px] font-mono text-[#555] truncate">{referralLink}</span>
          <button onClick={copyLink} className="flex items-center gap-1 text-[12px] text-[#7F77DD] font-medium flex-shrink-0">
            {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy link</>}
          </button>
        </div>
      </div>

      {/* Activity log */}
      <div className="bg-white border border-[#E8E8E4] rounded-2xl overflow-hidden mb-4">
        <div className="px-5 py-4 border-b border-[#E8E8E4] flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-[#1A1A2E]">Activity log</h2>
          <span className="text-[12px] text-[#888]">{(account.activities ?? []).length} entries</span>
        </div>
        {(account.activities ?? []).length === 0 ? (
          <div className="px-5 py-8 text-center text-[#888] text-[13px]">No activities yet.</div>
        ) : (
          <div className="divide-y divide-[#E8E8E4]">
            {(account.activities ?? []).map((act: any) => (
              <div key={act.id} className="px-5 py-3.5">
                <div className="flex items-center gap-2 flex-wrap mb-0.5">
                  <span className="text-[13px] font-medium text-[#1A1A2E]">{ACTIVITY_LABELS[act.type] ?? act.type}</span>
                  <span className="text-[12px] text-[#888]">{new Date(act.activity_date).toLocaleDateString()}</span>
                  {act.contact_person && <span className="text-[12px] text-[#888]">with {act.contact_person}</span>}
                </div>
                {act.note && <p className="text-[13px] text-[#555] mt-0.5">{act.note}</p>}
                {act.next_step_date && (
                  <p className={`text-[12px] mt-0.5 ${isOverdue(act.next_step_date) ? 'text-[#DC2626] font-medium' : 'text-[#888]'}`}>
                    {isOverdue(act.next_step_date) && <AlertCircle size={11} className="inline mr-0.5" />}
                    Next step: {new Date(act.next_step_date).toLocaleDateString()}
                  </p>
                )}
                <p className="text-[11px] text-[#BBB] mt-1">Logged by {act.logged_by_name ?? 'unknown'}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sticky log activity button */}
      <div className="fixed bottom-0 left-0 right-0 p-4 bg-white/95 backdrop-blur border-t border-[#E8E8E4] md:static md:bg-transparent md:backdrop-blur-none md:border-0 md:p-0">
        <button onClick={() => setShowActivity(true)}
          className="w-full flex items-center justify-center gap-2 py-3.5 bg-[#7F77DD] text-white rounded-2xl text-[15px] font-semibold hover:bg-[#6B63C8] transition-colors">
          <Plus size={18} /> Log activity
        </button>
      </div>

      {/* ── Log activity modal ────────────────────────────────────────── */}
      {showActivity && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md">
            <div className="p-5 border-b border-[#E8E8E4] flex items-center justify-between">
              <h2 className="text-[17px] font-semibold text-[#1A1A2E]">Log activity</h2>
              <button onClick={() => setShowActivity(false)} className="text-[#888] hover:text-[#1A1A2E] text-[22px] leading-none">&times;</button>
            </div>
            <form onSubmit={logActivity} className="p-5 space-y-4">
              {/* Type — big tap targets */}
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-2">Type *</label>
                <div className="grid grid-cols-2 gap-2">
                  {ACTIVITY_TYPES.map(t => (
                    <button key={t} type="button" onClick={() => setActForm(f => ({ ...f, type: t }))}
                      className={`py-3 px-3 rounded-xl border text-[13px] font-medium transition-colors ${actForm.type === t ? 'border-[#7F77DD] bg-[#7F77DD]/8 text-[#7F77DD]' : 'border-[#E8E8E4] text-[#555]'}`}>
                      {ACTIVITY_LABELS[t]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Date</label>
                <input type="date" value={actForm.activity_date} onChange={e => setActForm(f => ({ ...f, activity_date: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Who did you speak with?</label>
                <input value={actForm.contact_person} onChange={e => setActForm(f => ({ ...f, contact_person: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" placeholder="Jane (office manager)" />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Note</label>
                <textarea value={actForm.note} onChange={e => setActForm(f => ({ ...f, note: e.target.value }))} rows={3}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] resize-none"
                  placeholder="Left brochures, spoke to office manager, they seemed interested…" />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Follow-up date</label>
                <input type="date" value={actForm.next_step_date} onChange={e => setActForm(f => ({ ...f, next_step_date: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
              </div>
              {actErr && <p className="text-[13px] text-[#DC2626]">{actErr}</p>}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setShowActivity(false)} className="flex-1 py-3 rounded-xl border border-[#E8E8E4] text-[14px] text-[#555]">Cancel</button>
                <button type="submit" disabled={actSaving} className="flex-1 py-3 rounded-xl bg-[#7F77DD] text-white text-[14px] font-medium disabled:opacity-50">
                  {actSaving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Edit account modal ────────────────────────────────────────── */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="p-5 border-b border-[#E8E8E4] flex items-center justify-between">
              <h2 className="text-[17px] font-semibold text-[#1A1A2E]">Edit account</h2>
              <button onClick={() => setEditing(false)} className="text-[#888] hover:text-[#1A1A2E] text-[22px] leading-none">&times;</button>
            </div>
            <form onSubmit={saveEdit} className="p-5 space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Name *</label>
                <input value={editForm.name} onChange={e => setEditForm((f: any) => ({ ...f, name: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Type</label>
                  <select value={editForm.type} onChange={e => setEditForm((f: any) => ({ ...f, type: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] bg-white text-[#1A1A2E]">
                    {TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Market</label>
                  <select value={editForm.market} onChange={e => setEditForm((f: any) => ({ ...f, market: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] bg-white text-[#1A1A2E]">
                    <option value="">Select…</option>
                    {MARKETS.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Contact name</label>
                  <input value={editForm.contact_name} onChange={e => setEditForm((f: any) => ({ ...f, contact_name: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Contact role</label>
                  <input value={editForm.contact_role} onChange={e => setEditForm((f: any) => ({ ...f, contact_role: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Phone</label>
                <input type="tel" value={editForm.phone} onChange={e => setEditForm((f: any) => ({ ...f, phone: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Address</label>
                <input value={editForm.address} onChange={e => setEditForm((f: any) => ({ ...f, address: e.target.value }))}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">City</label>
                  <input value={editForm.city} onChange={e => setEditForm((f: any) => ({ ...f, city: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">State</label>
                  <input value={editForm.state} onChange={e => setEditForm((f: any) => ({ ...f, state: e.target.value }))}
                    className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E]" maxLength={2} />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1A1A2E] mb-1">Notes</label>
                <textarea value={editForm.notes} onChange={e => setEditForm((f: any) => ({ ...f, notes: e.target.value }))} rows={2}
                  className="w-full border border-[#E8E8E4] rounded-lg px-3 py-3 text-[14px] text-[#1A1A2E] resize-none" />
              </div>
              {editErr && <p className="text-[13px] text-[#DC2626]">{editErr}</p>}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setEditing(false)} className="flex-1 py-3 rounded-xl border border-[#E8E8E4] text-[14px] text-[#555]">Cancel</button>
                <button type="submit" disabled={editSaving} className="flex-1 py-3 rounded-xl bg-[#7F77DD] text-white text-[14px] font-medium disabled:opacity-50">
                  {editSaving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
