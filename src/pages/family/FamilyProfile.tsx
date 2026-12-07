import { useState, useRef } from 'react'
import { Plus, Trash2, CheckCircle2, KeyRound, ChevronDown, ChevronUp } from 'lucide-react'
import { updateMyFamily, createChild, updateChild, deleteChild, familyChangePassword, familyArchiveChildInsurance, lookupChild, familyUploadInsuranceCard, familySearchPharmacies, computeClears } from '../../lib/api'
import { useFamilyAuth, getFamilyAccessToken } from '../../contexts/FamilyAuthContext'
import { Button } from '../../components/ui/Button'
import { Input } from '../../components/ui/Input'
import type { Child } from '../../types/family'
import {
  ChildIntakeForm,
  emptyChild,
  emptyChildInheritingFrom,
  childIsComplete,
  buildChildCreatePayload,
  type ChildEntry,
} from '../../components/ChildIntakeForm'
import { InsuranceEditor } from '../../components/InsuranceEditor'

type ChildEdit = {
  first_name: string
  last_name: string
  date_of_birth: string
  self_pay: boolean
  insurance_provider: string
  insurance_member_id: string
  insurance_group_number: string
  insurance_dependent_code: string
  insurance_no_dependent_code: boolean
  insurance_subscriber_name: string
  insurance_subscriber_dob: string
  insurance_subscriber_gender: string
  insurance_subscriber_relationship: string
  insurance_card_front_url: string
  insurance_card_back_url: string
  allergies: string
  current_medications: string
  medical_history: string
  preferred_pharmacy: string
  pcp: string
}

function childEditFrom(c: Child): ChildEdit {
  const providerLower = String(c.insurance_provider || '').toLowerCase()
  const isSelfPay = providerLower === 'self-pay' || providerLower === 'selfpay' || providerLower === 'self pay'
  // <input type="date"> only accepts YYYY-MM-DD. The API returns an ISO
  // timestamp like "2007-09-08T04:00:00.000Z", which would render as blank.
  // Strip the time portion so the value is visible on the form.
  return {
    first_name: c.first_name || '',
    last_name: c.last_name || '',
    date_of_birth: c.date_of_birth ? String(c.date_of_birth).split('T')[0] : '',
    self_pay: isSelfPay,
    insurance_provider: isSelfPay ? '' : (c.insurance_provider || ''),
    insurance_member_id: c.insurance_member_id || '',
    insurance_dependent_code: c.insurance_dependent_code || '',
    insurance_no_dependent_code: !!(c as any).insurance_no_dependent_code,
    insurance_group_number: c.insurance_group_number || '',
    insurance_subscriber_name: (c as any).insurance_subscriber_name || '',
    insurance_subscriber_dob: (c as any).insurance_subscriber_dob ? String((c as any).insurance_subscriber_dob).split('T')[0] : '',
    insurance_subscriber_gender: (c as any).insurance_subscriber_gender || '',
    insurance_subscriber_relationship: (c as any).insurance_subscriber_relationship || 'Child',
    insurance_card_front_url: c.insurance_card_front_url || '',
    insurance_card_back_url: c.insurance_card_back_url || '',
    allergies: c.allergies || '',
    current_medications: c.current_medications || '',
    medical_history: c.medical_history || '',
    preferred_pharmacy: c.preferred_pharmacy || '',
    pcp: c.pcp || '',
  }
}

function compressToJpeg(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const objectUrl = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      const MAX = 1400
      let w = img.width, h = img.height
      if (w > MAX || h > MAX) {
        if (w > h) { h = Math.round(h * MAX / w); w = MAX }
        else { w = Math.round(w * MAX / h); h = MAX }
      }
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
      resolve(canvas.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => reject(new Error('Failed to read image'))
    img.src = objectUrl
  })
}

