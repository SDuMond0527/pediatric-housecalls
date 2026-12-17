import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, Navigation, Plus, X, AlertTriangle, Ban, ChevronLeft, ChevronRight, CreditCard, FileText, Video, Phone, Pencil, Droplet, TestTube } from 'lucide-react'
import { PreVisitPreviewButton } from '../components/PreVisitPreview'
import { AgentChat } from '../components/AgentChat'
import { format, addDays, subDays, isToday, parseISO, startOfWeek } from 'date-fns'
import {
  getAppointments, createAppointmentWithOverlapRetry, updateAppointment,
  getScheduleBlocks, createScheduleBlock, deleteScheduleBlock,
  getProviders, updateBookingRequest, invokeNotifications,
  getBookingRequests, getChildrenByIds, invokeCharmDetails, searchChildren,
  chargeCard, apiFetch, getOnCallSchedule, getCmaSchedule, searchPharmacies,
  getEncounterNotes, draftAviFromNote,
  providerCreateChild, providerUploadInsuranceCardPreChild, lookupChild,
} from '../lib/api'
import {
  ChildIntakeForm,
  emptyChild,
  childIsComplete,
  buildChildCreatePayload,
  type ChildEntry,
} from '../components/ChildIntakeForm'
import { Sparkles, RefreshCw } from 'lucide-react'
import { PharmacyAutocomplete } from '../components/PharmacyAutocomplete'
import { EncounterNoteModal } from '../components/EncounterNoteModal'
import { RnIvOrderModal, type RnIvOrderContext } from '../components/RnIvOrderModal'
import { CmaOrderModal, type CmaOrderContext } from '../components/CmaOrderModal'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/PracticeSettingsContext'
import { Badge } from '../components/ui/Badge'
import { dailyAffirmation } from '../lib/affirmations'
import { Button } from '../components/ui/Button'
import { TIME_SLOTS } from '../lib/zipData'
import { usePracticeZones } from '../hooks/usePracticeZones'
import { usePracticeVisitTypes } from '../hooks/usePracticeVisitTypes'
import { displayVisitType } from '../lib/appointmentDisplay'
import { ChartNumberPill } from '../components/ChartNumberPill'
import { WeekBlockView } from '../components/WeekBlockView'
import type { Appointment } from '../types'

