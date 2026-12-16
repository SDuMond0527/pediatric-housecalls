import { useEffect, useRef, useState } from 'react'
import { Plus, ChevronDown, CheckCircle2, Navigation, ShieldCheck, ShieldX, ShieldQuestion, FileText, Pencil, X, Search, XCircle, Phone } from 'lucide-react'
import { format, addDays, subDays, parseISO, startOfWeek } from 'date-fns'
import { apiFetch, getProviders, getAppointments, getScheduleBlocks, getChildrenByIds, createAppointmentWithOverlapRetry, updateAppointment, updateBookingRequest, invokeNotifications, checkEligibility, getEncounterNote, getVitals, patchEncounterNote, updateEncounterNote, getFeeSchedule, getOnCallSchedule, setOnCallProvider, getCmaSchedule, searchChildren, createWaitlistEntry, providerCreateChild, providerUploadInsuranceCardPreChild, searchPharmacies, lookupChild } from '../../lib/api'
import { ChildIntakeForm, emptyChild, childIsComplete, buildChildCreatePayload, type ChildEntry } from '../../components/ChildIntakeForm'
import { WeekBlockView } from '../../components/WeekBlockView'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Modal } from '../../components/ui/Modal'
import { EncounterNoteModal } from '../../components/EncounterNoteModal'
import { ChartNumberPill } from '../../components/ChartNumberPill'
import { usePracticeZones } from '../../hooks/usePracticeZones'
import { usePracticeVisitTypes } from '../../hooks/usePracticeVisitTypes'
import { useSettings } from '../../contexts/PracticeSettingsContext'
import { displayVisitType } from '../../lib/appointmentDisplay'
import { filterBlockedIcdResults } from '../../lib/icd10Blocklist'
import { PreVisitPreviewButton } from '../../components/PreVisitPreview'
import type { Appointment, Provider } from '../../types'

function EligibilityCard({ state, onCheck }: { state: { loading: boolean; data: any; error: string | null } | undefined; onCheck: () => void }) {
  if (!state) {
    return (
      <button onClick={onCheck} className="flex items-center gap-1.5 text-[12px] font-medium text-[#7F77DD] hover:text-[#534AB7] transition-colors">
        <ShieldQuestion size={13} /> Check insurance eligibility
      </button>
    )
  }
  if (state.loading) return <p className="text-[12px] text-[#1A1A2E]">Checking eligibility…</p>
  if (state.error) {
    return (
      <div className="flex items-start gap-2 p-3 bg-[#FEF3E8] border border-[#FAC775] rounded-lg">
        <ShieldX size={14} className="text-[#c45c00] flex-shrink-0 mt-0.5" />
        <div>
          <p className="text-[12px] font-semibold text-[#633806]">Eligibility check failed</p>
          <p className="text-[11px] text-[#633806] mt-0.5">{state.error}</p>
        </div>
      </div>
    )
  }
  const d = state.data
  if (!d) return (
    <div className="flex items-start gap-2 p-3 bg-[#FEF3E8] border border-[#FAC775] rounded-lg">
      <ShieldX size={14} className="text-[#c45c00] flex-shrink-0 mt-0.5" />
      <div>
        <p className="text-[12px] font-semibold text-[#633806]">Eligibility check failed</p>
        <p className="text-[11px] text-[#633806] mt-0.5">No response from eligibility service. Check Vercel function logs for details.</p>
        <button onClick={onCheck} className="text-[11px] text-[#633806] underline mt-1">Try again</button>
      </div>
    </div>
  )
  const fmt$ = (n: number | null | undefined) => n != null ? `$${n.toFixed(2)}` : '—'
  const active: boolean = !!d.active
  return (
    <div className={`border rounded-lg overflow-hidden ${active ? 'border-[#1D9E75]' : 'border-[#e05252]'}`}>
      <div className={`flex items-center gap-2 px-3 py-2 ${active ? 'bg-[#E1F5EE]' : 'bg-[#FDEAEA]'}`}>
        {active ? <ShieldCheck size={14} className="text-[#085041]" /> : <ShieldX size={14} className="text-[#c00]" />}
        <span className={`text-[12px] font-semibold ${active ? 'text-[#085041]' : 'text-[#c00]'}`}>
          {active ? 'Coverage active' : 'Coverage inactive'}
        </span>
        {d.insuranceProvider && <span className="text-[11px] text-[#555] ml-auto">{d.insuranceProvider}</span>}
      </div>
      <div className="bg-white px-3 py-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5">
        {d.planName && (
          <div className="col-span-2">
            <span className="text-[10px] text-[#1A1A2E] block">Plan</span>
            <span className="text-[12px] text-[#1A1A2E]">{d.planName}</span>
          </div>
        )}
        {d.memberId && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">Member ID</span>
            <span className="text-[12px] text-[#1A1A2E]">{d.memberId}</span>
          </div>
        )}
        {d.groupNumber && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">Group #</span>
            <span className="text-[12px] text-[#1A1A2E]">{d.groupNumber}</span>
          </div>
        )}
        {d.deductible?.individual?.total != null && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">Individual deductible</span>
            <span className="text-[12px] text-[#1A1A2E]">{fmt$(d.deductible.individual.remaining)} remaining of {fmt$(d.deductible.individual.total)}</span>
          </div>
        )}
        {d.deductible?.family?.total != null && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">Family deductible</span>
            <span className="text-[12px] text-[#1A1A2E]">{fmt$(d.deductible.family.remaining)} remaining of {fmt$(d.deductible.family.total)}</span>
          </div>
        )}
        {d.outOfPocket?.individual?.total != null && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">OOP max (individual)</span>
            <span className="text-[12px] text-[#1A1A2E]">{fmt$(d.outOfPocket.individual.remaining)} remaining of {fmt$(d.outOfPocket.individual.total)}</span>
          </div>
        )}
        {d.copay != null && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">Copay</span>
            <span className="text-[12px] text-[#1A1A2E]">{fmt$(d.copay)}</span>
          </div>
        )}
        {d.coinsurance != null && (
          <div>
            <span className="text-[10px] text-[#1A1A2E] block">Coinsurance</span>
            <span className="text-[12px] text-[#1A1A2E]">{d.coinsurance}%</span>
          </div>
        )}
      </div>
      <div className="px-3 py-1.5 border-t border-[#F1EFE8] bg-[#FAFAF8]">
        <button onClick={onCheck} className="text-[11px] text-[#1A1A2E] hover:text-[#7F77DD] transition-colors">Re-check</button>
      </div>
    </div>
  )
}

function to12h(time24: string): string {
  const [h, m] = time24.split(':').map(Number)
  if (isNaN(h) || isNaN(m)) return time24
  const ampm = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 || 12}:${m.toString().padStart(2, '0')} ${ampm}`
}

function safeFormatDate(val: any, pattern: string, fallback = 'Unknown date'): string {
  if (!val) return fallback
  try {
    const d = val instanceof Date ? val : new Date(String(val).slice(0, 10) + 'T12:00:00')
    if (isNaN(d.getTime())) return fallback
    return format(d, pattern)
  } catch {
    return fallback
  }
}

const TIME_SLOTS: { val: string; label: string }[] = []
for (let i = 0; i < 68; i++) {
  const totalMin = 6 * 60 + i * 15
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  const val = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`
  TIME_SLOTS.push({ val, label: to12h(val) })
}

function t(time24: string): string {
  const [h, m] = time24.split(':').map(Number)
  if (isNaN(h)) return time24
  const ampm = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 || 12
  return m === 0 ? `${h12}${ampm}` : `${h12}:${m.toString().padStart(2, '0')}${ampm}`
}

