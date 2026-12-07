import { useEffect, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { Search, ChevronRight, Plus, Upload, X } from 'lucide-react'
import { format, parseISO, differenceInYears } from 'date-fns'
import {
  searchChildren,
  providerCreateChild,
  providerUpdateChild,
  providerUploadInsuranceCard,
  providerUploadInsuranceCardPreChild,
  searchPharmacies,
  lookupChild,
} from '../lib/api'
import { useSettings } from '../contexts/PracticeSettingsContext'
import { Button } from '../components/ui/Button'
import { Modal } from '../components/ui/Modal'
import { ChartNumberPill } from '../components/ChartNumberPill'
import { PharmacyAutocomplete } from '../components/PharmacyAutocomplete'
import {
  ChildIntakeForm,
  emptyChild,
  childIsComplete,
  buildChildCreatePayload,
  type ChildEntry,
} from '../components/ChildIntakeForm'

const EMPTY_FORM = {
  first_name: '', last_name: '', date_of_birth: '', gender: '', nickname: '',
  parent_name: '', parent_phone: '', parent_email: '',
  parent_address: '', parent_city: '', parent_state: '', parent_zip: '',
  // Medical — see feedback_all_patient_info_required_and_displayed.md.
  allergies: '', current_medications: '', medical_history: '',
  // Pharmacy: preferred_pharmacy is the human-readable label (name +
  // address) displayed on the chart; dosespot_pharmacy_id is the
  // DoseSpot ID we send to their SSO for e-Rx routing. Set together
  // when the user picks from the autocomplete. Sara + Andrea
  // 2026-09-16 (Path B — DoseSpot-backed autocomplete). Admin
  // add-patient flow was missing this wiring — patched 2026-09-25.
  preferred_pharmacy: '', dosespot_pharmacy_id: null as number | null,
  pcp: '', vaccination_status: '',
  // Insurance / self-pay
  self_pay: false as boolean,
  insurance_provider: '', insurance_member_id: '', insurance_group_number: '',
  insurance_subscriber_name: '', insurance_subscriber_dob: '', insurance_subscriber_gender: '',
  insurance_subscriber_relationship: '',
}

function Input({ label, required, ...props }: { label: string; required?: boolean } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
        {label}{required && <span className="text-[#C0392B] ml-0.5">*</span>}
      </label>
      <input
        className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white"
        {...props}
      />
    </div>
  )
}

function Select({ label, required, children, ...props }: { label: string; required?: boolean } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div>
      <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
        {label}{required && <span className="text-[#C0392B] ml-0.5">*</span>}
      </label>
      <select
        className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white"
        {...props}
      >{children}</select>
    </div>
  )
}