function to12h(time24: string): string {
  const [h, m] = time24.split(':').map(Number)
  if (isNaN(h) || isNaN(m)) return time24
  const ampm = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 || 12}:${m.toString().padStart(2, '0')} ${ampm}`
}

function t(time24: string): string {
  const [h, m] = time24.split(':').map(Number)
  if (isNaN(h)) return time24
  const ampm = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 || 12
  return m === 0 ? `${h12}${ampm}` : `${h12}:${m.toString().padStart(2, '0')}${ampm}`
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

const RESCHEDULE_SLOTS: string[] = []
for (let i = 0; i < 68; i++) {
  const totalMin = 6 * 60 + i * 15
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  const ampm = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 || 12
  RESCHEDULE_SLOTS.push(`${h12}:${m.toString().padStart(2, '0')} ${ampm}`)
}

function parseTime(raw: string): string {
  const s = raw.trim().toUpperCase()
  const match = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/)
  if (!match) return '00:00'
  let h = parseInt(match[1], 10)
  const mins = match[2] !== undefined ? parseInt(match[2], 10) : 0
  const period = match[3]
  if (period === 'PM' && h !== 12) h += 12
  else if (period === 'AM' && h === 12) h = 0
  return `${h.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`
}

interface ScheduleBlock {
  id: string
  provider_id: string
  start_date: string
  end_date: string
  start_time: string | null
  end_time: string | null
  all_day: boolean
  reason: string | null
  created_at: string
}

export function Today() {
  const { provider } = useAuth()
  const { settings } = useSettings()
  const { zipToZone } = usePracticeZones()
  const { visitTypes, byType } = usePracticeVisitTypes()
  // Dr. Cash (non-insurance, office-based) doesn't want the Insurance
  // section rendered at all — everyone is self-pay by definition — and
  // zones don't apply when visits aren't in-home. Sara 2026-11-16.
  const showInsuranceSection = settings.accepts_insurance !== false
  const showZone = settings.visits_are_in_home !== false
  // Pediatric practices use the shared <ChildIntakeForm /> for new-patient
  // intake so admin add-appointment collects the same fields as the parent
  // portal. Non-pediatric practices continue on the legacy ad-hoc form —
  // their add-appointment flow is scheduling-only. Sara 2026-12-07.
  const isPediatric = settings.uses_pediatric_patients !== false
  const [appts, setAppts] = useState<Appointment[]>([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [viewDate, setViewDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  // Day vs Week toggle. Week mode shows a Sun-Sat block view of the
  // provider's own schedule for the week containing viewDate. Sara 2026-09-28.
  const [viewMode, setViewMode] = useState<'day' | 'week'>('day')
  const [weekAppts, setWeekAppts] = useState<any[]>([])
  const [weekBlocks, setWeekBlocks] = useState<any[]>([])
  const [weekChildNames, setWeekChildNames] = useState<Record<string, string>>({})
  const [charmDetails, setCharmDetails] = useState<Record<string, any>>({})
  const [childRecords, setChildRecords] = useState<Record<string, any>>({})

  // Add appointment
  const [adding, setAdding] = useState(false)
  // Shared pediatric intake state — identical to parent-portal Add Child.
  // Only consulted when isPediatric AND no selectedPatient (new patient).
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
  const [addForm, setAddForm] = useState({
    visitType: 'In-home sick visit',
    zip: '', zone: '', address: '', city: '', state: '',
    patientName: '', dob: '', gender: '',
    phone: '', email: '',
    // Clinical — required for new patients per
    // feedback_all_patient_info_required_and_displayed.md
    allergies: '', currentMedications: '', medicalHistory: '',
    preferredPharmacy: '', preferredPharmacyId: null as number | null, pcp: '', vaccinationStatus: '',
    // Insurance — self-pay hides the rest
    selfPay: false as boolean,
    insurancePayer: '', insuranceMemberId: '', insuranceGroup: '',
    subscriberName: '', subscriberDob: '', subscriberGender: '', subscriberRelationship: 'Child',
    date: '', time: '', notes: '', symptoms: '',
  })
  const [addCustomTime, setAddCustomTime] = useState('')
  const [addSubmitting, setAddSubmitting] = useState(false)
  const [addSubmittingSkip, setAddSubmittingSkip] = useState(false)
  const [allProviders, setAllProviders] = useState<{ id: string; name: string }[]>([])
  const [addForProviderId, setAddForProviderId] = useState('')

  // Patient search
  const [patientSearch, setPatientSearch] = useState('')
  const [patientResults, setPatientResults] = useState<any[]>([])
  const [patientSearching, setPatientSearching] = useState(false)
  const [selectedPatient, setSelectedPatient] = useState<any | null>(null)
  const patientSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Edit appointment
  const [editTarget, setEditTarget] = useState<Appointment | null>(null)
  const [editVisitType, setEditVisitType] = useState('')
  const [editProviderId, setEditProviderId] = useState('')
  const [editDate, setEditDate] = useState('')
  const [editTime, setEditTime] = useState('')
  const [editTakenTimes, setEditTakenTimes] = useState<string[]>([])
  const [editLoadingSlots, setEditLoadingSlots] = useState(false)
  const [editSubmitting, setEditSubmitting] = useState(false)

  // Cancel appointment
  const [cancelTarget, setCancelTarget] = useState<Appointment | null>(null)
  const [cancelling, setCancelling] = useState(false)

  // Mark done
  const [doneTarget, setDoneTarget] = useState<Appointment | null>(null)
  const [doneInstructions, setDoneInstructions] = useState('')
  // AVI auto-draft state. States distinguish every path so a provider
  // staring at the modal can always tell what's happening or what went
  // wrong instead of silently seeing an empty textarea.
  const [aviState, setAviState] = useState<'idle' | 'looking' | 'no_note' | 'loading' | 'ready' | 'error'>('idle')
  const [aviError, setAviError] = useState<string | null>(null)
  const [aviNoteId, setAviNoteId] = useState<string | null>(null)
  const [doneSubmitting, setDoneSubmitting] = useState(false)

  // Charge card
  const [chargeTarget, setChargeTarget] = useState<Appointment | null>(null)
  const [chargeAmountStr, setChargeAmountStr] = useState('')
  const [chargeSubmitting, setChargeSubmitting] = useState(false)
  const [chargeError, setChargeError] = useState<string | null>(null)
  const [chargeSuccess, setChargeSuccess] = useState<{ amount: number; last4?: string } | null>(null)

  // Send note to parent
  const [noteTarget, setNoteTarget] = useState<Appointment | null>(null)
  const [noteText, setNoteText] = useState('')
  const [noteSending, setNoteSending] = useState(false)
  const [noteSent, setNoteSent] = useState(false)
  const [rnIvOpen, setRnIvOpen] = useState(false)
  const [rnIvCtx, setRnIvCtx] = useState<RnIvOrderContext | null>(null)
  const [rnIvOpening, setRnIvOpening] = useState(false)
  const [cmaOpen, setCmaOpen] = useState(false)
  const [cmaCtx, setCmaCtx] = useState<CmaOrderContext | null>(null)
  const [cmaOpening, setCmaOpening] = useState(false)
  const [orderToast, setOrderToast] = useState<string | null>(null)

  async function buildAppointmentOrderCtx(appt: Appointment): Promise<RnIvOrderContext> {
    let child: any = childRecords[appt.id]
    if (!child && appt.child_id) {
      const rows = await apiFetch<any[]>(`/api/children?ids=${appt.child_id}`).catch(() => [])
      child = rows?.[0] ?? {}
    }
    child = child ?? {}
    const address = [child.parent_address || child.family_address_line1, child.parent_city || child.family_city].filter(Boolean).join(', ') || null
    const noteBits: Record<string, string> = {}
    ;(appt.notes || '').split('|').forEach((p: string) => {
      const c = p.indexOf(':')
      if (c > 0) noteBits[p.slice(0, c).trim()] = p.slice(c + 1).trim()
    })
    return {
      patientFirstName: child.first_name || (noteBits.PATIENT?.split(' ')[0]) || 'Patient',
      patientLastName:  child.last_name  || (noteBits.PATIENT?.split(' ').slice(1).join(' ')) || '',
      patientDob:       child.date_of_birth ? String(child.date_of_birth).split('T')[0] : (noteBits.DOB || null),
      patientAddress:   address || noteBits.ADDR || null,
      familyPhone:      child.parent_phone || child.family_phone || noteBits.PARENTPHONE || null,
      familyEmail:      child.parent_email || child.family_email || noteBits.PARENTEMAIL || null,
      state:            child.parent_state || child.family_state || null,
      zone:             appt.zone || child.parent_zip || null,
      relatedAppointmentId: appt.id,
    }
  }

  async function openRnIvOrder(appt: Appointment) {
    setRnIvOpening(true)
    try {
      setRnIvCtx(await buildAppointmentOrderCtx(appt))
      setRnIvOpen(true)
    } finally {
      setRnIvOpening(false)
    }
  }

  async function openCmaOrder(appt: Appointment) {
    setCmaOpening(true)
    try {
      setCmaCtx(await buildAppointmentOrderCtx(appt))
      setCmaOpen(true)
    } finally {
      setCmaOpening(false)
    }
  }

  // Chart note (EMR)
  const [noteModalAppt, setNoteModalAppt] = useState<Appointment | null>(null)
  const [noteModalChildId, setNoteModalChildId] = useState<string | null>(null)

  async function submitCharge() {
    if (!chargeTarget || !chargeAmountStr) return
    const dollars = parseFloat(chargeAmountStr)
    if (isNaN(dollars) || dollars < 0.5) { setChargeError('Minimum charge is $0.50'); return }
    const amountCents = Math.round(dollars * 100)
    setChargeSubmitting(true)
    setChargeError(null)
    try {
      const result = await chargeCard(chargeTarget.id, amountCents)
      setChargeSuccess({ amount: amountCents, last4: result.last4 })
      setAppts(prev => prev.map(a => a.id === chargeTarget!.id
        ? { ...a, notes: (a.notes || '') + `|CHARGE_ID:${result.paymentId}|CHARGED_CENTS:${amountCents}` }
        : a
      ))
      setTimeout(() => { setChargeTarget(null); setChargeAmountStr(''); setChargeSuccess(null) }, 2500)
    } catch (e: any) {
      setChargeError(e.message ?? 'Payment failed')
    } finally {
      setChargeSubmitting(false)
    }
  }

  async function submitNote() {
    if (!noteTarget || !noteText.trim()) return
    setNoteSending(true)
    try {
      await invokeNotifications({ type: 'provider_note', appointmentId: noteTarget.id, message: noteText.trim() })
      setNoteSent(true)
      setTimeout(() => { setNoteTarget(null); setNoteText(''); setNoteSent(false) }, 1500)
    } finally {
      setNoteSending(false)
    }
  }

  async function openChartNote(appt: Appointment) {
    let childId: string | null = (appt as any).child_id ?? null
    if (!childId && appt.notes) {
      const refMatch = appt.notes.match(/Ref: (PUC-\d+)/)
      if (refMatch) {
        const bookings = await getBookingRequests({ reference_code: refMatch[1] }).catch(() => [] as any[])
        const booking = bookings?.[0]
        childId = booking?.child_ids?.[0] ?? null
      }
      // For manually-added appointments, look up patient by name
      if (!childId) {
        const patientMatch = appt.notes.match(/PATIENT:([^|]+)/)
        if (patientMatch) {
          const name = patientMatch[1].trim()
          const results = await searchChildren(name).catch(() => [] as any[])
          if (results?.length === 1) childId = results[0].id
          else if (results?.length > 1) {
            // If multiple matches, try to narrow by exact full name
            const exact = results.find((r: any) =>
              `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim().toLowerCase() === name.toLowerCase()
            )
            if (exact) childId = exact.id
          }
        }
      }
    }
    setNoteModalChildId(childId)
    setNoteModalAppt(appt)
  }

  function openEdit(appt: Appointment) {
    setEditTarget(appt)
    setEditVisitType(appt.visit_type)
    setEditProviderId(appt.provider_id)
    setEditDate(appt.scheduled_date)
    setEditTime(to12h(appt.scheduled_time))
    loadEditSlots(appt.provider_id, appt.scheduled_date, appt.id)
  }

  async function loadEditSlots(pId: string, date: string, excludeId: string) {
    if (!pId || !date) return
    setEditLoadingSlots(true)
    const data = await getAppointments({ provider_id: pId, scheduled_date: date }).catch(() => [])
    const taken = (data ?? [])
      .filter((a: any) => a.id !== excludeId && a.status !== 'cancelled')
      .map((a: any) => to12h(a.scheduled_time))
    setEditTakenTimes(taken)
    setEditLoadingSlots(false)
  }

  async function saveEdit() {
    if (!editTarget || !editProviderId || !editDate || !editTime) return
    setEditSubmitting(true)
    const [t, ampm] = editTime.split(' ')
    let [h, m] = t.split(':').map(Number)
    if (ampm === 'PM' && h !== 12) h += 12
    if (ampm === 'AM' && h === 12) h = 0
    const time24 = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`
    const providerChanged = editProviderId !== editTarget.provider_id
    try {
      await updateAppointment(editTarget.id, {
        visit_type: editVisitType,
        provider_id: editProviderId,
        scheduled_date: editDate,
        scheduled_time: time24,
      })
      invokeNotifications({
        type: 'appointment_rescheduled',
        appointmentId: editTarget.id,
        oldProviderId: providerChanged ? editTarget.provider_id : undefined,
      }).catch(() => {})
      setEditTarget(null)
      fetchAppts()
    } finally {
      setEditSubmitting(false)
    }
  }

  // On-call schedule
  const [onCallEntries, setOnCallEntries] = useState<Array<{ date: string; state: string; provider_name: string; initials: string; avatar_color: string; avatar_text_color: string; provider_id: string }>>([])
  const [cmaSchedule, setCmaSchedule] = useState<Record<string, any[]>>({})

  // Schedule blocks
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([])
  const [blocking, setBlocking] = useState(false)
  const [blockSubmitting, setBlockSubmitting] = useState(false)
  const [blockError, setBlockError] = useState<string | null>(null)
  const [blockForm, setBlockForm] = useState({
    mode: 'single' as 'single' | 'range',
    startDate: '',
    endDate: '',
    allDay: true,
    startTime: '',
    endTime: '',
    reason: '',
  })

  const today = format(new Date(), 'yyyy-MM-dd')

  async function fetchAppts() {
    if (!provider) return
    const data = await getAppointments({ provider_id: provider.id, scheduled_date: viewDate })
    // Hide cancelled appointments from the Today view so the schedule matches
    // AdminSchedule's behavior — cancelled visits shouldn't clutter the day.
    setAppts(((data ?? []) as Appointment[]).filter(a => a.status !== 'cancelled'))
    setLoading(false)
  }

  async function fetchWeek() {
    if (!provider) return
    const weekStart = startOfWeek(parseISO(viewDate), { weekStartsOn: 0 })
    const weekEnd   = addDays(weekStart, 6)
    const gte = format(weekStart, 'yyyy-MM-dd')
    const lte = format(weekEnd,   'yyyy-MM-dd')
    const [appts, blks] = await Promise.all([
      getAppointments({ provider_id: provider.id, date_gte: gte, date_lte: lte }).catch(() => []),
      getScheduleBlocks({ provider_id: provider.id, date_gte: gte, date_lte: lte }).catch(() => []),
    ])
    setWeekAppts((appts ?? []) as any[])
    const filteredBlks = ((blks ?? []) as any[]).filter(b => !b.reason || !String(b.reason).startsWith('appt:'))
    setWeekBlocks(filteredBlks)
    // Fetch child names for every appointment in one shot for label rendering.
    const childIds = Array.from(new Set(((appts ?? []) as any[]).map(a => a.child_id).filter(Boolean))) as string[]
    if (childIds.length) {
      const rows = await getChildrenByIds(childIds).catch(() => [] as any[])
      const map: Record<string, string> = {}
      for (const c of rows ?? []) {
        map[c.id] = `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || 'Patient'
      }
      setWeekChildNames(map)
    } else {
      setWeekChildNames({})
    }
    setLoading(false)
  }

  async function fetchBlocks() {
    if (!provider) return
    const data = await getScheduleBlocks({ provider_id: provider.id, date: viewDate })
    const filtered = (data ?? []).filter((b: any) => !b.reason || !String(b.reason).startsWith('appt:'))
    setBlocks(filtered as ScheduleBlock[])
  }

  useEffect(() => {
    if (viewMode === 'week') { fetchWeek() }
    else { fetchAppts(); fetchBlocks() }
    setExpanded(null); setCharmDetails({}); setChildRecords({})
  }, [provider, viewDate, viewMode])

  useEffect(() => {
    if (!provider) return
    getProviders({ exclude_admin: 'true' })
      .then((data) => setAllProviders((data ?? []) as { id: string; name: string }[]))
    const rangeParams = { start: format(new Date(), 'yyyy-MM-dd'), end: format(addDays(new Date(), 13), 'yyyy-MM-dd') }
    getOnCallSchedule(rangeParams).then(rows => setOnCallEntries((rows ?? []) as any[])).catch(() => {})
    getCmaSchedule(rangeParams).then(setCmaSchedule).catch(() => {})
  }, [provider])

  async function fetchCharmDetails(appt: Appointment) {
    if (charmDetails[appt.id]) return

    let charmPatientId = appt.charm_patient_id
    let charmAppointmentId = appt.charm_appointment_id

    // If no charm_patient_id stored, look it up via reference code in notes
    if (!charmPatientId && appt.notes) {
      const refMatch = appt.notes.match(/Ref: (PUC-\d+)/)
      if (refMatch) {
        const bookings = await getBookingRequests({ reference_code: refMatch[1] })
        const booking = bookings?.[0]
        if (booking?.child_ids?.length) {
          const kids = await getChildrenByIds([booking.child_ids[0]])
          const child = kids?.[0]
          charmPatientId = child?.charm_patient_id || null
          charmAppointmentId = booking.charm_appointment_id || null
        }
      }
    }

    if (!charmPatientId) {
      setCharmDetails(prev => ({ ...prev, [appt.id]: { notFound: true } }))
      return
    }

    const data = await invokeCharmDetails({ charm_patient_id: charmPatientId, charm_appointment_id: charmAppointmentId }).catch(() => null)
    if (data?.ok) setCharmDetails(prev => ({ ...prev, [appt.id]: data }))
    else setCharmDetails(prev => ({ ...prev, [appt.id]: { notFound: true } }))
  }

  // Auto-fire the AVI draft the moment the Mark-complete modal opens.
  // Every state transition is reflected in UI AND logged to the browser
  // console so Sara can open DevTools once and tell me what step failed
  // if it misbehaves. State transitions: idle → looking → (no_note |
  // loading) → (ready | error).
  useEffect(() => {
    if (!doneTarget) {
      setAviState('idle'); setAviError(null); setAviNoteId(null)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        setAviState('looking')
        console.log('[AVI] looking for encounter note', { appointment_id: doneTarget.id })
        const notes = await getEncounterNotes({ appointment_id: doneTarget.id })
        console.log('[AVI] notes response', notes)
        const note = (notes ?? [])[0]
        if (!note?.id) {
          console.log('[AVI] no note linked to this appointment — falling back to blank textarea')
          if (!cancelled) { setAviState('no_note'); setAviNoteId(null) }
          return
        }
        if (cancelled) return
        setAviNoteId(note.id)
        setAviState('loading')
        setAviError(null)
        console.log('[AVI] drafting via Claude', { note_id: note.id })
        const { text } = await draftAviFromNote(note.id)
        if (cancelled) return
        console.log('[AVI] draft ready', { length: text?.length ?? 0 })
        setDoneInstructions(text)
        setAviState('ready')
      } catch (e: any) {
        console.error('[AVI] failed', e)
        if (cancelled) return
        setAviError(e?.message ?? 'Draft service is unavailable right now.')
        setAviState('error')
      }
    })()
    return () => { cancelled = true }
  }, [doneTarget?.id])

  async function regenerateAvi() {
    if (!aviNoteId) return
    setAviState('loading')
    setAviError(null)
    try {
      const { text } = await draftAviFromNote(aviNoteId)
      setDoneInstructions(text)
      setAviState('ready')
    } catch (e: any) {
      setAviError(e?.message ?? 'Draft service is unavailable right now.')
      setAviState('error')
    }
  }

  async function submitDone() {
    if (!doneTarget) return
    setDoneSubmitting(true)
    const instructions = doneInstructions.trim() || null
    try {
      // Mark the appointment done + persist after-visit instructions.
      // Wrapped 2026-12-07 so a 500 can no longer leave the provider
      // thinking the visit was marked done while the appointment stays
      // upcoming in the DB (same silent-failure class as the
      // schedule_blocks bug found earlier today).
      await updateAppointment(doneTarget.id, { status: 'done', after_visit_instructions: instructions })
      if (instructions && doneTarget.charm_appointment_id) {
        await updateBookingRequest(doneTarget.charm_appointment_id, { after_visit_instructions: instructions })
      }
      // Post-visit email — soft-fail. Surface the error but don't block
      // the done-mark since the appointment status has already flipped.
      try {
        await invokeNotifications({ type: 'post_visit_email', appointmentId: doneTarget.id, instructions })
      } catch (e: any) {
        alert(`Visit marked done but the after-visit email didn't send: ${e?.message ?? 'unknown error'}. Please resend it manually.`)
      }
      setAppts(prev => prev.map(a => a.id === doneTarget!.id ? { ...a, status: 'done' } : a))
      setDoneTarget(null)
      setDoneInstructions('')
    } catch (e: any) {
      alert(`Couldn't mark the visit done: ${e?.message ?? 'unknown error'}. Please try again. If this keeps failing text Sara.`)
    } finally {
      setDoneSubmitting(false)
    }
  }

  function openAdd() {
    setAddForProviderId(provider?.id || '')
    setAddForm({
      visitType: 'In-home sick visit',
      zip: '', zone: '', address: '', city: '', state: '',
      patientName: '', dob: '', gender: '',
      phone: '', email: '',
      allergies: '', currentMedications: '', medicalHistory: '',
      preferredPharmacy: '', preferredPharmacyId: null as number | null, pcp: '', vaccinationStatus: '',
      selfPay: false,
      insurancePayer: '', insuranceMemberId: '', insuranceGroup: '',
      subscriberName: '', subscriberDob: '', subscriberGender: '', subscriberRelationship: 'Child',
      date: viewDate, time: '', notes: '', symptoms: '',
    })
    setAddCustomTime('')
    setPatientSearch('')
    setPatientResults([])
    setSelectedPatient(null)
    setAdding(true)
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
      ? (child.date_of_birth instanceof Date ? child.date_of_birth.toISOString() : String(child.date_of_birth)).split('T')[0]
      : ''
    const zip = child.family_zip || ''
    setAddForm(f => ({
      ...f,
      patientName: [child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label || '',
      dob,
      gender: child.gender || '',
      phone: child.family_phone || '',
      email: child.family_email || '',
      address: child.family_address || '',
      zip,
      zone: zip ? (zipToZone[zip] || '') : '',
    }))
  }

  async function submitAdd(skipNotification = false) {
    const effectiveTime = addForm.time === '__custom__' ? addCustomTime : addForm.time
    if (!provider || !addForm.date || !effectiveTime || !addForm.visitType) return

    // If we're creating a NEW patient (no selected match), require the
    // full REQUIRED_CHILD_FIELDS set — no more skeleton charts from
    // provider add-appointment. Pediatric practices validate via the
    // shared ChildIntakeForm so admin + parent portal enforce the same
    // rules (Sara 2026-12-07). Non-pediatric practices fall through to
    // the legacy inline validation below.
    // feedback_all_patient_info_required_and_displayed.md.
    if (!selectedPatient?.id && isPediatric) {
      const hasAny = newChild.first_name.trim() || newChild.last_name.trim() || newChild.date_of_birth
      if (hasAny) {
        const missing = childIsComplete(newChild)
        if (missing) { alert(`${missing} is required for a new patient.`); return }
        const contactMissing =
          !addForm.phone?.trim() ? 'Phone'
          : !addForm.email?.trim() ? 'Email'
          : !addForm.address?.trim() ? 'Visit address'
          : !addForm.city?.trim() ? 'City'
          : !addForm.state ? 'State'
          : !addForm.zip?.trim() ? 'Zip'
          : null
        if (contactMissing) { alert(`${contactMissing} is required for a new patient.`); return }
      }
    } else if (!selectedPatient?.id && addForm.patientName) {
      const missing =
        !addForm.dob ? 'Date of birth'
        : !addForm.gender ? 'Sex'
        : !addForm.phone?.trim() ? 'Phone'
        : !addForm.email?.trim() ? 'Email'
        : !addForm.address?.trim() ? 'Address'
        : !addForm.city?.trim() ? 'City'
        : !addForm.state ? 'State'
        : !addForm.zip?.trim() ? 'Zip'
        : !addForm.allergies?.trim() ? 'Allergies (enter "NKDA" if none)'
        : !addForm.currentMedications?.trim() ? 'Current medications (enter "None" if none)'
        : !addForm.medicalHistory?.trim() ? 'Medical history (enter "None" if none)'
        : !addForm.preferredPharmacy?.trim() ? 'Preferred pharmacy'
        : !addForm.pcp?.trim() ? 'PCP'
        : !addForm.vaccinationStatus ? 'Vaccination status'
        : (!addForm.selfPay && !addForm.insurancePayer?.trim()) ? 'Insurance provider'
        : (!addForm.selfPay && !addForm.insuranceMemberId?.trim()) ? 'Member ID'
        : (!addForm.selfPay && !addForm.insuranceGroup?.trim()) ? 'Group #'
        : (!addForm.selfPay && !addForm.subscriberName?.trim()) ? 'Subscriber name'
        : (!addForm.selfPay && !addForm.subscriberDob) ? 'Subscriber DOB'
        : (!addForm.selfPay && !addForm.subscriberGender) ? 'Subscriber sex'
        : null
      if (missing) { alert(`${missing} is required for a new patient.`); return }
    }
    if (skipNotification) setAddSubmittingSkip(true); else setAddSubmitting(true)

    const time24 = parseTime(effectiveTime)

    // Only free-form notes go here. All structured fields (patient name,
    // DOB, phone, address, insurance, subscriber, etc.) save to the
    // child record via createChild/updateChild above — no more duplicated
    // KEY:value dumps into appointment.notes that could drift from truth.
    // See feedback_no_branches_on_entry_origin.md.
    const noteParts: string[] = []
    if (addForm.symptoms.trim()) noteParts.push(`Symptoms: ${addForm.symptoms.trim()}`)
    if (addForm.notes) noteParts.push(addForm.notes)

    const providerId = addForProviderId || provider.id
    const assignedProvider = allProviders.find(p => p.id === providerId)

    // Resolve child_id BEFORE creating the appointment so Today.tsx / AdminSchedule
    // can fetch the child record and display the full Patient / Clinical / Insurance
    // blocks. If the provider linked an existing patient we use their id; otherwise
    // we create the child row first (with full profile data) and use the returned id.
    let resolvedChildId: string | null = selectedPatient?.id ?? null
    try {
      if (selectedPatient?.id) {
        // Update the existing child with any new profile info the
        // provider typed. Awaited + surfaced so a save failure aborts
        // the appointment creation rather than silently drop data.
        await apiFetch(`/api/children/${selectedPatient.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            parent_phone:   addForm.phone   || null,
            parent_email:   addForm.email   || null,
            parent_address: addForm.address || null,
            parent_zip:     addForm.zip     || null,
          }),
        })
      } else if (isPediatric && (newChild.first_name.trim() || newChild.last_name.trim())) {
        // Pediatric new-patient path — use the shared payload builder so
        // admin + parent portal create identical chart shapes.
        const payload = buildChildCreatePayload(newChild, {
          phone:   addForm.phone.trim(),
          email:   addForm.email.trim() || null,
          address: addForm.address.trim(),
          city:    addForm.city.trim(),
          state:   addForm.state.trim(),
          zip:     addForm.zip.trim(),
        })
        const created = await providerCreateChild(payload)
        if (created?.id) resolvedChildId = created.id
      } else if (addForm.patientName) {
        // Legacy non-pediatric path.
        const [firstName, ...rest] = addForm.patientName.trim().split(' ')
        const lastName = rest.join(' ')
        const created = await apiFetch<any>('/api/children', {
          method: 'POST',
          body: JSON.stringify({
            first_name:    firstName || null,
            last_name:     lastName  || null,
            date_of_birth: addForm.dob     || null,
            gender:        addForm.gender  || null,
            parent_phone:  addForm.phone   || null,
            parent_email:  addForm.email   || null,
            parent_address: addForm.address || null,
            parent_city:   addForm.city    || null,
            parent_state:  addForm.state   || null,
            parent_zip:    addForm.zip     || null,
            allergies:            addForm.allergies || null,
            current_medications:  addForm.currentMedications || null,
            medical_history:      addForm.medicalHistory || null,
            preferred_pharmacy:   addForm.preferredPharmacy || null,
            dosespot_pharmacy_id: addForm.preferredPharmacyId,
            pcp:                  addForm.pcp || null,
            vaccination_status:   addForm.vaccinationStatus || null,
            insurance_provider:                addForm.selfPay ? 'Self-pay' : (addForm.insurancePayer    || null),
            insurance_member_id:               addForm.selfPay ? null : (addForm.insuranceMemberId || null),
            insurance_group_number:            addForm.selfPay ? null : (addForm.insuranceGroup    || null),
            insurance_subscriber_name:         addForm.selfPay ? null : (addForm.subscriberName   || null),
            insurance_subscriber_dob:          addForm.selfPay ? null : (addForm.subscriberDob    || null),
            insurance_subscriber_gender:       addForm.selfPay ? null : (addForm.subscriberGender || null),
            insurance_subscriber_relationship: addForm.selfPay ? null : (addForm.subscriberRelationship || null),
          }),
        })
        if (created?.id) resolvedChildId = created.id
      }
    } catch (e: any) {
      console.error('[Today submitAdd] child save failed:', e)
      alert(`Couldn't save patient info: ${e?.message ?? 'unknown error'}. Appointment NOT created.`)
      if (skipNotification) setAddSubmittingSkip(false); else setAddSubmitting(false)
      return
    }

    // Look up the practice-configured duration for this visit type so the
    // server doesn't fall back to its hardcoded VISIT_DURATIONS map (which
    // ignored practice_visit_types config and could cause overlap-check
    // misalignment / double-books).
    const visitDur = byType[addForm.visitType]?.duration_minutes ?? null
    await createAppointmentWithOverlapRetry(
      {
        provider_id: providerId,
        visit_type: addForm.visitType,
        zone: addForm.zone || addForm.address || 'Unspecified',
        scheduled_time: time24,
        scheduled_date: addForm.date,
        status: 'upcoming',
        notes: noteParts.join('|') || null,
        duration_minutes: visitDur,
        ...(resolvedChildId ? { child_id: resolvedChildId } : {}),
      },
      msg => window.confirm(`${msg}\n\nOK to double-book this provider?`),
    )

    if (skipNotification) setAddSubmittingSkip(false); else setAddSubmitting(false)
    setAdding(false)
    setNewChild(emptyChild())
    fetchAppts()

    if (!skipNotification) {
      invokeNotifications({
        type: 'appointment_added',
        providerId,
        providerName: assignedProvider?.name || provider.name,
        visitType: addForm.visitType,
        zone: addForm.zone || addForm.address || 'Unspecified',
        date: addForm.date,
        time: effectiveTime,
        parentEmail: addForm.email || null,
      }).catch(() => {})
    }
  }

  async function confirmCancel() {
    if (!cancelTarget || !provider) return
    setCancelling(true)

    await updateAppointment(cancelTarget.id, { status: 'cancelled' })

    setAppts(prev => prev.filter(a => a.id !== cancelTarget.id))

    invokeNotifications({
      type: 'appointment_cancelled',
      appointmentId: cancelTarget.id,
    }).catch(() => {})

    const matchingZips = Object.entries(zipToZone)
      .filter(([, z]) => z === cancelTarget.zone)
      .map(([zip]) => zip)

    if (matchingZips.length > 0) {
      invokeNotifications({
        type: 'slot_opened',
        providerId: provider.id,
        providerName: provider.name,
        zone: cancelTarget.zone,
        visitType: cancelTarget.visit_type,
        date: cancelTarget.scheduled_date,
        time: to12h(cancelTarget.scheduled_time),
        matchingZips,
      }).catch(() => {})
    }

    setCancelling(false)
    setCancelTarget(null)
  }

  function openBlock() {
    setBlockForm({ mode: 'single', startDate: today, endDate: today, allDay: true, startTime: '', endTime: '', reason: '' })
    setBlocking(true)
  }

  async function submitBlock() {
    setBlockError(null)
    if (!provider) { setBlockError('No provider loaded. Refresh the page and try again.'); return }
    if (!blockForm.startDate) { setBlockError('Pick a date before saving.'); return }
    if (!blockForm.allDay && (!blockForm.startTime || !blockForm.endTime)) {
      setBlockError('Timed blocks need both a start and end time.'); return
    }
    setBlockSubmitting(true)
    try {
      await createScheduleBlock({
        provider_id: provider.id,
        start_date: blockForm.startDate,
        end_date: blockForm.mode === 'range' ? blockForm.endDate : blockForm.startDate,
        all_day: blockForm.allDay,
        start_time: blockForm.allDay ? null : blockForm.startTime,
        end_time: blockForm.allDay ? null : blockForm.endTime,
        reason: blockForm.reason || null,
      })
      setBlocking(false)
      await fetchBlocks()
    } catch (e: any) {
      // Previously this swallowed every error — no popup, no clear
      // state, modal left spinning. Becca Jones 2026-12-07 thought her
      // 11a-12:30p block saved; it never did, the endpoint was 500ing
      // on a column mismatch, and a patient got booked into the slot.
      // Sara 2026-12-07: never let a Save silently fail again.
      setBlockError(e?.message ?? 'Something went wrong saving the block. Please try once more. If it still fails, text Sara.')
    } finally {
      setBlockSubmitting(false)
    }
  }

  async function deleteBlock(id: string) {
    try {
      await deleteScheduleBlock(id)
      setBlocks(prev => prev.filter(b => b.id !== id))
    } catch (e: any) {
      alert(`Couldn't delete the block: ${e?.message ?? 'unknown error'}. Please try again.`)
    }
  }

  const done = appts.filter(a => a.status === 'done').length
  const inProgress = appts.filter(a => a.status === 'in-progress').length
  const remaining = appts.filter(a => a.status === 'upcoming').length

  const greeting = () => {
    const h = new Date().getHours()
    if (h < 12) return 'Good morning'
    if (h < 17) return 'Good afternoon'
    return 'Good evening'
  }

  const affirmation = dailyAffirmation()

  if (!provider) return null

  // Match the AdminLayout greeting logic — prefer explicit
  // greeting_name override, else strip credential suffixes before
  // taking the second-to-last word. "Sarah Cash, MD" with
  // greeting_name = "Dr. Cash" shows "Good afternoon, Dr. Cash!"
  // instead of the old "Good afternoon, Cash,!" bug. Sara
  // 2026-11-15.
  const firstName = (() => {
    const g = (provider as any)?.greeting_name
    if (g && String(g).trim()) return String(g).trim()
    const stripped = provider.name
      .replace(/,\s*(MD|DO|NP|PA|RN|PhD|DNP|DMD|DDS|LCSW|MBA)\.?$/i, '')
      .trim()
    return stripped.split(/\s+/).slice(-2)[0] ?? 'friend'
  })()

  // Available end times must come after the selected start time
  const endTimeOptions = blockForm.startTime
    ? TIME_SLOTS.slice(TIME_SLOTS.indexOf(blockForm.startTime) + 1)
    : TIME_SLOTS

  return (
    <div>
      {/* ── Header ── */}
      <div className="bg-white border-b border-[#E8E8E4] px-6 py-4 flex items-center justify-between sticky top-0 z-10">
        <div>
          <div className="font-display text-[18px] font-medium text-[#1A1A2E]">
            {greeting()}, {firstName}!
          </div>
          <div className="text-[12px] text-[#7F77DD] mt-0.5 font-medium">
            {affirmation}
          </div>
        </div>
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
          <div className="flex items-center gap-1 bg-[#F1EFE8] rounded-lg px-1 py-1">
            <button onClick={() => setViewDate(format(subDays(parseISO(viewDate), viewMode === 'week' ? 7 : 1), 'yyyy-MM-dd'))}
              className="p-1 rounded hover:bg-white transition-colors">
              <ChevronLeft size={14} className="text-[#555]" />
            </button>
            <span className="text-[13px] font-medium text-[#1A1A2E] px-2 min-w-[160px] text-center">
              {viewMode === 'week'
                ? `${format(startOfWeek(parseISO(viewDate), { weekStartsOn: 0 }), 'MMM d')} – ${format(addDays(startOfWeek(parseISO(viewDate), { weekStartsOn: 0 }), 6), 'MMM d')}`
                : isToday(parseISO(viewDate)) ? 'Today' : format(parseISO(viewDate), 'EEE, MMM d')}
            </span>
            <button onClick={() => setViewDate(format(addDays(parseISO(viewDate), viewMode === 'week' ? 7 : 1), 'yyyy-MM-dd'))}
              className="p-1 rounded hover:bg-white transition-colors">
              <ChevronRight size={14} className="text-[#555]" />
            </button>
          </div>
          {!isToday(parseISO(viewDate)) && (
            <button onClick={() => setViewDate(today)}
              className="text-[12px] text-[#7F77DD] hover:underline">
              {viewMode === 'week' ? 'This week' : 'Back to today'}
            </button>
          )}
          {viewMode === 'day' && <Badge variant="purple">{appts.length} appointments</Badge>}
          {viewMode === 'week' && <Badge variant="purple">{weekAppts.filter(a => a.status !== 'cancelled').length} this week</Badge>}
          <Button variant="secondary" size="sm" onClick={openBlock}>
            <Ban size={13} /> Block time
          </Button>
          <Button variant="teal" size="sm" onClick={openAdd}>
            <Plus size={13} /> Add appointment
          </Button>
        </div>
      </div>

      <div className="p-6">

        {/* ── Stat cards ── */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 mb-6">
          {[
            { label: 'Total today', value: appts.length, color: '#1A1A2E' },
            { label: 'Completed',   value: done,         color: '#1D9E75' },
            { label: 'In progress', value: inProgress,   color: '#7F77DD' },
            { label: 'Remaining',   value: remaining,    color: '#555' },
          ].map(s => (
            <div key={s.label} className="bg-white border border-[#E8E8E4] rounded-lg p-4 shadow-sm">
              <div className="font-display text-2xl font-medium mb-0.5" style={{ color: s.color }}>{loading ? '—' : s.value}</div>
              <div className="text-[12px] text-[#555]">{s.label}</div>
            </div>
          ))}
        </div>

        {/* ── On-call telemedicine card ── */}
        {onCallEntries.length > 0 && (() => {
          const isCma = provider?.role === 'CMA'
          const myEntries = isCma ? onCallEntries : onCallEntries.filter((e: any) => e.provider_id === provider?.id)
          if (!isCma && myEntries.length === 0) return null
          return (
            <div className="mb-6 bg-[#F6F5FF] border border-[#AFA9EC] rounded-xl p-4">
              <div className="flex items-center gap-2 mb-3">
                <Phone size={14} className="text-[#7F77DD]" />
                <span className="text-[13px] font-semibold text-[#3C3489]">
                  {isCma ? 'On-call telemedicine providers (CMA visits + IV fluids screening)' : 'Your on-call days (CMA visits + IV fluids screening)'}
                </span>
              </div>
              {isCma ? (
                <div className="space-y-3">
                  {(['NC', 'SC'] as const).map(state => {
                    const stateEntries = onCallEntries.filter((e: any) => e.state === state)
                    if (stateEntries.length === 0) return null
                    return (
                      <div key={state}>
                        <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-1.5">
                          {state === 'NC' ? 'North Carolina' : 'South Carolina'}
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                          {stateEntries.map((e: any) => {
                            const dayCmas = (cmaSchedule[e.date.slice(0, 10)] ?? []).filter((c: any) => (c.states ?? []).includes(state))
                            return (
                            <div key={e.date + e.state} className="bg-white rounded-lg px-3 py-2 border border-[#DDDAF8]">
                              <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-1">
                                {format(new Date(e.date.slice(0, 10) + 'T12:00:00'), 'EEE M/d')}
                              </div>
                              <div className="flex items-center gap-1.5 mb-1">
                                <div className="w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-medium flex-shrink-0"
                                  style={{ background: e.avatar_color, color: e.avatar_text_color }}>
                                  {e.initials}
                                </div>
                                <span className="text-[11px] font-medium text-[#1A1A2E] truncate">{e.provider_name.split(' ').slice(-1)[0]}</span>
                              </div>
                              {dayCmas.length > 0 && (
                                <div className="text-[10px] text-[#1A1A2E]">
                                  {dayCmas.map((c: any) => `${c.name.split(' ')[0]} ${t(c.start_time)}–${t(c.end_time)}`).join(', ')}
                                </div>
                              )}
                            </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {myEntries.map((e: any) => {
                    const dayCmas = (cmaSchedule[e.date.slice(0, 10)] ?? []).filter((c: any) => (c.states ?? []).includes(e.state))
                    return (
                      <div key={e.date + e.state} className="bg-white rounded-lg px-3 py-2.5 border border-[#DDDAF8]">
                        <div className="flex items-center gap-2 mb-1.5">
                          <span className="text-[10px] font-semibold text-[#7F77DD] bg-[#EEEDFE] px-1.5 py-0.5 rounded">{e.state}</span>
                          <span className="text-[13px] font-medium text-[#1A1A2E]">
                            {format(new Date(e.date.slice(0, 10) + 'T12:00:00'), 'EEE, MMM d')}
                          </span>
                        </div>
                        {dayCmas.length === 0 ? (
                          <div className="text-[11px] text-[#CCC] italic">No CMA scheduled</div>
                        ) : (
                          <div className="space-y-0.5">
                            {dayCmas.map((c: any) => (
                              <div key={c.provider_id} className="flex items-center gap-1.5">
                                <div className="w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-medium flex-shrink-0"
                                  style={{ background: c.avatar_color, color: c.avatar_text_color }}>
                                  {c.initials}
                                </div>
                                <span className="text-[11px] text-[#555]">{c.name.split(' ')[0]} · {t(c.start_time)}–{t(c.end_time)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })()}

        {/* ── Today's schedule blocks ── */}
        {blocks.length > 0 && (
          <div className="mb-4 space-y-2">
            {blocks.map(block => (
              <div key={block.id} className="flex items-center gap-3 px-4 py-3 bg-[#FAEEDA] border border-[#FAC775] rounded-lg">
                <Ban size={15} className="text-[#633806] flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-[14px] font-medium text-[#633806]">
                    {block.all_day ? 'Schedule blocked — all day' : `Schedule blocked · ${block.start_time} – ${block.end_time}`}
                  </div>
                  <div className="flex items-center gap-3 text-[12px] text-[#7A4A18] mt-0.5">
                    {block.reason && <span>{block.reason}</span>}
                    {block.start_date !== block.end_date && (
                      <span>
                        {safeFormatDate(block.start_date, 'MMM d')} –{' '}
                        {safeFormatDate(block.end_date, 'MMM d')}
                      </span>
                    )}
                  </div>
                </div>
                <button onClick={() => deleteBlock(block.id)}
                  title="Remove block"
                  className="p-1.5 rounded-lg hover:bg-[#FAC775]/60 text-[#633806] flex-shrink-0 transition-colors">
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* ── Appointments list / Week grid ── */}
        {viewMode === 'week' ? (
          <WeekBlockView
            weekStartDate={startOfWeek(parseISO(viewDate), { weekStartsOn: 0 })}
            appointments={weekAppts}
            blocks={weekBlocks}
            providers={provider ? [provider as any] : []}
            singleProviderId={provider?.id}
            showProviderColors={false}
            childNameById={weekChildNames}
            onSelectAppointment={id => {
              setViewMode('day')
              const a = weekAppts.find(x => x.id === id)
              if (a) {
                setViewDate(a.scheduled_date.slice(0, 10))
                setExpanded(id)
              }
            }}
          />
        ) : !loading && appts.length === 0 ? (
          <div className="text-center py-16 text-[#1A1A2E] text-[14px]">
            No appointments scheduled for today.
          </div>
        ) : (
          <div className="space-y-2">
            {appts.map(appt => {
              const vt = byType[appt.visit_type]
              const isExpanded = expanded === appt.id

              // Multi-patient detector. BookVisit writes "CHILDREN:N children"
              // to appt.notes whenever more than one child was on the booking.
              // Fallback: compare appt.duration_minutes to the base duration
              // for the visit type — if the booking inflated the slot, there's
              // a sibling on it. Either signal flips the purple top-stripe on.
              const notes = (appt as any).notes || ''
              const siblingByNote = /\bCHILDREN:\s*(\d+)/i.exec(notes)
              const siblingCountFromNote = siblingByNote ? parseInt(siblingByNote[1], 10) : 1
              const baseDur = (vt as any)?.duration_minutes ?? 0
              const siblingByDur = baseDur > 0 && ((appt as any).duration_minutes ?? 0) > baseDur
              const isMultiPatient = siblingCountFromNote > 1 || siblingByDur

              return (
                <div key={appt.id}
                  className={`border rounded-lg overflow-hidden transition-all cursor-pointer relative ${isExpanded ? 'border-[#7F77DD] bg-[#EEEDFE]/30' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}
                  onClick={() => {
                    const next = isExpanded ? null : appt.id
                    setExpanded(next)
                    if (next) {
                      fetchCharmDetails(appt)
                      if (!(appt.id in childRecords)) {
                        if (appt.child_id) {
                          apiFetch<any[]>(`/api/children?ids=${appt.child_id}`)
                            .then(rows => { if (rows?.[0]) setChildRecords(prev => ({ ...prev, [appt.id]: rows[0] })) })
                            .catch(() => {})
                        } else {
                          // Legacy waitlist-accepted appointments have no child_id
                          // link. Parse patient name from notes and match against
                          // the practice's children (prefer phone/DOB match to
                          // disambiguate). Display-only lookup — no DB writes.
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

                  {/* Multi-patient stripe — shows at the top of the card
                      whenever the booking carried a sibling add-on. Can't
                      miss from across the room. */}
                  {isMultiPatient && (
                    <div className="bg-[#7F77DD] text-white px-4 py-1 text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
                      👯 2 patients on this visit
                    </div>
                  )}
                  <div className="flex items-center gap-3 px-4 py-3">
                    <div className="text-[13px] font-medium text-[#555] w-16 flex-shrink-0">{to12h(appt.scheduled_time)}</div>
                    <div className="flex-1 min-w-0">
                      <div className={`font-display text-[15px] font-medium ${isExpanded ? 'text-[#3C3489]' : 'text-[#1A1A2E]'}`}>{displayVisitType(appt)}</div>
                      <div className="text-[12px] text-[#555] mt-0.5">{showZone ? appt.zone : ''}{showZone && appt.duration_minutes && appt.duration_minutes > 60 ? ' · ' : ''}{appt.duration_minutes && appt.duration_minutes > 60 ? `${appt.duration_minutes} min` : ''}</div>
                    </div>
                    <Badge color={vt?.badge_color} textColor={vt?.badge_text_color}>{displayVisitType(appt) !== appt.visit_type ? displayVisitType(appt) : (vt?.badge_label || appt.visit_type)}</Badge>
                    {(appt as any).previously_seen_by_phc === false && <Badge variant="amber">New patient</Badge>}
                    {(appt as any).previously_seen_by_phc === true && <Badge variant="gray">Established</Badge>}
                    {appt.status === 'done' && <Badge variant="teal">Completed</Badge>}
                    {appt.status === 'in-progress' && <Badge variant="purple">In progress</Badge>}
                    {/* Pre-Visit Preview pill — opens the one-screen summary.
                        Visible on every appointment card for providers. Sara 2026-11-10. */}
                    {appt.status !== 'cancelled' && (
                      <PreVisitPreviewButton appointmentId={appt.id} />
                    )}
                    <ChevronDown size={14} className={`text-[#1A1A2E] transition-transform flex-shrink-0 ${isExpanded ? 'rotate-180' : ''}`} />
                  </div>

                  {isExpanded && (
                    <div className="px-4 pb-4 border-t border-[#AFA9EC]/40 pt-3" onClick={e => e.stopPropagation()}>
                      {(() => {
                        const chargedCentsMatch = appt.notes?.match(/CHARGED_CENTS:(\d+)/)
                        const chargedCents = chargedCentsMatch ? parseInt(chargedCentsMatch[1]) : null
                        return (
                          <div className="flex gap-2 flex-wrap mb-3">
                            {appt.status !== 'done' && appt.status !== 'cancelled' ? (
                              <Button variant="teal" size="sm" onClick={() => { setDoneTarget(appt); setDoneInstructions('') }}>
                                <CheckCircle2 size={13} /> Mark complete
                              </Button>
                            ) : appt.status === 'done' ? (
                              <Badge variant="teal">Visit completed</Badge>
                            ) : null}
                            <Button variant="secondary" size="sm" onClick={() => { setNoteTarget(appt); setNoteText((provider as any)?.secure_text_number ? `\n\nIf you have questions, you can reach me securely at ${(provider as any).secure_text_number}.` : ''); setNoteSent(false) }}>
                              Send note
                            </Button>
                            {/* CMAs don't document in chart notes — per Sara 2026-10-05,
                                they send in-home observations via the HIPAA-compliant
                                texting line. Hiding the button entirely removes an
                                option they shouldn't be using. */}
                            {provider?.role !== 'CMA' && (
                              <Button variant="secondary" size="sm" onClick={() => openChartNote(appt)}>
                                <FileText size={13} /> Chart note
                              </Button>
                            )}
                            {appt.status !== 'cancelled' && (
                              chargedCents != null ? (
                                <span className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#E1F5EE] text-[#1D9E75] text-[12px] font-medium border border-[#1D9E75]/20">
                                  <CreditCard size={12} /> Charged ${(chargedCents / 100).toFixed(2)}
                                </span>
                              ) : (
                                <Button variant="secondary" size="sm" onClick={() => { setChargeTarget(appt); setChargeAmountStr(''); setChargeError(null); setChargeSuccess(null) }}>
                                  <CreditCard size={13} /> Charge card
                                </Button>
                              )
                            )}
                            {(
                              appt.visit_type === 'Video telemedicine'
                              || appt.visit_type === 'CMA + telemedicine'
                              || appt.visit_type === 'Video telemedicine screening for IV fluids'
                            ) && appt.status !== 'cancelled' && (
                              <Button variant="secondary" size="sm" onClick={() => window.open('https://doxy.me/pediatrichousecalls/account/dashboard', '_blank', 'noopener,noreferrer')}>
                                <Video size={13} /> Start video visit
                              </Button>
                            )}
                            {appt.status !== 'cancelled' && !!settings.uses_iv_fluids && (
                              <Button variant="secondary" size="sm" onClick={() => openRnIvOrder(appt)} disabled={rnIvOpening}>
                                <Droplet size={13} /> Order IV fluids
                              </Button>
                            )}
                            {appt.status !== 'cancelled' && !!settings.uses_hybrid_tele_visits && (
                              <Button variant="secondary" size="sm" onClick={() => openCmaOrder(appt)} disabled={cmaOpening}>
                                <TestTube size={13} /> Order CMA visit
                              </Button>
                            )}
                            {appt.status !== 'cancelled' && (
                              <Button variant="secondary" size="sm" onClick={() => openEdit(appt)}>
                                <Pencil size={13} /> Reschedule
                              </Button>
                            )}
                            {appt.status !== 'cancelled' && appt.status !== 'done' && (
                              <Button variant="danger" size="sm" onClick={() => setCancelTarget(appt)}>
                                <X size={13} /> Cancel visit
                              </Button>
                            )}
                            {appt.status === 'cancelled' && <Badge variant="amber">Cancelled</Badge>}
                          </div>
                        )
                      })()}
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
                        const cd = charmDetails[appt.id]
                        const cp = cd?.patient || {}
                        const child = childRecords[appt.id]

                        const name = [child?.first_name, child?.last_name].filter(Boolean).join(' ') || noteMap.PATIENT || (cp.first_name ? `${cp.first_name} ${cp.last_name}`.trim() : '')
                        const familyName = child?.family_display_name || ''
                        const dob = child?.date_of_birth ? String(child.date_of_birth).split('T')[0] : (noteMap.DOB || cp.dob || '')
                        const sex = child?.gender || noteMap.GENDER || cp.gender || ''
                        const phone = child?.parent_phone || child?.family_phone || noteMap.PARENTPHONE || cp.phone || ''
                        const email = child?.parent_email || child?.family_email || noteMap.PARENTEMAIL || ''
                        const address = [child?.parent_address || child?.family_address_line1, child?.parent_city || child?.family_city].filter(Boolean).join(', ')
                        const cc = noteMap.CC || ''
                        const rnOrder = noteMap.RNORDER || ''
                        const cmaOrder = noteMap.CMAORDER || ''
                        const additionalNotes = noteMap.NOTES || ''
                        const allergies = child?.allergies || noteMap.ALLERGY || cd?.allergies || ''
                        const meds = child?.current_medications || noteMap.MEDS || ''
                        const pmh = child?.medical_history || noteMap.PMH || ''
                        const VAX_LABELS: Record<string, string> = { fully_vaccinated: 'Fully vaccinated', delayed: 'Delayed / alternative schedule', unvaccinated: 'We do not vaccinate' }
                        const vax = VAX_LABELS[noteMap.VAX] || noteMap.VAX || ''
                        const pcp = child?.pcp || noteMap.PCP || ''
                        const pharmacy = child?.preferred_pharmacy || noteMap.PHARMACY || ''
                        const insurance = child?.insurance_provider || noteMap.INSURANCE || ''
                        const memberId = child?.insurance_member_id || noteMap.MID || ''
                        const groupNum = child?.insurance_group_number || noteMap.GRP || ''
                        const subscriber = child?.insurance_subscriber_name || noteMap.SUB || ''
                        const subscriberDob = child?.insurance_subscriber_dob ? String(child.insurance_subscriber_dob).split('T')[0] : (noteMap.SUBDOB || '')
                        const subscriberSex = child?.insurance_subscriber_gender || noteMap.SUBGENDER || ''
                        const cardFront = noteMap.CARDFRONT || ''
                        const cardBack = noteMap.CARDBACK || ''

                        const F = ({ label, value }: { label: string; value: string }) => value ? (
                          <div className="text-[13px]"><span className="text-[#1A1A2E] text-[11px] block">{label}</span>{value}</div>
                        ) : null

                        const hasAnyData = name || dob || phone || email || cc || allergies || insurance
                        if (!hasAnyData && !cd && !child) {
                          return <div className="p-2 text-[11px] text-[#1A1A2E] italic mb-3">Loading patient info…</div>
                        }

                        const partner = (appt.notes || '').split('|').find((p: string) => p.startsWith('PARTNER:'))?.replace('PARTNER:', '').trim() ?? ''
                        const switchedFromIv = (appt.notes || '').split('|').find((p: string) => p.trim().startsWith('SWITCHED_FROM_IV:'))?.replace(/^.*?SWITCHED_FROM_IV:/, '').trim() ?? ''

                        // Parent-submitted IV fluids intake fields. BookVisit.tsx
                        // pushes these into notes when the visit is IV fluids
                        // (see src/pages/family/BookVisit.tsx around the
                        // isIvFluids block). The field names here must exactly
                        // match what BookVisit writes. Keep in sync. Sara 2026-10-06.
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
                                  {/* Open the full chart in a new tab — Sara
                                      2026-11-11 wanted the same shortcut
                                      from the Today appointment card that
                                      she has from the encounter note modal. */}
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
                            {rnOrder && (
                              <div className="bg-[#F5F4FE] border border-[#AFA9EC] rounded-lg p-3">
                                <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-1">RN orders</div>
                                <div className="text-[13px] text-[#1A1A2E] font-medium">{rnOrder}</div>
                              </div>
                            )}
                            {cmaOrder && (
                              <div className="bg-[#F5F4FE] border border-[#AFA9EC] rounded-lg p-3">
                                <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-1">CMA orders</div>
                                <div className="text-[13px] text-[#1A1A2E] font-medium">{cmaOrder}</div>
                              </div>
                            )}
                            {(cc || additionalNotes || allergies || meds || pmh || vax || pcp || pharmacy) && (
                              <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-1.5">
                                <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Clinical</div>
                                <F label="Chief complaint" value={cc} />
                                <F label="Additional notes" value={additionalNotes} />
                                <F label="Allergies" value={allergies} />
                                <F label="Medications" value={meds} />
                                <F label="Medical history / PMH" value={pmh} />
                                <F label="Vaccination status" value={vax} />
                                <F label="PCP" value={pcp} />
                                <F label="Preferred pharmacy" value={pharmacy} />
                              </div>
                            )}
                            {showInsuranceSection && (insurance || memberId || groupNum || subscriber || subscriberDob || subscriberSex || cardFront || cardBack) && (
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
                                No intake data — this appointment was added manually or booked before intake tracking was enabled.
                              </div>
                            )}
                          </div>
                        )
                      })()}
                      <div className="grid grid-cols-2 gap-2 mb-3">
                        {[
                          { label: 'Visit type', value: displayVisitType(appt) },
                          ...(showZone ? [{ label: 'Zone', value: appt.zone }] : []),
                          ...((() => { const z = (appt.notes || '').split('|').find(p => p.trim().startsWith('ZIP:'))?.replace(/^ZIP:/, '').trim(); return z ? [{ label: 'Zip', value: z }] : [] })()),
                        ].map(d => (
                          <div key={d.label} className="bg-[#7F77DD]/6 rounded-lg p-2.5">
                            <div className="text-[10px] font-medium text-[#3C3489] uppercase tracking-wider mb-1">{d.label}</div>
                            <div className="text-[13px] text-[#1A1A2E]">{d.value}</div>
                          </div>
                        ))}
                        {(() => {
                          const addr = appt.notes?.split('|').find(p => p.startsWith('ADDR:'))?.replace('ADDR:', '')
                          return addr ? (
                            <div className="col-span-2 bg-[#7F77DD]/6 rounded-lg p-2.5">
                              <div className="text-[10px] font-medium text-[#3C3489] uppercase tracking-wider mb-1">Visit address</div>
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-[13px] text-[#1A1A2E]">{addr}</div>
                                <a
                                  href={`https://maps.google.com/maps?daddr=${encodeURIComponent(addr)}`}
                                  target="_blank" rel="noopener noreferrer"
                                  onClick={e => e.stopPropagation()}
                                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#7F77DD] text-white text-[11px] font-medium hover:bg-[#534AB7] transition-colors flex-shrink-0">
                                  <Navigation size={11} /> Navigate
                                </a>
                              </div>
                            </div>
                          ) : null
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* ── Block time modal ── */}
      {blocking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !blockSubmitting && setBlocking(false)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Block schedule</h2>
              <button onClick={() => setBlocking(false)} className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E]">
                <X size={16} />
              </button>
            </div>

            {/* Single / Range toggle */}
            <div className="flex gap-1 p-1 bg-[#F1EFE8] rounded-lg mb-4">
              {(['single', 'range'] as const).map(mode => (
                <button key={mode}
                  onClick={() => setBlockForm(f => ({ ...f, mode, endDate: f.startDate }))}
                  className={`flex-1 py-1.5 text-[13px] font-medium rounded-md transition-all ${blockForm.mode === mode ? 'bg-white text-[#1A1A2E] shadow-sm' : 'text-[#555]'}`}>
                  {mode === 'single' ? 'Single day' : 'Date range'}
                </button>
              ))}
            </div>

            <div className="space-y-3 mb-5">
              {/* Date fields */}
              <div className={blockForm.mode === 'range' ? 'grid grid-cols-2 gap-2' : ''}>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                    {blockForm.mode === 'range' ? 'Start date' : 'Date'}
                  </label>
                  <input type="date" value={blockForm.startDate}
                    onChange={e => setBlockForm(f => ({ ...f, startDate: e.target.value, endDate: f.mode === 'single' ? e.target.value : (f.endDate < e.target.value ? e.target.value : f.endDate) }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
                {blockForm.mode === 'range' && (
                  <div>
                    <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">End date</label>
                    <input type="date" value={blockForm.endDate} min={blockForm.startDate}
                      onChange={e => setBlockForm(f => ({ ...f, endDate: e.target.value }))}
                      className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                  </div>
                )}
              </div>

              {/* All-day toggle */}
              <div className="flex items-center justify-between py-1">
                <span className="text-[13px] font-medium text-[#1A1A2E]">All day</span>
                <button
                  onClick={() => setBlockForm(f => ({ ...f, allDay: !f.allDay, startTime: '', endTime: '' }))}
                  className={`w-10 h-6 rounded-full transition-colors relative flex-shrink-0 ${blockForm.allDay ? 'bg-[#7F77DD]' : 'bg-[#D0D0CC]'}`}>
                  <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${blockForm.allDay ? 'translate-x-5' : 'translate-x-1'}`} />
                </button>
              </div>

              {/* Specific hours */}
              {!blockForm.allDay && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Start time</label>
                    <select value={blockForm.startTime}
                      onChange={e => setBlockForm(f => ({ ...f, startTime: e.target.value, endTime: '' }))}
                      className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                      <option value="">Select</option>
                      {TIME_SLOTS.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">End time</label>
                    <select value={blockForm.endTime}
                      onChange={e => setBlockForm(f => ({ ...f, endTime: e.target.value }))}
                      className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white"
                      disabled={!blockForm.startTime}>
                      <option value="">Select</option>
                      {endTimeOptions.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
              )}

              {/* Reason */}
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                  Reason <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span>
                </label>
                <input type="text" value={blockForm.reason}
                  placeholder="e.g. Personal time off, School event, Family obligation"
                  onChange={e => setBlockForm(f => ({ ...f, reason: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>
            </div>

            {blockError && (
              <div className="p-3 rounded-lg bg-[#FCEBEB] border border-[#FCA5A5] text-[13px] text-[#791F1F]">
                {blockError}
              </div>
            )}

            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => { setBlockError(null); setBlocking(false) }}>Cancel</Button>
              <Button variant="primary" className="flex-1"
                disabled={!blockForm.startDate || (!blockForm.allDay && (!blockForm.startTime || !blockForm.endTime))}
                loading={blockSubmitting}
                onClick={submitBlock}>
                <Ban size={14} /> Block time
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Edit appointment modal ── */}
      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => { if (!editSubmitting) setEditTarget(null) }} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Reschedule appointment</h2>
              <button onClick={() => setEditTarget(null)} disabled={editSubmitting}
                className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E] disabled:opacity-50">
                <X size={16} />
              </button>
            </div>

            <div className="space-y-4 mb-5">
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit type</label>
                <select value={editVisitType} onChange={e => setEditVisitType(e.target.value)}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                  {visitTypes.map((vt: any) => (
                    <option key={vt.visit_type} value={vt.visit_type}>{vt.visit_type}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Provider</label>
                <select value={editProviderId}
                  onChange={e => { setEditProviderId(e.target.value); setEditTime(''); if (editDate) loadEditSlots(e.target.value, editDate, editTarget.id) }}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                  {allProviders.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Date</label>
                <input type="date" value={editDate}
                  onChange={e => { setEditDate(e.target.value); setEditTime(''); if (editProviderId) loadEditSlots(editProviderId, e.target.value, editTarget.id) }}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              {editDate && (
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                    Time {editLoadingSlots && <span className="text-[#1A1A2E] font-normal normal-case">(loading…)</span>}
                  </label>
                  <select value={editTime} onChange={e => setEditTime(e.target.value)}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] bg-white outline-none focus:border-[#7F77DD]">
                    <option value="">Select time...</option>
                    {RESCHEDULE_SLOTS.map(slot => (
                      <option key={slot} value={slot} disabled={editTakenTimes.includes(slot)}>
                        {slot}{editTakenTimes.includes(slot) ? ' (booked)' : ''}
                      </option>
                    ))}
                  </select>
                  {editTakenTimes.length > 0 && (
                    <p className="text-[11px] text-[#1A1A2E] mt-1.5">Times marked "booked" are already taken for this provider.</p>
                  )}
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setEditTarget(null)} disabled={editSubmitting}>Cancel</Button>
              <Button variant="primary" className="flex-1" disabled={!editDate || !editTime || !editProviderId} loading={editSubmitting} onClick={saveEdit}>
                Save reschedule
              </Button>
            </div>
          </div>
        </div>
      )}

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
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider">
                  After-visit instructions <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span>
                </label>
                {aviState === 'ready' && aviNoteId && (
                  <button
                    type="button"
                    onClick={regenerateAvi}
                    className="flex items-center gap-1 text-[11px] text-[#7F77DD] hover:text-[#5F58B8] font-medium"
                    title="Generate a different draft"
                  >
                    <RefreshCw size={11} /> Regenerate
                  </button>
                )}
              </div>
              <div className="relative">
                <textarea rows={aviState === 'ready' ? 10 : 4}
                  placeholder={aviState === 'error' || aviState === 'no_note'
                    ? 'Type your own instructions here.'
                    : 'e.g. Rest and fluids for 48 hours. Recheck temperature in the morning.'}
                  value={doneInstructions}
                  onChange={e => setDoneInstructions(e.target.value)}
                  disabled={aviState === 'looking' || aviState === 'loading'}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#1D9E75] resize-none disabled:bg-[#FAFAF8]" />
                {(aviState === 'looking' || aviState === 'loading') && (
                  <div className="absolute inset-0 flex items-center justify-center bg-white/70 rounded-lg">
                    <div className="flex items-center gap-2 text-[12px] text-[#1A1A2E]/70">
                      <Sparkles size={14} className="text-[#7F77DD] animate-pulse" />
                      {aviState === 'looking' ? 'Looking for the encounter note…' : 'Drafting instructions…'}
                    </div>
                  </div>
                )}
              </div>
              {aviState === 'ready' && (
                <p className="text-[11px] text-[#1A1A2E]/70 mt-1 flex items-center gap-1">
                  <Sparkles size={10} className="text-[#7F77DD]" />
                  Draft generated from your encounter note. Review, edit, or regenerate.
                </p>
              )}
              {aviState === 'no_note' && (
                <p className="text-[11px] text-[#1A1A2E]/70 mt-1">
                  No signed encounter note on this appointment — type your own.
                </p>
              )}
              {aviState === 'error' && (
                <p className="text-[11px] text-[#991B1B] mt-1">
                  {aviError ?? 'Couldn\'t generate a draft right now.'} Type your own, or
                  {' '}<button type="button" onClick={regenerateAvi} className="underline">try again</button>.
                </p>
              )}
              {aviState === 'idle' && (
                <p className="text-[11px] text-[#1A1A2E] mt-1">If provided, the family will see this in their app under past visits.</p>
              )}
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

      {/* ── Send note modal ── */}
      {noteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !noteSending && setNoteTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <h2 className="font-display text-lg font-medium text-[#1A1A2E] mb-1">Send a note to parent</h2>
            <p className="text-[12px] text-[#1A1A2E] mb-4">{noteTarget.visit_type} · {safeFormatDate(noteTarget.scheduled_date, 'MMM d')} at {noteTarget.scheduled_time ? to12h(noteTarget.scheduled_time) : ''}</p>
            {noteSent ? (
              <div className="text-center py-4 text-[#1D9E75] font-medium">Note sent!</div>
            ) : (
              <>
                <textarea
                  className="w-full border border-[#E8E8E4] rounded-lg p-3 text-[13px] text-[#1A1A2E] placeholder:text-[#1A1A2E] resize-none focus:outline-none focus:ring-2 focus:ring-[#1D9E75]/30 focus:border-[#1D9E75]"
                  rows={5}
                  placeholder="Type your message to the parent here..."
                  value={noteText}
                  onChange={e => setNoteText(e.target.value)}
                  autoFocus
                />
                <div className="flex gap-2 mt-3">
                  <Button variant="secondary" className="flex-1" onClick={() => setNoteTarget(null)} disabled={noteSending}>Cancel</Button>
                  <Button variant="primary" className="flex-1" loading={noteSending} onClick={submitNote} disabled={!noteText.trim()}>Send note</Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Cancel appointment modal ── */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !cancelling && setCancelTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-full bg-[#FCEBEB] flex items-center justify-center flex-shrink-0">
                <AlertTriangle size={18} className="text-[#791F1F]" />
              </div>
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Cancel this visit?</h2>
            </div>

            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] text-[#555] mb-3 space-y-1">
              <div className="font-medium text-[#1A1A2E]">{cancelTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">
                {safeFormatDate(cancelTarget.scheduled_date, 'EEEE, MMMM d')} at {cancelTarget.scheduled_time ? to12h(cancelTarget.scheduled_time) : 'Unknown time'}
              </div>
              <div className="text-[#1A1A2E]">{cancelTarget.zone}</div>
            </div>

            <div className="p-3 bg-[#E1F5EE] border border-[#9FDECA] rounded-lg text-[12px] text-[#085041] mb-5 leading-relaxed">
              Any families on the waitlist in the <strong>{cancelTarget.zone}</strong> area will automatically
              receive an email and text letting them know this slot has opened up.
            </div>

            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setCancelTarget(null)} disabled={cancelling}>Keep visit</Button>
              <Button variant="danger" className="flex-1" loading={cancelling} onClick={confirmCancel}>Cancel visit</Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Add appointment modal ── */}
      {adding && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => setAdding(false)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Add appointment</h2>
              <button onClick={() => setAdding(false)} className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E]">
                <X size={16} />
              </button>
            </div>

            <div className="space-y-3 mb-5">

              {allProviders.length > 0 && (
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Assign to provider</label>
                  <select value={addForProviderId} onChange={e => setAddForProviderId(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white outline-none focus:border-[#7F77DD]">
                    {allProviders.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
              )}

              <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Patient information</div>

              {/* Patient search — always available so admins can skip the
                  intake form for a returning patient. */}
              <div className="relative">
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Search existing patient</label>
                {selectedPatient ? (
                  <div className="flex items-center justify-between px-3 py-2.5 border border-[#1D9E75] rounded-lg bg-[#F0FAF6]">
                    <div>
                      <div className="text-[13px] font-medium text-[#1A1A2E] flex items-center gap-2 flex-wrap">
                        <span>{[selectedPatient.first_name, selectedPatient.last_name].filter(Boolean).join(' ') || selectedPatient.display_label}</span>
                        <ChartNumberPill value={selectedPatient.chart_number} size="xs" />
                      </div>
                      {selectedPatient.family_display_name && (
                        <div className="text-[11px] text-[#1A1A2E]">{selectedPatient.family_display_name}</div>
                      )}
                    </div>
                    <button onClick={() => { setSelectedPatient(null); setAddForm(f => ({ ...f, patientName: '', dob: '', gender: '', phone: '', email: '', address: '', zip: '', zone: '' })) }}
                      className="text-[11px] text-[#1A1A2E] hover:text-[#1A1A2E] ml-2">× Clear</button>
                  </div>
                ) : (
                  <>
                    <input type="text" placeholder="Type a child's name…" value={patientSearch}
                      onChange={e => onPatientSearchChange(e.target.value)}
                      className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                    {patientSearching && (
                      <div className="mt-1 px-3 py-2 text-[12px] text-[#1A1A2E]">Searching…</div>
                    )}
                    {!patientSearching && patientSearch.trim() && patientResults.length === 0 && (
                      <div className="mt-1 px-3 py-2 text-[12px] text-[#1A1A2E]">No patients found</div>
                    )}
                    {!patientSearching && patientResults.length > 0 && (
                      <div className="mt-1 border border-[#E8E8E4] rounded-xl overflow-hidden">
                        {patientResults.map(child => (
                          <button key={child.id} onClick={() => selectPatient(child)}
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

              {/* Pediatric new-patient path — shared <ChildIntakeForm />
                  so admin + parent portal collect identical fields.
                  Parent phone/email + visit address still live below /
                  in the appointment section because they double as visit
                  destination data. Sara 2026-12-07. */}
              {isPediatric && !selectedPatient?.id ? (
                <>
                  <ChildIntakeForm
                    child={newChild}
                    removable={false}
                    uploadCard={providerUploadInsuranceCardPreChild}
                    searchPharmacies={searchPharmacies}
                    defaultZip={addForm.zip}
                    defaultState={addForm.state}
                    headerLabel="New patient"
                    onField={updateNewChildField}
                    onRemove={() => {}}
                    onConfirmMatch={() => setNewChild(p => ({ ...p, matchConfirmed: true, matchDismissed: false }))}
                    onDismissMatch={() => setNewChild(p => ({ ...p, matchDismissed: true, matchConfirmed: false }))}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Phone *</label>
                      <input type="tel" placeholder="(704) 555-1234" value={addForm.phone}
                        onChange={e => setAddForm(f => ({ ...f, phone: e.target.value }))}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Email *</label>
                      <input type="email" placeholder="parent@email.com" value={addForm.email}
                        onChange={e => setAddForm(f => ({ ...f, email: e.target.value }))}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                    </div>
                  </div>
                </>
              ) : (
              <>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Patient name</label>
                <input type="text" placeholder="First and last name" value={addForm.patientName}
                  onChange={e => setAddForm(f => ({ ...f, patientName: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Date of birth</label>
                  <input type="text" placeholder="MM-DD-YYYY" value={addForm.dob}
                    onChange={e => setAddForm(f => ({ ...f, dob: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Sex</label>
                  <select value={addForm.gender} onChange={e => setAddForm(f => ({ ...f, gender: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                    <option value="">Select…</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Phone</label>
                  <input type="tel" placeholder="(704) 555-1234" value={addForm.phone}
                    onChange={e => setAddForm(f => ({ ...f, phone: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Email</label>
                  <input type="email" placeholder="parent@email.com" value={addForm.email}
                    onChange={e => setAddForm(f => ({ ...f, email: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
              </div>

              {/* Clinical — required for NEW patients per
                  feedback_all_patient_info_required_and_displayed.md */}
              {!selectedPatient?.id && addForm.patientName && (
                <>
                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Medical (required)</div>
                  <textarea rows={2} placeholder='Drug &amp; food allergies * — type "NKDA" if none' value={addForm.allergies}
                    onChange={e => setAddForm(f => ({ ...f, allergies: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] resize-none" />
                  <textarea rows={2} placeholder='Current medications * — type "None" if none' value={addForm.currentMedications}
                    onChange={e => setAddForm(f => ({ ...f, currentMedications: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] resize-none" />
                  <textarea rows={2} placeholder='Medical history * — type "None" if no significant history' value={addForm.medicalHistory}
                    onChange={e => setAddForm(f => ({ ...f, medicalHistory: e.target.value }))}
                    className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] resize-none" />
                  <div>
                    <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Preferred pharmacy *</label>
                    <PharmacyAutocomplete
                      value={addForm.preferredPharmacy}
                      pharmacyId={addForm.preferredPharmacyId}
                      defaultZip={addForm.zip}
                      defaultState={addForm.state}
                      search={searchPharmacies}
                      onSelect={m => setAddForm(f => ({ ...f, preferredPharmacy: m.label, preferredPharmacyId: m.dosespot_pharmacy_id }))}
                      onClear={() => setAddForm(f => ({ ...f, preferredPharmacy: '', preferredPharmacyId: null }))}
                    />
                  </div>
                  <input type="text" placeholder="PCP *" value={addForm.pcp}
                    onChange={e => setAddForm(f => ({ ...f, pcp: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px]" />
                  <select value={addForm.vaccinationStatus} onChange={e => setAddForm(f => ({ ...f, vaccinationStatus: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] bg-white">
                    <option value="">Vaccination status *</option>
                    <option value="fully_vaccinated">Fully vaccinated on schedule</option>
                    <option value="delayed">Delayed / alternative schedule</option>
                    <option value="unvaccinated">Not vaccinated</option>
                  </select>
                </>
              )}

              <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Insurance</div>

              <label className="flex items-start gap-2 p-3 border border-[#E8E8E4] rounded-lg cursor-pointer hover:bg-[#FAFAF8]">
                <input type="checkbox" checked={addForm.selfPay}
                  onChange={e => setAddForm(f => ({ ...f, selfPay: e.target.checked }))} className="mt-0.5" />
                <div>
                  <div className="text-[13px] font-medium text-[#1A1A2E]">Self-pay (no insurance)</div>
                  <div className="text-[11px] text-[#1A1A2E]">Check this if the family isn't filing insurance.</div>
                </div>
              </label>

              {!addForm.selfPay && (
              <>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Insurance payer *</label>
                <input type="text" placeholder="BlueCross BlueShield" value={addForm.insurancePayer}
                  onChange={e => setAddForm(f => ({ ...f, insurancePayer: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Member ID *</label>
                  <input type="text" placeholder="XYZ123456" value={addForm.insuranceMemberId}
                    onChange={e => setAddForm(f => ({ ...f, insuranceMemberId: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Group # *</label>
                  <input type="text" placeholder="GRP001" value={addForm.insuranceGroup}
                    onChange={e => setAddForm(f => ({ ...f, insuranceGroup: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Subscriber name *</label>
                <input type="text" placeholder="John Smith" value={addForm.subscriberName}
                  onChange={e => setAddForm(f => ({ ...f, subscriberName: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Subscriber DOB *</label>
                  <input type="date" value={addForm.subscriberDob}
                    onChange={e => setAddForm(f => ({ ...f, subscriberDob: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Subscriber sex *</label>
                  <select value={addForm.subscriberGender} onChange={e => setAddForm(f => ({ ...f, subscriberGender: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                    <option value="">Select…</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Relationship *</label>
                  <select value={addForm.subscriberRelationship} onChange={e => setAddForm(f => ({ ...f, subscriberRelationship: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                    <option value="Self">Self</option>
                    <option value="Spouse">Spouse</option>
                    <option value="Child">Child</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
              </>
              )}
              </>
              )}

              <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider pt-1">Appointment details</div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit type</label>
                <select value={addForm.visitType}
                  onChange={e => setAddForm(f => ({ ...f, visitType: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white">
                  {visitTypes.map(vt => <option key={vt.visit_type} value={vt.visit_type}>{vt.visit_type}</option>)}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit address {(!selectedPatient?.id && addForm.patientName) && '*'}</label>
                <input type="text" placeholder="123 Main St" value={addForm.address}
                  onChange={e => setAddForm(f => ({ ...f, address: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">City {(!selectedPatient?.id && addForm.patientName) && '*'}</label>
                  <input type="text" placeholder="Charlotte" value={addForm.city}
                    onChange={e => setAddForm(f => ({ ...f, city: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px]" />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">State {(!selectedPatient?.id && addForm.patientName) && '*'}</label>
                  <select value={addForm.state} onChange={e => setAddForm(f => ({ ...f, state: e.target.value }))}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] bg-white">
                    <option value="">Select</option>
                    <option value="NC">NC</option>
                    <option value="SC">SC</option>
                    <option value="VA">VA</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Zip code {(!selectedPatient?.id && addForm.patientName) && '*'}</label>
                  <input type="text" placeholder="28277" maxLength={5} value={addForm.zip}
                    onChange={e => {
                      const zip = e.target.value
                      const detectedZone = zip.length === 5 ? (zipToZone[zip] || '') : ''
                      setAddForm(f => ({ ...f, zip, zone: detectedZone || f.zone }))
                    }}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px]" />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                  Zone {addForm.zip.length === 5 && zipToZone[addForm.zip] && <span className="text-[#1D9E75] normal-case font-normal">· auto-detected</span>}
                </label>
                <input type="text" placeholder="e.g. SouthPark" value={addForm.zone}
                  onChange={e => setAddForm(f => ({ ...f, zone: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Date</label>
                <input type="date" value={addForm.date}
                  onChange={e => setAddForm(f => ({ ...f, date: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Time</label>
                <div className="grid grid-cols-4 gap-1.5 mb-1.5">
                  {TIME_SLOTS.map(slot => (
                    <button key={slot} type="button" onClick={() => { setAddForm(f => ({ ...f, time: slot })); setAddCustomTime('') }}
                      className={`py-1.5 text-center text-[12px] rounded-lg border-2 transition-all font-sans ${addForm.time === slot ? 'bg-[#7F77DD] border-[#7F77DD] text-white' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC] text-[#1A1A2E]'}`}>
                      {slot}
                    </button>
                  ))}
                  <button type="button" onClick={() => setAddForm(f => ({ ...f, time: '__custom__' }))}
                    className={`py-1.5 text-center text-[12px] rounded-lg border-2 transition-all font-sans col-span-2 ${addForm.time === '__custom__' ? 'bg-[#7F77DD] border-[#7F77DD] text-white' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC] text-[#1A1A2E]'}`}>
                    Custom time…
                  </button>
                </div>
                {addForm.time === '__custom__' && (
                  <input type="text" autoFocus value={addCustomTime} onChange={e => setAddCustomTime(e.target.value)}
                    placeholder="e.g. 6:30 PM"
                    className="w-full px-3 py-2 border border-[#7F77DD] rounded-lg text-[14px] font-sans outline-none mt-1" />
                )}
              </div>

              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Current symptoms <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span></label>
                <textarea rows={2} placeholder="e.g. Fever 102 since Sunday, sore throat, no cough" value={addForm.symptoms}
                  onChange={e => setAddForm(f => ({ ...f, symptoms: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] resize-none" />
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Notes <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span></label>
                <textarea rows={2} placeholder="e.g. Parent texted directly, 2 children" value={addForm.notes}
                  onChange={e => setAddForm(f => ({ ...f, notes: e.target.value }))}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] resize-none" />
              </div>
            </div>

            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
              <Button variant="secondary" disabled={!addForm.date || !(addForm.time === '__custom__' ? addCustomTime : addForm.time) || addSubmitting} loading={addSubmittingSkip} onClick={() => submitAdd(true)}>
                Add to schedule but skip notifications
              </Button>
              <Button variant="teal" className="flex-1" disabled={!addForm.date || !(addForm.time === '__custom__' ? addCustomTime : addForm.time) || addSubmittingSkip} loading={addSubmitting} onClick={() => submitAdd(false)}>
                <CheckCircle2 size={14} /> Add to schedule
              </Button>
            </div>
          </div>
        </div>
      )}
      {/* ── Chart note modal ── */}
      {noteModalAppt && (
        <EncounterNoteModal
          appointment={noteModalAppt}
          childId={noteModalChildId}
          providerId={provider.id}
          onClose={() => setNoteModalAppt(null)}
        />
      )}

      {/* ── Charge card modal ── */}
      {chargeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !chargeSubmitting && setChargeTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-[#EEEDFE] flex items-center justify-center flex-shrink-0">
                <CreditCard size={18} className="text-[#7F77DD]" />
              </div>
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Charge card on file</h2>
            </div>

            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] mb-4 space-y-0.5">
              <div className="font-medium text-[#1A1A2E]">{chargeTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">{chargeTarget.zone}</div>
            </div>

            {chargeSuccess ? (
              <div className="text-center py-4">
                <div className="text-[#1D9E75] font-medium text-[15px]">Payment successful!</div>
                <div className="text-[13px] text-[#1A1A2E] mt-1">
                  ${(chargeSuccess.amount / 100).toFixed(2)} charged{chargeSuccess.last4 ? ` to card ending in ${chargeSuccess.last4}` : ''}
                </div>
              </div>
            ) : (
              <>
                <div className="mb-4">
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1.5">Amount to charge</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#555] text-[15px]">$</span>
                    <input
                      type="number"
                      min="0.50"
                      step="0.01"
                      placeholder="0.00"
                      value={chargeAmountStr}
                      onChange={e => { setChargeAmountStr(e.target.value); setChargeError(null) }}
                      className="w-full pl-7 pr-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[16px] font-sans outline-none focus:border-[#7F77DD]"
                      autoFocus
                    />
                  </div>
                  {chargeError && (
                    <p className="text-[12px] text-red-500 mt-1">{chargeError}</p>
                  )}
                </div>

                <div className="flex gap-2">
                  <Button variant="secondary" className="flex-1" onClick={() => setChargeTarget(null)} disabled={chargeSubmitting}>Cancel</Button>
                  <Button variant="primary" className="flex-1" loading={chargeSubmitting}
                    disabled={!chargeAmountStr || parseFloat(chargeAmountStr) < 0.5}
                    onClick={submitCharge}>
                    <CreditCard size={14} /> Charge ${chargeAmountStr ? parseFloat(chargeAmountStr).toFixed(2) : '0.00'}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {rnIvOpen && rnIvCtx && provider && (
        <RnIvOrderModal
          ctx={rnIvCtx}
          providerId={provider.id}
          providerRole={provider.role}
          providerName={provider.name}
          onClose={() => setRnIvOpen(false)}
          onSent={() => {
            setRnIvOpen(false)
            setOrderToast('IV fluids broadcast sent to on-call RNs')
            setTimeout(() => setOrderToast(null), 4000)
          }}
        />
      )}
      {cmaOpen && cmaCtx && provider && (
        <CmaOrderModal
          ctx={cmaCtx}
          providerId={provider.id}
          providerRole={provider.role}
          providerName={provider.name}
          onClose={() => setCmaOpen(false)}
          onSent={() => {
            setCmaOpen(false)
            setOrderToast('CMA visit broadcast sent to on-call CMAs')
            setTimeout(() => setOrderToast(null), 4000)
          }}
        />
      )}
      {orderToast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-[#1D9E75] text-white text-[13px] font-medium px-4 py-2.5 rounded-lg shadow-lg">
          {orderToast}
        </div>
      )}
      {/* AI agent sidebar — follows which appointment card is currently
          expanded so the agent is tied to that patient instead of the
          whole page. Sara 2026-11-11: she saw "No patient open" in the
          header while an appointment card was expanded right next to
          it. When nothing's expanded the agent falls back to no
          context (clinician can name the patient conversationally). */}
      <AgentChat context={(() => {
        if (!expanded) return undefined
        const a = appts.find(x => x.id === expanded)
        if (!a) return undefined
        return {
          child_id: a.child_id ?? undefined,
          appointment_id: a.id,
        }
      })()} />
    </div>
  )
}