export function AdminSchedule() {
  const { zipToZone } = usePracticeZones()
  const { visitTypes, byType } = usePracticeVisitTypes()
  const { settings } = useSettings()
  // Pediatric practices use the shared <ChildIntakeForm /> so admin
  // add-appointment collects the same fields as the parent portal.
  // Non-pediatric practices keep the legacy ad-hoc form. Sara 2026-12-07.
  const isPediatric = settings.uses_pediatric_patients !== false
  const [providers, setProviders] = useState<Provider[]>([])
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [filterProvider, setFilterProvider] = useState('')
  const [filterDate, setFilterDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  // Day vs Week toggle. Week mode shows a Sun-Sat block grid across every
  // provider (color-coded via the same avatar_color used elsewhere). Sara 2026-09-28.
  const [viewMode, setViewMode] = useState<'day' | 'week'>('day')
  const [weekAppts, setWeekAppts] = useState<any[]>([])
  const [weekBlocks, setWeekBlocks] = useState<any[]>([])
  const [weekChildNames, setWeekChildNames] = useState<Record<string, string>>({})

  // On-call schedule — keyed by `${date}::${state}`
  const [onCallEntries, setOnCallEntries] = useState<Record<string, { id: string; provider_id: string; provider_name: string; initials: string; avatar_color: string; avatar_text_color: string }>>({})
  const [onCallSaving, setOnCallSaving] = useState<string | null>(null)
  // CMA schedule — keyed by date, value is array of working CMAs
  const [cmaSchedule, setCmaSchedule] = useState<Record<string, any[]>>({})

  const onCallDays = Array.from({ length: 14 }, (_, i) => format(addDays(new Date(), i), 'yyyy-MM-dd'))
  const mdProviders = providers.filter(p => p.role !== 'CMA' && p.role !== 'RN')
  const ncProviders = mdProviders.filter(p => (p.states as string[] | undefined)?.includes('NC'))
  const scProviders = mdProviders.filter(p => (p.states as string[] | undefined)?.includes('SC'))
  const [expanded, setExpanded] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [doneTarget, setDoneTarget] = useState<Appointment | null>(null)
  const [doneInstructions, setDoneInstructions] = useState('')
  const [cancelApptTarget, setCancelApptTarget] = useState<Appointment | null>(null)
  const [cancelApptBusy, setCancelApptBusy] = useState(false)
  const [rescheduleTarget, setRescheduleTarget] = useState<Appointment | null>(null)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [rescheduleTime, setRescheduleTime] = useState('')
  const [rescheduleVisitType, setRescheduleVisitType] = useState('')
  const [rescheduleProviderId, setRescheduleProviderId] = useState('')
  const [rescheduleBusy, setRescheduleBusy] = useState(false)
  const [waitlistTarget, setWaitlistTarget] = useState<Appointment | null>(null)
  const [waitlistState, setWaitlistState] = useState('NC')
  const [waitlistBusy, setWaitlistBusy] = useState(false)
  const [waitlistError, setWaitlistError] = useState<string | null>(null)
  const [doneSubmitting, setDoneSubmitting] = useState(false)
  const [eligibility, setEligibility] = useState<Record<string, { loading: boolean; data: any | null; error: string | null }>>({})
  const [notes, setNotes] = useState<Record<string, any>>({})
  const [childRecords, setChildRecords] = useState<Record<string, any>>({})
  const [vitals, setVitals] = useState<Record<string, any>>({})
  const [unlockingNote, setUnlockingNote] = useState<string | null>(null)
  const [editNote, setEditNote] = useState<{ apptId: string; section: 'dx' | 'cpt' } | null>(null)
  const [editDx, setEditDx] = useState<Array<{ code: string; name: string }>>([])
  const [editCpt, setEditCpt] = useState<Array<{ code: string; description: string; category: string; charge_amount: number; modifier?: string; ndc_code?: string | null; ndc_unit_count?: number | null }>>([])
  const [icdQuery, setIcdQuery] = useState('')
  const [icdResults, setIcdResults] = useState<Array<{ code: string; name: string }>>([])
  const [icdLoading, setIcdLoading] = useState(false)
  const [notePatching, setNotePatching] = useState(false)
  const [noteError, setNoteError] = useState<string | null>(null)
  const [feeSchedule, setFeeSchedule] = useState<any[]>([])
  const [cptPickerOpen, setCptPickerOpen] = useState(false)
  const [cptPickerTab, setCptPickerTab] = useState<'Procedure' | 'Non-Covered Services'>('Procedure')
  const [cptPickerSearch, setCptPickerSearch] = useState('')
  const icdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [noteModalAppt, setNoteModalAppt] = useState<Appointment | null>(null)
  const [noteModalChildId, setNoteModalChildId] = useState<string | null>(null)

  const [form, setForm] = useState({
    provider_id: '', visit_type: 'In-home sick visit',
    zip: '', zone: '', address: '', city: '', state: '',
    patientName: '', dob: '', gender: '',
    phone: '', email: '',
    // Clinical + insurance — required for NEW patient adds per
    // feedback_all_patient_info_required_and_displayed.md
    allergies: '', currentMedications: '', medicalHistory: '',
    preferredPharmacy: '', pcp: '', vaccinationStatus: '',
    selfPay: false as boolean,
    insurancePayer: '', insuranceMemberId: '', insuranceGroup: '',
    subscriberName: '', subscriberDob: '', subscriberGender: '', subscriberRelationship: 'Child',
    scheduled_time: '09:00', scheduled_date: format(new Date(), 'yyyy-MM-dd'),
    symptoms: '',
  })
  const [patientSearch, setPatientSearch] = useState('')
  const [patientResults, setPatientResults] = useState<any[]>([])
  const [patientSearching, setPatientSearching] = useState(false)
  const [selectedPatient, setSelectedPatient] = useState<any | null>(null)
  const patientSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Pediatric new-patient intake — identical state shape as the parent portal.
  const [newChild, setNewChild] = useState<ChildEntry>(emptyChild())
  const newChildLookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function updateNewChildField(field: keyof ChildEntry, value: string | boolean | number | null) {
    setNewChild(prev => {
      const next = { ...prev, [field]: value } as ChildEntry
      if (field === 'first_name' || field === 'last_name' || field === 'date_of_birth') {
        next.match = null; next.matchDismissed = false; next.matchConfirmed = false
        if (next.first_name.trim() && next.last_name.trim() && next.date_of_birth) {
          if (newChildLookupTimer.current) clearTimeout(newChildLookupTimer.current)
          newChildLookupTimer.current = setTimeout(async () => {
            try {
              const m = await lookupChild(next.first_name.trim(), next.last_name.trim(), next.date_of_birth)
              setNewChild(p => ({ ...p, match: m ?? null, matchDismissed: false, matchConfirmed: false }))
            } catch { /* non-fatal */ }
          }, 600)
        }
      }
      return next
    })
  }

  function onPatientSearchChange(q: string) {
    setPatientSearch(q)
    setSelectedPatient(null)
    if (patientSearchTimer.current) clearTimeout(patientSearchTimer.current)
    if (!q.trim()) { setPatientResults([]); return }
    patientSearchTimer.current = setTimeout(async () => {
      setPatientSearching(true)
      const results = await searchChildren(q).catch(() => [])
      setPatientResults(results)
      setPatientSearching(false)
    }, 300)
  }

  function selectPatient(child: any) {
    setSelectedPatient(child)
    setPatientSearch('')
    setPatientResults([])
    const dob = child.date_of_birth
      ? String(child.date_of_birth instanceof Date ? child.date_of_birth.toISOString() : child.date_of_birth).split('T')[0]
      : ''
    const zip = child.parent_zip || child.family_zip || ''
    const address = [child.parent_address, child.parent_city].filter(Boolean).join(', ')
    setForm(f => ({
      ...f,
      patientName: [child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label || '',
      dob,
      gender: child.gender || '',
      phone: child.parent_phone || child.family_phone || '',
      email: child.family_email || '',
      address,
      zip,
      zone: zip ? (zipToZone[zip] || '') : '',
    }))
  }

  useEffect(() => {
    getProviders().then(data => setProviders((data ?? []) as Provider[])).catch(() => {})
    const rangeParams = { start: format(new Date(), 'yyyy-MM-dd'), end: format(addDays(new Date(), 13), 'yyyy-MM-dd') }
    getOnCallSchedule(rangeParams)
      .then(rows => {
        const map: typeof onCallEntries = {}
        for (const r of rows) map[`${r.date}::${r.state}`] = r
        setOnCallEntries(map)
      }).catch(() => {})
    getCmaSchedule(rangeParams).then(setCmaSchedule).catch(() => {})
  }, [])

  async function saveOnCall(date: string, state: string, providerId: string) {
    const key = `${date}::${state}`
    setOnCallSaving(key)
    try {
      if (providerId) {
        const row = await setOnCallProvider(date, state, providerId)
        const p = providers.find(x => x.id === providerId)
        setOnCallEntries(prev => ({ ...prev, [key]: { ...row, provider_name: p?.name ?? '', initials: p?.initials ?? '', avatar_color: p?.avatar_color ?? '', avatar_text_color: p?.avatar_text_color ?? '' } }))
      } else {
        await setOnCallProvider(date, state, null)
        setOnCallEntries(prev => { const n = { ...prev }; delete n[key]; return n })
      }
    } catch { /* silent */ }
    setOnCallSaving(null)
  }

  async function fetchAppointments() {
    setLoading(true)
    const params: Record<string, string> = { scheduled_date: filterDate }
    if (filterProvider) params.provider_id = filterProvider
    const data = await getAppointments(params).catch(() => [])
    setAppointments(((data ?? []) as Appointment[]).filter((a: Appointment) => a.status !== 'cancelled'))
    setLoading(false)
  }

  async function fetchWeek() {
    setLoading(true)
    const weekStart = startOfWeek(parseISO(filterDate), { weekStartsOn: 0 })
    const weekEnd   = addDays(weekStart, 6)
    const gte = format(weekStart, 'yyyy-MM-dd')
    const lte = format(weekEnd, 'yyyy-MM-dd')
    const apptParams: Record<string, string> = { date_gte: gte, date_lte: lte }
    const blockParams: Record<string, string> = { date_gte: gte, date_lte: lte }
    if (filterProvider) { apptParams.provider_id = filterProvider; blockParams.provider_id = filterProvider }
    const [appts, blks] = await Promise.all([
      getAppointments(apptParams).catch(() => []),
      getScheduleBlocks(blockParams).catch(() => []),
    ])
    setWeekAppts((appts ?? []) as any[])
    const filteredBlks = ((blks ?? []) as any[]).filter(b => !b.reason || !String(b.reason).startsWith('appt:'))
    setWeekBlocks(filteredBlks)
    const childIds = Array.from(new Set(((appts ?? []) as any[]).map(a => a.child_id).filter(Boolean))) as string[]
    if (childIds.length) {
      const rows = await getChildrenByIds(childIds).catch(() => [] as any[])
      const map: Record<string, string> = {}
      for (const c of rows ?? []) map[c.id] = `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || 'Patient'
      setWeekChildNames(map)
    } else {
      setWeekChildNames({})
    }
    setLoading(false)
  }

  useEffect(() => {
    if (viewMode === 'week') fetchWeek()
    else fetchAppointments()
  }, [filterDate, filterProvider, viewMode])

  async function runEligibilityCheck(apptId: string) {
    setEligibility(prev => ({ ...prev, [apptId]: { loading: true, data: null, error: null } }))
    try {
      const data = await checkEligibility(apptId)
      setEligibility(prev => ({ ...prev, [apptId]: { loading: false, data: data ?? null, error: null } }))
    } catch (err: any) {
      setEligibility(prev => ({ ...prev, [apptId]: { loading: false, data: null, error: err.message || 'Eligibility check failed.' } }))
    }
  }

  async function unlockNote(apptId: string) {
    const n = notes[apptId]
    if (!n?.id) return
    setUnlockingNote(apptId)
    try {
      const updated = await updateEncounterNote(n.id, { is_signed: false })
      setNotes(prev => ({ ...prev, [apptId]: updated }))
    } catch (err: any) {
      alert(err.message || 'Failed to unlock note')
    }
    setUnlockingNote(null)
  }

  function startEditDx(apptId: string) {
    const n = notes[apptId]
    setEditDx(Array.isArray(n?.diagnoses) ? n.diagnoses.map((d: any) => ({ code: d.code, name: d.name ?? d.description ?? '' })) : [])
    setIcdQuery('')
    setIcdResults([])
    setEditNote({ apptId, section: 'dx' })
  }

  function startEditCpt(apptId: string) {
    const n = notes[apptId]
    setEditCpt(Array.isArray(n?.cpt_codes) ? n.cpt_codes.map((c: any) => ({ ...c })) : [])
    setEditNote({ apptId, section: 'cpt' })
    setCptPickerOpen(false)
    setCptPickerSearch('')
    if (feeSchedule.length === 0) getFeeSchedule().then(setFeeSchedule).catch(() => {})
  }

  function searchIcd(q: string) {
    setIcdQuery(q)
    if (icdTimer.current) clearTimeout(icdTimer.current)
    if (!q.trim()) { setIcdResults([]); return }
    setIcdLoading(true)
    icdTimer.current = setTimeout(async () => {
      try {
        const url = `https://clinicaltables.nlm.nih.gov/api/icd10cm/v3/search?sf=code,name&terms=${encodeURIComponent(q)}&maxList=8`
        const data = await fetch(url).then(r => r.json())
        const items: [string, string][] = (data[3] ?? []).map((row: string[]) => [row[0], row[1]])
        setIcdResults(filterBlockedIcdResults(items.map(([code, name]) => ({ code, name }))))
      } catch { setIcdResults([]) }
      setIcdLoading(false)
    }, 300)
  }

  async function saveNoteEdit() {
    setNoteError(null)
    if (!editNote) { setNoteError('No edit session — please click Edit again.'); return }
    const apptId = editNote.apptId
    const n = notes[apptId]
    if (!n?.id) { setNoteError('Note not loaded — please collapse and re-expand this appointment.'); return }
    setNotePatching(true)
    try {
      const body = editNote.section === 'dx' ? { diagnoses: editDx } : { cpt_codes: editCpt }
      const updated = await patchEncounterNote(n.id, body)
      setNotes(prev => ({ ...prev, [apptId]: updated }))
      setEditNote(null)
    } catch (err: any) {
      setNoteError(err.message || 'Failed to save')
    }
    setNotePatching(false)
  }

  async function submitDone() {
    if (!doneTarget) return
    setDoneSubmitting(true)
    const instructions = doneInstructions.trim() || null
    try {
      // Mark done + save after-visit instructions. Wrapped 2026-12-07
      // silent-failure sweep — previously a 500 on any of these awaits
      // left the done-visit modal spinning and the appointment stuck as
      // upcoming, while the admin thought the visit had been marked done.
      await updateAppointment(doneTarget.id, { status: 'done' })
      if (instructions) {
        await updateAppointment(doneTarget.id, { after_visit_instructions: instructions })
      }
      if (instructions && doneTarget.charm_appointment_id) {
        await updateBookingRequest(doneTarget.charm_appointment_id, { after_visit_instructions: instructions })
      }
      // Post-visit email — soft-fail. The visit status is already done
      // at this point so the appointment doesn't need to roll back.
      try {
        await invokeNotifications({ type: 'post_visit_email', appointmentId: doneTarget.id })
      } catch (e: any) {
        alert(`Visit marked done but the after-visit email didn't send: ${e?.message ?? 'unknown error'}. Please resend it manually.`)
      }
      setAppointments(prev => prev.map(a => a.id === doneTarget!.id ? { ...a, status: 'done' } : a))
      setDoneTarget(null)
      setDoneInstructions('')
    } catch (e: any) {
      alert(`Couldn't mark the visit done: ${e?.message ?? 'unknown error'}. Please try again.`)
    } finally {
      setDoneSubmitting(false)
    }
  }

  async function confirmCancelAppt() {
    if (!cancelApptTarget) return
    setCancelApptBusy(true)
    try {
      // Wrapped 2026-12-07 — previously a 500 on the cancel would still
      // remove the appointment from the UI while it stayed upcoming in
      // the DB, and the family would still show up expecting the visit.
      await updateAppointment(cancelApptTarget.id, { status: 'cancelled' })
      setAppointments(prev => prev.filter(a => a.id !== cancelApptTarget!.id))
      invokeNotifications({ type: 'appointment_cancelled', appointmentId: cancelApptTarget.id }).catch(() => {})
      if (cancelApptTarget.zone) {
        invokeNotifications({
          type: 'slot_opened',
          providerId: cancelApptTarget.provider_id,
          zone: cancelApptTarget.zone,
          visitType: cancelApptTarget.visit_type,
          date: cancelApptTarget.scheduled_date,
          time: cancelApptTarget.scheduled_time,
        }).catch(() => {})
      }
      setCancelApptTarget(null)
    } catch (e: any) {
      alert(`Couldn't cancel the appointment: ${e?.message ?? 'unknown error'}. Please try again.`)
    } finally {
      setCancelApptBusy(false)
    }
  }

  async function confirmReschedule() {
    if (!rescheduleTarget || !rescheduleDate || !rescheduleTime) return
    setRescheduleBusy(true)
    try {
      const updated = await updateAppointment(rescheduleTarget.id, {
        visit_type: rescheduleVisitType,
        provider_id: rescheduleProviderId,
        scheduled_date: rescheduleDate,
        scheduled_time: rescheduleTime,
      })
      setAppointments(prev => prev.map(a => a.id === rescheduleTarget.id ? { ...a, ...updated } : a))
      invokeNotifications({
        type: 'appointment_rescheduled',
        appointmentId: rescheduleTarget.id,
        oldProviderId: rescheduleProviderId !== rescheduleTarget.provider_id ? rescheduleTarget.provider_id : undefined,
      }).catch(() => {})
      setRescheduleTarget(null)
    } catch (e: any) {
      alert(e.message ?? 'Failed to reschedule')
    } finally {
      setRescheduleBusy(false)
    }
  }

  async function moveToWaitlist() {
    if (!waitlistTarget) return
    setWaitlistBusy(true)
    setWaitlistError(null)
    try {
      const noteMap: Record<string, string> = {}
      ;(waitlistTarget.notes || '').split('|').forEach((part: string) => {
        const colon = part.indexOf(':')
        if (colon > 0) noteMap[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
      })
      const KEY_TO_LABEL: Record<string, string> = {
        PATIENT: 'Patient', DOB: 'DOB', GENDER: 'Gender',
        PARENTPHONE: 'Phone', PARENTEMAIL: 'Email',
        ALLERGY: 'Allergies', MEDS: 'Medications', PMH: 'PMH',
        PCP: 'PCP', PHARMACY: 'Pharmacy',
        INSURANCE: 'Insurance', MEMBERID: 'Member ID', GROUPNUM: 'Group #',
      }
      const noteParts: string[] = []
      for (const [key, label] of Object.entries(KEY_TO_LABEL)) {
        if (noteMap[key]) noteParts.push(`${label}: ${noteMap[key]}`)
      }
      if (noteMap.ADDR) noteParts.push(`Address: ${noteMap.ADDR}`)

      await createWaitlistEntry({
        visit_type: waitlistTarget.visit_type,
        zip: noteMap.ZIP || null,
        state: waitlistState || null,
        complaint: noteMap.CC || null,
        notes: noteParts.join(' | ') || null,
      })
      await updateAppointment(waitlistTarget.id, { status: 'cancelled' })
      setAppointments(prev => prev.filter(a => a.id !== waitlistTarget!.id))
      setWaitlistTarget(null)
    } catch (e: any) {
      setWaitlistError(e?.message ?? 'Failed to move to waitlist')
    } finally {
      setWaitlistBusy(false)
    }
  }

  async function addAppointment() {
    // Require full REQUIRED_CHILD_FIELDS for a NEW patient. Existing
    // patients skip this — admin can fast-book without re-entering intake.
    // Pediatric practices validate via the shared ChildIntakeForm so admin
    // + parent portal enforce the same rules (Sara 2026-12-07).
    if (!selectedPatient?.id && isPediatric) {
      const hasAny = newChild.first_name.trim() || newChild.last_name.trim() || newChild.date_of_birth
      if (hasAny) {
        const missing = childIsComplete(newChild)
        if (missing) { alert(`${missing} is required for a new patient.`); return }
        const contactMissing =
          !form.phone?.trim() ? 'Phone'
          : !form.email?.trim() ? 'Email'
          : !form.address?.trim() ? 'Visit address'
          : !form.city?.trim() ? 'City'
          : !form.state ? 'State'
          : !form.zip?.trim() ? 'Zip'
          : null
        if (contactMissing) { alert(`${contactMissing} is required for a new patient.`); return }
      }
    } else if (!selectedPatient?.id && form.patientName) {
      const missing =
        !form.dob ? 'Date of birth'
        : !form.gender ? 'Sex'
        : !form.phone?.trim() ? 'Phone'
        : !form.email?.trim() ? 'Email'
        : !form.address?.trim() ? 'Address'
        : !form.city?.trim() ? 'City'
        : !form.state ? 'State'
        : !form.zip?.trim() ? 'Zip'
        : !form.allergies?.trim() ? 'Allergies (enter "NKDA" if none)'
        : !form.currentMedications?.trim() ? 'Current medications (enter "None" if none)'
        : !form.medicalHistory?.trim() ? 'Medical history (enter "None" if none)'
        : !form.preferredPharmacy?.trim() ? 'Preferred pharmacy'
        : !form.pcp?.trim() ? 'PCP'
        : !form.vaccinationStatus ? 'Vaccination status'
        : (!form.selfPay && !form.insurancePayer?.trim()) ? 'Insurance provider'
        : (!form.selfPay && !form.insuranceMemberId?.trim()) ? 'Member ID'
        : (!form.selfPay && !form.insuranceGroup?.trim()) ? 'Group #'
        : (!form.selfPay && !form.subscriberName?.trim()) ? 'Subscriber name'
        : (!form.selfPay && !form.subscriberDob) ? 'Subscriber DOB'
        : (!form.selfPay && !form.subscriberGender) ? 'Subscriber sex'
        : null
      if (missing) { alert(`${missing} is required for a new patient.`); return }
    }

    // Structured patient data saves via createChild/updateChild — no
    // more KEY:value dumps into appointment.notes.
    // See feedback_no_branches_on_entry_origin.md.
    const noteParts: string[] = []
    if (form.symptoms.trim()) noteParts.push(`Symptoms: ${form.symptoms.trim()}`)

    // Resolve child_id BEFORE creating the appointment so the schedule card
    // can pull the full Patient / Clinical / Insurance blocks from the child
    // record — no more relying on a display-side name-search fallback that
    // could pick the wrong kid if two share a first + last name.
    let resolvedChildId: string | null = selectedPatient?.id ?? null
    try {
      if (selectedPatient?.id) {
        // Await + surface: if patient info save fails, abort the appointment
        // creation rather than silently drop the update.
        await apiFetch(`/api/children/${selectedPatient.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            parent_phone:   form.phone   || null,
            parent_email:   form.email   || null,
            parent_address: form.address || null,
            parent_zip:     form.zip     || null,
          }),
        })
      } else if (isPediatric && (newChild.first_name.trim() || newChild.last_name.trim())) {
        // Pediatric new-patient path — shared payload builder so admin
        // and parent portal create identical chart shapes.
        const payload = buildChildCreatePayload(newChild, {
          phone:   form.phone.trim(),
          email:   form.email.trim() || null,
          address: form.address.trim(),
          city:    form.city.trim(),
          state:   form.state.trim(),
          zip:     form.zip.trim(),
        })
        const created = await providerCreateChild(payload)
        if (created?.id) resolvedChildId = created.id
      } else if (form.patientName) {
        // Legacy non-pediatric path.
        const [firstName, ...rest] = form.patientName.trim().split(' ')
        const created = await apiFetch<any>('/api/children', {
          method: 'POST',
          body: JSON.stringify({
            first_name:     firstName      || null,
            last_name:      rest.join(' ') || null,
            date_of_birth:  form.dob       || null,
            gender:         form.gender    || null,
            parent_phone:   form.phone     || null,
            parent_email:   form.email     || null,
            parent_address: form.address   || null,
            parent_city:    form.city      || null,
            parent_state:   form.state     || null,
            parent_zip:     form.zip       || null,
            allergies:            form.allergies || null,
            current_medications:  form.currentMedications || null,
            medical_history:      form.medicalHistory || null,
            preferred_pharmacy:   form.preferredPharmacy || null,
            pcp:                  form.pcp || null,
            vaccination_status:   form.vaccinationStatus || null,
            insurance_provider:                form.selfPay ? 'Self-pay' : (form.insurancePayer    || null),
            insurance_member_id:               form.selfPay ? null : (form.insuranceMemberId || null),
            insurance_group_number:            form.selfPay ? null : (form.insuranceGroup    || null),
            insurance_subscriber_name:         form.selfPay ? null : (form.subscriberName   || null),
            insurance_subscriber_dob:          form.selfPay ? null : (form.subscriberDob    || null),
            insurance_subscriber_gender:       form.selfPay ? null : (form.subscriberGender || null),
            insurance_subscriber_relationship: form.selfPay ? null : (form.subscriberRelationship || null),
          }),
        })
        if (created?.id) resolvedChildId = created.id
      }
    } catch (e: any) {
      console.error('[AdminSchedule submitAdd] child save failed:', e)
      alert(`Couldn't save patient info: ${e?.message ?? 'unknown error'}. Appointment NOT created.`)
      return
    }

    // Pass the practice-configured duration so the server doesn't fall
    // back to its hardcoded VISIT_DURATIONS map (which caused
    // overlap-check misalignment).
    const visitDurMin = byType[form.visit_type]?.duration_minutes ?? null
    // Wrapped 2026-12-07 silent-failure sweep — previously a 500 on the
    // appointment create would bubble up uncaught; the modal would stay
    // open with no error text and the form wouldn't reset, leaving the
    // admin unsure whether the appointment had saved.
    try {
      await createAppointmentWithOverlapRetry(
        {
          provider_id: form.provider_id,
          visit_type: form.visit_type,
          zone: form.zone || form.address || 'Unspecified',
          scheduled_time: form.scheduled_time,
          scheduled_date: form.scheduled_date,
          status: 'upcoming',
          notes: noteParts.length ? noteParts.join('|') : null,
          duration_minutes: visitDurMin,
          ...(resolvedChildId ? { child_id: resolvedChildId } : {}),
        },
        msg => window.confirm(`${msg}\n\nOK to double-book this provider?`),
      )
    } catch (e: any) {
      alert(`Couldn't create the appointment: ${e?.message ?? 'unknown error'}. Please try again.`)
      return
    }

    setModalOpen(false)
    setNewChild(emptyChild())
    fetchAppointments()
    setForm(f => ({
      ...f,
      provider_id: '', zip: '', zone: '', address: '', city: '', state: '',
      patientName: '', dob: '', gender: '', phone: '', email: '',
      allergies: '', currentMedications: '', medicalHistory: '',
      preferredPharmacy: '', pcp: '', vaccinationStatus: '',
      selfPay: false,
      insurancePayer: '', insuranceMemberId: '', insuranceGroup: '',
      subscriberName: '', subscriberDob: '', subscriberGender: '', subscriberRelationship: 'Child',
    }))
    setPatientSearch(''); setPatientResults([]); setSelectedPatient(null)
  }

  const grouped = providers
    .filter(p => !filterProvider || p.id === filterProvider)
    .map(p => ({
      provider: p,
      appts: appointments.filter(a => a.provider_id === p.id),
    }))
    .filter(g => g.appts.length > 0)

  return (
    <div>
      <div className="bg-white border-b border-[#E8E8E4] px-6 py-4 flex items-center justify-between sticky top-0 z-10">
        <div className="font-display text-[18px] font-medium text-[#1A1A2E]">Schedule</div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5 bg-[#F1EFE8] rounded-lg p-0.5">
            <button onClick={() => setViewMode('day')}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors ${viewMode === 'day' ? 'bg-white text-[#1A1A2E] shadow-sm' : 'text-[#555] hover:text-[#1A1A2E]'}`}>
              Day
            </button>
            <button onClick={() => setViewMode('week')}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors ${viewMode === 'week' ? 'bg-white text-[#1A1A2E] shadow-sm' : 'text-[#555] hover:text-[#1A1A2E]'}`}>
              Week
            </button>
          </div>
          {viewMode === 'week' ? (
            <div className="flex items-center gap-1 bg-[#F1EFE8] rounded-lg px-1 py-1">
              <button onClick={() => setFilterDate(format(subDays(parseISO(filterDate), 7), 'yyyy-MM-dd'))}
                className="p-1 rounded hover:bg-white transition-colors">
                <ChevronLeft size={14} className="text-[#555]" />
              </button>
              <span className="text-[13px] font-medium text-[#1A1A2E] px-2 min-w-[160px] text-center">
                {`${format(startOfWeek(parseISO(filterDate), { weekStartsOn: 0 }), 'MMM d')} – ${format(addDays(startOfWeek(parseISO(filterDate), { weekStartsOn: 0 }), 6), 'MMM d')}`}
              </span>
              <button onClick={() => setFilterDate(format(addDays(parseISO(filterDate), 7), 'yyyy-MM-dd'))}
                className="p-1 rounded hover:bg-white transition-colors">
                <ChevronRight size={14} className="text-[#555]" />
              </button>
            </div>
          ) : (
            <input type="date" value={filterDate} onChange={e => setFilterDate(e.target.value)}
              className="text-[13px] px-3 py-1.5 border border-[#E8E8E4] rounded-lg font-sans" />
          )}
          <select value={filterProvider} onChange={e => setFilterProvider(e.target.value)}
            className="text-[13px] px-3 py-1.5 border border-[#E8E8E4] rounded-lg font-sans">
            <option value="">All providers</option>
            {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Button size="sm" onClick={() => setModalOpen(true)}><Plus size={13} /> Add appointment</Button>
        </div>
      </div>

      {/* ── On-call telemedicine schedule ──
          Only renders for practices that actually DO pairing: either
          they have CMAs on staff (CMA + telemedicine workflow) or
          they offer IV fluids (RN-run with NP tele screening). Sarah
          Cash (solo derm, no CMAs, no IV fluids) doesn't see this
          block at all. PHC sees it as before. Sara 2026-11-15.

          State iteration + labels are also derived from active
          provider states rather than hardcoded ['NC','SC'] — solo-
          state practices don't see empty "South Carolina" sections. */}
      {(providers.some(p => p.role === 'CMA') || !!settings.uses_iv_fluids) && (() => {
        const activeStates: ('NC' | 'SC')[] = []
        if (ncProviders.length > 0) activeStates.push('NC')
        if (scProviders.length > 0) activeStates.push('SC')
        if (activeStates.length === 0) return null
        const showStateHeaders = activeStates.length > 1
        return (
      <div className="px-6 py-5 border-b border-[#E8E8E4] space-y-5">
        <div className="flex items-center gap-2">
          <Phone size={14} className="text-[#7F77DD]" />
          <span className="text-[13px] font-semibold text-[#1A1A2E]">On-call telemedicine schedule</span>
          <span className="text-[11px] text-[#1A1A2E]">— covers CMA + telemedicine and IV fluids telemedicine screening</span>
        </div>
        {activeStates.map(state => {
          const stateProviders = state === 'NC' ? ncProviders : scProviders
          return (
            <div key={state}>
              {showStateHeaders && (
                <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">{state === 'NC' ? 'North Carolina' : 'South Carolina'}</div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-7 gap-2">
                {onCallDays.map(date => {
                  const key = `${date}::${state}`
                  const entry = onCallEntries[key]
                  const label = format(new Date(date + 'T12:00:00'), 'EEE M/d')
                  const isSaving = onCallSaving === key
                  const dayCmas = (cmaSchedule[date] ?? []).filter((c: any) => (c.states ?? []).includes(state))
                  const noCma = dayCmas.length === 0
                  return (
                    <div key={date} className={`border rounded-lg p-2.5 ${noCma ? 'bg-[#FAFAF8] border-[#E8E8E4]' : 'bg-white border-[#E8E8E4]'}`}>
                      <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-1.5">{label}</div>
                      {/* CMA working hours */}
                      {noCma ? (
                        <div className="text-[10px] text-[#CCC] italic mb-1.5">No CMA scheduled</div>
                      ) : (
                        <div className="mb-1.5 space-y-0.5">
                          {dayCmas.map((c: any) => (
                            <div key={c.provider_id} className="flex items-center gap-1">
                              <div className="w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-medium flex-shrink-0"
                                style={{ background: c.avatar_color, color: c.avatar_text_color }}>
                                {c.initials}
                              </div>
                              <span className="text-[10px] text-[#555] truncate">{c.name.split(' ')[0]} {t(c.start_time)}–{t(c.end_time)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <select
                        value={entry?.provider_id ?? ''}
                        disabled={isSaving || stateProviders.length === 0 || noCma}
                        onChange={e => saveOnCall(date, state, e.target.value)}
                        className="w-full text-[11px] px-1.5 py-1 border border-[#E8E8E4] rounded bg-white outline-none focus:border-[#7F77DD] disabled:opacity-50">
                        <option value="">{noCma ? 'N/A' : 'Unassigned'}</option>
                        {stateProviders.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </div>
                  )
                })}
              </div>
              {stateProviders.length === 0 && (
                <p className="text-[12px] text-[#1A1A2E] mt-1">No providers with {state} license on file.</p>
              )}
            </div>
          )
        })}
      </div>
        )
      })()}

      <div className="p-6 space-y-6">
        {viewMode === 'week' && (
          <WeekBlockView
            weekStartDate={startOfWeek(parseISO(filterDate), { weekStartsOn: 0 })}
            appointments={weekAppts}
            blocks={weekBlocks}
            providers={providers}
            showProviderColors={true}
            singleProviderId={filterProvider || undefined}
            childNameById={weekChildNames}
            onSelectAppointment={id => {
              const a = weekAppts.find(x => x.id === id)
              if (a) {
                setViewMode('day')
                setFilterDate(a.scheduled_date.slice(0, 10))
                setExpanded(id)
              }
            }}
          />
        )}
        {viewMode === 'day' && !loading && grouped.length === 0 && (
          <div className="text-center py-16 text-[#1A1A2E] text-[14px]">No appointments for this date.</div>
        )}
        {viewMode === 'day' && grouped.map(({ provider, appts }) => (
          <div key={provider.id}>
            <div className="flex items-center gap-2 mb-2">
              <div className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-medium flex-shrink-0"
                style={{ background: provider.avatar_color, color: provider.avatar_text_color }}>
                {provider.initials}
              </div>
              <span className="text-[13px] font-medium text-[#1A1A2E]">{provider.name}</span>
              <Badge variant="gray">{appts.length} appt{appts.length !== 1 ? 's' : ''}</Badge>
            </div>
            <div className="space-y-1.5 ml-9">
              {appts.map(appt => {
                const vt = byType[appt.visit_type]
                const isExpanded = expanded === appt.id
                return (
                  <div key={appt.id}
                    className={`border rounded-lg overflow-hidden cursor-pointer transition-all ${isExpanded ? 'border-[#7F77DD]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}
                    onClick={() => {
                      const next = isExpanded ? null : appt.id
                      setExpanded(next)
                      if (next) {
                        if (!(next in notes)) {
                          getEncounterNote({ appointment_id: next })
                            .then(n => setNotes(prev => ({ ...prev, [next]: n ?? false })))
                            .catch(() => setNotes(prev => ({ ...prev, [next]: false })))
                          getVitals({ appointment_id: next })
                            .then(v => setVitals(prev => ({ ...prev, [next]: v ?? false })))
                            .catch(() => setVitals(prev => ({ ...prev, [next]: false })))
                        }
                        if (!(appt.id in childRecords)) {
                          if (appt.child_id) {
                            apiFetch<any[]>(`/api/children?ids=${appt.child_id}`)
                              .then(rows => { if (rows?.[0]) setChildRecords(prev => ({ ...prev, [appt.id]: rows[0] })) })
                              .catch(() => {})
                          } else {
                            // Legacy waitlist-accepted appointments have no
                            // child_id link. Match by PATIENT name + phone/DOB
                            // from notes. Display-only lookup — no DB writes.
                            const noteBits: Record<string, string> = {}
                            ;(appt.notes || '').split('|').forEach((part: string) => {
                              const colon = part.indexOf(':')
                              if (colon > 0) noteBits[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
                            })
                            const patientName = noteBits.PATIENT
                            const notePhone = (noteBits.PARENTPHONE || '').replace(/\D/g, '')
                            const noteDob = noteBits.DOB
                            if (patientName) {
                              apiFetch<any[]>(`/api/children?search=${encodeURIComponent(patientName)}`)
                                .then(rows => {
                                  if (!rows?.length) return
                                  const scored = rows.map((c: any) => {
                                    const cPhone = String(c.parent_phone || c.family_phone || '').replace(/\D/g, '')
                                    const cDob = c.date_of_birth ? String(c.date_of_birth).split('T')[0] : ''
                                    let score = 0
                                    if (notePhone && cPhone && notePhone === cPhone) score += 2
                                    if (noteDob && cDob && noteDob === cDob) score += 1
                                    return { c, score }
                                  })
                                  scored.sort((a, b) => b.score - a.score)
                                  const best = scored[0]?.c
                                  if (best) setChildRecords(prev => ({ ...prev, [appt.id]: best }))
                                })
                                .catch(() => {})
                            }
                          }
                        }
                      }
                    }}>
                    <div className="flex items-center gap-3 px-4 py-2.5">
                      <span className="text-[12px] text-[#555] w-14 flex-shrink-0">{to12h(appt.scheduled_time)}</span>
                      <span className="font-display text-[14px] font-medium text-[#1A1A2E] flex-1">{displayVisitType(appt)}</span>
                      <span className="text-[12px] text-[#555] hidden sm:block">{appt.zone}{appt.duration_minutes && appt.duration_minutes > 60 ? ` · ${appt.duration_minutes} min` : ''}</span>
                      <Badge color={vt?.badge_color} textColor={vt?.badge_text_color}>{displayVisitType(appt) !== appt.visit_type ? displayVisitType(appt) : (vt?.badge_label || appt.visit_type)}</Badge>
                      {(appt as any).previously_seen_by_phc === false && <Badge variant="amber">New patient</Badge>}
                      {(appt as any).previously_seen_by_phc === true && <Badge variant="gray">Established</Badge>}
                      {appt.status === 'done' && <Badge variant="teal">Done</Badge>}
                      {appt.status !== 'cancelled' && appt.status !== 'done' && (
                        <PreVisitPreviewButton appointmentId={appt.id} />
                      )}
                      <ChevronDown size={13} className={`text-[#1A1A2E] transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                    </div>
                    {isExpanded && (
                      <div className="px-4 pb-4 border-t border-[#E8E8E4] pt-3" onClick={e => e.stopPropagation()}>
                        {(() => {
                          const noteMap: Record<string, string> = {}
                          ;(appt.notes || '').split('|').forEach((part: string) => {
                            const colon = part.indexOf(':')
                            if (colon > 0) {
                              const k = part.slice(0, colon).trim()
                              const v = part.slice(colon + 1).trim()
                              if (!['Ref', 'ADDR', 'CHARGED_CENTS'].includes(k) && v) noteMap[k] = v
                            }
                          })
                          const addr = appt.notes?.split('|').find(p => p.startsWith('ADDR:'))?.replace('ADDR:', '').trim()
                          const child = childRecords[appt.id]

                          const name = [child?.first_name, child?.last_name].filter(Boolean).join(' ') || noteMap.PATIENT || ''
                          const familyName = child?.family_display_name || ''
                          const dob = child?.date_of_birth ? String(child.date_of_birth).split('T')[0] : (noteMap.DOB || '')
                          const sex = child?.gender || noteMap.GENDER || ''
                          const phone = child?.parent_phone || child?.family_phone || noteMap.PARENTPHONE || ''
                          const email = child?.parent_email || child?.family_email || noteMap.PARENTEMAIL || ''
                          const address = [child?.parent_address || child?.family_address_line1, child?.parent_city || child?.family_city].filter(Boolean).join(', ')
                          const cc = noteMap.CC || ''
                          const allergies = child?.allergies || noteMap.ALLERGY || ''
                          const meds = child?.current_medications || noteMap.MEDS || ''
                          const pmh = child?.medical_history || noteMap.PMH || ''
                          const vax = noteMap.VAX || ''
                          const pcp = child?.pcp || noteMap.PCP || ''
                          const pharmacy = child?.preferred_pharmacy || noteMap.PHARMACY || ''
                          const insurance = child?.insurance_provider || noteMap.INSURANCE || ''
                          const memberId = child?.insurance_member_id || noteMap.MEMBERID || ''
                          const groupNum = child?.insurance_group_number || noteMap.GROUPNUM || ''
                          const subscriber = child?.insurance_subscriber_name || noteMap.SUBSCRIBER || ''
                          const subscriberDob = child?.insurance_subscriber_dob ? String(child.insurance_subscriber_dob).split('T')[0] : (noteMap.SUBSCRIBERDOB || '')
                          const subscriberSex = child?.insurance_subscriber_gender || noteMap.SUBSCRIBERGENDER || ''
                          const cardFront = noteMap.CARDFRONT || ''
                          const cardBack = noteMap.CARDBACK || ''

                          const F = ({ label, value }: { label: string; value: string }) => value ? (
                            <div className="text-[13px]"><span className="text-[#1A1A2E] text-[11px] block">{label}</span>{value}</div>
                          ) : null

                          const hasAnyData = name || dob || phone || email || cc || allergies || insurance

                          // Partner-provider pill + IV fluids intake panel.
                          // Mirror of the same block in Today.tsx so admin
                          // sees exactly what the on-shift provider sees.
                          // Sara 2026-10-06.
                          const partner = (appt.notes || '').split('|').find((p: string) => p.startsWith('PARTNER:'))?.replace('PARTNER:', '').trim() ?? ''
                          const switchedFromIv = (appt.notes || '').split('|').find((p: string) => p.trim().startsWith('SWITCHED_FROM_IV:'))?.replace(/^.*?SWITCHED_FROM_IV:/, '').trim() ?? ''
                          const IV_FLUIDS_ALIASES = [
                            'In-home IV fluids',
                            'RN IV fluids',
                            'RN IV fluid visit — paired with MD/NP screening',
                            'RN in-home IV fluids administration',
                            'Video telemedicine screening for IV fluids',
                          ]
                          const isIvFluidsAppt = IV_FLUIDS_ALIASES.includes(String(appt.visit_type ?? ''))
                          const IV_INTAKE_FIELDS: Array<[string, string]> = [
                            ['Weight',          'Weight'],
                            ['Onset',           'Symptom onset'],
                            ['Symptoms',        'Symptoms'],
                            ['Fluid intake',    'Fluid intake'],
                            ['ORS tried',       'Oral rehydration tried'],
                            ['Last urination',  'Last urination'],
                            ['Diarrhea',        'Diarrhea'],
                            ['Vomiting',        'Vomiting'],
                            ['Activity',        'Activity level'],
                            ['Mouth dry',       'Mouth dryness'],
                            ['Tears',           'Tears when crying'],
                            ['Fever',           'Fever'],
                            ['Red flags',       'Red flags'],
                            ['Other conditions','Other conditions'],
                            ['Recent IV',       'Recent IV fluids'],
                            ['Available',       'Available times'],
                          ]
                          const ivFieldsPresent = isIvFluidsAppt && IV_INTAKE_FIELDS.some(([k]) => noteMap[k])

                          return (
                            <div className="mb-3 space-y-2">
                              {switchedFromIv && (
                                <div className="bg-[#FEE4E2] border border-[#D97373] rounded-lg px-3 py-2.5">
                                  <div className="text-[11px] font-semibold text-[#791F1F] uppercase tracking-wider mb-1">Originally booked as IV fluids</div>
                                  <div className="text-[13px] text-[#791F1F] leading-relaxed">{switchedFromIv}</div>
                                </div>
                              )}
                              {partner && (
                                <div className="bg-[#FEF3E8] border border-[#F9C784] rounded-lg px-3 py-2.5 flex items-center gap-2">
                                  <span className="text-[11px] font-semibold text-[#633806] uppercase tracking-wider flex-shrink-0">Partner provider</span>
                                  <span className="text-[13px] font-medium text-[#633806]">{partner}</span>
                                </div>
                              )}
                              {ivFieldsPresent && (
                                <div className="bg-[#E6F1FB] border border-[#A3C4E8] rounded-lg p-3 space-y-1.5">
                                  <div className="text-[10px] font-semibold text-[#0C447C] uppercase tracking-wider mb-2">IV fluids intake (parent-submitted)</div>
                                  {IV_INTAKE_FIELDS.map(([key, label]) => noteMap[key] ? (
                                    <div key={key} className="text-[13px]">
                                      <span className="text-[#1A1A2E] text-[11px] block">{label}</span>
                                      <span className="text-[#0C447C]">{noteMap[key]}</span>
                                    </div>
                                  ) : null)}
                                </div>
                              )}
                              {(name || familyName || dob || sex || phone || email || address) && (
                                <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-1.5">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Patient</div>
                                    {appt.child_id && (
                                      <a href={`/admin/chart/${appt.child_id}`} target="_blank" rel="noreferrer"
                                         onClick={e => e.stopPropagation()}
                                         title="Open the patient's full chart in a new tab"
                                         className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border border-[#7F77DD] bg-white text-[#7F77DD] hover:bg-[#EEEDFE]">
                                        <FileText size={10} /> Open chart
                                      </a>
                                    )}
                                  </div>
                                  {name && <div className="text-[13px]"><span className="text-[#1A1A2E] text-[11px] block">Name</span><span className="inline-flex items-center gap-2 flex-wrap"><strong>{name}</strong><ChartNumberPill value={child?.chart_number} size="xs" /></span></div>}
                                  <F label="Family" value={familyName} />
                                  <F label="Date of birth" value={dob} />
                                  <F label="Sex" value={sex} />
                                  {phone && (
                                    <div className="text-[13px]">
                                      <span className="text-[#1A1A2E] text-[11px] block">Phone</span>
                                      <div className="flex items-center justify-between gap-2">
                                        <span>{phone}</span>
                                        <a href={`tel:${phone}`} onClick={e => e.stopPropagation()}
                                           className="px-2 py-0.5 rounded bg-[#7F77DD] text-white text-[11px] font-medium hover:bg-[#534AB7] transition-colors flex-shrink-0">Call</a>
                                      </div>
                                    </div>
                                  )}
                                  <F label="Email" value={email} />
                                  <F label="Address" value={address} />
                                </div>
                              )}
                              {Array.isArray((appt as any).sibling_children) && (appt as any).sibling_children.length > 0 && (
                                <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-3">
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">
                                    Siblings seen at this visit ({(appt as any).sibling_children.length})
                                  </div>
                                  {(appt as any).sibling_children.map((sib: any) => {
                                    const sibName = [sib.first_name, sib.last_name].filter(Boolean).join(' ').trim() || sib.display_label || 'Sibling'
                                    const sibDob = sib.date_of_birth ? new Date(sib.date_of_birth).toLocaleDateString() : null
                                    return (
                                      <div key={sib.id} className="bg-white border border-[#E8E8E4] rounded-lg p-3 space-y-1.5">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="inline-flex items-center gap-2 flex-wrap">
                                            <strong className="text-[13px]">{sibName}</strong>
                                            <ChartNumberPill value={sib.chart_number} size="xs" />
                                          </span>
                                          <a href={`/admin/chart/${sib.id}`} target="_blank" rel="noreferrer"
                                             onClick={e => e.stopPropagation()}
                                             title="Open this sibling's full chart in a new tab"
                                             className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border border-[#7F77DD] bg-white text-[#7F77DD] hover:bg-[#EEEDFE]">
                                            <FileText size={10} /> Open chart
                                          </a>
                                        </div>
                                        <F label="Date of birth" value={sibDob || ''} />
                                        <F label="Sex" value={sib.gender || ''} />
                                        <F label="Allergies" value={sib.allergies || ''} />
                                        <F label="Medications" value={sib.current_medications || ''} />
                                        <F label="Medical history / PMH" value={sib.medical_history || ''} />
                                        <F label="Vaccination status" value={sib.vaccination_status || ''} />
                                        <F label="PCP" value={sib.pcp || ''} />
                                        <F label="Preferred pharmacy" value={sib.preferred_pharmacy || ''} />
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                              {(cc || allergies || meds || pmh || vax || pcp || pharmacy) && (
                                <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-1.5">
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Clinical</div>
                                  <F label="Chief complaint" value={cc} />
                                  <F label="Allergies" value={allergies} />
                                  <F label="Medications" value={meds} />
                                  <F label="Medical history / PMH" value={pmh} />
                                  <F label="Vaccination status" value={vax} />
                                  <F label="PCP" value={pcp} />
                                  <F label="Preferred pharmacy" value={pharmacy} />
                                </div>
                              )}
                              {(insurance || memberId || groupNum || subscriber || subscriberDob || subscriberSex || cardFront || cardBack) && (
                                <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-1.5">
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Insurance</div>
                                  <F label="Insurance" value={insurance} />
                                  <F label="Member ID" value={memberId} />
                                  <F label="Group #" value={groupNum} />
                                  <F label="Subscriber name" value={subscriber} />
                                  <F label="Subscriber DOB" value={subscriberDob} />
                                  <F label="Subscriber sex" value={subscriberSex} />
                                  {(cardFront || cardBack) && (
                                    <div className="flex gap-2 mt-1 flex-wrap">
                                      {cardFront && <a href={cardFront} target="_blank" rel="noopener noreferrer"><img src={cardFront} alt="Insurance card front" className="max-h-28 rounded border border-[#E8E8E4] object-contain" /></a>}
                                      {cardBack && <a href={cardBack} target="_blank" rel="noopener noreferrer"><img src={cardBack} alt="Insurance card back" className="max-h-28 rounded border border-[#E8E8E4] object-contain" /></a>}
                                    </div>
                                  )}
                                </div>
                              )}
                              {!hasAnyData && (
                                <div className="p-3 bg-[#EEEDFE] border border-[#AFA9EC] rounded-lg text-[12px] text-[#3C3489]">
                                  No intake data on file for this appointment.
                                </div>
                              )}
                              <div className="grid grid-cols-2 gap-2">
                                <div className="bg-[#F6F5FF] rounded-lg p-2.5">
                                  <div className="text-[10px] font-medium text-[#3C3489] uppercase tracking-wider mb-1">Visit type</div>
                                  <div className="text-[13px] text-[#1A1A2E]">{displayVisitType(appt)}</div>
                                </div>
                                <div className="bg-[#F6F5FF] rounded-lg p-2.5">
                                  <div className="text-[10px] font-medium text-[#3C3489] uppercase tracking-wider mb-1">Zone</div>
                                  <div className="text-[13px] text-[#1A1A2E]">{appt.zone}</div>
                                </div>
                                {(() => { const z = (appt.notes || '').split('|').find(p => p.trim().startsWith('ZIP:'))?.replace(/^ZIP:/, '').trim(); return z ? (
                                  <div className="bg-[#F6F5FF] rounded-lg p-2.5">
                                    <div className="text-[10px] font-medium text-[#3C3489] uppercase tracking-wider mb-1">Zip</div>
                                    <div className="text-[13px] text-[#1A1A2E]">{z}</div>
                                  </div>
                                ) : null })()}
                                {addr && (
                                  <div className="col-span-2 bg-[#F6F5FF] rounded-lg p-2.5">
                                    <div className="text-[10px] font-medium text-[#3C3489] uppercase tracking-wider mb-1">Visit address</div>
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="text-[13px] text-[#1A1A2E]">{addr}</div>
                                      <a href={`https://maps.google.com/maps?daddr=${encodeURIComponent(addr)}`}
                                        target="_blank" rel="noopener noreferrer"
                                        onClick={e => e.stopPropagation()}
                                        className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#7F77DD] text-white text-[11px] font-medium hover:bg-[#534AB7] transition-colors flex-shrink-0">
                                        <Navigation size={11} /> Navigate
                                      </a>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          )
                        })()}
                        {/* Encounter note */}
                        <div className="mt-3 border border-[#E8E8E4] rounded-lg overflow-hidden">
                          <div className="flex items-center gap-2 px-3 py-2 bg-[#FAFAF8] border-b border-[#E8E8E4]">
                            <FileText size={13} className="text-[#7F77DD]" />
                            <span className="text-[11px] font-semibold text-[#555] uppercase tracking-wider">Encounter Note</span>
                            <button
                              onClick={() => { setNoteModalChildId(appt.child_id ?? null); setNoteModalAppt(appt) }}
                              className="text-[11px] font-medium px-2 py-0.5 rounded border border-[#7F77DD] text-[#7F77DD] hover:bg-[#EEEDFE] transition-colors">
                              {notes[appt.id] ? 'Edit note' : 'Add note'}
                            </button>
                            <div className="ml-auto flex items-center gap-2">
                              {notes[appt.id]?.is_signed && (
                                <span className="text-[10px] font-semibold text-[#085041] bg-[#E1F5EE] px-2 py-0.5 rounded-full">Signed</span>
                              )}
                              {notes[appt.id]?.co_signed_at && (
                                <span
                                  className="text-[10px] font-semibold text-[#31447A] bg-[#EEF1F8] px-2 py-0.5 rounded-full"
                                  title={`Co-signed by ${notes[appt.id]?.co_signed_by_name ?? 'supervising physician'}`}
                                >
                                  Co-signed
                                </span>
                              )}
                              {notes[appt.id] && (
                                <button
                                  onClick={() => unlockNote(appt.id)}
                                  disabled={unlockingNote === appt.id}
                                  className="text-[11px] font-medium px-2 py-0.5 rounded border border-[#7F77DD] text-[#7F77DD] hover:bg-[#EEEDFE] transition-colors disabled:opacity-50">
                                  {unlockingNote === appt.id ? 'Unlocking…' : 'Unlock note'}
                                </button>
                              )}
                            </div>
                          </div>
                          {!(appt.id in notes) ? (
                            <div className="px-3 py-2 text-[12px] text-[#1A1A2E]">Loading…</div>
                          ) : !notes[appt.id] ? (
                            <button
                              onClick={() => { setNoteModalChildId(appt.child_id ?? null); setNoteModalAppt(appt) }}
                              className="w-full px-3 py-3 text-left text-[12px] text-[#7F77DD] font-medium hover:bg-[#EEEDFE] transition-colors">
                              + Add encounter note
                            </button>
                          ) : (() => {
                            const n = notes[appt.id]
                            const v = vitals[appt.id]
                            const vitalItems = v ? [
                              v.temperature_f   != null && `Temp ${v.temperature_f}°F`,
                              v.heart_rate       != null && `HR ${v.heart_rate}`,
                              v.respiratory_rate != null && `RR ${v.respiratory_rate}`,
                              v.oxygen_saturation!= null && `O₂ ${v.oxygen_saturation}%`,
                              v.weight_lbs       != null && `Wt ${v.weight_lbs} lbs`,
                              v.height_in        != null && `Ht ${v.height_in} in`,
                              v.systolic_bp      != null && v.diastolic_bp != null && `BP ${v.systolic_bp}/${v.diastolic_bp}`,
                            ].filter(Boolean) : []
                            return (
                              <div className="px-3 py-3 space-y-3 text-[12px]">
                                {!n.is_signed && (
                                  <div className="flex items-center gap-2 px-2.5 py-2 bg-[#FEF9EC] border border-[#FAC775] rounded-lg text-[11px] text-[#92520A] font-medium">
                                    Draft — unlocked for editing. Edit diagnoses and CPT codes below, then the provider can re-sign.
                                  </div>
                                )}
                                {n.chief_complaint && (
                                  <div>
                                    <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider mb-0.5">Chief Complaint</div>
                                    <div className="text-[#1A1A2E]">{n.chief_complaint}</div>
                                  </div>
                                )}
                                {vitalItems.length > 0 && (
                                  <div>
                                    <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider mb-1">Vitals</div>
                                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[#555]">{vitalItems.map((s, i) => <span key={i}>{s as string}</span>)}</div>
                                  </div>
                                )}
                                {n.subjective && (
                                  <div>
                                    <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider mb-0.5">Subjective (HPI)</div>
                                    <div className="text-[#555] whitespace-pre-wrap">{n.subjective}</div>
                                  </div>
                                )}
                                {n.objective && (
                                  <div>
                                    <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider mb-0.5">Objective / Physical Exam</div>
                                    <div className="text-[#555] whitespace-pre-wrap">{n.objective}</div>
                                  </div>
                                )}
                                {/* Diagnoses */}
                                {(editNote?.apptId === appt.id && editNote.section === 'dx') ? (
                                  <div className="border border-[#7F77DD] rounded-lg p-3 space-y-2.5 bg-[#FAFAF8]">
                                    <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Edit ICD-10 Diagnoses</div>
                                    <div className="space-y-1.5">
                                      {editDx.map((d, i) => (
                                        <div key={i} className="flex items-center gap-2">
                                          <span className="font-mono text-[#7F77DD] font-medium text-[12px] w-20 flex-shrink-0">{d.code}</span>
                                          <span className="text-[#555] text-[12px] flex-1">{d.name}</span>
                                          <button onClick={() => setEditDx(prev => prev.filter((_, j) => j !== i))}
                                            className="text-[#1A1A2E] hover:text-[#c00] transition-colors flex-shrink-0">
                                            <X size={13} />
                                          </button>
                                        </div>
                                      ))}
                                    </div>
                                    <div className="relative">
                                      <div className="flex items-center gap-1.5 border border-[#E8E8E4] rounded-lg px-2.5 py-1.5 bg-white">
                                        <Search size={12} className="text-[#1A1A2E] flex-shrink-0" />
                                        <input autoFocus value={icdQuery} onChange={e => searchIcd(e.target.value)}
                                          placeholder="Search ICD-10 code or diagnosis name…"
                                          className="flex-1 text-[12px] outline-none bg-transparent placeholder:text-[#1A1A2E]" />
                                        {icdLoading && <span className="text-[10px] text-[#1A1A2E]">…</span>}
                                      </div>
                                      {icdResults.length > 0 && (
                                        <div className="absolute top-full left-0 right-0 z-20 bg-white border border-[#E8E8E4] rounded-lg shadow-lg mt-1 overflow-hidden">
                                          {icdResults.map(r => (
                                            <button key={r.code} onClick={() => {
                                              if (!editDx.find(d => d.code === r.code)) setEditDx(prev => [...prev, r])
                                              setIcdQuery(''); setIcdResults([])
                                            }} className="w-full text-left px-3 py-2 text-[12px] hover:bg-[#EEEDFE] transition-colors flex items-baseline gap-2">
                                              <span className="font-mono text-[#7F77DD] font-medium flex-shrink-0">{r.code}</span>
                                              <span className="text-[#555]">{r.name}</span>
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                    {noteError && editNote?.apptId === appt.id && editNote.section === 'dx' && (
                                      <div className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1">{noteError}</div>
                                    )}
                                    <div className="flex gap-2 pt-1">
                                      <Button size="xs" variant="secondary" onClick={() => { setEditNote(null); setNoteError(null) }}>Cancel</Button>
                                      <Button size="xs" loading={notePatching} onClick={saveNoteEdit}>Save diagnoses</Button>
                                    </div>
                                  </div>
                                ) : (
                                  <div>
                                    <div className="flex items-center justify-between mb-1">
                                      <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider">Diagnoses</div>
                                      <button onClick={() => startEditDx(appt.id)}
                                        className="flex items-center gap-1 text-[11px] text-[#7F77DD] hover:text-[#534AB7] transition-colors">
                                        <Pencil size={10} /> Edit
                                      </button>
                                    </div>
                                    {(n.diagnoses ?? []).length === 0 ? (
                                      <div className="text-[#1A1A2E] italic text-[12px]">No diagnoses recorded.</div>
                                    ) : (
                                      <div className="space-y-1">
                                        {n.diagnoses.map((d: any, i: number) => (
                                          <div key={i} className="flex items-baseline gap-2">
                                            <span className="font-mono text-[#7F77DD] font-medium">{d.code}</span>
                                            <span className="text-[#555]">{d.name ?? d.description}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                                {n.assessment && (
                                  <div>
                                    <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider mb-0.5">Assessment</div>
                                    <div className="text-[#555] whitespace-pre-wrap">{n.assessment}</div>
                                  </div>
                                )}
                                {n.plan && (
                                  <div>
                                    <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider mb-0.5">Plan</div>
                                    <div className="text-[#555] whitespace-pre-wrap">{n.plan}</div>
                                  </div>
                                )}
                                {/* CPT Codes */}
                                {(editNote?.apptId === appt.id && editNote.section === 'cpt') ? (
                                  <div className="border border-[#7F77DD] rounded-lg p-3 space-y-2 bg-[#FAFAF8]">
                                    <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Edit CPT Codes</div>
                                    <div className="space-y-2">
                                      {editCpt.map((c, i) => (
                                        <div key={i}>
                                        <div className="flex items-center gap-2">
                                          <span className="font-mono text-[#7F77DD] font-medium text-[12px] w-16 flex-shrink-0">{c.code}</span>
                                          <span className="text-[#555] text-[12px] flex-1 truncate min-w-0">{c.description}</span>
                                          <div className="flex items-center gap-1 flex-shrink-0">
                                            <label className="text-[10px] text-[#1A1A2E]">Mod:</label>
                                            <input value={c.modifier ?? ''} maxLength={4}
                                              onChange={e => setEditCpt(prev => prev.map((x, j) => j === i ? { ...x, modifier: e.target.value.toUpperCase() } : x))}
                                              placeholder="25"
                                              className="w-12 border border-[#E8E8E4] rounded px-1.5 py-0.5 text-[12px] font-mono uppercase outline-none focus:border-[#7F77DD]" />
                                          </div>
                                          <button onClick={() => setEditCpt(prev => prev.filter((_, j) => j !== i))}
                                            className="text-[#1A1A2E] hover:text-[#c00] transition-colors flex-shrink-0">
                                            <X size={13} />
                                          </button>
                                        </div>
                                        {c.ndc_code && (
                                          <div className="text-[10px] text-[#555] pl-[68px] mt-0.5">
                                            <span className="text-[#1A1A2E]">NDC:</span> <span className="font-mono">{c.ndc_code}</span>
                                          </div>
                                        )}
                                        </div>
                                      ))}
                                    </div>
                                    {/* Add code picker */}
                                    <div>
                                      <button
                                        onClick={() => setCptPickerOpen(o => !o)}
                                        className="flex items-center gap-1 text-[12px] text-[#7F77DD] font-medium hover:text-[#534AB7] transition-colors">
                                        <span className="text-base leading-none">+</span> Add procedure or fee
                                      </button>
                                      {cptPickerOpen && (
                                        <div className="mt-1.5 border border-[#E8E8E4] rounded-lg overflow-hidden bg-white">
                                          <div className="p-1.5 border-b border-[#F1EFE8]">
                                            <input autoFocus type="text" placeholder="Search by code or description…"
                                              value={cptPickerSearch}
                                              onChange={e => setCptPickerSearch(e.target.value)}
                                              className="w-full px-2.5 py-1 border border-[#E8E8E4] rounded-lg text-[12px] outline-none focus:border-[#7F77DD]" />
                                          </div>
                                          <div className="flex border-b border-[#F1EFE8]">
                                            {(['Procedure', 'Non-Covered Services'] as const).map(tab => (
                                              <button key={tab} onClick={() => setCptPickerTab(tab)}
                                                className={`flex-1 py-1.5 text-[11px] font-medium transition-colors ${cptPickerTab === tab ? 'text-[#7F77DD] border-b-2 border-[#7F77DD]' : 'text-[#1A1A2E]'}`}>
                                                {tab === 'Procedure' ? 'Insurance Procedures' : 'Convenience & Self-Pay'}
                                              </button>
                                            ))}
                                          </div>
                                          <div className="max-h-48 overflow-y-auto">
                                            {feeSchedule
                                              .filter(c => c.category === cptPickerTab)
                                              .filter(c => !cptPickerSearch || c.code.toLowerCase().includes(cptPickerSearch.toLowerCase()) || c.description.toLowerCase().includes(cptPickerSearch.toLowerCase()))
                                              .filter(c => !editCpt.find((x: any) => x.code === c.code))
                                              .map((c: any) => (
                                                <button key={c.code}
                                                  onClick={() => { setEditCpt(prev => [...prev, { ...c }]); setCptPickerOpen(false); setCptPickerSearch('') }}
                                                  className="w-full text-left px-3 py-2 hover:bg-[#FAFAF8] border-b border-[#F8F8F6] last:border-0 flex items-center justify-between gap-2 transition-colors">
                                                  <div className="flex items-center gap-2 min-w-0">
                                                    <span className="text-[11px] font-semibold text-[#7F77DD] flex-shrink-0">{c.code}</span>
                                                    <span className="text-[12px] text-[#1A1A2E] truncate">{c.description}</span>
                                                  </div>
                                                  <span className="text-[11px] font-medium text-[#555] flex-shrink-0">${parseFloat(c.charge_amount).toFixed(2)}</span>
                                                </button>
                                              ))}
                                            {feeSchedule.filter(c => c.category === cptPickerTab).filter(c => !cptPickerSearch || c.code.toLowerCase().includes(cptPickerSearch.toLowerCase()) || c.description.toLowerCase().includes(cptPickerSearch.toLowerCase())).filter(c => !editCpt.find((x: any) => x.code === c.code)).length === 0 && (
                                              <div className="px-3 py-2 text-[12px] text-[#1A1A2E]">No codes match.</div>
                                            )}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                    <p className="text-[10px] text-[#1A1A2E]">Enter 2-digit modifier codes (e.g. 25, 59, 26) without the dash.</p>
                                    {noteError && editNote?.apptId === appt.id && editNote.section === 'cpt' && (
                                      <div className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1">{noteError}</div>
                                    )}
                                    <div className="flex gap-2 pt-1">
                                      <Button size="xs" variant="secondary" onClick={() => { setEditNote(null); setNoteError(null) }}>Cancel</Button>
                                      <Button size="xs" loading={notePatching} onClick={saveNoteEdit}>Save CPT codes</Button>
                                    </div>
                                  </div>
                                ) : (
                                  <div>
                                    <div className="flex items-center justify-between mb-1">
                                      <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wider">CPT Codes & Charges</div>
                                      <button onClick={() => startEditCpt(appt.id)}
                                        className="flex items-center gap-1 text-[11px] text-[#7F77DD] hover:text-[#534AB7] transition-colors">
                                        <Pencil size={10} /> Edit
                                      </button>
                                    </div>
                                    {(n.cpt_codes ?? []).length === 0 ? (
                                      <div className="text-[#F59E0B] font-medium">No CPT codes on file — provider must unlock and re-sign note.</div>
                                    ) : (
                                      <div className="space-y-2">
                                        {n.cpt_codes.map((c: any, i: number) => (
                                          <div key={i} className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                                              <span className="font-mono text-[#7F77DD] font-medium flex-shrink-0">{c.code}</span>
                                              <span className="text-[#555] truncate">{c.description}</span>
                                              {c.category === 'Non-Covered Services' && (
                                                <span className="text-[10px] text-[#1A1A2E] italic flex-shrink-0">non-covered</span>
                                              )}
                                            </div>
                                            <div className="flex items-center gap-2 flex-shrink-0">
                                              <div className="flex items-center gap-1">
                                                <label className="text-[10px] text-[#1A1A2E] whitespace-nowrap">Mod:</label>
                                                <input
                                                  value={c.modifier ?? ''}
                                                  maxLength={3}
                                                  onChange={e => {
                                                    const val = e.target.value.toUpperCase()
                                                    setNotes(prev => ({
                                                      ...prev,
                                                      [appt.id]: {
                                                        ...prev[appt.id],
                                                        cpt_codes: prev[appt.id].cpt_codes.map((x: any, j: number) => j === i ? { ...x, modifier: val } : x)
                                                      }
                                                    }))
                                                  }}
                                                  onBlur={async () => {
                                                    const currentNote = notes[appt.id]
                                                    if (!currentNote?.id) return
                                                    try {
                                                      await patchEncounterNote(currentNote.id, { cpt_codes: currentNote.cpt_codes })
                                                    } catch (e: any) {
                                                      // Billing money bug — CPT codes MUST persist. Alert loudly.
                                                      alert(`Couldn't save CPT code changes: ${e?.message ?? 'unknown error'}. The chart still shows your edit but it did NOT save — please refresh and try again.`)
                                                    }
                                                  }}
                                                  placeholder="25"
                                                  className="w-12 border border-[#E8E8E4] rounded px-1.5 py-0.5 text-[12px] font-mono uppercase outline-none focus:border-[#7F77DD]"
                                                />
                                              </div>
                                              {c.code === 'J7613' && (
                                                <div className="flex items-center gap-1">
                                                  <input
                                                    type="number"
                                                    min={1}
                                                    value={c.units ?? 1}
                                                    onChange={e => {
                                                      const n = Math.max(1, parseInt(e.target.value, 10) || 1)
                                                      setNotes(prev => ({
                                                        ...prev,
                                                        [appt.id]: {
                                                          ...prev[appt.id],
                                                          cpt_codes: prev[appt.id].cpt_codes.map((x: any, j: number) => j === i ? { ...x, units: n } : x)
                                                        }
                                                      }))
                                                    }}
                                                    onBlur={async () => {
                                                      const currentNote = notes[appt.id]
                                                      if (!currentNote?.id) return
                                                      try {
                                                        await patchEncounterNote(currentNote.id, { cpt_codes: currentNote.cpt_codes })
                                                      } catch { /* silent */ }
                                                    }}
                                                    className="w-14 border border-[#E8E8E4] rounded px-1.5 py-0.5 text-[12px] outline-none focus:border-[#7F77DD]"
                                                  />
                                                  <label className="text-[10px] text-[#1A1A2E] whitespace-nowrap">units</label>
                                                </div>
                                              )}
                                              <span className="text-[#1A1A2E] font-medium">${(parseFloat(c.charge_amount ?? 0) * (parseInt(c.units, 10) || 1)).toFixed(2)}</span>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            )
                          })()}
                        </div>

                        {/* Insurance eligibility */}
                        <div className="mt-3">
                          <EligibilityCard
                            state={eligibility[appt.id]}
                            onCheck={() => runEligibilityCheck(appt.id)}
                          />
                        </div>

                        {appt.status !== 'cancelled' && (
                          <div className="flex gap-2 mt-3 flex-wrap">
                            {appt.status !== 'done' && (
                              <Button variant="teal" size="xs" onClick={() => { setDoneTarget(appt); setDoneInstructions('') }}>
                                <CheckCircle2 size={12} /> Mark complete
                              </Button>
                            )}
                            <Button variant="secondary" size="xs" onClick={() => { setRescheduleTarget(appt); setRescheduleDate(appt.scheduled_date); setRescheduleTime(appt.scheduled_time); setRescheduleVisitType(appt.visit_type); setRescheduleProviderId(appt.provider_id) }}>
                              Reschedule
                            </Button>
                            {appt.status !== 'done' && (
                              <Button variant="secondary" size="xs" onClick={() => { setWaitlistTarget(appt); setWaitlistState('NC'); setWaitlistError(null) }}>
                                Move to waitlist
                              </Button>
                            )}
                            {appt.status !== 'done' && (
                              <Button variant="danger" size="xs" onClick={() => setCancelApptTarget(appt)}>
                                <XCircle size={12} /> Cancel visit
                              </Button>
                            )}
                          </div>
                        )}
                        {appt.status === 'cancelled' && (
                          <div className="mt-3 text-[12px] text-[#991B1B] font-medium">Cancelled</div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {/* ── Mark complete modal ── */}
      {doneTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !doneSubmitting && setDoneTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-[#E1F5EE] flex items-center justify-center flex-shrink-0">
                <CheckCircle2 size={18} className="text-[#1D9E75]" />
              </div>
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Mark visit complete</h2>
            </div>
            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] mb-4 space-y-0.5">
              <div className="font-medium text-[#1A1A2E]">{doneTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">{doneTarget.zone}</div>
            </div>
            <div className="mb-4">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1.5">
                After-visit instructions <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span>
              </label>
              <textarea rows={4}
                placeholder="e.g. Rest and fluids for 48 hours. Recheck temperature in the morning. Call if fever returns above 102°F."
                value={doneInstructions}
                onChange={e => setDoneInstructions(e.target.value)}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#1D9E75] resize-none" />
              <p className="text-[11px] text-[#1A1A2E] mt-1">If provided, the family will see this in their app under past visits.</p>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setDoneTarget(null)} disabled={doneSubmitting}>Cancel</Button>
              <Button variant="teal" className="flex-1" loading={doneSubmitting} onClick={submitDone}>
                <CheckCircle2 size={14} /> Mark complete
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Cancel appointment modal ── */}
      {cancelApptTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !cancelApptBusy && setCancelApptTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-[#FDEDED] flex items-center justify-center flex-shrink-0">
                <XCircle size={18} className="text-[#991B1B]" />
              </div>
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Cancel this visit?</h2>
            </div>
            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] mb-4 space-y-0.5">
              <div className="font-medium text-[#1A1A2E]">{cancelApptTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">{safeFormatDate(cancelApptTarget.scheduled_date, 'EEEE, MMMM d')} at {cancelApptTarget.scheduled_time ? to12h(cancelApptTarget.scheduled_time) : 'Unknown time'}</div>
              {cancelApptTarget.zone && <div className="text-[#1A1A2E]">{cancelApptTarget.zone}</div>}
            </div>
            <p className="text-[13px] text-[#555] mb-4">The provider and family will be notified. Waitlist families in the same zone will be offered this slot.</p>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setCancelApptTarget(null)} disabled={cancelApptBusy}>Keep visit</Button>
              <Button variant="danger" className="flex-1" loading={cancelApptBusy} onClick={confirmCancelAppt}>Cancel visit</Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Reschedule modal ── */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !rescheduleBusy && setRescheduleTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-[#EEEDFE] flex items-center justify-center flex-shrink-0">
                <Pencil size={18} className="text-[#7F77DD]" />
              </div>
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Reschedule visit</h2>
            </div>
            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] mb-4 space-y-0.5">
              <div className="font-medium text-[#1A1A2E]">{rescheduleTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">Currently: {safeFormatDate(rescheduleTarget.scheduled_date, 'EEEE, MMMM d')} at {rescheduleTarget.scheduled_time ? to12h(rescheduleTarget.scheduled_time) : 'Unknown time'}</div>
            </div>
            <div className="space-y-3 mb-5">
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit type</label>
                <select value={rescheduleVisitType} onChange={e => setRescheduleVisitType(e.target.value)}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] bg-white outline-none focus:border-[#7F77DD]">
                  {visitTypes.map(vt => <option key={vt.id} value={vt.visit_type}>{vt.visit_type}</option>)}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Provider</label>
                <select value={rescheduleProviderId} onChange={e => setRescheduleProviderId(e.target.value)}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] bg-white outline-none focus:border-[#7F77DD]">
                  {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">New date</label>
                <input type="date" value={rescheduleDate} onChange={e => setRescheduleDate(e.target.value)}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD]" />
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">New time</label>
                <select value={rescheduleTime} onChange={e => setRescheduleTime(e.target.value)}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] bg-white outline-none focus:border-[#7F77DD]">
                  <option value="">Select time...</option>
                  {TIME_SLOTS.map(({ val, label }) => (
                    <option key={val} value={val}>{label}</option>
                  ))}
                </select>
              </div>
            </div>
            <p className="text-[12px] text-[#1A1A2E] mb-4">The provider and family will be notified of the changes.</p>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setRescheduleTarget(null)} disabled={rescheduleBusy}>Cancel</Button>
              <Button variant="teal" className="flex-1" loading={rescheduleBusy} onClick={confirmReschedule}
                disabled={!rescheduleDate || !rescheduleTime || !rescheduleVisitType || !rescheduleProviderId}>
                Save new time
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Move to waitlist modal ── */}
      {waitlistTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !waitlistBusy && setWaitlistTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-[#FEF3E8] flex items-center justify-center flex-shrink-0">
                <Navigation size={18} className="text-[#D97706]" />
              </div>
              <div>
                <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Move to waitlist</h2>
                <p className="text-[12px] text-[#1A1A2E]">Appointment will be cancelled and patient added to waitlist</p>
              </div>
            </div>
            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] mb-4 space-y-0.5">
              <div className="font-medium text-[#1A1A2E]">{waitlistTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">{safeFormatDate(waitlistTarget.scheduled_date, 'EEEE, MMMM d')} at {waitlistTarget.scheduled_time ? to12h(waitlistTarget.scheduled_time) : 'Unknown time'}</div>
              {(() => {
                const nm = waitlistTarget.notes?.split('|').find(p => p.startsWith('PATIENT:'))?.replace('PATIENT:', '').trim()
                return nm ? <div className="text-[#555]">Patient: <strong>{nm}</strong></div> : null
              })()}
            </div>
            <div className="mb-4">
              <label className="text-[11px] font-semibold text-[#555] uppercase tracking-wider block mb-1.5">State</label>
              <select value={waitlistState} onChange={e => setWaitlistState(e.target.value)}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] bg-white outline-none focus:border-[#7F77DD]">
                <option value="NC">North Carolina</option>
                <option value="SC">South Carolina</option>
                <option value="VA">Virginia</option>
              </select>
            </div>
            <p className="text-[12px] text-[#1A1A2E] mb-4">All providers licensed in {waitlistState} and all admins will be notified immediately.</p>
            {waitlistError && (
              <div className="text-[12px] text-[#DC2626] bg-[#FEE2E2] border border-[#FECACA] rounded-lg px-3 py-2 mb-3">{waitlistError}</div>
            )}
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setWaitlistTarget(null)} disabled={waitlistBusy}>Cancel</Button>
              <Button variant="danger" className="flex-1" loading={waitlistBusy} onClick={moveToWaitlist}>
                Move to waitlist
              </Button>
            </div>
          </div>
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Add appointment" size="lg">
        <div className="space-y-3">

          <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Provider</div>
          <div>
            <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Assigned provider</label>
            <select value={form.provider_id} onChange={e => setForm(f => ({ ...f, provider_id: e.target.value }))}
              className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans bg-white">
              <option value="">Select provider...</option>
              {(byType[form.visit_type]?.allowed_roles
                ? providers.filter(p => byType[form.visit_type].allowed_roles!.includes(p.role))
                : providers
              ).map(p => <option key={p.id} value={p.id}>{p.name} — {p.zones?.join(', ') || p.role}</option>)}
            </select>
            {byType[form.visit_type]?.allowed_roles && (
              <p className="text-[11px] text-[#888] mt-1">Only {byType[form.visit_type].allowed_roles!.join(' / ')} providers are eligible for this visit type.</p>
            )}
          </div>

          <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Patient information</div>

          {/* Patient search */}
          <div className="relative">
            <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Search existing patient</label>
            {selectedPatient ? (
              <div className="flex items-center justify-between px-3 py-2 border border-[#1D9E75] rounded-lg bg-[#F0FAF6]">
                <div>
                  <div className="text-[13px] font-medium text-[#1A1A2E] flex items-center gap-2 flex-wrap">
                    <span>{[selectedPatient.first_name, selectedPatient.last_name].filter(Boolean).join(' ') || selectedPatient.display_label}</span>
                    <ChartNumberPill value={selectedPatient.chart_number} size="xs" />
                  </div>
                  {selectedPatient.family_display_name && (
                    <div className="text-[11px] text-[#1A1A2E]">{selectedPatient.family_display_name}</div>
                  )}
                </div>
                <button onClick={() => { setSelectedPatient(null); setForm(f => ({ ...f, patientName: '', dob: '', gender: '', phone: '', email: '', address: '', zip: '', zone: '' })) }}
                  className="text-[11px] text-[#1A1A2E] hover:text-[#1A1A2E] ml-2">× Clear</button>
              </div>
            ) : (
              <>
                <input type="text" placeholder="Type a child's name…" value={patientSearch}
                  onChange={e => onPatientSearchChange(e.target.value)}
                  onBlur={() => setTimeout(() => setPatientResults([]), 150)}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD]" />
                {patientSearching && (
                  <div className="mt-1 px-3 py-1.5 text-[12px] text-[#1A1A2E]">Searching…</div>
                )}
                {!patientSearching && patientSearch.trim() && patientResults.length === 0 && (
                  <div className="mt-1 px-3 py-1.5 text-[12px] text-[#1A1A2E]">No patients found</div>
                )}
                {!patientSearching && patientResults.length > 0 && (
                  <div className="absolute z-20 w-full mt-1 bg-white border border-[#E8E8E4] rounded-xl shadow-lg max-h-48 overflow-y-auto">
                    {patientResults.map(child => (
                      <button key={child.id} type="button" onMouseDown={() => selectPatient(child)}
                        className="w-full text-left px-3 py-2.5 hover:bg-[#FAFAF8] border-b border-[#F1EFE8] last:border-0">
                        <div className="text-[13px] font-medium text-[#1A1A2E] flex items-center gap-2 flex-wrap">
                          <span>{[child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label}</span>
                          <ChartNumberPill value={child.chart_number} size="xs" />
                        </div>
                        <div className="text-[11px] text-[#1A1A2E]">
                          {child.family_display_name || child.family_email || ''}
                          {child.date_of_birth ? ` · DOB ${String(child.date_of_birth instanceof Date ? child.date_of_birth.toISOString() : child.date_of_birth).split('T')[0]}` : ''}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Pediatric new-patient path — shared <ChildIntakeForm />.
              Admin + parent portal collect identical fields here.
              Sara 2026-12-07. */}
          {isPediatric && !selectedPatient?.id ? (
            <>
              <ChildIntakeForm
                child={newChild}
                removable={false}
                uploadCard={providerUploadInsuranceCardPreChild}
                searchPharmacies={searchPharmacies}
                defaultZip={form.zip}
                defaultState={form.state}
                headerLabel="New patient"
                onField={updateNewChildField}
                onRemove={() => {}}
                onConfirmMatch={() => setNewChild(p => ({ ...p, matchConfirmed: true, matchDismissed: false }))}
                onDismissMatch={() => setNewChild(p => ({ ...p, matchDismissed: true, matchConfirmed: false }))}
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Phone *</label>
                  <input type="tel" placeholder="(704) 555-1234" value={form.phone}
                    onChange={e => setForm(f => ({ ...f, phone: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Email *</label>
                  <input type="email" placeholder="parent@email.com" value={form.email}
                    onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
                </div>
              </div>
            </>
          ) : (
          <>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Patient name</label>
              <input type="text" placeholder="First and last name" value={form.patientName}
                onChange={e => setForm(f => ({ ...f, patientName: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD]" />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Date of birth</label>
              <input type="text" placeholder="MM-DD-YYYY" value={form.dob}
                onChange={e => setForm(f => ({ ...f, dob: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Sex</label>
              <select value={form.gender} onChange={e => setForm(f => ({ ...f, gender: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans bg-white">
                <option value="">Select…</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Phone</label>
              <input type="tel" placeholder="(704) 555-1234" value={form.phone}
                onChange={e => setForm(f => ({ ...f, phone: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
            <div className="col-span-2">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Email</label>
              <input type="email" placeholder="parent@email.com" value={form.email}
                onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
          </div>

          {/* Clinical + Insurance — required for NEW patient adds only.
              Existing patients skip these fields (they already have them
              on their chart). Per feedback_all_patient_info_required_and_
              displayed.md — no more skeleton charts from admin add flows. */}
          {!selectedPatient?.id && form.patientName && (
            <>
              <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Medical (required for new patient)</div>
              <textarea rows={2} placeholder='Drug &amp; food allergies * — "NKDA" if none' value={form.allergies}
                onChange={e => setForm(f => ({ ...f, allergies: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none" />
              <textarea rows={2} placeholder='Current medications * — "None" if none' value={form.currentMedications}
                onChange={e => setForm(f => ({ ...f, currentMedications: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none" />
              <textarea rows={2} placeholder='Medical history * — "None" if no significant history' value={form.medicalHistory}
                onChange={e => setForm(f => ({ ...f, medicalHistory: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none" />
              <div className="grid grid-cols-2 gap-3">
                <input type="text" placeholder="Pharmacy *" value={form.preferredPharmacy}
                  onChange={e => setForm(f => ({ ...f, preferredPharmacy: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
                <input type="text" placeholder="PCP *" value={form.pcp}
                  onChange={e => setForm(f => ({ ...f, pcp: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
              </div>
              <select value={form.vaccinationStatus} onChange={e => setForm(f => ({ ...f, vaccinationStatus: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white">
                <option value="">Vaccination status *</option>
                <option value="fully_vaccinated">Fully vaccinated on schedule</option>
                <option value="delayed">Delayed / alternative schedule</option>
                <option value="unvaccinated">Not vaccinated</option>
              </select>

              <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Insurance</div>
              <label className="flex items-start gap-2 p-3 border border-[#E8E8E4] rounded-lg cursor-pointer hover:bg-[#FAFAF8]">
                <input type="checkbox" checked={form.selfPay}
                  onChange={e => setForm(f => ({ ...f, selfPay: e.target.checked }))} className="mt-0.5" />
                <div>
                  <div className="text-[13px] font-medium text-[#1A1A2E]">Self-pay (no insurance)</div>
                  <div className="text-[11px] text-[#1A1A2E]">Check if not filing insurance.</div>
                </div>
              </label>
              {!form.selfPay && (
                <>
                  <input type="text" placeholder="Insurance payer *" value={form.insurancePayer}
                    onChange={e => setForm(f => ({ ...f, insurancePayer: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
                  <div className="grid grid-cols-2 gap-3">
                    <input type="text" placeholder="Member ID *" value={form.insuranceMemberId}
                      onChange={e => setForm(f => ({ ...f, insuranceMemberId: e.target.value }))}
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
                    <input type="text" placeholder="Group # *" value={form.insuranceGroup}
                      onChange={e => setForm(f => ({ ...f, insuranceGroup: e.target.value }))}
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
                  </div>
                  <input type="text" placeholder="Subscriber name *" value={form.subscriberName}
                    onChange={e => setForm(f => ({ ...f, subscriberName: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
                  <div className="grid grid-cols-3 gap-3">
                    <input type="date" value={form.subscriberDob}
                      onChange={e => setForm(f => ({ ...f, subscriberDob: e.target.value }))}
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" title="Subscriber DOB *" />
                    <select value={form.subscriberGender} onChange={e => setForm(f => ({ ...f, subscriberGender: e.target.value }))}
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white">
                      <option value="">Subscriber sex *</option>
                      <option value="Male">Male</option>
                      <option value="Female">Female</option>
                    </select>
                    <select value={form.subscriberRelationship} onChange={e => setForm(f => ({ ...f, subscriberRelationship: e.target.value }))}
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white">
                      <option value="Self">Self</option>
                      <option value="Spouse">Spouse</option>
                      <option value="Child">Child</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                </>
              )}
            </>
          )}
          </>
          )}

          <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Appointment details</div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit type</label>
              <select value={form.visit_type} onChange={e => setForm(f => ({ ...f, visit_type: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans bg-white">
                {visitTypes.map(vt => <option key={vt.visit_type} value={vt.visit_type}>{vt.visit_type}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Date</label>
              <input type="date" value={form.scheduled_date} onChange={e => setForm(f => ({ ...f, scheduled_date: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
            <div className="col-span-2">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit address {(!selectedPatient?.id && form.patientName) && '*'}</label>
              <input type="text" placeholder="123 Main St" value={form.address}
                onChange={e => setForm(f => ({ ...f, address: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">City {(!selectedPatient?.id && form.patientName) && '*'}</label>
              <input type="text" placeholder="Charlotte" value={form.city}
                onChange={e => setForm(f => ({ ...f, city: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px]" />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">State {(!selectedPatient?.id && form.patientName) && '*'}</label>
              <select value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white">
                <option value="">Select</option>
                <option value="NC">NC</option>
                <option value="SC">SC</option>
                <option value="VA">VA</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Zip code {(!selectedPatient?.id && form.patientName) && '*'}</label>
              <input type="text" placeholder="28277" maxLength={5} value={form.zip}
                onChange={e => {
                  const zip = e.target.value
                  const detectedZone = zip.length === 5 ? (zipToZone[zip] || '') : ''
                  setForm(f => ({ ...f, zip, zone: detectedZone || f.zone }))
                }}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Zone {form.zip.length === 5 && zipToZone[form.zip] && <span className="text-[#1D9E75] normal-case font-normal">· auto-detected</span>}
              </label>
              <input type="text" placeholder="e.g. SouthPark" value={form.zone}
                onChange={e => setForm(f => ({ ...f, zone: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Time</label>
              <input type="time" value={form.scheduled_time} onChange={e => setForm(f => ({ ...f, scheduled_time: e.target.value }))}
                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans" />
            </div>
          </div>
        </div>
        <div className="mt-4">
          <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Current symptoms <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span></label>
          <textarea rows={2} value={form.symptoms}
            onChange={e => setForm(f => ({ ...f, symptoms: e.target.value }))}
            placeholder="e.g. Fever 102 since Sunday, sore throat, no cough"
            className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] resize-none" />
        </div>

        <div className="flex gap-2 mt-4">
          <Button variant="secondary" size="sm" onClick={() => setModalOpen(false)}>Cancel</Button>
          <Button size="sm" onClick={addAppointment} disabled={!form.provider_id || !form.zone}>Add appointment</Button>
        </div>
      </Modal>

      {noteModalAppt && (
        <EncounterNoteModal
          appointment={noteModalAppt}
          childId={noteModalChildId}
          providerId={noteModalAppt.provider_id}
          onClose={() => setNoteModalAppt(null)}
        />
      )}
    </div>
  )
}