function CardUpload({ label, file, onChange }: { label: string; file: File | null; onChange: (f: File | null) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const preview = file ? URL.createObjectURL(file) : null

  return (
    <div>
      <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
        {label}<span className="text-[#C0392B] ml-0.5">*</span>
      </label>
      <div
        onClick={() => inputRef.current?.click()}
        className="relative w-full h-28 border-2 border-dashed border-[#E8E8E4] rounded-lg overflow-hidden cursor-pointer hover:border-[#7F77DD] transition-colors bg-[#FAFAF8] flex items-center justify-center"
      >
        {preview ? (
          <>
            <img src={preview} alt={label} className="w-full h-full object-cover" />
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onChange(null) }}
              className="absolute top-1 right-1 w-5 h-5 bg-white rounded-full shadow flex items-center justify-center hover:bg-red-50"
            >
              <X size={11} className="text-[#1A1A2E]" />
            </button>
          </>
        ) : (
          <div className="flex flex-col items-center gap-1 text-[#1A1A2E]">
            <Upload size={18} />
            <span className="text-[11px]">Click to upload</span>
          </div>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={e => onChange(e.target.files?.[0] ?? null)}
      />
    </div>
  )
}

function calcAge(dob: string): string {
  try {
    const years = differenceInYears(new Date(), parseISO(dob))
    return `${years} yo`
  } catch {
    return ''
  }
}

function formatDob(raw: string): string {
  try {
    const s = String(raw).split('T')[0]
    return format(parseISO(s), 'MMM d, yyyy')
  } catch {
    return raw
  }
}

export function Patients() {
  const navigate = useNavigate()
  const location = useLocation()
  const { settings } = useSettings()
  const isAdmin = location.pathname.startsWith('/admin')
  // Per-practice gates for the Add Patient form. Sara 2026-11-15.
  // Non-insurance practices skip the entire Insurance section +
  // validation. Non-pediatric practices relabel "Parent / guardian
  // name" → "Contact name" and the email placeholder.
  const acceptsInsurance = !!settings.accepts_insurance
  const isPediatric = settings.uses_pediatric_patients !== false
  const contactNameLabel = isPediatric ? 'Parent / guardian name' : 'Contact name'
  const emailPlaceholder = isPediatric ? 'parent@email.com' : 'email@example.com'
  const [tab, setTab] = useState<'active' | 'archived'>('active')
  const [allChildren, setAllChildren] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState('')
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [newPatientOpen, setNewPatientOpen] = useState(false)
  // Pediatric practices use the shared <ChildIntakeForm /> so admin-created
  // charts collect exactly the same fields as family-created ones (Sara
  // 2026-12-07). Non-pediatric practices keep the legacy EMPTY_FORM path
  // below until an adult equivalent of ChildIntakeForm exists.
  const [child, setChild] = useState<ChildEntry>(emptyChild())
  const [parentContact, setParentContact] = useState({
    parent_name: '', parent_phone: '', parent_email: '',
    parent_address: '', parent_city: '', parent_state: '', parent_zip: '',
  })
  const [form, setForm] = useState(EMPTY_FORM)
  const [cardFront, setCardFront] = useState<File | null>(null)
  const [cardBack, setCardBack] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  // Match-detection lookup for the pediatric ChildIntakeForm path — mirrors
  // the debounced lookup in FamilyProfile so staff see the existing-chart
  // prompt when first+last+DOB collide with a chart already in the practice.
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function updateChildField(field: keyof ChildEntry, value: string | boolean | number | null) {
    setChild(prev => {
      const next = { ...prev, [field]: value } as ChildEntry
      if (field === 'first_name' || field === 'last_name' || field === 'date_of_birth') {
        next.match = null
        next.matchDismissed = false
        next.matchConfirmed = false
        if (next.first_name.trim() && next.last_name.trim() && next.date_of_birth) {
          if (lookupTimer.current) clearTimeout(lookupTimer.current)
          lookupTimer.current = setTimeout(async () => {
            try {
              const m = await lookupChild(next.first_name.trim(), next.last_name.trim(), next.date_of_birth)
              setChild(p => ({ ...p, match: m ?? null, matchDismissed: false, matchConfirmed: false }))
            } catch { /* non-fatal */ }
          }, 600)
        }
      }
      return next
    })
  }

  function field(key: keyof typeof EMPTY_FORM) {
    return {
      value: form[key] as any,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
        setForm(f => ({ ...f, [key]: e.target.value })),
    }
  }

  async function createPatient() {
    // Pediatric path — uses the shared ChildIntakeForm + its validators so
    // admin-created and parent-portal-created charts collect identical
    // fields. Non-pediatric practices fall through to the legacy
    // EMPTY_FORM-driven validation below.
    if (isPediatric) {
      const missing = childIsComplete(child)
      if (missing) { setSaveError(`${missing} is required. Every field must be filled in before this patient can be saved.`); return }
      const parentChecks: [string, string][] = [
        [parentContact.parent_phone.trim(), 'Phone number is required'],
        [parentContact.parent_email.trim(), 'Email is required'],
        [parentContact.parent_address.trim(), 'Street address is required'],
        [parentContact.parent_city.trim(), 'City is required'],
        [parentContact.parent_state.trim(), 'State is required'],
        [parentContact.parent_zip.trim(), 'Zip code is required'],
      ]
      for (const [val, msg] of parentChecks) {
        if (!val) { setSaveError(msg); return }
      }
      setSaving(true)
      setSaveError('')
      try {
        const payload = buildChildCreatePayload(child, {
          phone:   parentContact.parent_phone.trim(),
          email:   parentContact.parent_email.trim() || null,
          address: parentContact.parent_address.trim(),
          city:    parentContact.parent_city.trim(),
          state:   parentContact.parent_state.trim(),
          zip:     parentContact.parent_zip.trim(),
        })
        // buildChildCreatePayload omits parent_name — admin surfaces still
        // collect it explicitly because staff-entered charts don't have a
        // family_profiles row to derive it from.
        const row = await providerCreateChild({
          ...payload,
          parent_name: parentContact.parent_name.trim() || null,
        })
        setNewPatientOpen(false)
        setChild(emptyChild())
        setParentContact({ parent_name: '', parent_phone: '', parent_email: '', parent_address: '', parent_city: '', parent_state: '', parent_zip: '' })
        navigate(isAdmin ? `/admin/chart/${row.id}` : `/chart/${row.id}`)
      } catch (e: any) {
        setSaveError(e?.message || 'Failed to create patient.')
      } finally {
        setSaving(false)
      }
      return
    }

    // Legacy non-pediatric path below.
    // Every REQUIRED_CHILD_FIELDS field must be present. See:
    // src/lib/childCompleteness.ts +
    // feedback_all_patient_info_required_and_displayed.md.
    const baseChecks: [string, string][] = [
      [form.first_name.trim(), 'Given first name is required'],
      [form.last_name.trim(), 'Last name is required'],
      [form.date_of_birth, 'Date of birth is required'],
      [form.gender, 'Patient gender is required'],
      [form.parent_phone.trim(), 'Phone number is required'],
      [form.parent_email.trim(), 'Email is required'],
      [form.parent_address.trim(), 'Street address is required'],
      [form.parent_city.trim(), 'City is required'],
      [form.parent_state.trim(), 'State is required'],
      [form.parent_zip.trim(), 'Zip code is required'],
      [form.allergies.trim(), 'Allergies is required (enter "NKDA" if none)'],
      [form.current_medications.trim(), 'Current medications is required (enter "None" if none)'],
      [form.medical_history.trim(), 'Medical history is required (enter "None" if none)'],
      [form.preferred_pharmacy.trim(), 'Preferred pharmacy is required'],
      [form.pcp.trim(), 'Primary care provider is required'],
      ...(isPediatric ? [[form.vaccination_status, 'Vaccination status is required'] as [string, string]] : []),
    ]
    const insuranceChecks: [string, string][] = (!acceptsInsurance || form.self_pay) ? [] : [
      [form.insurance_provider.trim(), 'Insurance company is required'],
      [form.insurance_member_id.trim(), 'Member ID is required'],
      [form.insurance_group_number.trim(), 'Group number is required'],
      [form.insurance_subscriber_name.trim(), 'Subscriber name is required'],
      [form.insurance_subscriber_dob, 'Subscriber date of birth is required'],
      [form.insurance_subscriber_gender, 'Subscriber gender is required'],
      [form.insurance_subscriber_relationship, 'Subscriber relationship to patient is required'],
      [cardFront ? 'ok' : '', 'Front of insurance card is required'],
      [cardBack ? 'ok' : '', 'Back of insurance card is required'],
    ]
    for (const [val, msg] of [...baseChecks, ...insuranceChecks]) {
      if (!val) { setSaveError(msg); return }
    }

    setSaving(true)
    setSaveError('')
    try {
      const row = await providerCreateChild({
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        nickname: form.nickname.trim() || null,
        date_of_birth: form.date_of_birth,
        gender: form.gender || null,
        parent_name: form.parent_name || null,
        parent_phone: form.parent_phone.trim(),
        parent_email: form.parent_email.trim(),
        parent_address: form.parent_address.trim(),
        parent_city: form.parent_city.trim(),
        parent_state: form.parent_state.trim(),
        parent_zip: form.parent_zip.trim(),
        allergies: form.allergies.trim(),
        current_medications: form.current_medications.trim(),
        medical_history: form.medical_history.trim(),
        preferred_pharmacy: form.preferred_pharmacy.trim(),
        dosespot_pharmacy_id: form.dosespot_pharmacy_id,
        pcp: form.pcp.trim(),
        vaccination_status: form.vaccination_status,
        // Insurance fields — for non-insurance practices, force
        // 'Self-pay' marker + null for the rest. Otherwise honor the
        // in-form self_pay checkbox.
        insurance_provider:                (!acceptsInsurance || form.self_pay) ? 'Self-pay' : form.insurance_provider.trim(),
        insurance_member_id:               (!acceptsInsurance || form.self_pay) ? null : form.insurance_member_id.trim(),
        insurance_group_number:            (!acceptsInsurance || form.self_pay) ? null : form.insurance_group_number.trim(),
        insurance_subscriber_name:         (!acceptsInsurance || form.self_pay) ? null : form.insurance_subscriber_name.trim(),
        insurance_subscriber_dob:          (!acceptsInsurance || form.self_pay) ? null : form.insurance_subscriber_dob,
        insurance_subscriber_gender:       (!acceptsInsurance || form.self_pay) ? null : form.insurance_subscriber_gender,
        insurance_subscriber_relationship: (!acceptsInsurance || form.self_pay) ? null : form.insurance_subscriber_relationship,
      })

      // Only upload insurance cards when the practice actually
      // accepts insurance AND the biller didn't check self-pay. For
      // non-insurance practices (acceptsInsurance=false) the Insurance
      // section is hidden entirely, so cardFront + cardBack are
      // always null — attempting the upload would createObjectURL
      // on null and 500 the whole save.
      if (acceptsInsurance && !form.self_pay) {
        const [frontUrl, backUrl] = await Promise.all([
          providerUploadInsuranceCard(row.id, cardFront!, 'front'),
          providerUploadInsuranceCard(row.id, cardBack!, 'back'),
        ])
        await providerUpdateChild(row.id, {
          insurance_card_front_url: frontUrl,
          insurance_card_back_url: backUrl,
        })
      }

      setNewPatientOpen(false)
      setForm(EMPTY_FORM)
      setCardFront(null)
      setCardBack(null)
      navigate(isAdmin ? `/admin/chart/${row.id}` : `/chart/${row.id}`)
    } catch (e: any) {
      setSaveError(e?.message || 'Failed to create patient.')
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    async function loadAll() {
      setLoading(true)
      setQuery('')
      setSearchResults([])
      try {
        const rows = await searchChildren('', tab === 'archived').catch(() => [] as any[])
        setAllChildren(rows ?? [])
      } finally {
        setLoading(false)
      }
    }
    loadAll()
  }, [tab])

  function onQueryChange(q: string) {
    setQuery(q)
    setSearchError('')
    if (searchTimer.current) clearTimeout(searchTimer.current)
    if (!q.trim()) {
      setSearchResults([])
      return
    }
    searchTimer.current = setTimeout(async () => {
      setSearchLoading(true)
      try {
        const rows = await searchChildren(q.trim(), tab === 'archived')
        setSearchResults(rows ?? [])
      } catch (e: any) {
        setSearchResults([])
        setSearchError(e?.message || 'Search failed')
      }
      setSearchLoading(false)
    }, 300)
  }

  const isSearching = query.trim().length > 0
  const displayed = isSearching ? searchResults : allChildren

  function childName(c: any): string {
    const first = c.first_name || ''
    const nick = c.nickname ? ` (${c.nickname})` : ''
    const last = c.last_name || ''
    return [first + nick, last].filter(Boolean).join(' ') || c.display_label || 'Unknown'
  }

  function familyLabel(c: any): string {
    return c.family_display_name || c.family_email || ''
  }

  function dobStr(c: any): string {
    if (!c.date_of_birth) return ''
    return String(c.date_of_birth instanceof Date ? c.date_of_birth.toISOString() : c.date_of_birth).split('T')[0]
  }

  function initials(c: any): string {
    return childName(c).split(' ').map((p: string) => p[0]).filter(Boolean).slice(0, 2).join('')
  }

  return (
    <div className="min-h-screen bg-[#FAFAF8]">
      {/* Header */}
      <div className="bg-white border-b border-[#E8E8E4] px-6 py-4 flex items-center justify-between sticky top-0 z-10">
        <div className="flex items-center gap-4">
          <div className="font-display text-[18px] font-medium text-[#1A1A2E]">Patients</div>
          <div className="flex gap-1">
            <button onClick={() => setTab('active')}
              className={`px-3 py-1 rounded-full text-[12px] font-medium transition-colors ${tab === 'active' ? 'bg-[#7F77DD] text-white' : 'text-[#1A1A2E] hover:text-[#555]'}`}>
              Active
            </button>
            <button onClick={() => setTab('archived')}
              className={`px-3 py-1 rounded-full text-[12px] font-medium transition-colors ${tab === 'archived' ? 'bg-[#7F77DD] text-white' : 'text-[#1A1A2E] hover:text-[#555]'}`}>
              Archived
            </button>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative w-56">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#1A1A2E]" />
            <input
              type="text"
              placeholder="Search by name…"
              value={query}
              onChange={e => onQueryChange(e.target.value)}
              className="w-full pl-8 pr-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] font-sans"
            />
          </div>
          {tab === 'active' && (
            <Button variant="primary" size="sm" onClick={() => { setForm(EMPTY_FORM); setCardFront(null); setCardBack(null); setSaveError(''); setNewPatientOpen(true) }}>
              <Plus size={13} /> New patient
            </Button>
          )}
        </div>
      </div>

      <div className="p-6 max-w-3xl mx-auto">
        {loading ? (
          <div className="text-center py-16 text-[#1A1A2E] text-[14px]">Loading patients…</div>
        ) : searchLoading ? (
          <div className="text-center py-16 text-[#1A1A2E] text-[14px]">Searching…</div>
        ) : searchError ? (
          <div className="text-center py-16">
            <div className="text-[#791F1F] text-[14px]">Search error: {searchError}</div>
          </div>
        ) : displayed.length === 0 ? (
          <div className="text-center py-16">
            <div className="text-[#1A1A2E] text-[14px]">
              {isSearching ? 'No patients found matching your search.' : tab === 'archived' ? 'No archived patients.' : 'No patients on file.'}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {displayed.map((child: any) => {
              const dob = dobStr(child)
              const age = dob ? calcAge(dob) : ''
              const fam = familyLabel(child)

              return (
                <button
                  key={child.id}
                  onClick={() => navigate(isAdmin ? `/admin/chart/${child.id}` : `/chart/${child.id}`)}
                  className="w-full text-left flex items-center gap-4 px-5 py-4 bg-white border border-[#E8E8E4] rounded-xl hover:border-[#AFA9EC] hover:bg-[#FAFAF8] transition-all group">
                  <div className="w-9 h-9 rounded-full bg-[#EEEDFE] flex items-center justify-center flex-shrink-0">
                    <span className="text-[12px] font-semibold text-[#7F77DD]">{initials(child)}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-display text-[15px] font-medium text-[#1A1A2E] flex items-center gap-2 flex-wrap">
                      {childName(child)}
                      <ChartNumberPill value={child.chart_number} />
                      {child.is_archived && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[#F1EFE8] text-[#1A1A2E]">Archived</span>}
                    </div>
                    <div className="text-[12px] text-[#1A1A2E] mt-0.5 flex items-center gap-2 flex-wrap">
                      {dob && <span>{formatDob(dob)}{age ? ` · ${age}` : ''}</span>}
                      {fam && <span className="text-[#555]">{fam}</span>}
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-[#1A1A2E] group-hover:text-[#7F77DD] transition-colors flex-shrink-0" />
                </button>
              )
            })}
          </div>
        )}
      </div>

      <Modal open={newPatientOpen} onClose={() => setNewPatientOpen(false)} title="New patient" size="lg">
        {isPediatric ? (
          // Pediatric: identical intake surface as the parent portal
          // (<ChildIntakeForm />). Parity enforced so admin-created and
          // family-created charts collect the same fields in the same
          // widgets. Sara 2026-12-07.
          <div className="space-y-6">
            {/* Parent / guardian contact — staff-entered because no
                family_profiles row exists yet at creation time. */}
            <div>
              <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Parent / guardian contact</div>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label={contactNameLabel}
                  placeholder="John Smith"
                  value={parentContact.parent_name}
                  onChange={e => setParentContact(p => ({ ...p, parent_name: e.target.value }))}
                />
                <Input
                  label="Phone"
                  required
                  type="tel"
                  placeholder="(704) 555-0100"
                  value={parentContact.parent_phone}
                  onChange={e => setParentContact(p => ({ ...p, parent_phone: e.target.value }))}
                />
                <div className="col-span-2">
                  <Input
                    label="Email"
                    required
                    type="email"
                    placeholder={emailPlaceholder}
                    value={parentContact.parent_email}
                    onChange={e => setParentContact(p => ({ ...p, parent_email: e.target.value }))}
                  />
                </div>
                <div className="col-span-2">
                  <Input
                    label="Street address"
                    required
                    placeholder="123 Main St"
                    value={parentContact.parent_address}
                    onChange={e => setParentContact(p => ({ ...p, parent_address: e.target.value }))}
                  />
                </div>
                <Input
                  label="City"
                  required
                  placeholder="Charlotte"
                  value={parentContact.parent_city}
                  onChange={e => setParentContact(p => ({ ...p, parent_city: e.target.value }))}
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="State"
                    required
                    placeholder="NC"
                    maxLength={2}
                    value={parentContact.parent_state}
                    onChange={e => setParentContact(p => ({ ...p, parent_state: e.target.value }))}
                  />
                  <Input
                    label="Zip"
                    required
                    placeholder="28201"
                    maxLength={10}
                    value={parentContact.parent_zip}
                    onChange={e => setParentContact(p => ({ ...p, parent_zip: e.target.value }))}
                  />
                </div>
              </div>
            </div>

            {/* Patient — shared pediatric intake form. */}
            <ChildIntakeForm
              child={child}
              removable={false}
              uploadCard={providerUploadInsuranceCardPreChild}
              searchPharmacies={searchPharmacies}
              defaultZip={parentContact.parent_zip}
              defaultState={parentContact.parent_state}
              headerLabel="Patient"
              onField={updateChildField}
              onRemove={() => {}}
              onConfirmMatch={() => setChild(p => ({ ...p, matchConfirmed: true, matchDismissed: false }))}
              onDismissMatch={() => setChild(p => ({ ...p, matchDismissed: true, matchConfirmed: false }))}
            />

            {saveError && (
              <div className="px-3 py-2 bg-[#FCEBEB] text-[#791F1F] text-[13px] rounded-lg">{saveError}</div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={() => setNewPatientOpen(false)}>Cancel</Button>
              <Button variant="primary" size="sm" loading={saving} onClick={createPatient}>Create patient</Button>
            </div>
          </div>
        ) : (
        <div className="space-y-6">

          {/* Patient */}
          <div>
            <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Patient</div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Given first name" required placeholder="Jane" {...field('first_name')} />
              <Input label="Last name" required placeholder="Smith" {...field('last_name')} />
              <Input label="Nickname" placeholder="Optional" {...field('nickname')} />
              <Input label="Date of birth" required type="date" {...field('date_of_birth')} />
              <Select label="Gender" required {...field('gender')}>
                <option value="">— select —</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </Select>
            </div>
          </div>

          {/* Contact */}
          <div>
            <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Contact</div>
            <div className="grid grid-cols-2 gap-3">
              {isPediatric && (
                <Input label={contactNameLabel} placeholder="John Smith" {...field('parent_name')} />
              )}
              <Input label="Phone" required type="tel" placeholder="(704) 555-0100" {...field('parent_phone')} />
              <div className="col-span-2">
                <Input label="Email" required type="email" placeholder={emailPlaceholder} {...field('parent_email')} />
              </div>
              <div className="col-span-2">
                <Input label="Street address" required placeholder="123 Main St" {...field('parent_address')} />
              </div>
              <Input label="City" required placeholder="Charlotte" {...field('parent_city')} />
              <div className="grid grid-cols-2 gap-3">
                <Input label="State" required placeholder="NC" maxLength={2} {...field('parent_state')} />
                <Input label="Zip" required placeholder="28201" maxLength={10} {...field('parent_zip')} />
              </div>
            </div>
          </div>

          {/* Medical */}
          <div>
            <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Medical</div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
                  Drug &amp; food allergies<span className="text-[#C0392B] ml-0.5">*</span>
                </label>
                <textarea rows={2} placeholder='Type "NKDA" if none'
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none"
                  {...field('allergies')} />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
                  Current medications<span className="text-[#C0392B] ml-0.5">*</span>
                </label>
                <textarea rows={2} placeholder='Type "None" if none'
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none"
                  {...field('current_medications')} />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
                  Medical history<span className="text-[#C0392B] ml-0.5">*</span>
                </label>
                <textarea rows={2} placeholder='Type "None" if no significant history'
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none"
                  {...field('medical_history')} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
                    Preferred pharmacy<span className="text-[#C0392B] ml-0.5">*</span>
                  </label>
                  <PharmacyAutocomplete
                    value={form.preferred_pharmacy}
                    pharmacyId={form.dosespot_pharmacy_id}
                    defaultZip={form.parent_zip}
                    defaultState={form.parent_state}
                    search={searchPharmacies}
                    onSelect={m => setForm(f => ({
                      ...f,
                      preferred_pharmacy: m.label,
                      dosespot_pharmacy_id: m.dosespot_pharmacy_id,
                    }))}
                    onClear={() => setForm(f => ({
                      ...f,
                      preferred_pharmacy: '',
                      dosespot_pharmacy_id: null,
                    }))}
                  />
                </div>
                <Input label="Primary care provider" required placeholder="Dr. Jane Smith" {...field('pcp')} />
              </div>
              {isPediatric && (
                <Select label="Vaccination status" required {...field('vaccination_status')}>
                  <option value="">— select —</option>
                  <option value="fully_vaccinated">Fully vaccinated on schedule</option>
                  <option value="delayed">Delayed / alternative schedule</option>
                  <option value="unvaccinated">Not vaccinated</option>
                </Select>
              )}
            </div>
          </div>

          {/* Insurance — hidden entirely for non-insurance practices
              (e.g. Direct Dermatology). Sara 2026-11-15. */}
          {acceptsInsurance && (
          <div>
            <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Insurance</div>

            <label className="flex items-start gap-2 p-3 border border-[#E8E8E4] rounded-lg mb-3 cursor-pointer hover:bg-[#FAFAF8]">
              <input type="checkbox" checked={form.self_pay}
                onChange={e => setForm(f => ({ ...f, self_pay: e.target.checked }))}
                className="mt-0.5" />
              <div>
                <div className="text-[13px] font-medium text-[#1A1A2E]">Self-pay (no insurance)</div>
                <div className="text-[11px] text-[#1A1A2E]">Check this if the family is not filing insurance for this patient.</div>
              </div>
            </label>

            {!form.self_pay && (
            <>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <Input label="Insurance company" required placeholder="BlueCross BlueShield" {...field('insurance_provider')} />
              </div>
              <Input label="Member ID" required {...field('insurance_member_id')} />
              <Input label="Group number" required {...field('insurance_group_number')} />
              <Input label="Subscriber name" required {...field('insurance_subscriber_name')} />
              <Input label="Subscriber DOB" required type="date" {...field('insurance_subscriber_dob')} />
              <Select label="Subscriber gender" required {...field('insurance_subscriber_gender')}>
                <option value="">— select —</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </Select>
              <Select label="Subscriber relationship to patient" required {...field('insurance_subscriber_relationship')}>
                <option value="">— select —</option>
                <option value="Self">Self</option>
                <option value="Spouse">Spouse</option>
                <option value="Child">Child</option>
                <option value="Other">Other</option>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3 mt-3">
              <CardUpload label="Front of card" file={cardFront} onChange={setCardFront} />
              <CardUpload label="Back of card" file={cardBack} onChange={setCardBack} />
            </div>
            </>
            )}
          </div>
          )}

          {saveError && (
            <div className="px-3 py-2 bg-[#FCEBEB] text-[#791F1F] text-[13px] rounded-lg">{saveError}</div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" size="sm" onClick={() => setNewPatientOpen(false)}>Cancel</Button>
            <Button variant="primary" size="sm" loading={saving} onClick={createPatient}>Create patient</Button>
          </div>
        </div>
        )}
      </Modal>
    </div>
  )
}