export function FamilyProfile() {
  const { user, family, children, refreshFamily } = useFamilyAuth()

  // Contact info
  const [displayName, setDisplayName] = useState(family?.display_name || '')
  const [phone, setPhone] = useState(family?.phone || '')
  const [email, setEmail] = useState(user?.email || '')
  const [addressLine1, setAddressLine1] = useState(family?.address_line1 || '')
  const [city, setCity] = useState(family?.city || '')
  const [state, setState] = useState(family?.state || '')
  const [zip, setZip] = useState(family?.zip || '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [emailNote, setEmailNote] = useState('')

  // Children
  const [addingChild, setAddingChild] = useState(false)
  const [newChild, setNewChild] = useState<ChildEntry>(emptyChild())
  const [expandedChildId, setExpandedChildId] = useState<string | null>(null)
  const [childEdits, setChildEdits] = useState<Record<string, ChildEdit>>({})
  const [savingChildId, setSavingChildId] = useState<string | null>(null)
  const [savedChildId, setSavedChildId] = useState<string | null>(null)
  const [childSaveError, setChildSaveError] = useState<string | null>(null)
  const [addingChildSaving, setAddingChildSaving] = useState(false)
  const [addChildError, setAddChildError] = useState('')
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // uploadingChild is still needed by uploadCardForChild's setUploadingChild
  // (the shared InsuranceEditor manages its own spinner but the callback
  // touches this ref while the upload is in flight so the family portal
  // "uploading" state remains observable).
  const [, setUploadingChild] = useState<{ id: string; side: 'front' | 'back' } | null>(null)
  const [archivingInsId, setArchivingInsId] = useState<string | null>(null)
  const [pastInsOpenId, setPastInsOpenId] = useState<string | null>(null)

  // Password
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const [pwSaved, setPwSaved] = useState(false)
  const [pwSaving, setPwSaving] = useState(false)
  const [pwError, setPwError] = useState('')

  async function saveProfile() {
    setSaving(true)
    setEmailNote('')
    await updateMyFamily({
      display_name: displayName || null,
      phone: phone || null,
      address_line1: addressLine1 || null,
      city: city || null,
      state: state || null,
      zip: zip || null,
    })
    await refreshFamily()
    setSaving(false)
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  function getChildEdit(child: Child): ChildEdit {
    return childEdits[child.id] || childEditFrom(child)
  }

  function setChildField(childId: string, field: keyof ChildEdit, value: string) {
    const child = children.find(c => c.id === childId)!
    setChildEdits(prev => ({
      ...prev,
      [childId]: { ...(prev[childId] || childEditFrom(child)), [field]: value },
    }))
  }

  /** Upload a card image and return the URL. Caller is responsible for
   * writing it into edit state (so this helper is compatible with both
   * the local file-picker path and the shared InsuranceEditor). */
  async function uploadCardForChild(childId: string, file: File, side: 'front' | 'back'): Promise<string> {
    setUploadingChild({ id: childId, side })
    setChildSaveError(null)
    try {
      const token = await getFamilyAccessToken()
      const data = await compressToJpeg(file)
      const filename = `insurance-cards/${childId}/${side}-${Date.now()}.jpg`
      const res = await fetch('/api/upload-insurance-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ data, filename }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Upload failed')
      return json.url as string
    } finally {
      setUploadingChild(null)
    }
  }


  async function archiveInsurance(child: Child) {
    setArchivingInsId(child.id)
    setChildSaveError(null)
    try {
      await familyArchiveChildInsurance(child.id)
      // Update child in local state and clear the edit fields for insurance
      setChildEdits(prev => ({
        ...prev,
        [child.id]: {
          ...(prev[child.id] || childEditFrom(child)),
          insurance_provider: '',
          insurance_member_id: '',
          insurance_dependent_code: '',
          insurance_no_dependent_code: false,
          insurance_group_number: '',
          insurance_subscriber_name: '',
          insurance_subscriber_dob: '',
          insurance_subscriber_gender: '',
          insurance_subscriber_relationship: 'Child',
          insurance_card_front_url: '',
          insurance_card_back_url: '',
        },
      }))
      // Refresh children list to get updated previous_insurance
      await refreshFamily()
      // Keep child expanded so they can enter new insurance
    } catch (e: any) {
      setChildSaveError(e.message ?? 'Failed to archive insurance')
    } finally {
      setArchivingInsId(null)
    }
  }

  async function saveChild(child: Child) {
    setSavingChildId(child.id)
    setChildSaveError(null)
    const edit = getChildEdit(child)
    try {
      const patch: Record<string, unknown> = {
        first_name: edit.first_name || null,
        last_name: edit.last_name || null,
        date_of_birth: edit.date_of_birth || null,
        insurance_provider:                edit.self_pay ? 'Self-pay' : (edit.insurance_provider || null),
        insurance_member_id:               edit.self_pay ? null : (edit.insurance_member_id || null),
        insurance_dependent_code:          edit.self_pay || edit.insurance_no_dependent_code ? null : (edit.insurance_dependent_code || null),
        insurance_no_dependent_code:       edit.self_pay ? false : !!edit.insurance_no_dependent_code,
        insurance_group_number:            edit.self_pay ? null : (edit.insurance_group_number || null),
        insurance_subscriber_name:         edit.self_pay ? null : (edit.insurance_subscriber_name || null),
        insurance_subscriber_dob:          edit.self_pay ? null : (edit.insurance_subscriber_dob || null),
        insurance_subscriber_gender:       edit.self_pay ? null : (edit.insurance_subscriber_gender || null),
        insurance_subscriber_relationship: edit.self_pay ? null : (edit.insurance_subscriber_relationship || null),
        insurance_card_front_url:          edit.self_pay ? null : (edit.insurance_card_front_url || null),
        insurance_card_back_url:           edit.self_pay ? null : (edit.insurance_card_back_url || null),
        allergies: edit.allergies || null,
        current_medications: edit.current_medications || null,
        medical_history: edit.medical_history || null,
        preferred_pharmacy: edit.preferred_pharmacy || null,
        pcp: edit.pcp || null,
      }
      // Explicit clears — fields the user wiped out. Server nulls the
      // corresponding columns; otherwise COALESCE preserves the old value
      // and the parent can't ever remove stale data.
      const clears = computeClears(child as any, edit as any, [
        'allergies', 'current_medications', 'medical_history',
        'preferred_pharmacy', 'pcp',
        'insurance_provider', 'insurance_member_id', 'insurance_group_number', 'insurance_dependent_code',
        'insurance_subscriber_name', 'insurance_subscriber_dob',
        'insurance_subscriber_gender', 'insurance_subscriber_relationship',
        'insurance_card_front_url', 'insurance_card_back_url',
      ])
      await updateChild(child.id, clears.length ? { ...patch, _clear: clears } : patch)
    } catch (e: any) {
      setChildSaveError(e.message)
      setSavingChildId(null)
      return
    }
    // refreshFamily moved inside its own try so a 500 here can no
    // longer leave the save button spinning indefinitely. The save
    // itself already succeeded; the refresh failure is informational.
    // Sara 2026-12-07 silent-failure audit.
    try {
      await refreshFamily()
    } catch { /* soft-fail — the save already succeeded */ }
    setSavingChildId(null)
    setSavedChildId(child.id)
    setTimeout(() => setSavedChildId(null), 2500)
  }

  function updateNewChildField(field: keyof ChildEntry, value: string | boolean | number | null) {
    setNewChild(prev => ({ ...prev, [field]: value } as ChildEntry))

    if (field === 'first_name' || field === 'last_name' || field === 'date_of_birth') {
      const updated = { ...newChild, [field]: value } as ChildEntry
      if (updated.first_name.trim() && updated.last_name.trim() && updated.date_of_birth) {
        if (lookupTimer.current) clearTimeout(lookupTimer.current)
        lookupTimer.current = setTimeout(async () => {
          try {
            const match = await lookupChild(updated.first_name.trim(), updated.last_name.trim(), updated.date_of_birth)
            setNewChild(prev => ({ ...prev, match: match ?? null, matchDismissed: false, matchConfirmed: false }))
          } catch { /* non-fatal */ }
        }, 600)
      }
    }
  }

  async function addChild() {
    const missing = childIsComplete(newChild)
    if (missing) {
      setAddChildError(`${missing} is required. Every field must be filled in before this child can be added.`)
      return
    }
    setAddingChildSaving(true)
    setAddChildError('')
    try {
      const parent = {
        phone:   (family?.phone || '').replace(/\D/g, ''),
        email:   user?.email ?? null,
        address: family?.address_line1 || '',
        city:    family?.city || '',
        state:   family?.state || '',
        zip:     family?.zip || '',
      }
      await createChild(buildChildCreatePayload(newChild, parent))
      await refreshFamily()
      setNewChild(emptyChild())
      setAddingChild(false)
    } catch (e: any) {
      setAddChildError(e?.message ?? 'Failed to add child. Please try again.')
    } finally {
      setAddingChildSaving(false)
    }
  }

  async function removeChild(id: string) {
    await deleteChild(id)
    if (expandedChildId === id) setExpandedChildId(null)
    await refreshFamily()
  }

  async function changePassword() {
    setPwError('')
    if (!pw.current) { setPwError('Current password is required.'); return }
    if (pw.next.length < 8) { setPwError('New password must be at least 8 characters.'); return }
    if (pw.next !== pw.confirm) { setPwError("Passwords don't match."); return }
    setPwSaving(true)
    try {
      await familyChangePassword(pw.current, pw.next)
      setPwSaved(true)
      setPw({ current: '', next: '', confirm: '' })
      setTimeout(() => setPwSaved(false), 2500)
    } catch (e: any) {
      setPwError(e.message ?? 'Password change failed')
    } finally {
      setPwSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      <h1 className="font-display text-2xl font-medium text-[#1A1A2E]">Family profile</h1>

      {/* ── Contact info ── */}
      <div className="bg-white border border-[#E8E8E4] rounded-xl p-6 shadow-sm">
        <h2 className="font-display text-[16px] font-medium text-[#1A1A2E] mb-4">Contact info</h2>
        <div className="space-y-3">
          <Input label="Family name (optional)" placeholder="e.g. The Smith Family"
            value={displayName} onChange={e => setDisplayName(e.target.value)} />
          <Input label="Phone number" placeholder="e.g. (704) 555-0100" type="tel"
            value={phone} onChange={e => setPhone(e.target.value)} />
          <div>
            <Input label="Email address" type="email" placeholder="you@email.com"
              value={email} onChange={e => setEmail(e.target.value)} />
            {emailNote && (
              <p className={`text-[12px] mt-1 ${emailNote.startsWith('Check') ? 'text-[#1D9E75]' : 'text-[#791F1F]'}`}>
                {emailNote}
              </p>
            )}
          </div>
          <Input label="Street address" placeholder="123 Main St"
            value={addressLine1} onChange={e => setAddressLine1(e.target.value)} />
          <div className="grid grid-cols-5 gap-3">
            <div className="col-span-2">
              <Input label="City" placeholder="Charlotte"
                value={city} onChange={e => setCity(e.target.value)} />
            </div>
            <div className="col-span-1">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">State</label>
              <select value={state} onChange={e => setState(e.target.value)}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white">
                <option value="">—</option>
                <option value="NC">NC</option>
                <option value="SC">SC</option>
                <option value="VA">VA</option>
              </select>
            </div>
            <div className="col-span-2">
              <Input label="Zip code" maxLength={5} placeholder="28078"
                value={zip} onChange={e => setZip(e.target.value)} />
            </div>
          </div>
        </div>
        {saved && <div className="flex items-center gap-2 text-[13px] text-[#085041] mt-3"><CheckCircle2 size={14} /> Saved!</div>}
        <div className="mt-4">
          <Button size="sm" loading={saving} onClick={saveProfile}>Save changes</Button>
        </div>
      </div>

      {/* ── Children & Insurance ── */}
      <div className="bg-white border border-[#E8E8E4] rounded-xl p-6 shadow-sm">
        <div className="flex items-center justify-between mb-1">
          <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">Children & Insurance</h2>
          <button
            onClick={() => {
              // Pre-fill the family-wide fields (pharmacy, PCP, insurance,
              // subscriber, cards, last name) from an existing sibling so
              // the parent doesn't retype what's already on file.
              const sibling = children[0]
              setNewChild(sibling ? emptyChildInheritingFrom(sibling) : emptyChild())
              setAddChildError('')
              setAddingChild(true)
            }}
            className="flex items-center gap-1.5 text-[12px] text-[#7F77DD] font-medium hover:underline">
            <Plus size={13} /> Add child
          </button>
        </div>
        <p className="text-[12px] text-[#1A1A2E] mb-4">Click a child's name to edit their insurance info, card photos, pharmacy, and PCP.</p>

        <div className="space-y-2">
          {children.map(c => {
            const isExpanded = expandedChildId === c.id
            const edit = getChildEdit(c)
            const isSaving = savingChildId === c.id
            const isSaved = savedChildId === c.id

            return (
              <div key={c.id} className="border border-[#E8E8E4] rounded-lg overflow-hidden">
                {/* Header row */}
                <button className="w-full flex items-center gap-3 p-3 bg-[#FAFAF8] text-left hover:bg-[#F3F3F0] transition-colors"
                  onClick={() => setExpandedChildId(isExpanded ? null : c.id)}>
                  <div className="w-8 h-8 rounded-full bg-[#EEEDFE] flex items-center justify-center text-[11px] font-medium text-[#3C3489] flex-shrink-0">
                    {c.display_label.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[14px] font-medium text-[#1A1A2E]">{c.display_label}</div>
                    <div className="text-[11px] text-[#1A1A2E]">{isExpanded ? 'Tap to close' : 'Tap to edit insurance & health info'}</div>
                  </div>
                  {isExpanded ? <ChevronUp size={16} className="text-[#7F77DD] flex-shrink-0" /> : <ChevronDown size={16} className="text-[#1A1A2E] flex-shrink-0" />}
                  <div onClick={e => { e.stopPropagation(); removeChild(c.id) }}
                    className="p-1.5 rounded-lg hover:bg-[#FCEBEB] text-[#1A1A2E] hover:text-[#791F1F] transition-colors flex-shrink-0">
                    <Trash2 size={13} />
                  </div>
                </button>

                {/* Expanded edit form */}
                {isExpanded && (
                  <div className="p-4 border-t border-[#E8E8E4] space-y-5">

                    {/* Basic info */}
                    <div>
                      <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">Patient info</p>
                      <div className="space-y-2">
                        <div className="grid grid-cols-2 gap-3">
                          <Input label="Legal first name" placeholder="Emma"
                            value={edit.first_name}
                            onChange={e => setChildField(c.id, 'first_name', e.target.value)} />
                          <Input label="Legal last name" placeholder="Smith"
                            value={edit.last_name}
                            onChange={e => setChildField(c.id, 'last_name', e.target.value)} />
                        </div>
                        <Input label="Date of birth" type="date"
                          value={edit.date_of_birth}
                          onChange={e => setChildField(c.id, 'date_of_birth', e.target.value)} />
                      </div>
                    </div>

                    {/* Insurance — via shared InsuranceEditor */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider">Insurance</p>
                        {(c.insurance_provider || c.insurance_member_id) && !edit.self_pay && (
                          <button
                            onClick={() => archiveInsurance(c)}
                            disabled={archivingInsId === c.id}
                            className="text-[11px] text-[#F59E0B] font-medium border border-[#F59E0B] px-2 py-0.5 rounded hover:bg-[#FEF9EC] transition-colors disabled:opacity-50">
                            {archivingInsId === c.id ? 'Archiving…' : 'Make inactive & add new'}
                          </button>
                        )}
                      </div>
                      <InsuranceEditor
                        value={{
                          self_pay: edit.self_pay,
                          insurance_provider: edit.insurance_provider,
                          insurance_member_id: edit.insurance_member_id,
                          insurance_group_number: edit.insurance_group_number,
                          insurance_dependent_code: edit.insurance_dependent_code,
                          insurance_no_dependent_code: edit.insurance_no_dependent_code,
                          insurance_subscriber_name: edit.insurance_subscriber_name,
                          insurance_subscriber_dob: edit.insurance_subscriber_dob,
                          insurance_subscriber_gender: edit.insurance_subscriber_gender,
                          insurance_subscriber_relationship: edit.insurance_subscriber_relationship,
                          insurance_card_front_url: edit.insurance_card_front_url,
                          insurance_card_back_url: edit.insurance_card_back_url,
                        }}
                        onChange={patch => {
                          for (const [k, v] of Object.entries(patch)) {
                            setChildField(c.id, k as keyof ChildEdit, v as any)
                          }
                        }}
                        uploadCard={(f, s) => uploadCardForChild(c.id, f, s)}
                      />
                    </div>

                    {/* Previous insurance policies */}
                    {Array.isArray((c as any).previous_insurance) && (c as any).previous_insurance.length > 0 && (
                      <div className="border-t border-[#E8E8E4] pt-3">
                        <button
                          onClick={() => setPastInsOpenId(pastInsOpenId === c.id ? null : c.id)}
                          className="flex items-center gap-1.5 text-[11px] font-medium text-[#1A1A2E] hover:text-[#555] transition-colors mb-2">
                          {pastInsOpenId === c.id ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          {(c as any).previous_insurance.length} previous polic{(c as any).previous_insurance.length === 1 ? 'y' : 'ies'}
                        </button>
                        {pastInsOpenId === c.id && (
                          <div className="space-y-3">
                            {[...(c as any).previous_insurance].reverse().map((p: any, i: number) => (
                              <div key={i} className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-1.5 text-[13px]">
                                <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider">
                                  Inactive since {p.deactivated_at ?? 'unknown date'}
                                </div>
                                {p.insurance_provider && <div><span className="text-[#1A1A2E] text-[11px]">Plan: </span>{p.insurance_provider}</div>}
                                {p.insurance_member_id && <div><span className="text-[#1A1A2E] text-[11px]">Member ID: </span>{p.insurance_member_id}</div>}
                                {p.insurance_group_number && <div><span className="text-[#1A1A2E] text-[11px]">Group #: </span>{p.insurance_group_number}</div>}
                                {p.insurance_subscriber_name && <div><span className="text-[#1A1A2E] text-[11px]">Subscriber: </span>{p.insurance_subscriber_name}</div>}
                                {(p.insurance_card_front_url || p.insurance_card_back_url) && (
                                  <div className="grid grid-cols-2 gap-2 pt-1">
                                    {p.insurance_card_front_url && (
                                      <a href={p.insurance_card_front_url} target="_blank" rel="noopener noreferrer">
                                        <img src={p.insurance_card_front_url} alt="Old card front" className="w-full rounded border border-[#E8E8E4] object-cover" />
                                        <div className="text-[10px] text-center text-[#1A1A2E] mt-0.5">Front</div>
                                      </a>
                                    )}
                                    {p.insurance_card_back_url && (
                                      <a href={p.insurance_card_back_url} target="_blank" rel="noopener noreferrer">
                                        <img src={p.insurance_card_back_url} alt="Old card back" className="w-full rounded border border-[#E8E8E4] object-cover" />
                                        <div className="text-[10px] text-center text-[#1A1A2E] mt-0.5">Back</div>
                                      </a>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Medical info */}
                    <div>
                      <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">Medical info</p>
                      <div className="space-y-2">
                        <Input label="Drug & food allergies" placeholder="e.g. Penicillin, peanuts — or NKDA"
                          value={edit.allergies}
                          onChange={e => setChildField(c.id, 'allergies', e.target.value)} />
                        <Input label="Current medications" placeholder="e.g. Zyrtec 5mg daily — or None"
                          value={edit.current_medications}
                          onChange={e => setChildField(c.id, 'current_medications', e.target.value)} />
                        <div>
                          <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Medical history</label>
                          <textarea rows={2} placeholder="e.g. Asthma, ADHD, prior surgeries..."
                            value={edit.medical_history}
                            onChange={e => setChildField(c.id, 'medical_history', e.target.value)}
                            className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none bg-white" />
                        </div>
                      </div>
                    </div>

                    {/* Health providers */}
                    <div>
                      <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">Health providers</p>
                      <div className="space-y-2">
                        <Input label="Preferred pharmacy" placeholder="e.g. CVS on Providence Rd"
                          value={edit.preferred_pharmacy}
                          onChange={e => setChildField(c.id, 'preferred_pharmacy', e.target.value)} />
                        <Input label="Primary care provider" placeholder="e.g. Dr. Jane Smith, Charlotte Pediatrics"
                          value={edit.pcp}
                          onChange={e => setChildField(c.id, 'pcp', e.target.value)} />
                      </div>
                    </div>

                    {isSaved && <div className="flex items-center gap-2 text-[13px] text-[#085041]"><CheckCircle2 size={14} /> Saved!</div>}
                    {childSaveError && <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">{childSaveError}</div>}
                    <Button size="sm" loading={isSaving} onClick={() => saveChild(c)}>
                      Save {c.display_label}
                    </Button>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {addingChild && (
          <div className="mt-3 space-y-3">
            <ChildIntakeForm
              child={newChild}
              removable={false}
              uploadCard={(f, s) => familyUploadInsuranceCard(user?.id || user?.email || 'unknown', f, s)}
              searchPharmacies={familySearchPharmacies}
              defaultZip={family?.zip ?? ''}
              defaultState={family?.state ?? ''}
              headerLabel="New child"
              onField={updateNewChildField}
              onRemove={() => {}}
              onConfirmMatch={() => setNewChild(prev => ({ ...prev, matchConfirmed: true, matchDismissed: false }))}
              onDismissMatch={() => setNewChild(prev => ({ ...prev, matchDismissed: true, matchConfirmed: false }))}
            />
            {addChildError && <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">{addChildError}</div>}
            <p className="text-[11px] text-[#1A1A2E]">
              Every field is required. Nothing is saved until this child's profile is complete — same as when you first signed up.
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={addingChildSaving}
                onClick={() => { setAddingChild(false); setNewChild(emptyChild()); setAddChildError('') }}>
                Cancel
              </Button>
              <Button size="sm" loading={addingChildSaving} onClick={addChild}>Add child</Button>
            </div>
          </div>
        )}
      </div>

      {/* ── Change password ── */}
      <div className="bg-white border border-[#E8E8E4] rounded-xl p-6 shadow-sm">
        <div className="flex items-center gap-2 mb-4">
          <KeyRound size={16} className="text-[#7F77DD]" />
          <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">Change password</h2>
        </div>
        <div className="space-y-3 max-w-sm">
          <Input label="Current password" type="password" placeholder="••••••••"
            value={pw.current} onChange={e => setPw(p => ({ ...p, current: e.target.value }))} />
          <Input label="New password" type="password" placeholder="8+ characters"
            value={pw.next} onChange={e => setPw(p => ({ ...p, next: e.target.value }))} />
          <Input label="Confirm new password" type="password" placeholder="••••••••"
            value={pw.confirm} onChange={e => setPw(p => ({ ...p, confirm: e.target.value }))} />
          {pwError && <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">{pwError}</div>}
          {pwSaved && <div className="flex items-center gap-2 text-[13px] text-[#085041]"><CheckCircle2 size={14} /> Password updated!</div>}
          <Button size="sm" loading={pwSaving} onClick={changePassword}>Update password</Button>
        </div>
      </div>
    </div>
  )
}
