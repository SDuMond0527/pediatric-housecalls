import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ChevronLeft, ChevronDown, Phone, MapPin, Stethoscope, Pill, Shield, Pencil, CheckCircle2, X, UserPlus, CalendarPlus, FlaskConical, RefreshCw, Archive, Trash2, ZoomIn, Download, Eye, Send, FileText } from 'lucide-react'
import { ReferralModal } from '../components/ReferralModal'
import { format, parseISO, differenceInYears } from 'date-fns'
import { formatApiDate } from '../lib/dateUtils'
import { getEncounterNotes, getVitalsList, getChildrenByIds, getBookingRequests, getAppointments, apiFetch, providerCreateChild, archiveChildInsurance, getDoseSpotSSO, logAudit, getLabOrders, createLabOrder, emailLabOrder, getRadiologyOrders, createRadiologyOrder, emailRadiologyOrder, downloadRadiologyOrderPdf, getPatientCommunications, addPatientCommunication, deletePatientCommunication, type PatientCommunication, getDoseSpotNotifications, getPcps, addPcp, checkEligibility, archivePatient, unarchivePatient, deleteChild, updateAppointment, invokeNotifications, computeClears, getPatientBillingLog, downloadEncounterNoteHtml, deleteEncounterNote, searchPharmacies, getChronicProblems, addChronicProblem, resolveChronicProblem, providerUploadInsuranceCard, updateStickyNotes, type ChronicProblem, getResults, acknowledgeResult, type ResultRow } from '../lib/api'
import { PatientReportsSection } from '../components/PatientReportsSection'
import { PharmacyAutocomplete } from '../components/PharmacyAutocomplete'
import { PatientBillingLog, type BillingLogEntry } from '../components/PatientBillingLog'
import { useSettings } from '../contexts/PracticeSettingsContext'
import { PatientStatementModal } from './admin/PatientStatementModal'
import { Badge } from '../components/ui/Badge'
import { InsuranceEditor } from '../components/InsuranceEditor'
import { PreVisitPreviewForChildButton } from '../components/PreVisitPreview'
import { AgentChat } from '../components/AgentChat'
import { ChartNumberPill } from '../components/ChartNumberPill'
import { BookAppointmentModal } from '../components/BookAppointmentModal'
import { EncounterNoteModal } from '../components/EncounterNoteModal'
import { useAuth } from '../contexts/AuthContext'
import { GrowthChart, type GrowthVitalPoint } from '../components/GrowthChart'
import { IncompleteChartBanner } from '../components/IncompleteChartBanner'

interface VaccineEntry {
  vaccine_name: string
  cvx_code?: string
  manufacturer?: string
  lot_number?: string
  expiration_date?: string
  dose?: string
  route?: string
  site?: string
  administered_by?: string
}

interface NoteWithVisit {
  id: string
  appointment_id: string
  child_id: string
  note_type: string | null
  chief_complaint: string | null
  subjective: string | null
  objective: string | null
  assessment: string | null
  plan: string | null
  diagnoses: { code: string; name: string }[]
  cpt_codes?: { code: string; description: string; category?: string; charge_amount: number; modifier?: string; units?: number }[]
  is_signed: boolean
  signed_at: string | null
  co_signed_at?: string | null
  co_signed_by_name?: string | null
  pcp_faxed_at: string | null
  pcp_fax_name: string | null
  visit_type: string
  scheduled_date: string
  scheduled_time: string
  zone: string
  provider_name: string | null
  vaccine_administrations?: VaccineEntry[]
}

function calcAge(dob: string): string {
  try {
    const years = differenceInYears(new Date(), parseISO(dob))
    return `${years}y`
  } catch {
    return ''
  }
}

function formatDob(dob: string): string {
  try {
    const s = String(dob).split('T')[0]
    const [y, m, day] = s.split('-').map(Number)
    return format(new Date(y, m - 1, day), 'MMM d, yyyy')
  } catch {
    return dob
  }
}


function vitalChips(v: any): string {
  const parts: string[] = []
  if (v?.temperature_f != null) parts.push(`${v.temperature_f}°F`)
  if (v?.heart_rate != null) parts.push(`HR ${v.heart_rate}`)
  if (v?.oxygen_saturation != null) parts.push(`O2 ${v.oxygen_saturation}%`)
  if (v?.weight_lbs != null) parts.push(`${v.weight_lbs} lbs`)
  return parts.join(' · ')
}

function statusColor(status: string): string {
  const s = (status ?? '').toLowerCase()
  if (s === 'pending') return 'bg-[#F1EFE8] text-[#777]'
  if (s === 'confirmed' || s === 'accepted') return 'bg-[#EEF6FB] text-[#2D7BA6]'
  if (s === 'completed') return 'bg-[#E6F6F2] text-[#1A7D5A]'
  if (s === 'cancelled' || s === 'declined') return 'bg-[#FDEDED] text-[#991B1B]'
  return 'bg-[#F1EFE8] text-[#777]'
}

const COMMON_TESTS = [
  { code: '005009', name: 'CBC with Differential' },
  { code: '322000', name: 'Comprehensive Metabolic Panel' },
  { code: '320000', name: 'Basic Metabolic Panel' },
  { code: '303756', name: 'Lipid Panel' },
  { code: '004259', name: 'TSH' },
  { code: '001974', name: 'Free T4' },
  { code: '001453', name: 'Hemoglobin A1c' },
  { code: '081950', name: 'Vitamin D, 25-OH' },
  { code: '004598', name: 'Ferritin' },
  { code: '001040', name: 'Lead, Blood' },
  { code: '003772', name: 'Urinalysis with Microscopy' },
  { code: '008417', name: 'Strep Culture, Group A' },
  { code: '006577', name: 'Mononucleosis Screen' },
  { code: '183788', name: 'Influenza A & B' },
  { code: '188581', name: 'RSV' },
  { code: '008540', name: 'Blood Culture' },
  { code: '007898', name: 'C-Reactive Protein (CRP)' },
  { code: '005215', name: 'Erythrocyte Sedimentation Rate (ESR)' },
  { code: '001503', name: 'Vitamin B12' },
  { code: '002003', name: 'Urine Culture' },
  { code: '164640', name: 'Tissue Transglutaminase (tTG)' },
  { code: '001784', name: 'Immunoglobulin A, Quantitative' },
  { code: '001321', name: 'Iron and Total Iron Binding Capacity (TIBC)' },
  { code: '020321', name: 'PT/PTT' },
  { code: '117796', name: 'aPTT' },
  { code: '086282', name: 'von Willebrand Factor Profile' },
  { code: '001610', name: 'Fibrinogen' },
]

function LabStatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    pending:   { label: 'Pending',   cls: 'bg-[#F1EFE8] text-[#777]' },
    submitted: { label: 'Submitted', cls: 'bg-[#EEF6FB] text-[#2D7BA6]' },
    received:  { label: 'Received',  cls: 'bg-[#EEF6FB] text-[#2D7BA6]' },
    partial:   { label: 'Partial',   cls: 'bg-[#FEF3C7] text-[#92400E]' },
    resulted:  { label: 'Resulted',  cls: 'bg-[#E6F6F2] text-[#1A7D5A]' },
    cancelled: { label: 'Cancelled', cls: 'bg-[#FDEDED] text-[#991B1B]' },
  }
  const { label, cls } = map[status] ?? { label: status, cls: 'bg-[#F1EFE8] text-[#777]' }
  return <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${cls}`}>{label}</span>
}

function Field({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <div className="text-[11px] text-[#1A1A2E]">{label}</div>
      {value ? (
        <div className="text-[13px] text-[#1A1A2E] mt-0.5">{value}</div>
      ) : (
        <div className="text-[13px] text-[#1A1A2E] mt-0.5">Not on file</div>
      )}
    </div>
  )
}

export function PatientChart() {
  const { childId } = useParams<{ childId: string }>()
  const navigate = useNavigate()

  const { provider: currentProvider } = useAuth()
  // Default-open tab honors ?tab=<key> in the URL so encounter notes
  // and other pages can deep-link straight to e.g. the Labs tab.
  // Sara 2026-11-16.
  const initialTab = (() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    const valid = ['overview', 'appointments', 'encounters', 'prescribe', 'labs', 'radiology', 'growth', 'vaccines', 'medical_history', 'billing', 'communications', 'pathology_results', 'lab_results', 'documents'] as const
    return (valid as readonly string[]).includes(t ?? '') ? (t as any) : 'overview'
  })()
  const [activeTab, setActiveTab] = useState<'overview' | 'appointments' | 'encounters' | 'prescribe' | 'labs' | 'radiology' | 'growth' | 'vaccines' | 'medical_history' | 'billing' | 'communications' | 'pathology_results' | 'lab_results' | 'documents'>(initialTab)
  // Billing tab: log-book of every claim + statement for this child.
  // Loaded lazily on first tab visit to avoid a round-trip on every
  // chart open — same pattern as `labsLoaded` below.
  const [billingEntries, setBillingEntries] = useState<BillingLogEntry[]>([])
  const [billingLoading, setBillingLoading] = useState(false)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [billingLoaded, setBillingLoaded] = useState(false)
  const [billingModalClaim, setBillingModalClaim] = useState<any>(null)
  const [editNote, setEditNote] = useState<NoteWithVisit | null>(null)
  const [rescheduleTarget, setRescheduleTarget] = useState<any | null>(null)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [rescheduleTime, setRescheduleTime] = useState('')
  const [rescheduleSaving, setRescheduleSaving] = useState(false)
  const [rescheduleError, setRescheduleError] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<any | null>(null)
  const [cancelSaving, setCancelSaving] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)

  // DoseSpot e-prescribing
  const [dsLoading, setDsLoading] = useState(false)
  const [dsUrl, setDsUrl]         = useState<string | null>(null)
  const [dsError, setDsError]     = useState<string | null>(null)
  // Insurance card lightbox + download. Null when no image is being
  // viewed fullscreen. Download uses a blob fetch so cross-origin
  // Vercel Blob URLs still trigger a real download prompt.
  const [cardZoomUrl, setCardZoomUrl] = useState<string | null>(null)
  async function downloadCard(url: string, filename: string) {
    try {
      const r = await fetch(url)
      const blob = await r.blob()
      const objUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objUrl; a.download = filename; a.click()
      URL.revokeObjectURL(objUrl)
    } catch {
      // Fallback: open in a new tab if the fetch/CORS fails.
      window.open(url, '_blank')
    }
  }
  const [dsPharmNote, setDsPharmNote] = useState<string | null>(null)
  const [dsNotifCount, setDsNotifCount] = useState(0)
  const [dsNotifBreakdown, setDsNotifBreakdown] = useState<{ renewals: number; rxChanges: number; errors: number }>({ renewals: 0, rxChanges: 0, errors: 0 })
  const [child, setChild] = useState<any | null>(null)
  const [chronicProblems, setChronicProblems] = useState<ChronicProblem[]>([])
  const [addingChronic, setAddingChronic] = useState(false)
  const [newChronicLabel, setNewChronicLabel] = useState('')
  const [newChronicCode, setNewChronicCode] = useState('')
  const [notes, setNotes] = useState<NoteWithVisit[]>([])
  const [vitalsByAppt, setVitalsByAppt] = useState<Record<string, any>>({})
  const [bookingRequests, setBookingRequests] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [expandedNote, setExpandedNote] = useState<string | null>(null)

  // Edit state
  const [editingSection, setEditingSection] = useState<'contact' | 'medical' | 'insurance' | null>(null)
  const [editSaving, setEditSaving] = useState(false)
  const [editSaved, setEditSaved] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [contactEdit, setContactEdit] = useState({ first_name: '', last_name: '', nickname: '', date_of_birth: '', gender: '', parent_name: '', parent_phone: '', parent_email: '', parent_address: '', parent_city: '', parent_state: '', parent_zip: '' })
  const [medEdit, setMedEdit] = useState({ allergies: '', current_medications: '', medical_history: '', pcp: '', preferred_pharmacy: '', dosespot_pharmacy_id: null as number | null })
  const [pcpList, setPcpList] = useState<any[]>([])
  const [pcpSearch, setPcpSearch] = useState('')
  const [pcpDropdownOpen, setPcpDropdownOpen] = useState(false)
  const [selectedPcp, setSelectedPcp] = useState<any>(null)
  const [addingNewPcp, setAddingNewPcp] = useState(false)
  const [newPcpName, setNewPcpName] = useState('')
  const [newPcpFax, setNewPcpFax] = useState('')
  const [insEdit, setInsEdit] = useState({ self_pay: false, insurance_provider: '', insurance_member_id: '', insurance_group_number: '', insurance_dependent_code: '', insurance_no_dependent_code: false, insurance_subscriber_name: '', insurance_subscriber_dob: '', insurance_subscriber_gender: '', insurance_subscriber_relationship: '', insurance_card_front_url: '', insurance_card_back_url: '', insurance_eligibility_payer_name: '', insurance_eligibility_payer_id: '' })
  const [eligResult, setEligResult] = useState<any>(null)
  const [eligLoading, setEligLoading] = useState(false)
  const [eligError, setEligError] = useState('')

  const [archivingIns, setArchivingIns] = useState(false)
  const [pastInsOpen, setPastInsOpen] = useState(false)

  const [archivingPatient, setArchivingPatient] = useState(false)
  const [deletingPatient, setDeletingPatient] = useState(false)

  // Book appointment
  const [bookOpen, setBookOpen] = useState(false)
  // Referral modal — Sara 2026-09-21
  const [referralOpen, setReferralOpen] = useState(false)

  // Labs (PHC's lab-ordering flow — gated on uses_lab_orders)
  const [labOrders, setLabOrders] = useState<any[]>([])
  const [labsLoading, setLabsLoading] = useState(false)
  const [labsLoaded, setLabsLoaded] = useState(false)
  const [labsError, setLabsError] = useState<string | null>(null)

  // Results module (Pathology + Labs RESULTS — for practices on the
  // new results table instead of PHC's ordering flow). Each type lazy-
  // loads when its tab is first opened.
  const [pathologyResults, setPathologyResults] = useState<any[]>([])
  const [pathologyLoaded, setPathologyLoaded] = useState(false)
  const [labResults, setLabResults] = useState<any[]>([])
  const [labResultsLoaded, setLabResultsLoaded] = useState(false)
  const [documentResults, setDocumentResults] = useState<any[]>([])
  const [documentsLoaded, setDocumentsLoaded] = useState(false)
  const [resultsActionBusy, setResultsActionBusy] = useState<string | null>(null)
  const [orderFormOpen, setOrderFormOpen] = useState(false)
  const [orderTests, setOrderTests] = useState<{ code: string; name: string }[]>([])
  const [orderDiagnoses, setOrderDiagnoses] = useState('')
  const [orderPriority, setOrderPriority] = useState<'routine' | 'stat'>('routine')
  const [orderNotes, setOrderNotes] = useState('')
  const [orderSubmitting, setOrderSubmitting] = useState(false)
  const [orderError, setOrderError] = useState<string | null>(null)
  const [testSearch, setTestSearch] = useState('')
  const [emailingOrderId, setEmailingOrderId] = useState<string | null>(null)
  const [emailOrderResult, setEmailOrderResult] = useState<Record<string, 'sent' | 'error'>>({})

  async function handleEmailLabOrder(orderId: string) {
    setEmailingOrderId(orderId)
    try {
      await emailLabOrder(orderId)
      setEmailOrderResult(prev => ({ ...prev, [orderId]: 'sent' }))
    } catch {
      setEmailOrderResult(prev => ({ ...prev, [orderId]: 'error' }))
    } finally {
      setEmailingOrderId(null)
    }
  }

  async function loadLabs() {
    if (!childId) return
    setLabsLoading(true)
    setLabsError(null)
    try {
      const data = await getLabOrders(childId)
      setLabOrders(data ?? [])
      setLabsLoaded(true)
    } catch (e: any) {
      setLabsError(e.message || 'Failed to load lab orders')
    } finally {
      setLabsLoading(false)
    }
  }

  // Results-module loaders — one per type, mirrors the lazy-load
  // pattern loadLabs uses. Results are rendered chronologically on
  // the Pathology / Labs chart tabs (separate from the top-nav
  // inboxes which aggregate across the whole practice).
  async function loadPathologyResults() {
    if (!childId) return
    try {
      const data = await getResults({ type: 'pathology', child_id: childId, limit: 200 })
      setPathologyResults(data ?? [])
      setPathologyLoaded(true)
    } catch { setPathologyLoaded(true) }
  }
  async function loadLabResults() {
    if (!childId) return
    try {
      const data = await getResults({ type: 'lab', child_id: childId, limit: 200 })
      setLabResults(data ?? [])
      setLabResultsLoaded(true)
    } catch { setLabResultsLoaded(true) }
  }
  async function loadDocumentResults() {
    if (!childId) return
    try {
      const data = await getResults({ type: 'document', child_id: childId, limit: 200 })
      setDocumentResults(data ?? [])
      setDocumentsLoaded(true)
    } catch { setDocumentsLoaded(true) }
  }
  async function signChartResult(_id: string, _type: 'pathology' | 'lab') {
    // Sign is no longer available from the chart Results tab — the
    // signing flow needs the diagnosis picker + plan textarea, which
    // lives on the Pathology/Labs inbox. Chart surfaces redirect
    // "Review" clicks to the inbox instead. Sara 2026-11-16.
    alert('Open the result from the Pathology or Labs inbox to review, pick a diagnosis, and enter a plan.')
  }
  async function ackChartResult(id: string, type: 'pathology' | 'lab', channel: string) {
    setResultsActionBusy(id)
    try {
      await acknowledgeResult(id, { ack_channel: channel })
      if (type === 'pathology') await loadPathologyResults()
      else                      await loadLabResults()
    } catch (e: any) { alert('Acknowledge failed: ' + (e?.message ?? '')) }
    finally { setResultsActionBusy(null) }
  }

  async function submitLabOrder() {
    if (!childId || !orderTests.length) return
    setOrderSubmitting(true)
    setOrderError(null)
    try {
      const order = await createLabOrder({
        child_id: childId,
        tests: orderTests,
        diagnoses: orderDiagnoses.split(',').map(s => s.trim()).filter(Boolean),
        priority: orderPriority,
        notes: orderNotes || undefined,
      })
      setLabOrders(prev => [order, ...prev])
      setOrderFormOpen(false)
      setOrderTests([])
      setOrderDiagnoses('')
      setOrderPriority('routine')
      setOrderNotes('')
    } catch (e: any) {
      setOrderError(e.message || 'Failed to place order')
    } finally {
      setOrderSubmitting(false)
    }
  }

  // Radiology — mirrors Labs. Provider picks either a chest x-ray (fixed
  // PA/Lateral) or an ultrasound (body part filled in free-text, since
  // imaging center will determine the specific CPT off the body part).
  const CHEST_XRAY_TEST = { code: '71046', name: 'PA/Lateral Chest X-ray' }

  const [radiologyOrders, setRadiologyOrders] = useState<any[]>([])
  const [radiologyLoading, setRadiologyLoading] = useState(false)
  const [radiologyLoaded, setRadiologyLoaded] = useState(false)
  const [radiologyError, setRadiologyError] = useState<string | null>(null)
  const [radOrderFormOpen, setRadOrderFormOpen] = useState(false)
  const [radOrderStudyType, setRadOrderStudyType] = useState<'chest_xray' | 'ultrasound'>('chest_xray')
  const [radOrderBodyPart, setRadOrderBodyPart] = useState('')
  const [radOrderDiagnoses, setRadOrderDiagnoses] = useState('')
  const [radOrderPriority, setRadOrderPriority] = useState<'routine' | 'stat'>('routine')
  const [radOrderNotes, setRadOrderNotes] = useState('')
  const [radOrderSubmitting, setRadOrderSubmitting] = useState(false)
  const [radOrderError, setRadOrderError] = useState<string | null>(null)
  const [emailingRadOrderId, setEmailingRadOrderId] = useState<string | null>(null)
  const [emailRadResult, setEmailRadResult] = useState<Record<string, 'sent' | 'error'>>({})
  const [downloadingRadOrderId, setDownloadingRadOrderId] = useState<string | null>(null)

  async function handleEmailRadiologyOrder(orderId: string) {
    setEmailingRadOrderId(orderId)
    try {
      await emailRadiologyOrder(orderId)
      setEmailRadResult(prev => ({ ...prev, [orderId]: 'sent' }))
    } catch {
      setEmailRadResult(prev => ({ ...prev, [orderId]: 'error' }))
    } finally {
      setEmailingRadOrderId(null)
    }
  }

  // Communications log — phone calls + text messages that are NOT text
  // visits. No billing, no claim. Just documentation inside the chart.
  const [comms, setComms] = useState<PatientCommunication[]>([])
  const [commsLoaded, setCommsLoaded] = useState(false)
  const [commsError, setCommsError] = useState<string | null>(null)
  const [commFormOpen, setCommFormOpen] = useState(false)
  const [commType, setCommType] = useState<'phone' | 'text'>('phone')
  const [commOccurredAt, setCommOccurredAt] = useState<string>(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`
  })
  const [commNotes, setCommNotes] = useState('')
  const [commSubmitting, setCommSubmitting] = useState(false)

  async function loadCommunications() {
    if (!childId) return
    setCommsError(null)
    try {
      const data = await getPatientCommunications(childId)
      setComms(data ?? [])
      setCommsLoaded(true)
    } catch (e: any) {
      setCommsError(e?.message ?? 'Failed to load communications')
    }
  }

  async function submitCommunication() {
    if (!childId) return
    if (!commNotes.trim()) { setCommsError('Enter some notes.'); return }
    setCommSubmitting(true)
    setCommsError(null)
    try {
      const row = await addPatientCommunication({
        child_id: childId,
        communication_type: commType,
        occurred_at: new Date(commOccurredAt).toISOString(),
        notes: commNotes.trim(),
      })
      setComms(prev => [row, ...prev])
      setCommFormOpen(false)
      setCommNotes('')
    } catch (e: any) {
      setCommsError(e?.message ?? 'Failed to save')
    } finally {
      setCommSubmitting(false)
    }
  }

  async function removeCommunication(id: string) {
    if (!window.confirm('Delete this entry? This cannot be undone.')) return
    try {
      await deletePatientCommunication(id)
      setComms(prev => prev.filter(c => c.id !== id))
    } catch (e: any) {
      setCommsError(e?.message ?? 'Failed to delete')
    }
  }

  async function handleDownloadRadiologyOrder(orderId: string) {
    setDownloadingRadOrderId(orderId)
    try {
      await downloadRadiologyOrderPdf(orderId)
    } catch (e: any) {
      alert(`Download failed: ${e?.message ?? 'unknown'}`)
    } finally {
      setDownloadingRadOrderId(null)
    }
  }

  async function loadRadiology() {
    if (!childId) return
    setRadiologyLoading(true)
    setRadiologyError(null)
    try {
      const data = await getRadiologyOrders(childId)
      setRadiologyOrders(data ?? [])
      setRadiologyLoaded(true)
    } catch (e: any) {
      setRadiologyError(e.message || 'Failed to load radiology orders')
    } finally {
      setRadiologyLoading(false)
    }
  }

  async function submitRadiologyOrder() {
    if (!childId) return
    if (radOrderStudyType === 'ultrasound' && !radOrderBodyPart.trim()) {
      setRadOrderError('Enter the body part to be imaged.')
      return
    }
    setRadOrderSubmitting(true)
    setRadOrderError(null)
    try {
      const test = radOrderStudyType === 'chest_xray'
        ? CHEST_XRAY_TEST
        // 76999 = Unlisted ultrasound procedure. The imaging center
        // bills the specific CPT appropriate for the body part — this
        // placeholder keeps the PDF's CPT column populated so it doesn't
        // look blank.
        : { code: '76999', name: `Ultrasound - ${radOrderBodyPart.trim()}` }
      const order = await createRadiologyOrder({
        child_id: childId,
        tests: [test],
        diagnoses: radOrderDiagnoses.split(',').map(s => s.trim()).filter(Boolean),
        priority: radOrderPriority,
        notes: radOrderNotes || undefined,
      })
      setRadiologyOrders(prev => [order, ...prev])
      setRadOrderFormOpen(false)
      setRadOrderStudyType('chest_xray')
      setRadOrderBodyPart('')
      setRadOrderDiagnoses('')
      setRadOrderPriority('routine')
      setRadOrderNotes('')
    } catch (e: any) {
      setRadOrderError(e.message || 'Failed to place order')
    } finally {
      setRadOrderSubmitting(false)
    }
  }

  // Add sibling
  const [siblingOpen, setSiblingOpen] = useState(false)
  const [siblingSubmitting, setSiblingSubmitting] = useState(false)
  const [siblingError, setSiblingError] = useState<string | null>(null)
  const [siblingDone, setSiblingDone] = useState(false)
  const [sibling, setSibling] = useState({
    first_name: '', last_name: '', date_of_birth: '', gender: '',
    // Per-child clinical fields — cannot be inherited from the sibling.
    allergies: '', current_medications: '', medical_history: '', vaccination_status: '',
  })

  useEffect(() => {
    if (!childId) return
    const cid = childId
    async function load() {
      setLoading(true)
      const [childrenRes, notesRes, vitalsRes, bookingRes, apptRes, chronicRes] = await Promise.all([
        getChildrenByIds([cid]).catch(() => [] as any[]),
        getEncounterNotes({ child_id: cid }).catch(() => [] as NoteWithVisit[]),
        getVitalsList({ child_id: cid }).catch(() => [] as any[]),
        getBookingRequests({ child_id: cid }).catch(() => [] as any[]),
        getAppointments({ child_id: cid }).catch(() => [] as any[]),
        getChronicProblems(cid).catch(() => ({ problems: [] })),
      ])
      setChronicProblems(chronicRes?.problems ?? [])
      const loadedChild = childrenRes?.[0] ?? null
      setChild(loadedChild)
      logAudit('view_patient', 'child', cid)
      // Load PCP directory and pre-select if child has one linked
      getPcps().then(pcps => {
        setPcpList(pcps ?? [])
        if (loadedChild?.pcp_id) {
          const found = (pcps ?? []).find((p: any) => p.id === loadedChild.pcp_id)
          if (found) setSelectedPcp(found)
        }
      }).catch(() => {})
      setNotes(notesRes ?? [])
      const byAppt: Record<string, any> = {}
      ;(vitalsRes ?? []).forEach((v: any) => { byAppt[v.appointment_id] = v })
      setVitalsByAppt(byAppt)
      // Display from appointments only. booking_requests was previously merged in
      // as a second source of truth, which caused the patient chart to display
      // stale dates whenever an appointment was rescheduled but its linked
      // booking_request wasn't (or when the appointment was added manually and
      // had no booking_request at all). Appointments are the authoritative record.
      void bookingRes  // kept in destructure for backwards-compat; not displayed
      const appts = apptRes ?? []
      const mergedBookings = appts
        .map((a: any) => ({ ...a, preferred_date: a.scheduled_date, _source: 'appointment' }))
        .sort((a: any, b: any) => (b.preferred_date ?? '').localeCompare(a.preferred_date ?? ''))
      setBookingRequests(mergedBookings)
      setLoading(false)
    }
    load()
  }, [childId])

  // Poll DoseSpot notification count every 30 seconds
  useEffect(() => {
    async function fetchNotifCount() {
      try {
        const { count, breakdown } = await getDoseSpotNotifications()
        setDsNotifCount(count)
        setDsNotifBreakdown(breakdown)
      } catch { /* silent — never block the UI */ }
    }
    fetchNotifCount()
    const interval = setInterval(fetchNotifCount, 30_000)
    return () => clearInterval(interval)
  }, [])

  const today = new Date().toISOString().slice(0, 10)
  const upcomingRequests = bookingRequests.filter(br => {
    const s = (br.status ?? '').toLowerCase()
    return br.preferred_date >= today && s !== 'cancelled' && s !== 'declined'
  })
  const pastRequests = bookingRequests.filter(br => {
    const s = (br.status ?? '').toLowerCase()
    return br.preferred_date < today || s === 'cancelled' || s === 'declined'
  })

  const name = child
    ? ([child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label || 'Unknown patient')
    : 'Loading…'

  const dob = child?.date_of_birth ? String(child.date_of_birth).split('T')[0] : null

  const childAgeYears = child?.date_of_birth
    ? differenceInYears(new Date(), parseISO(String(child.date_of_birth).split('T')[0]))
    : null
  const showGrowthTab = childAgeYears != null && childAgeYears >= 2 && childAgeYears <= 20
  const isMale = (child?.gender ?? '').toUpperCase().startsWith('M')

  const vaccineNotes = notes.filter(n => n.note_type === 'In-home vaccine administration' && n.is_signed && n.vaccine_administrations?.length)
  const vaccineCount = vaccineNotes.reduce((sum, n) => sum + (n.vaccine_administrations?.length ?? 0), 0)

  const { settings } = useSettings()
  const tabs = [
    { key: 'overview' as const, label: 'Overview', count: null },
    { key: 'appointments' as const, label: 'Appointments', count: bookingRequests.length },
    { key: 'encounters' as const, label: 'Encounters', count: notes.length },
    { key: 'medical_history' as const, label: 'Medical History', count: null },
    ...(settings.uses_pediatric_patients !== false
      ? [{ key: 'vaccines' as const, label: 'Vaccines', count: vaccineCount || null }]
      : []),
    { key: 'prescribe' as const, label: 'Prescribe', count: dsNotifCount || null },
    ...(settings.uses_lab_orders       ? [{ key: 'labs'      as const, label: 'Labs',      count: labOrders.length || null }] : []),
    ...(settings.uses_radiology_orders ? [{ key: 'radiology' as const, label: 'Radiology', count: radiologyOrders.length || null }] : []),
    // Results-module tabs — separate from the PHC Labs ordering tab
    // above. Shows the incoming pathology/lab reports from the new
    // unified results table.
    ...(settings.uses_results_module   ? [{ key: 'pathology_results' as const, label: 'Pathology', count: pathologyResults.length || null }] : []),
    ...(settings.uses_results_module   ? [{ key: 'lab_results'       as const, label: 'Labs',      count: labResults.length       || null }] : []),
    ...(settings.uses_results_module   ? [{ key: 'documents'          as const, label: 'Documents', count: documentResults.length  || null }] : []),
    { key: 'communications' as const, label: 'Communications', count: comms.length || null },
    { key: 'billing' as const,  label: 'Billing',   count: billingEntries.length || null },
    ...(showGrowthTab ? [{ key: 'growth' as const, label: 'Growth Chart', count: null }] : []),
  ]

  async function loadBilling() {
    if (!childId) return
    setBillingLoading(true)
    setBillingError(null)
    try {
      const rows = await getPatientBillingLog(childId)
      setBillingEntries((rows ?? []) as BillingLogEntry[])
      setBillingLoaded(true)
    } catch (e: any) {
      setBillingError(e?.message ?? 'Failed to load billing log')
    } finally {
      setBillingLoading(false)
    }
  }

  // When the biller clicks a row, open the same PatientStatementModal
  // the AdminStatements page uses. Shape the entry into the claim
  // object PatientStatementModal expects.
  function openBillingClaim(entry: BillingLogEntry) {
    setBillingModalClaim({
      id: entry.claim_id,
      payer_name: entry.payer_name,
      patient_first_name: entry.patient_first_name || child?.first_name || '',
      patient_last_name:  entry.patient_last_name  || child?.last_name  || '',
      patient_dob:        entry.patient_dob        || child?.date_of_birth || null,
      service_date:       entry.service_date,
      family_email:       child?.parent_email      || null,
      family_phone:       child?.parent_phone      || null,
      cpt_codes:          entry.cpt_codes ?? [],
      stedi_claim_id:     entry.stedi_claim_id,
      era_received_at:    entry.era_received_at,
      amount_billed_era:  entry.amount_billed_era,
      insurance_payment_era: entry.insurance_payment_era,
      contractual_adjustment_era: entry.contractual_adjustment_era,
      patient_copay_era:  entry.patient_copay_era,
      patient_deductible_era: entry.patient_deductible_era,
      patient_coinsurance_era: entry.patient_coinsurance_era,
      patient_non_covered_era: entry.patient_non_covered_era,
    })
  }

  async function launchDoseSpot() {
    if (!childId) return
    setDsLoading(true)
    setDsError(null)
    setDsPharmNote(null)
    setDsUrl(null)
    try {
      const { ssoUrl, syncError, pharmacySyncNote } = await getDoseSpotSSO(childId)
      setDsUrl(ssoUrl)
      if (syncError) setDsError(`Warning: patient sync failed — ${syncError}. DoseSpot opened without patient context.`)
      if (pharmacySyncNote) setDsPharmNote(pharmacySyncNote)
    } catch (e: any) {
      setDsError(e.message ?? 'Could not launch DoseSpot')
    } finally {
      setDsLoading(false)
    }
  }

  function startEdit(section: 'contact' | 'medical' | 'insurance') {
    setEditError(null)
    setEditSaved(false)
    if (section === 'contact') {
      setContactEdit({
        first_name: child?.first_name || '',
        last_name: child?.last_name || '',
        nickname: child?.nickname || '',
        date_of_birth: child?.date_of_birth ? String(child.date_of_birth).split('T')[0] : '',
        gender: child?.gender || '',
        parent_name: child?.parent_name || '',
        parent_phone: child?.parent_phone || '',
        parent_email: child?.parent_email || '',
        parent_address: child?.parent_address || '',
        parent_city: child?.parent_city || '',
        parent_state: child?.parent_state || '',
        parent_zip: child?.parent_zip || '',
      })
    } else if (section === 'medical') {
      setMedEdit({
        allergies: child?.allergies || '',
        current_medications: child?.current_medications || '',
        medical_history: child?.medical_history || '',
        pcp: child?.pcp || '',
        preferred_pharmacy: child?.preferred_pharmacy || '',
        dosespot_pharmacy_id: child?.dosespot_pharmacy_id ?? null,
      })
      setPcpSearch('')
      setPcpDropdownOpen(false)
      setAddingNewPcp(false)
      setNewPcpName('')
      setNewPcpFax('')
    } else {
      const providerLower = String(child?.insurance_provider || '').toLowerCase()
      const isSelfPay = providerLower === 'self-pay' || providerLower === 'selfpay' || providerLower === 'self pay'
      setInsEdit({
        self_pay: isSelfPay,
        insurance_provider: isSelfPay ? '' : (child?.insurance_provider || ''),
        insurance_member_id: child?.insurance_member_id || '',
        insurance_group_number: child?.insurance_group_number || '',
        insurance_dependent_code: child?.insurance_dependent_code || '',
        insurance_no_dependent_code: !!child?.insurance_no_dependent_code,
        insurance_subscriber_name: child?.insurance_subscriber_name || '',
        insurance_subscriber_dob: child?.insurance_subscriber_dob ? String(child.insurance_subscriber_dob).split('T')[0] : '',
        insurance_subscriber_gender: child?.insurance_subscriber_gender || '',
        insurance_subscriber_relationship: child?.insurance_subscriber_relationship || '',
        insurance_card_front_url: child?.insurance_card_front_url || '',
        insurance_card_back_url: child?.insurance_card_back_url || '',
        insurance_eligibility_payer_name: child?.insurance_eligibility_payer_name || '',
        insurance_eligibility_payer_id:   child?.insurance_eligibility_payer_id   || '',
      })
    }
    setEditingSection(section)
  }

  async function saveEdit(section: 'contact' | 'medical' | 'insurance') {
    if (!childId) return
    setEditSaving(true)
    setEditError(null)
    try {
      let body: any = section === 'contact' ? contactEdit : section === 'medical' ? medEdit : insEdit
      if (section === 'medical') {
        body = { ...body, pcp_id: selectedPcp?.id ?? null }
      }
      if (section === 'insurance') {
        // Self-pay overrides every other insurance field. See memory:
        // feedback_extract_shared_code_first_try.md
        const isSelf = !!insEdit.self_pay
        // "No dependent code" wins over anything in the dep field — if
        // the biller ticks the box, nothing lingers to be appended at
        // claim submit. Sara 2026-11-09.
        const noDep = !!insEdit.insurance_no_dependent_code
        body = {
          insurance_provider:                isSelf ? 'Self-pay' : (insEdit.insurance_provider || null),
          insurance_member_id:               isSelf ? null : (insEdit.insurance_member_id || null),
          insurance_group_number:            isSelf ? null : (insEdit.insurance_group_number || null),
          insurance_dependent_code:          isSelf || noDep ? null : (insEdit.insurance_dependent_code || null),
          insurance_no_dependent_code:       isSelf ? false : noDep,
          insurance_subscriber_name:         isSelf ? null : (insEdit.insurance_subscriber_name || null),
          insurance_subscriber_dob:          isSelf ? null : (insEdit.insurance_subscriber_dob || null),
          insurance_subscriber_gender:       isSelf ? null : (insEdit.insurance_subscriber_gender || null),
          insurance_subscriber_relationship: isSelf ? null : (insEdit.insurance_subscriber_relationship || null),
          insurance_card_front_url:          isSelf ? null : (insEdit.insurance_card_front_url || null),
          insurance_card_back_url:           isSelf ? null : (insEdit.insurance_card_back_url || null),
          // Eligibility payer override (TPA-administered plans). Self-pay
          // clears it; otherwise persist whatever the admin typed.
          insurance_eligibility_payer_name:  isSelf ? null : (insEdit.insurance_eligibility_payer_name?.trim() || null),
          insurance_eligibility_payer_id:    isSelf ? null : (insEdit.insurance_eligibility_payer_id?.trim()   || null),
        }
      }
      // Compute _clear: any field that went from non-empty on the current
      // child to empty on the edit. Server nulls those columns; COALESCE
      // would otherwise preserve the old value. See feedback_extract_
      // shared_code_first_try.md.
      const CLEARABLE_BY_SECTION: Record<string, string[]> = {
        contact:   ['parent_phone', 'parent_email', 'parent_address', 'parent_city', 'parent_state', 'parent_zip'],
        medical:   ['allergies', 'current_medications', 'medical_history', 'preferred_pharmacy', 'dosespot_pharmacy_id', 'pcp', 'pcp_id', 'vaccination_status'],
        insurance: ['insurance_provider', 'insurance_member_id', 'insurance_group_number', 'insurance_dependent_code', 'insurance_subscriber_name', 'insurance_subscriber_dob', 'insurance_subscriber_gender', 'insurance_subscriber_relationship', 'insurance_card_front_url', 'insurance_card_back_url', 'insurance_eligibility_payer_name', 'insurance_eligibility_payer_id'],
      }
      const clears = computeClears(child ?? {}, body, CLEARABLE_BY_SECTION[section] || [])
      const payload = clears.length ? { ...body, _clear: clears } : body
      const updated = await apiFetch<any>(`/api/children/${childId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
      setChild((prev: any) => ({ ...prev, ...updated }))
      setEditingSection(null)
      setEditSaved(true)
      setTimeout(() => setEditSaved(false), 2500)
    } catch (e: any) {
      setEditError(e.message ?? 'Save failed')
    } finally {
      setEditSaving(false)
    }
  }

  async function archiveInsurance() {
    if (!childId) return
    setArchivingIns(true)
    try {
      const updated = await archiveChildInsurance(childId)
      setChild((prev: any) => ({ ...prev, ...updated }))
      startEdit('insurance')
    } catch (e: any) {
      alert(e.message ?? 'Failed to archive insurance')
    } finally {
      setArchivingIns(false)
    }
  }

  async function handleArchivePatient() {
    if (!childId || !child) return
    const isArchived = child.is_archived
    const verb = isArchived ? 'unarchive' : 'archive'
    if (!confirm(`${isArchived ? 'Unarchive' : 'Archive'} ${name}? ${isArchived ? 'They will appear in the active patient list.' : 'They will be hidden from the active patient list but no data will be deleted.'}`)) return
    setArchivingPatient(true)
    try {
      const updated = isArchived ? await unarchivePatient(childId) : await archivePatient(childId)
      setChild((prev: any) => ({ ...prev, ...updated }))
    } catch (e: any) {
      alert(e.message ?? `Failed to ${verb} patient`)
    } finally {
      setArchivingPatient(false)
    }
  }

  async function handleDeletePatient() {
    if (!childId || !child) return
    if (!confirm(`Permanently delete ${name}?\n\nThis removes ALL records: appointments, encounter notes, and claims. This cannot be undone.\n\nConsider archiving instead if you may need this record in the future.`)) return
    setDeletingPatient(true)
    try {
      await deleteChild(childId)
      navigate(-1)
    } catch (e: any) {
      alert(e.message ?? 'Failed to delete patient')
      setDeletingPatient(false)
    }
  }

  async function submitSibling() {
    const check = (val: string, msg: string) => (!val.trim() ? msg : '')
    const err = check(sibling.first_name, 'First name is required')
      || check(sibling.last_name, 'Last name is required')
      || (!sibling.date_of_birth ? 'Date of birth is required' : '')
      || (!sibling.gender ? 'Sex is required' : '')
      || check(sibling.allergies, 'Allergies is required (enter "NKDA" if none)')
      || check(sibling.current_medications, 'Current medications is required (enter "None" if none)')
      || check(sibling.medical_history, 'Medical history is required (enter "None" if none)')
      || (!sibling.vaccination_status ? 'Vaccination status is required' : '')
    if (err) { setSiblingError(err); return }
    setSiblingSubmitting(true)
    setSiblingError(null)
    try {
      await providerCreateChild({
        first_name: sibling.first_name.trim(),
        last_name: sibling.last_name.trim(),
        date_of_birth: sibling.date_of_birth,
        gender: sibling.gender,
        allergies: sibling.allergies.trim(),
        current_medications: sibling.current_medications.trim(),
        medical_history: sibling.medical_history.trim(),
        vaccination_status: sibling.vaccination_status,
        family_id: child?.family_id || null,
        parent_name: child?.parent_name || null,
        parent_phone: child?.family_phone || child?.parent_phone || null,
        parent_email: child?.family_email || child?.parent_email || null,
        parent_address: child?.family_address_line1 || child?.parent_address || null,
        parent_city: child?.family_city || child?.parent_city || null,
        parent_state: child?.family_state || child?.parent_state || null,
        parent_zip: child?.family_zip || child?.parent_zip || null,
        pcp: child?.pcp || null,
        preferred_pharmacy: child?.preferred_pharmacy || null,
        insurance_provider: child?.insurance_provider || null,
        insurance_member_id: child?.insurance_member_id || null,
        insurance_group_number: child?.insurance_group_number || null,
        insurance_subscriber_name: child?.insurance_subscriber_name || null,
        insurance_subscriber_dob: child?.insurance_subscriber_dob ? String(child.insurance_subscriber_dob).split('T')[0] : null,
        insurance_subscriber_gender: child?.insurance_subscriber_gender || null,
      })
      setSiblingDone(true)
      setSibling({ first_name: '', last_name: '', date_of_birth: '', gender: '', allergies: '', current_medications: '', medical_history: '', vaccination_status: '' })
      setTimeout(() => { setSiblingOpen(false); setSiblingDone(false) }, 1500)
    } catch (e: any) {
      setSiblingError(e.message ?? 'Failed to add sibling')
    } finally {
      setSiblingSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#FAFAF8]">
      <div className="bg-white border-b border-[#E8E8E4] px-6 py-4 sticky top-0 z-10">
        <div className="flex items-center gap-3 max-w-3xl mx-auto">
          <button
            onClick={() => navigate(-1)}
            className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#555] transition-colors flex-shrink-0"
          >
            <ChevronLeft size={18} />
          </button>
          <div className="flex-1 min-w-0">
            <div className="font-display text-[18px] font-medium text-[#1A1A2E] flex items-center gap-2 flex-wrap">
              {name}
              <ChartNumberPill value={child?.chart_number} size="md" />
              {child?.nickname && <span className="text-[13px] font-normal text-[#1A1A2E]">"{child.nickname}"</span>}
              {child?.is_archived && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#F1EFE8] text-[#1A1A2E]">Archived</span>
              )}
            </div>
            {child && (
              <div className="text-[12px] text-[#1A1A2E] mt-0.5 flex items-center gap-2 flex-wrap">
                {dob && <span>DOB {formatDob(dob)} ({calcAge(dob)})</span>}
                {child.allergies && (
                  <span className="text-[#991B1B] font-medium bg-[#FDEDED] px-1.5 py-0.5 rounded">
                    ⚠ Allergies
                  </span>
                )}
                {/* Prior-visit status — inline editable in case the
                    auto-backfill mislabels a legacy chart, or Sara
                    wants to flip a "new" to "established" after their
                    first visit is done. Saves on change; no explicit
                    Save button needed. Sara 2026-09-21. */}
                <PriorVisitStatus
                  child={child}
                  onSaved={(next) => setChild((prev: any) => ({ ...prev, previously_seen_by_phc: next }))}
                />
                {/* Pre-Visit Preview — opens one-screen summary for the
                    child's next upcoming appointment. Sara 2026-11-10. */}
                <PreVisitPreviewForChildButton
                  childId={child.id}
                  upcomingAppointmentId={(() => {
                    const todayIso = new Date().toISOString().slice(0, 10)
                    const upcoming = (bookingRequests ?? [])
                      .filter((a: any) => a._source === 'appointment' &&
                                          a.status !== 'cancelled' && a.status !== 'done' &&
                                          String(a.preferred_date ?? '').slice(0, 10) >= todayIso)
                      .sort((a: any, b: any) => (a.preferred_date ?? '').localeCompare(b.preferred_date ?? ''))
                    return upcoming[0]?.id ?? null
                  })()}
                />
              </div>
            )}
          </div>
          {child && !child.is_archived && (
            <div className="flex gap-2 flex-shrink-0 flex-wrap">
              <button
                onClick={() => setBookOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1D9E75] text-white text-[12px] font-medium rounded-lg hover:bg-[#178860] transition-colors">
                <CalendarPlus size={13} /> Book appointment
              </button>
              {settings.uses_pediatric_patients !== false && (
                <button
                  onClick={() => { setSiblingOpen(true); setSiblingError(null); setSiblingDone(false); setSibling({ first_name: '', last_name: '', date_of_birth: '', gender: '', allergies: '', current_medications: '', medical_history: '', vaccination_status: '' }) }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] transition-colors">
                  <UserPlus size={13} /> Add sibling
                </button>
              )}
              <button
                onClick={() => setReferralOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E8E8E4] text-[#1A1A2E] text-[12px] font-medium rounded-lg hover:bg-[#FAFAF8] transition-colors">
                <Send size={13} /> New referral
              </button>
              {/* Admin-only "View as parent" — opens a read-only mirror of
                  this family's parent portal (dashboard, visits, vaccines,
                  profile, billing). Hidden for non-admin providers and for
                  patients without a linked family. */}
              {currentProvider?.is_admin && child.family_id && (
                <button
                  onClick={() => navigate(`/admin/view-as-parent/${child.family_id}`)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-white text-[#7F77DD] border border-[#7F77DD] text-[12px] font-medium rounded-lg hover:bg-[#EEEDFE] transition-colors">
                  <Eye size={13} /> View as parent
                </button>
              )}
            </div>
          )}
        </div>
        <div className="flex gap-2 mt-3 max-w-3xl mx-auto">
          {tabs.map(tab => (
            <button
              key={tab.key}
              onClick={() => {
                setActiveTab(tab.key)
                if (tab.key === 'labs' && !labsLoaded) loadLabs()
                if (tab.key === 'radiology' && !radiologyLoaded) loadRadiology()
                if (tab.key === 'communications' && !commsLoaded) loadCommunications()
                if (tab.key === 'pathology_results' && !pathologyLoaded) loadPathologyResults()
                if (tab.key === 'lab_results' && !labResultsLoaded) loadLabResults()
                if (tab.key === 'documents' && !documentsLoaded) loadDocumentResults()
                if (tab.key === 'billing' && !billingLoaded) loadBilling()
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium transition-colors ${
                activeTab === tab.key
                  ? 'bg-[#7F77DD] text-white'
                  : 'bg-white text-[#555] border border-[#E8E8E4] hover:border-[#AFA9EC]'
              }`}
            >
              {tab.label}
              {tab.count !== null && (
                <span className={`text-[11px] px-1.5 py-0.5 rounded-full ${
                  activeTab === tab.key ? 'bg-white/20 text-white' : 'bg-[#F1EFE8] text-[#777]'
                }`}>
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="p-6 max-w-3xl mx-auto">
        {!loading && child && <IncompleteChartBanner child={child} onUpdated={setChild} />}
        {loading ? (
          <div className="text-center py-16 text-[#1A1A2E] text-[14px]">Loading chart…</div>
        ) : (
          <>
            {activeTab === 'overview' && (
              <div className="space-y-4">
                {/* Sticky notes — provider-only internal notes. Family
                    never sees this. Audit-logged on every save.
                    Sara 2026-11-11. */}
                <StickyNotes child={child} onSaved={(updated) => setChild((prev: any) => prev ? { ...prev, ...updated } : prev)} />
                <div className="bg-white border border-[#E8E8E4] rounded-xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Phone size={14} className="text-[#7F77DD]" />
                      <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Contact & Family</div>
                    </div>
                    {editingSection !== 'contact' && (
                      <button onClick={() => startEdit('contact')}
                        className="flex items-center gap-1 text-[11px] text-[#7F77DD] font-medium hover:underline">
                        <Pencil size={11} /> Edit
                      </button>
                    )}
                  </div>
                  {editingSection === 'contact' ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Given first name</label>
                          <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.first_name} onChange={e => setContactEdit(p => ({ ...p, first_name: e.target.value }))}
                            placeholder="Legal first name" />
                        </div>
                        <div>
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Last name</label>
                          <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.last_name} onChange={e => setContactEdit(p => ({ ...p, last_name: e.target.value }))}
                            placeholder="Last" />
                        </div>
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Nickname (optional)</label>
                        <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                          value={contactEdit.nickname} onChange={e => setContactEdit(p => ({ ...p, nickname: e.target.value }))}
                          placeholder="What they go by" />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Date of birth</label>
                          <input type="date" className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.date_of_birth} onChange={e => setContactEdit(p => ({ ...p, date_of_birth: e.target.value }))} />
                        </div>
                        <div>
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Patient sex</label>
                          <select className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white focus:border-[#7F77DD] outline-none"
                            value={contactEdit.gender} onChange={e => setContactEdit(p => ({ ...p, gender: e.target.value }))}>
                            <option value="">—</option>
                            <option value="M">Male</option>
                            <option value="F">Female</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Parent / guardian name</label>
                        <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                          value={contactEdit.parent_name} onChange={e => setContactEdit(p => ({ ...p, parent_name: e.target.value }))}
                          placeholder="e.g. Jane Smith" />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Phone</label>
                          <input type="tel" className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.parent_phone} onChange={e => setContactEdit(p => ({ ...p, parent_phone: e.target.value }))}
                            placeholder="(704) 555-0100" />
                        </div>
                        <div>
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Email</label>
                          <input type="email" className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.parent_email} onChange={e => setContactEdit(p => ({ ...p, parent_email: e.target.value }))}
                            placeholder="parent@email.com" />
                        </div>
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Street address</label>
                        <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                          value={contactEdit.parent_address} onChange={e => setContactEdit(p => ({ ...p, parent_address: e.target.value }))}
                          placeholder="123 Main St" />
                      </div>
                      <div className="grid grid-cols-5 gap-2">
                        <div className="col-span-2">
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">City</label>
                          <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.parent_city} onChange={e => setContactEdit(p => ({ ...p, parent_city: e.target.value }))}
                            placeholder="Charlotte" />
                        </div>
                        <div className="col-span-1">
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">State</label>
                          <select className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white focus:border-[#7F77DD] outline-none"
                            value={contactEdit.parent_state} onChange={e => setContactEdit(p => ({ ...p, parent_state: e.target.value }))}>
                            <option value="">—</option>
                            <option value="NC">NC</option>
                            <option value="SC">SC</option>
                            <option value="VA">VA</option>
                          </select>
                        </div>
                        <div className="col-span-2">
                          <label className="text-[11px] text-[#1A1A2E] block mb-1">Zip</label>
                          <input maxLength={5} className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                            value={contactEdit.parent_zip} onChange={e => setContactEdit(p => ({ ...p, parent_zip: e.target.value }))}
                            placeholder="28277" />
                        </div>
                      </div>
                      {editError && <div className="text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 rounded-lg">{editError}</div>}
                      <div className="flex gap-2 pt-1">
                        <button onClick={() => saveEdit('contact')} disabled={editSaving}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] disabled:opacity-50">
                          {editSaving ? 'Saving…' : 'Save'}
                        </button>
                        <button onClick={() => setEditingSection(null)}
                          className="flex items-center gap-1 px-3 py-1.5 border border-[#E8E8E4] text-[12px] text-[#555] rounded-lg hover:bg-[#F1EFE8]">
                          <X size={12} /> Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <Field label="Family" value={child?.family_display_name || child?.parent_name} />
                      <Field label="Phone" value={child?.family_phone || child?.parent_phone} />
                      <Field label="Email" value={child?.family_email || child?.parent_email} />
                      <div>
                        <div className="text-[11px] text-[#1A1A2E] flex items-center gap-1">
                          <MapPin size={11} />
                          Address
                        </div>
                        {(() => {
                          const line1 = child?.family_address_line1 || child?.parent_address
                          const city  = child?.family_city  || child?.parent_city
                          const state = child?.family_state || child?.parent_state
                          const zip   = child?.family_zip   || child?.parent_zip
                          if (!line1 && !city && !state && !zip) {
                            return <div className="text-[13px] text-[#1A1A2E] mt-0.5">Not on file</div>
                          }
                          const cityStateZip = [city, state, zip].filter(Boolean).join(' ')
                          const full = [line1, cityStateZip].filter(Boolean).join(', ')
                          return <div className="text-[13px] text-[#1A1A2E] mt-0.5">{full}</div>
                        })()}
                      </div>
                    </div>
                  )}
                </div>

                <div className="bg-white border border-[#E8E8E4] rounded-xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Stethoscope size={14} className="text-[#7F77DD]" />
                      <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Medical Information</div>
                    </div>
                    {editingSection !== 'medical' && (
                      <button onClick={() => startEdit('medical')}
                        className="flex items-center gap-1 text-[11px] text-[#7F77DD] font-medium hover:underline">
                        <Pencil size={11} /> Edit
                      </button>
                    )}
                  </div>
                  {editingSection === 'medical' ? (
                    <div className="space-y-3">
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] flex items-center gap-1 mb-1"><Pill size={11} /> Drug &amp; food allergies</label>
                        <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                          value={medEdit.allergies} onChange={e => setMedEdit(p => ({ ...p, allergies: e.target.value }))}
                          placeholder="e.g. Penicillin, peanuts — or NKDA" />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Current medications</label>
                        <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                          value={medEdit.current_medications} onChange={e => setMedEdit(p => ({ ...p, current_medications: e.target.value }))}
                          placeholder="e.g. Zyrtec 5mg daily — or None" />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Medical history</label>
                        <textarea rows={2} className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none resize-none"
                          value={medEdit.medical_history} onChange={e => setMedEdit(p => ({ ...p, medical_history: e.target.value }))}
                          placeholder="e.g. Asthma, ADHD, prior surgeries..." />
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Primary care practice</label>
                        {selectedPcp ? (
                          <div className="flex items-center gap-2 px-3 py-2 border border-[#7F77DD] rounded-lg bg-[#EEEDFE]">
                            <div className="flex-1 min-w-0">
                              <div className="text-[13px] font-medium text-[#1A1A2E] truncate">{selectedPcp.name}</div>
                              {selectedPcp.fax_number && <div className="text-[11px] text-[#1A1A2E]">Fax: {selectedPcp.fax_number}</div>}
                            </div>
                            <button onClick={() => { setSelectedPcp(null); setPcpSearch('') }} className="text-[#1A1A2E] hover:text-[#555] flex-shrink-0"><X size={14} /></button>
                          </div>
                        ) : addingNewPcp ? (
                          <div className="space-y-2 border border-[#E8E8E4] rounded-lg p-3">
                            <div className="text-[11px] text-[#555] font-medium">Add new practice to directory</div>
                            <input className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                              placeholder="Practice name" value={newPcpName} onChange={e => setNewPcpName(e.target.value)} autoFocus />
                            <input className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                              placeholder="Fax number" value={newPcpFax} onChange={e => setNewPcpFax(e.target.value)} />
                            <div className="flex gap-2">
                              <button
                                onClick={async () => {
                                  if (!newPcpName.trim()) return
                                  try {
                                    const created = await addPcp({ name: newPcpName.trim(), fax_number: newPcpFax.trim() || undefined })
                                    setPcpList(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)))
                                    setSelectedPcp(created)
                                    setAddingNewPcp(false)
                                    setNewPcpName('')
                                    setNewPcpFax('')
                                  } catch {}
                                }}
                                className="px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8]">
                                Add &amp; select
                              </button>
                              <button onClick={() => { setAddingNewPcp(false); setNewPcpName(''); setNewPcpFax('') }}
                                className="px-3 py-1.5 border border-[#E8E8E4] text-[12px] text-[#555] rounded-lg hover:bg-[#F1EFE8]">
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="relative">
                            <input
                              className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                              placeholder="Search practice name…"
                              value={pcpSearch}
                              onChange={e => { setPcpSearch(e.target.value); setPcpDropdownOpen(true) }}
                              onFocus={() => setPcpDropdownOpen(true)}
                            />
                            {pcpDropdownOpen && (
                              <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-white border border-[#E8E8E4] rounded-xl shadow-lg max-h-52 overflow-y-auto">
                                {pcpList
                                  .filter(p => {
                                    const q = pcpSearch.toLowerCase()
                                    return !q || p.name.toLowerCase().includes(q) || (p.aliases ?? []).some((a: string) => a.toLowerCase().includes(q))
                                  })
                                  .map(p => (
                                    <button key={p.id} onMouseDown={() => { setSelectedPcp(p); setPcpDropdownOpen(false); setPcpSearch('') }}
                                      className="w-full text-left px-3 py-2.5 hover:bg-[#FAFAF8] border-b border-[#F1EFE8] last:border-0">
                                      <div className="text-[13px] text-[#1A1A2E]">{p.name}</div>
                                      {p.fax_number && <div className="text-[11px] text-[#1A1A2E]">Fax: {p.fax_number}</div>}
                                    </button>
                                  ))
                                }
                                <button onMouseDown={() => { setPcpDropdownOpen(false); setAddingNewPcp(true) }}
                                  className="w-full text-left px-3 py-2.5 text-[12px] text-[#7F77DD] font-medium hover:bg-[#EEEDFE]">
                                  + Add new practice to directory
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      <div>
                        <label className="text-[11px] text-[#1A1A2E] block mb-1">Preferred pharmacy</label>
                        <PharmacyAutocomplete
                          value={medEdit.preferred_pharmacy}
                          pharmacyId={medEdit.dosespot_pharmacy_id}
                          defaultZip={child?.parent_zip || ''}
                          defaultState={child?.parent_state || ''}
                          search={searchPharmacies}
                          onSelect={m => setMedEdit(p => ({ ...p, preferred_pharmacy: m.label, dosespot_pharmacy_id: m.dosespot_pharmacy_id }))}
                          onClear={() => setMedEdit(p => ({ ...p, preferred_pharmacy: '', dosespot_pharmacy_id: null }))}
                        />
                      </div>
                      {editError && <div className="text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 rounded-lg">{editError}</div>}
                      <div className="flex gap-2 pt-1">
                        <button onClick={() => saveEdit('medical')} disabled={editSaving}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] disabled:opacity-50">
                          {editSaving ? 'Saving…' : 'Save'}
                        </button>
                        <button onClick={() => setEditingSection(null)}
                          className="flex items-center gap-1 px-3 py-1.5 border border-[#E8E8E4] text-[12px] text-[#555] rounded-lg hover:bg-[#F1EFE8]">
                          <X size={12} /> Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div>
                        <div className="text-[11px] text-[#1A1A2E] flex items-center gap-1">
                          <Pill size={11} />
                          Drug &amp; food allergies
                        </div>
                        {child?.allergies ? (
                          <div className="text-[13px] text-[#991B1B] bg-[#FDEDED] mt-0.5 px-2.5 py-1.5 rounded-lg">
                            {child.allergies}
                          </div>
                        ) : (
                          <div className="text-[13px] text-[#1A1A2E] mt-0.5">Not recorded</div>
                        )}
                      </div>
                      {/* Chronic problem list — carried over from encounter
                          notes where the provider starred a diagnosis. Shown
                          prominently so it's the first thing anyone sees when
                          they open the chart. Sara 2026-10-01. */}
                      <div className="mb-5 p-4 rounded-xl border border-[#F5D98F] bg-[#FEF7E6]">
                        <div className="flex items-center justify-between mb-2">
                          <div className="text-[11px] font-semibold text-[#78350F] uppercase tracking-wider">Chronic problem list</div>
                          {!addingChronic && (
                            <button onClick={() => { setAddingChronic(true); setNewChronicLabel(''); setNewChronicCode('') }}
                              className="text-[11px] font-medium text-[#78350F] hover:underline">+ Add</button>
                          )}
                        </div>
                        {chronicProblems.length === 0 && !addingChronic && (
                          <div className="text-[12px] text-[#78350F] italic">None recorded. Chronic diagnoses get added here by starring a dx in an encounter note.</div>
                        )}
                        {chronicProblems.length > 0 && (
                          <div className="space-y-1.5">
                            {chronicProblems.map(p => (
                              <div key={p.id} className="flex items-center justify-between gap-2 bg-white border border-[#F5D98F] rounded-lg px-3 py-1.5">
                                <div className="text-[13px] text-[#1A1A2E]">
                                  {p.icd10_code && <span className="font-mono text-[11px] text-[#78350F] mr-1.5">{p.icd10_code}</span>}
                                  <span>{p.label}</span>
                                  {p.added_by_name && <span className="text-[11px] text-[#78350F]/70 ml-2">· added by {p.added_by_name}</span>}
                                </div>
                                <button
                                  onClick={async () => {
                                    const reason = window.prompt(`Mark "${p.label}" as resolved? Reason (optional):`, '')
                                    if (reason === null) return
                                    try {
                                      await resolveChronicProblem(p.id, reason || undefined)
                                      setChronicProblems(prev => prev.filter(x => x.id !== p.id))
                                    } catch (e: any) {
                                      alert('Failed to resolve: ' + (e?.message ?? 'unknown'))
                                    }
                                  }}
                                  className="text-[11px] text-[#78350F] hover:underline flex-shrink-0"
                                >Resolve</button>
                              </div>
                            ))}
                          </div>
                        )}
                        {addingChronic && (
                          <div className="mt-2 bg-white border border-[#F5D98F] rounded-lg p-2 space-y-2">
                            <input value={newChronicLabel} onChange={e => setNewChronicLabel(e.target.value)}
                              placeholder='Problem description (e.g. "Asthma")'
                              className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded text-[13px] outline-none focus:border-[#78350F]" />
                            <input value={newChronicCode} onChange={e => setNewChronicCode(e.target.value.toUpperCase())}
                              placeholder="ICD-10 code (optional, e.g. J45.909)"
                              className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded text-[13px] font-mono outline-none focus:border-[#78350F]" />
                            <div className="flex gap-2">
                              <button
                                onClick={async () => {
                                  if (!childId || !newChronicLabel.trim()) return
                                  try {
                                    const row = await addChronicProblem({
                                      child_id: childId,
                                      label: newChronicLabel.trim(),
                                      icd10_code: newChronicCode.trim() || undefined,
                                      source_kind: 'manual',
                                    })
                                    setChronicProblems(prev => [row, ...prev.filter(p => p.id !== row.id)])
                                    setAddingChronic(false)
                                  } catch (e: any) {
                                    alert('Failed to add: ' + (e?.message ?? 'unknown'))
                                  }
                                }}
                                disabled={!newChronicLabel.trim()}
                                className="px-2.5 py-1 bg-[#78350F] text-white text-[12px] font-medium rounded disabled:opacity-40">
                                Add
                              </button>
                              <button onClick={() => setAddingChronic(false)}
                                className="px-2.5 py-1 border border-[#E8E8E4] text-[12px] text-[#555] rounded">
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {[
                          { label: 'Current medications', value: child?.current_medications },
                          { label: 'Medical history', value: child?.medical_history },
                          { label: 'Vaccination status', value: child?.vaccination_status },
                          { label: 'Preferred pharmacy', value: child?.preferred_pharmacy },
                        ].map(({ label, value }) => (
                          <div key={label}>
                            <div className="text-[11px] text-[#1A1A2E]">{label}</div>
                            {value ? (
                              <div className="text-[13px] text-[#1A1A2E] mt-0.5">{value}</div>
                            ) : (
                              <div className="text-[13px] text-[#1A1A2E] mt-0.5">Not recorded</div>
                            )}
                          </div>
                        ))}
                        <div>
                          <div className="text-[11px] text-[#1A1A2E]">Primary care practice</div>
                          {selectedPcp ? (
                            <div className="mt-0.5">
                              <div className="text-[13px] text-[#1A1A2E]">{selectedPcp.name}</div>
                              {selectedPcp.fax_number && <div className="text-[11px] text-[#1A1A2E]">Fax: {selectedPcp.fax_number}</div>}
                            </div>
                          ) : child?.pcp ? (
                            <div className="text-[13px] text-[#1A1A2E] mt-0.5">{child.pcp}</div>
                          ) : (
                            <div className="text-[13px] text-[#1A1A2E] mt-0.5">Not recorded</div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {settings.accepts_insurance && (
                <div className="bg-white border border-[#E8E8E4] rounded-xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Shield size={14} className="text-[#7F77DD]" />
                      <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Insurance</div>
                    </div>
                    {editingSection !== 'insurance' && (
                      <div className="flex items-center gap-2">
                        {child?.insurance_member_id && (
                          <button
                            onClick={async () => {
                              if (!childId) return
                              setEligResult(null); setEligError(''); setEligLoading(true)
                              try { setEligResult(await checkEligibility(childId, true)) }
                              catch (e: any) { setEligError(e.message ?? 'Eligibility check failed') }
                              finally { setEligLoading(false) }
                            }}
                            disabled={eligLoading}
                            className="flex items-center gap-1 text-[11px] text-[#7F77DD] font-medium border border-[#7F77DD] px-2 py-0.5 rounded hover:bg-[#EEEDFE] transition-colors disabled:opacity-50">
                            <RefreshCw size={10} className={eligLoading ? 'animate-spin' : ''} />
                            {eligLoading ? 'Checking…' : 'Verify insurance'}
                          </button>
                        )}
                        <button onClick={() => startEdit('insurance')}
                          className="flex items-center gap-1 text-[11px] text-[#7F77DD] font-medium border border-[#7F77DD] px-2 py-0.5 rounded hover:bg-[#EEEDFE] transition-colors">
                          <Pencil size={10} /> Edit current
                        </button>
                        {(child?.insurance_provider || child?.insurance_member_id) && (
                          <button
                            onClick={archiveInsurance}
                            disabled={archivingIns}
                            className="text-[11px] text-[#F59E0B] font-medium border border-[#F59E0B] px-2 py-0.5 rounded hover:bg-[#FEF9EC] transition-colors disabled:opacity-50">
                            {archivingIns ? 'Archiving…' : 'Make inactive & add new'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {editingSection === 'insurance' ? (
                    <div className="space-y-3">
                      <InsuranceEditor
                        value={{
                          self_pay: insEdit.self_pay,
                          insurance_provider: insEdit.insurance_provider,
                          insurance_member_id: insEdit.insurance_member_id,
                          insurance_group_number: insEdit.insurance_group_number,
                          insurance_dependent_code: insEdit.insurance_dependent_code,
                          insurance_no_dependent_code: insEdit.insurance_no_dependent_code,
                          insurance_subscriber_name: insEdit.insurance_subscriber_name,
                          insurance_subscriber_dob: insEdit.insurance_subscriber_dob,
                          insurance_subscriber_gender: insEdit.insurance_subscriber_gender,
                          insurance_subscriber_relationship: insEdit.insurance_subscriber_relationship,
                          insurance_card_front_url: insEdit.insurance_card_front_url,
                          insurance_card_back_url: insEdit.insurance_card_back_url,
                        }}
                        onChange={patch => setInsEdit(p => ({ ...p, ...patch }))}
                        uploadCard={childId ? (file, side) => providerUploadInsuranceCard(childId, file, side) : undefined}
                      />
                      {/* Eligibility payer override (TPA-administered plans).
                          Collapsed by default; toggle open when the card
                          shows a different eligibility contact than the
                          claims filer (MedCost + IMS, etc.). Sara 2026-11-20. */}
                      {!insEdit.self_pay && (
                        <details className="rounded-lg border border-[#E8E8E4] bg-[#FAFAF8] p-3" open={!!insEdit.insurance_eligibility_payer_id}>
                          <summary className="cursor-pointer text-[12px] font-medium text-[#1A1A2E]">
                            Different payer handles eligibility? (TPA / self-funded plan)
                          </summary>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3">
                            <label className="block">
                              <span className="block text-[11px] font-medium text-[#555] uppercase tracking-wider mb-1">Eligibility payer name</span>
                              <input
                                type="text"
                                value={insEdit.insurance_eligibility_payer_name}
                                onChange={e => setInsEdit(p => ({ ...p, insurance_eligibility_payer_name: e.target.value }))}
                                placeholder="e.g. Interactive Medical Systems"
                                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white outline-none focus:border-[#7F77DD]"
                              />
                            </label>
                            <label className="block">
                              <span className="block text-[11px] font-medium text-[#555] uppercase tracking-wider mb-1">Eligibility payer ID (EDI)</span>
                              <input
                                type="text"
                                value={insEdit.insurance_eligibility_payer_id}
                                onChange={e => setInsEdit(p => ({ ...p, insurance_eligibility_payer_id: e.target.value.trim() }))}
                                placeholder="e.g. 87765"
                                className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white outline-none focus:border-[#7F77DD] font-mono"
                              />
                            </label>
                          </div>
                          <div className="text-[11px] text-[#555] mt-2 leading-relaxed">
                            Look at the back of the insurance card — self-funded plans often list a different payer/TPA for "benefits" or "eligibility" than the one that receives claims. Enter that payer here. Claims still go to the main Insurance plan above.
                          </div>
                        </details>
                      )}
                      {editError &&<div className="text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 rounded-lg">{editError}</div>}
                      <div className="flex gap-2 pt-1">
                        <button onClick={() => saveEdit('insurance')} disabled={editSaving}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] disabled:opacity-50">
                          {editSaving ? 'Saving…' : 'Save'}
                        </button>
                        <button onClick={() => setEditingSection(null)}
                          className="flex items-center gap-1 px-3 py-1.5 border border-[#E8E8E4] text-[12px] text-[#555] rounded-lg hover:bg-[#F1EFE8]">
                          <X size={12} /> Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {child?.insurance_provider || child?.insurance_member_id || child?.insurance_group_number ? (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <Field label="Insurance plan" value={child?.insurance_provider} />
                            <Field label="Member ID" value={child?.insurance_member_id} />
                            <Field label="Group number" value={child?.insurance_group_number} />
                            {(String(child?.insurance_provider || '').toLowerCase().includes('bcbs') || String(child?.insurance_provider || '').toLowerCase().includes('blue cross')) && (
                              <Field
                                label="Dependent code (BCBS NC)"
                                value={child?.insurance_no_dependent_code
                                  ? 'No dependent code (plan does not use one)'
                                  : child?.insurance_dependent_code} />
                            )}
                            <Field label="Subscriber" value={child?.insurance_subscriber_name || child?.family_display_name} />
                            <Field label="Subscriber DOB" value={child?.insurance_subscriber_dob ? formatDob(String(child.insurance_subscriber_dob).split('T')[0]) : null} />
                            <Field label="Subscriber sex" value={child?.insurance_subscriber_gender === 'M' ? 'Male' : child?.insurance_subscriber_gender === 'F' ? 'Female' : child?.insurance_subscriber_gender} />
                            {(child?.insurance_eligibility_payer_id || child?.insurance_eligibility_payer_name) && (
                              <Field
                                label="Eligibility routed to"
                                value={
                                  (child?.insurance_eligibility_payer_name || '') +
                                  (child?.insurance_eligibility_payer_id ? ` (EDI ${child.insurance_eligibility_payer_id})` : '')
                                } />
                            )}
                          </div>
                          {(child?.insurance_card_front_url || child?.insurance_card_back_url) && (
                            <div>
                              <div className="text-[11px] text-[#1A1A2E] mb-2">Insurance card</div>
                              <div className="grid grid-cols-2 gap-3">
                                {(['front', 'back'] as const).map(side => {
                                  const url = side === 'front' ? child?.insurance_card_front_url : child?.insurance_card_back_url
                                  if (!url) return null
                                  const patient = [child?.first_name, child?.last_name].filter(Boolean).join('_') || 'patient'
                                  const filename = `${patient}_insurance_${side}.jpg`
                                  return (
                                    <div key={side}>
                                      <div className="text-[11px] text-[#1A1A2E] mb-1">{side === 'front' ? 'Front' : 'Back'}</div>
                                      <div className="relative group">
                                        <img src={url} alt={`Insurance card ${side}`}
                                          className="w-full rounded-lg border border-[#E8E8E4] object-cover cursor-zoom-in"
                                          onClick={() => setCardZoomUrl(url)} />
                                        <button
                                          type="button"
                                          onClick={() => setCardZoomUrl(url)}
                                          title="Click to enlarge"
                                          className="absolute top-2 right-2 bg-white/90 hover:bg-white text-[#1A1A2E] p-1.5 rounded-lg shadow-sm border border-[#E8E8E4] transition-all opacity-70 group-hover:opacity-100">
                                          <ZoomIn size={16} />
                                        </button>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => downloadCard(url, filename)}
                                        className="mt-2 w-full flex items-center justify-center gap-1.5 text-[12px] font-medium px-3 py-1.5 rounded-lg border border-[#7F77DD] text-[#7F77DD] hover:bg-[#EEEDFE] transition-colors">
                                        <Download size={12} /> Download
                                      </button>
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-[13px] text-[#1A1A2E] text-center py-4">No active insurance on file</div>
                      )}

                      {/* Eligibility result */}
                      {eligError && (
                        <div className="mt-3 px-3 py-2 bg-[#FDEDED] text-[#991B1B] text-[12px] rounded-lg">{eligError}</div>
                      )}
                      {eligResult && (
                        <div className={`mt-3 rounded-lg border p-3 ${eligResult.active ? 'bg-[#F0FDF4] border-[#86EFAC]' : 'bg-[#FEF2F2] border-[#FECACA]'}`}>
                          <div className="flex items-center gap-2 mb-2">
                            <span className={`text-[11px] font-semibold uppercase tracking-wide ${eligResult.active ? 'text-[#166534]' : 'text-[#991B1B]'}`}>
                              {eligResult.active ? '✓ Active coverage' : '✗ Inactive / not found'}
                            </span>
                            {eligResult.planName && <span className="text-[11px] text-[#555]">— {eligResult.planName}</span>}
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            {eligResult.deductible?.individual?.total != null && (
                              <div>
                                <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wide">Ind. deductible</div>
                                <div className="text-[13px] font-medium">${eligResult.deductible.individual.total.toFixed(2)}</div>
                                {eligResult.deductible.individual.remaining != null && (
                                  <div className="text-[10px] text-[#1A1A2E]">${eligResult.deductible.individual.remaining.toFixed(2)} remaining</div>
                                )}
                              </div>
                            )}
                            {eligResult.deductible?.family?.total != null && (
                              <div>
                                <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wide">Fam. deductible</div>
                                <div className="text-[13px] font-medium">${eligResult.deductible.family.total.toFixed(2)}</div>
                                {eligResult.deductible.family.remaining != null && (
                                  <div className="text-[10px] text-[#1A1A2E]">${eligResult.deductible.family.remaining.toFixed(2)} remaining</div>
                                )}
                              </div>
                            )}
                            {eligResult.outOfPocket?.individual?.total != null && (
                              <div>
                                <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wide">Ind. OOP max</div>
                                <div className="text-[13px] font-medium">${eligResult.outOfPocket.individual.total.toFixed(2)}</div>
                                {eligResult.outOfPocket.individual.remaining != null && (
                                  <div className="text-[10px] text-[#1A1A2E]">${eligResult.outOfPocket.individual.remaining.toFixed(2)} remaining</div>
                                )}
                              </div>
                            )}
                            {eligResult.copay != null && (
                              <div>
                                <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wide">Copay</div>
                                <div className="text-[13px] font-medium">${eligResult.copay.toFixed(2)}</div>
                              </div>
                            )}
                            {eligResult.coinsurance != null && (
                              <div>
                                <div className="text-[10px] text-[#1A1A2E] uppercase tracking-wide">Coinsurance</div>
                                <div className="text-[13px] font-medium">{eligResult.coinsurance}%</div>
                              </div>
                            )}
                          </div>
                          {/* Diagnostic strip — always shown alongside the eligibility
                              verdict so we can immediately confirm what got transmitted
                              to Stedi. Especially load-bearing for BCBS NC where a
                              missing dep code silently returns 'not active'. */}
                          {eligResult.debug && (
                            <div className="mt-3 pt-3 border-t border-[#E8E8E4] text-[10px] text-[#555] space-y-0.5">
                              <div className="font-semibold text-[#1A1A2E] uppercase tracking-wide mb-1">Diagnostic — what we sent Stedi</div>
                              <div>Member ID transmitted: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.transmittedMemberId}</span> ({eligResult.debug.memberIdLength} chars)</div>
                              <div>Base member ID on file: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.baseMemberId || '(empty)'}</span></div>
                              <div>Dependent code used: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.dependentCodeUsed || '(none)'}</span></div>
                              <div>Payer resolved to: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.payerId}</span> ({eligResult.debug.payerName})</div>
                              <div>Subscriber name: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.subscriberName || '(empty)'}</span></div>
                              <div>Subscriber DOB: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.subscriberDob || '(empty)'}</span></div>
                              <div>Patient DOB: <span className="font-mono text-[#1A1A2E]">{eligResult.debug.childDob || '(empty)'}</span></div>
                              <div>Stedi benefit codes returned: <span className="font-mono text-[#1A1A2E]">{(eligResult.debug.stediBenefitCodes ?? []).join(', ') || '(none)'}</span></div>
                              {eligResult.debug.stediMessage && (
                                <div>Stedi message: <span className="font-mono text-[#991B1B]">{eligResult.debug.stediMessage}</span></div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Past insurance policies */}
                      {Array.isArray(child?.previous_insurance) && child.previous_insurance.length > 0 && (
                        <div className="mt-4 pt-4 border-t border-[#E8E8E4]">
                          <button
                            onClick={() => setPastInsOpen(o => !o)}
                            className="flex items-center gap-1.5 text-[11px] font-medium text-[#1A1A2E] hover:text-[#555] transition-colors">
                            <ChevronDown size={12} className={`transition-transform ${pastInsOpen ? 'rotate-180' : ''}`} />
                            {child.previous_insurance.length} previous polic{child.previous_insurance.length === 1 ? 'y' : 'ies'}
                          </button>
                          {pastInsOpen && (
                            <div className="mt-3 space-y-4">
                              {[...child.previous_insurance].reverse().map((p: any, i: number) => (
                                <div key={i} className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-3 space-y-2">
                                  <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider">
                                    Inactive since {p.deactivated_at ?? 'unknown date'}
                                  </div>
                                  <div className="grid grid-cols-2 gap-3">
                                    <Field label="Insurance plan" value={p.insurance_provider} />
                                    <Field label="Member ID" value={p.insurance_member_id} />
                                    <Field label="Group number" value={p.insurance_group_number} />
                                    <Field label="Subscriber" value={p.insurance_subscriber_name} />
                                    <Field label="Subscriber DOB" value={p.insurance_subscriber_dob ? formatDob(String(p.insurance_subscriber_dob).split('T')[0]) : null} />
                                    <Field label="Subscriber sex" value={p.insurance_subscriber_gender === 'M' ? 'Male' : p.insurance_subscriber_gender === 'F' ? 'Female' : p.insurance_subscriber_gender} />
                                  </div>
                                  {(p.insurance_card_front_url || p.insurance_card_back_url) && (
                                    <div className="grid grid-cols-2 gap-2 mt-2">
                                      {p.insurance_card_front_url && (
                                        <div>
                                          <div className="text-[10px] text-[#1A1A2E] mb-1">Card front</div>
                                          <a href={p.insurance_card_front_url} target="_blank" rel="noopener noreferrer">
                                            <img src={p.insurance_card_front_url} alt="Old card front"
                                              className="w-full rounded border border-[#E8E8E4] object-cover" />
                                          </a>
                                        </div>
                                      )}
                                      {p.insurance_card_back_url && (
                                        <div>
                                          <div className="text-[10px] text-[#1A1A2E] mb-1">Card back</div>
                                          <a href={p.insurance_card_back_url} target="_blank" rel="noopener noreferrer">
                                            <img src={p.insurance_card_back_url} alt="Old card back"
                                              className="w-full rounded border border-[#E8E8E4] object-cover" />
                                          </a>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
                )}
                {editSaved && (
                  <div className="flex items-center gap-2 text-[13px] text-[#085041]">
                    <CheckCircle2 size={14} /> Saved!
                  </div>
                )}

                {/* Patient management */}
                <div className="bg-white border border-[#E8E8E4] rounded-xl p-5">
                  <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-4">Patient management</div>
                  <div className="flex flex-wrap gap-3">
                    <button
                      disabled={archivingPatient}
                      onClick={handleArchivePatient}
                      className="flex items-center gap-2 px-4 py-2 border border-[#E8E8E4] text-[13px] font-medium text-[#555] rounded-lg hover:bg-[#F1EFE8] transition-colors disabled:opacity-50">
                      <Archive size={14} />
                      {child?.is_archived ? 'Unarchive patient' : 'Archive patient'}
                    </button>
                    <button
                      disabled={deletingPatient}
                      onClick={handleDeletePatient}
                      className="flex items-center gap-2 px-4 py-2 border border-[#FECACA] text-[13px] font-medium text-[#DC2626] rounded-lg hover:bg-[#FEF2F2] transition-colors disabled:opacity-50">
                      <Trash2 size={14} />
                      Permanently delete patient
                    </button>
                  </div>
                  <p className="text-[11px] text-[#1A1A2E] mt-3">
                    Archiving hides the patient from the active list without deleting any data. Deletion is permanent and cannot be undone.
                  </p>
                </div>
              </div>
            )}

            {activeTab === 'appointments' && (
              <div className="space-y-6">
                <div>
                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-3">Upcoming</div>
                  {upcomingRequests.length === 0 ? (
                    <div className="text-[13px] text-[#1A1A2E] text-center py-6 bg-white border border-[#E8E8E4] rounded-xl">
                      No upcoming appointments
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {upcomingRequests.map(br => (
                        <div key={br.id} className="bg-white border border-[#E8E8E4] rounded-xl p-4 shadow-sm">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap mb-1.5">
                                <span className="font-display text-[15px] font-medium text-[#1A1A2E]">
                                  {br.preferred_date ? formatApiDate(br.preferred_date) : 'Date TBD'}
                                </span>
                                {br.visit_type && <Badge variant="purple">{br.visit_type}</Badge>}
                              </div>
                              <div className="text-[12px] text-[#1A1A2E] mb-1">
                                {br.zone && <span>{br.zone}</span>}
                                {br.provider_name && <span> · {br.provider_name}</span>}
                              </div>
                              {br.notes && (
                                <div className="text-[12px] text-[#555] mt-1">
                                  {br.notes.length > 100 ? br.notes.slice(0, 100) + '…' : br.notes}
                                </div>
                              )}
                            </div>
                            <span className={`text-[11px] font-medium px-2.5 py-1 rounded-full flex-shrink-0 capitalize ${statusColor(br.status)}`}>
                              {br.status ?? 'pending'}
                            </span>
                          </div>
                          {br._source === 'appointment' && br.status !== 'cancelled' && (
                            <div className="flex gap-2 mt-3 pt-3 border-t border-[#F1EFE8]">
                              <button
                                onClick={() => {
                                  setRescheduleTarget(br)
                                  setRescheduleDate(String(br.preferred_date || br.scheduled_date || '').split('T')[0])
                                  setRescheduleTime(String(br.scheduled_time || '').slice(0, 5))
                                  setRescheduleError(null)
                                }}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F1EFE8] text-[#555] text-[12px] font-medium rounded-lg hover:bg-[#E8E4D8] transition-colors"
                              >
                                <Pencil size={12} /> Reschedule
                              </button>
                              {br.status !== 'done' && (
                                <button
                                  onClick={() => { setCancelTarget(br); setCancelError(null) }}
                                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[#FEE2E2] text-[#7F1D1D] text-[12px] font-medium rounded-lg hover:bg-[#FECACA] transition-colors"
                                >
                                  <X size={12} /> Cancel visit
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-3">Past</div>
                  {pastRequests.length === 0 ? (
                    <div className="text-[13px] text-[#1A1A2E] text-center py-6 bg-white border border-[#E8E8E4] rounded-xl">
                      No past appointments
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {pastRequests.map(br => (
                        <div key={br.id} className="bg-white border border-[#E8E8E4] rounded-xl p-4 shadow-sm opacity-80">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap mb-1.5">
                                <span className="font-display text-[15px] font-medium text-[#1A1A2E]">
                                  {br.preferred_date ? formatApiDate(br.preferred_date) : 'Date TBD'}
                                </span>
                                {br.visit_type && <Badge variant="purple">{br.visit_type}</Badge>}
                              </div>
                              <div className="text-[12px] text-[#1A1A2E] mb-1">
                                {br.zone && <span>{br.zone}</span>}
                                {br.provider_name && <span> · {br.provider_name}</span>}
                              </div>
                              {br.notes && (
                                <div className="text-[12px] text-[#555] mt-1">
                                  {br.notes.length > 100 ? br.notes.slice(0, 100) + '…' : br.notes}
                                </div>
                              )}
                            </div>
                            <span className={`text-[11px] font-medium px-2.5 py-1 rounded-full flex-shrink-0 capitalize ${statusColor(br.status)}`}>
                              {br.status ?? 'unknown'}
                            </span>
                          </div>
                          {br._source === 'appointment' && br.status !== 'cancelled' && (
                            <div className="flex gap-2 mt-3 pt-3 border-t border-[#F1EFE8]">
                              <button
                                onClick={() => {
                                  setRescheduleTarget(br)
                                  setRescheduleDate(String(br.preferred_date || br.scheduled_date || '').split('T')[0])
                                  setRescheduleTime(String(br.scheduled_time || '').slice(0, 5))
                                  setRescheduleError(null)
                                }}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F1EFE8] text-[#555] text-[12px] font-medium rounded-lg hover:bg-[#E8E4D8] transition-colors"
                              >
                                <Pencil size={12} /> Reschedule
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'medical_history' && child && (
              <MedicalHistoryTab child={child} setChild={setChild} />
            )}

            {activeTab === 'encounters' && (
              <div>
                {notes.length === 0 ? (
                  <div className="text-center py-16">
                    <div className="text-[#1A1A2E] text-[14px]">No encounter notes on file for this patient.</div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {notes.map(note => {
                      const vitals = vitalsByAppt[note.appointment_id]
                      const chips = vitals ? vitalChips(vitals) : ''
                      const isOpen = expandedNote === note.id

                      return (
                        <div
                          key={note.id}
                          className={`border rounded-xl bg-white overflow-hidden transition-all ${
                            isOpen ? 'border-[#7F77DD]' : 'border-[#E8E8E4] hover:border-[#AFA9EC]'
                          }`}
                        >
                          <button
                            className="w-full text-left px-5 py-4 flex items-start gap-3"
                            onClick={() => setExpandedNote(isOpen ? null : note.id)}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap mb-1">
                                <span className="font-display text-[15px] font-medium text-[#1A1A2E]">
                                  {formatApiDate(note.scheduled_date)}
                                </span>
                                <Badge variant="purple">{note.visit_type}</Badge>
                                {note.is_signed && <Badge variant="teal">Signed</Badge>}
                                {note.co_signed_at && (
                                  <Badge variant="blue">
                                    Co-signed{note.co_signed_by_name ? ` · ${note.co_signed_by_name}` : ''}
                                  </Badge>
                                )}
                              </div>
                              <div className="text-[12px] text-[#1A1A2E] mb-1.5">
                                {note.provider_name && <span>{note.provider_name} · </span>}
                                {note.zone}
                              </div>
                              {chips && (
                                <div className="text-[11px] font-medium text-[#555] bg-[#F1EFE8] px-2.5 py-1 rounded-full inline-block mb-2">
                                  {chips}
                                </div>
                              )}
                              {note.chief_complaint && (
                                <div className="text-[13px] text-[#1A1A2E]">
                                  <span className="text-[#1A1A2E] text-[11px]">CC: </span>{note.chief_complaint}
                                </div>
                              )}
                              {note.diagnoses?.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 mt-2">
                                  {note.diagnoses.map(dx => (
                                    <span key={dx.code} className="text-[11px] font-medium bg-[#EEEDFE] text-[#3C3489] px-2 py-0.5 rounded-full">
                                      {dx.code} – {dx.name}
                                    </span>
                                  ))}
                                </div>
                              )}
                              {note.plan && (
                                <div className="text-[12px] text-[#555] mt-1.5 line-clamp-2">
                                  <span className="text-[#1A1A2E]">Plan: </span>
                                  {note.plan.length > 120 ? note.plan.slice(0, 120) + '…' : note.plan}
                                </div>
                              )}
                              {(note.vaccine_administrations?.length ?? 0) > 0 && (
                                <div className="text-[12px] text-[#555] mt-1.5">
                                  <span className="text-[#1A1A2E]">Vaccines: </span>
                                  {note.vaccine_administrations!.map(v => v.vaccine_name).join(', ')}
                                </div>
                              )}
                              {(note.cpt_codes?.length ?? 0) > 0 && (
                                <div className="text-[12px] text-[#555] mt-1.5">
                                  <span className="text-[#1A1A2E]">Codes: </span>
                                  {note.cpt_codes!.map(c => c.code).join(', ')}
                                </div>
                              )}
                              {!note.chief_complaint && !note.plan && note.diagnoses?.length === 0 && (note.vaccine_administrations?.length ?? 0) === 0 && (note.cpt_codes?.length ?? 0) === 0 && (
                                <div className="text-[12px] text-[#1A1A2E] italic mt-1">No encounter note content</div>
                              )}
                            </div>
                            <ChevronDown
                              size={14}
                              className={`text-[#1A1A2E] flex-shrink-0 mt-1 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                            />
                          </button>

                          {isOpen && (
                            <div className="px-5 pb-5 border-t border-[#E8E8E4] pt-4 space-y-4">
                              {vitals && (
                                <div>
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Vitals</div>
                                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                    {[
                                      { label: 'Temp', value: vitals.temperature_f != null ? `${vitals.temperature_f}°F` : null },
                                      { label: 'HR', value: vitals.heart_rate != null ? `${vitals.heart_rate} bpm` : null },
                                      { label: 'RR', value: vitals.respiratory_rate != null ? `${vitals.respiratory_rate} br/min` : null },
                                      { label: 'O2 sat', value: vitals.oxygen_saturation != null ? `${vitals.oxygen_saturation}%` : null },
                                      { label: 'Weight', value: vitals.weight_lbs != null ? `${vitals.weight_lbs} lbs` : null },
                                      { label: 'Height', value: vitals.height_in != null ? `${vitals.height_in} in` : null },
                                      { label: 'BP', value: vitals.systolic_bp != null && vitals.diastolic_bp != null ? `${vitals.systolic_bp}/${vitals.diastolic_bp}` : null },
                                    ].filter(d => d.value).map(d => (
                                      <div key={d.label} className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg px-3 py-2">
                                        <div className="text-[10px] text-[#1A1A2E] font-medium uppercase tracking-wider">{d.label}</div>
                                        <div className="text-[13px] font-medium text-[#1A1A2E] mt-0.5">{d.value}</div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {[
                                { label: 'Chief Complaint', value: note.chief_complaint },
                                { label: 'Subjective', value: note.subjective },
                                { label: 'Objective', value: note.objective },
                                { label: 'Assessment', value: note.assessment },
                                { label: 'Plan', value: note.plan },
                              ].map(({ label, value }) => value ? (
                                <div key={label}>
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-1">{label}</div>
                                  <div className="text-[13px] text-[#1A1A2E] whitespace-pre-line">{value}</div>
                                </div>
                              ) : null)}

                              {note.diagnoses?.length > 0 && (
                                <div>
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Diagnoses</div>
                                  <div className="flex flex-wrap gap-2">
                                    {note.diagnoses.map(dx => (
                                      <span key={dx.code} className="text-[12px] font-medium bg-[#EEEDFE] text-[#3C3489] px-2.5 py-1 rounded-full">
                                        {dx.code} – {dx.name}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {(note.cpt_codes?.length ?? 0) > 0 && (
                                <div>
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Procedures &amp; Fees</div>
                                  <div className="space-y-1.5">
                                    {note.cpt_codes!.map(c => {
                                      const units = parseInt(String(c.units), 10) || 1
                                      const lineTotal = (parseFloat(String(c.charge_amount)) || 0) * units
                                      return (
                                        <div key={c.code} className="flex items-center justify-between px-3 py-2 bg-white border border-[#E8E8E4] rounded-lg gap-2">
                                          <div className="flex items-center gap-2 min-w-0 flex-1">
                                            <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded flex-shrink-0 ${c.category === 'Procedure' ? 'bg-[#EEEDFE] text-[#3C3489]' : 'bg-[#FEF3E8] text-[#633806]'}`}>
                                              {c.code}
                                            </span>
                                            <span className="text-[12px] text-[#1A1A2E] truncate">{c.description}</span>
                                            {units > 1 && <span className="text-[10px] text-[#555] whitespace-nowrap">× {units} units</span>}
                                          </div>
                                          <div className="flex items-center gap-2 flex-shrink-0">
                                            {c.modifier && <span className="text-[10px] text-[#F5943A] font-medium">mod {c.modifier}</span>}
                                            <span className="text-[12px] font-medium text-[#1A1A2E] tabular-nums">${lineTotal.toFixed(2)}</span>
                                          </div>
                                        </div>
                                      )
                                    })}
                                    <div className="flex justify-end px-3 pt-1">
                                      <span className="text-[12px] font-semibold text-[#1A1A2E] tabular-nums">
                                        Total: ${note.cpt_codes!.reduce((sum, c) => {
                                          const units = parseInt(String(c.units), 10) || 1
                                          return sum + (parseFloat(String(c.charge_amount)) || 0) * units
                                        }, 0).toFixed(2)}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {(note.vaccine_administrations?.length ?? 0) > 0 && (
                                <div>
                                  <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">Vaccines Administered</div>
                                  <div className="border border-[#E8E8E4] rounded-lg overflow-hidden bg-white">
                                    <table className="w-full text-[12px]">
                                      <thead>
                                        <tr className="border-b border-[#E8E8E4] bg-[#FAFAF8]">
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Vaccine</th>
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Lot #</th>
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Exp</th>
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Dose</th>
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Route</th>
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Site</th>
                                          <th className="text-left px-3 py-1.5 text-[10px] text-[#1A1A2E] font-medium">Given by</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {(note.vaccine_administrations ?? []).map((v, i) => (
                                          <tr key={i} className={i > 0 ? 'border-t border-[#F0F0EC]' : ''}>
                                            <td className="px-3 py-2 font-medium text-[#1A1A2E]">
                                              {v.vaccine_name}
                                              {v.manufacturer && <div className="text-[10px] text-[#1A1A2E] font-normal">{v.manufacturer}</div>}
                                            </td>
                                            <td className="px-3 py-2 text-[#555]">{v.lot_number || '—'}</td>
                                            <td className="px-3 py-2 text-[#555]">{v.expiration_date || '—'}</td>
                                            <td className="px-3 py-2 text-[#555]">{v.dose || '—'}</td>
                                            <td className="px-3 py-2 text-[#555]">{v.route || '—'}</td>
                                            <td className="px-3 py-2 text-[#555]">{v.site || '—'}</td>
                                            <td className="px-3 py-2 text-[#555]">{v.administered_by || '—'}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}

                              {note.is_signed && note.signed_at && (
                                <div className="text-[11px] text-[#1A1A2E] pt-2 border-t border-[#F1EFE8] space-y-0.5">
                                  <div>
                                    Signed {format(new Date(note.signed_at), 'MMM d, yyyy h:mm a')}
                                    {note.provider_name && ` by ${note.provider_name}`}
                                  </div>
                                  {note.pcp_faxed_at ? (
                                    <div className="text-[#5a9e6f]">
                                      Faxed to {note.pcp_fax_name || 'PCP'} on {format(new Date(note.pcp_faxed_at), 'MMM d, yyyy h:mm a')}
                                    </div>
                                  ) : note.is_signed && note.pcp_fax_name ? (
                                    <div className="text-[#b08020]">Fax to {note.pcp_fax_name} pending</div>
                                  ) : note.is_signed && (
                                    <div className="text-[#1A1A2E]">No PCP on file</div>
                                  )}
                                </div>
                              )}

                              <div className="pt-2 border-t border-[#F1EFE8] flex justify-end gap-2">
                                <button
                                  onClick={() => setEditNote(note)}
                                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F1EFE8] text-[#555] text-[12px] font-medium rounded-lg hover:bg-[#E8E4D8] transition-colors"
                                >
                                  <Pencil size={12} />
                                  {note.is_signed ? 'Open note' : 'Edit note'}
                                </button>
                                {note.is_signed && (
                                  <button
                                    onClick={() => downloadEncounterNoteHtml(note.id).catch(e => alert(e?.message ?? 'Download failed'))}
                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F1EFE8] text-[#555] text-[12px] font-medium rounded-lg hover:bg-[#E8E4D8] transition-colors"
                                    title="Opens the note in a new tab. Use browser print → Save as PDF for payer portal upload."
                                  >
                                    <Download size={12} />
                                    Download
                                  </button>
                                )}
                                <button
                                  onClick={() => { launchDoseSpot(); setActiveTab('prescribe') }}
                                  disabled={dsLoading}
                                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[#EEEDFE] text-[#3C3489] text-[12px] font-medium rounded-lg hover:bg-[#7F77DD] hover:text-white transition-colors disabled:opacity-50"
                                >
                                  <FlaskConical size={12} />
                                  {dsLoading ? 'Launching…' : 'Prescribe'}
                                </button>
                                {/* Admin-only Delete. Server also enforces the
                                    is_admin gate and refuses if the note has
                                    a submitted / paid / written-off claim.
                                    Sara 2026-10-20 — cleaning up CMA-signed
                                    notes. */}
                                {currentProvider?.is_admin && (
                                  <button
                                    onClick={async () => {
                                      const noteLabel = `${note.note_type || note.visit_type || 'note'} on ${formatApiDate(note.scheduled_date ?? '', 'MMMM d, yyyy') || 'unknown date'}`
                                      if (!window.confirm(`Permanently delete this ${noteLabel}?\n\nThis also deletes any derived claim + patient statement. Cannot be undone.`)) return
                                      try {
                                        await deleteEncounterNote(note.id)
                                        setNotes(prev => prev.filter(n => n.id !== note.id))
                                      } catch (e: any) {
                                        alert(e?.message ?? 'Delete failed')
                                      }
                                    }}
                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-[#FEE2E2] text-[#991B1B] text-[12px] font-medium rounded-lg hover:bg-[#FECACA] transition-colors"
                                    title="Admin-only. Permanently removes the note (and any derived claim). Server blocks deletion once a claim has been submitted to the payer."
                                  >
                                    <Trash2 size={12} />
                                    Delete
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'labs' && (
              <div className="space-y-4">
                {/* Uploaded reports — above the order list so result PDFs
                    are the first thing a provider sees when they open Labs. */}
                {childId && <PatientReportsSection childId={childId} kind="lab" role="provider" />}

                {/* Header */}
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-display text-[15px] font-semibold text-[#1A1A2E]">Lab Orders</div>
                    <div className="text-[12px] text-[#1A1A2E] mt-0.5">Labcorp integration — orders placed here are tracked in your Labcorp account</div>
                  </div>
                  <button
                    onClick={() => { setOrderFormOpen(true); setOrderError(null) }}
                    className="flex items-center gap-1.5 px-3 py-2 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] transition-colors"
                  >
                    + New Order
                  </button>
                </div>

                {/* Order form */}
                {orderFormOpen && (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-5 shadow-sm">
                    <div className="flex items-center justify-between mb-4">
                      <div className="font-medium text-[14px] text-[#1A1A2E]">New Lab Order</div>
                      <button onClick={() => setOrderFormOpen(false)} className="text-[#1A1A2E] hover:text-[#555]"><X size={16} /></button>
                    </div>

                    {/* Test search */}
                    <div className="mb-4">
                      <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide mb-2">Select Tests</div>
                      <input
                        value={testSearch}
                        onChange={e => setTestSearch(e.target.value)}
                        placeholder="Search test name or code…"
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg mb-2 focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                      <div className="border border-[#E8E8E4] rounded-lg divide-y divide-[#F1EFE8] max-h-56 overflow-y-auto">
                        {COMMON_TESTS.filter(t =>
                          !testSearch || t.name.toLowerCase().includes(testSearch.toLowerCase()) || t.code.includes(testSearch)
                        ).map(t => {
                          const selected = orderTests.some(x => x.code === t.code)
                          return (
                            <button
                              key={t.code}
                              onClick={() => setOrderTests(prev =>
                                selected ? prev.filter(x => x.code !== t.code) : [...prev, t]
                              )}
                              className={`w-full flex items-center justify-between px-3 py-2 text-left text-[13px] transition-colors ${selected ? 'bg-[#7F77DD]/8 text-[#5B54B5]' : 'hover:bg-[#FAFAF8] text-[#1A1A2E]'}`}
                            >
                              <span>{t.name}</span>
                              <span className="text-[11px] text-[#1A1A2E] font-mono ml-3 flex-shrink-0">{t.code}{selected && ' ✓'}</span>
                            </button>
                          )
                        })}
                      </div>
                      {orderTests.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {orderTests.map(t => (
                            <span key={t.code} className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#7F77DD]/10 text-[#5B54B5] text-[11px] rounded-full font-medium">
                              {t.name}
                              <button onClick={() => setOrderTests(prev => prev.filter(x => x.code !== t.code))} className="hover:text-red-500"><X size={10} /></button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Diagnoses */}
                    <div className="mb-4">
                      <label className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide block mb-1">Diagnosis Codes (ICD-10)</label>
                      <input
                        value={orderDiagnoses}
                        onChange={e => setOrderDiagnoses(e.target.value)}
                        placeholder="e.g. Z00.129, J06.9"
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                      <div className="text-[11px] text-[#1A1A2E] mt-1">Comma-separated</div>
                    </div>

                    {/* Priority */}
                    <div className="mb-4">
                      <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide mb-2">Priority</div>
                      <div className="flex gap-2">
                        {(['routine', 'stat'] as const).map(p => (
                          <button
                            key={p}
                            onClick={() => setOrderPriority(p)}
                            className={`px-4 py-1.5 rounded-lg text-[12px] font-medium border transition-all capitalize ${orderPriority === p ? (p === 'stat' ? 'bg-red-500 text-white border-red-500' : 'bg-[#7F77DD] text-white border-[#7F77DD]') : 'border-[#E8E8E4] text-[#666] hover:bg-[#F1EFE8]'}`}
                          >
                            {p === 'stat' ? 'STAT' : 'Routine'}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Notes */}
                    <div className="mb-4">
                      <label className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide block mb-1">Notes (optional)</label>
                      <textarea
                        value={orderNotes}
                        onChange={e => setOrderNotes(e.target.value)}
                        rows={2}
                        placeholder="Any special instructions for this order…"
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                    </div>

                    {orderError && (
                      <div className="text-[12px] text-red-600 bg-red-50 px-3 py-2 rounded-lg mb-3">{orderError}</div>
                    )}

                    <div className="flex items-center gap-2 justify-end">
                      <button onClick={() => setOrderFormOpen(false)} className="px-4 py-2 text-[13px] text-[#666] border border-[#E8E8E4] rounded-lg hover:bg-[#F1EFE8] transition-colors">
                        Cancel
                      </button>
                      <button
                        onClick={submitLabOrder}
                        disabled={orderSubmitting || orderTests.length === 0}
                        className="px-4 py-2 text-[13px] bg-[#7F77DD] text-white rounded-lg hover:bg-[#6C64C8] transition-colors disabled:opacity-50 font-medium"
                      >
                        {orderSubmitting ? 'Placing…' : 'Place Order'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Order list */}
                {labsLoading ? (
                  <div className="text-center py-8 text-[13px] text-[#1A1A2E]">Loading…</div>
                ) : labsError ? (
                  <div className="text-[13px] text-red-500 bg-red-50 px-4 py-3 rounded-xl">{labsError}</div>
                ) : labOrders.length === 0 ? (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-8 shadow-sm text-center">
                    <div className="text-[13px] text-[#1A1A2E]">No lab orders yet for this patient.</div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {labOrders.map(order => (
                      <div key={order.id} className="bg-white border border-[#E8E8E4] rounded-xl p-4 shadow-sm">
                        <div className="flex items-start justify-between mb-2">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              {(order.tests ?? []).map((t: any) => (
                                <span key={t.code} className="px-2 py-0.5 bg-[#F1EFE8] text-[#555] text-[11px] rounded-full font-medium">{t.name}</span>
                              ))}
                              {order.priority === 'stat' && (
                                <span className="px-2 py-0.5 bg-red-100 text-red-600 text-[11px] rounded-full font-semibold">STAT</span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#1A1A2E] mt-1">
                              Ordered by {order.provider_name} · {order.created_at ? format(new Date(order.created_at), 'MMM d, yyyy') : ''}
                            </div>
                            {order.diagnoses?.length > 0 && (
                              <div className="text-[11px] text-[#1A1A2E] mt-0.5">Dx: {order.diagnoses.join(', ')}</div>
                            )}
                          </div>
                          <LabStatusBadge status={order.status} />
                        </div>

                        {order.labcorp_order_id && (
                          <div className="text-[11px] text-[#1A1A2E] mt-1">Labcorp ID: <span className="font-mono">{order.labcorp_order_id}</span></div>
                        )}

                        {order.status === 'pending' && (
                          <div className="mt-3 pt-3 border-t border-[#F1EFE8] flex items-center gap-3">
                            <button
                              onClick={() => handleEmailLabOrder(order.id)}
                              disabled={emailingOrderId === order.id}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-[#7F77DD] text-[#7F77DD] rounded-lg hover:bg-[#7F77DD]/8 transition-colors disabled:opacity-50"
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
                              {emailingOrderId === order.id ? 'Sending…' : 'Email order to patient'}
                            </button>
                            {emailOrderResult[order.id] === 'sent' && (
                              <span className="text-[12px] text-emerald-600 font-medium">Sent ✓</span>
                            )}
                            {emailOrderResult[order.id] === 'error' && (
                              <span className="text-[12px] text-red-500">Failed — check patient email on file</span>
                            )}
                          </div>
                        )}

                        {order.results?.length > 0 && (
                          <div className="mt-3 pt-3 border-t border-[#F1EFE8]">
                            <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide mb-2">Results</div>
                            {order.results.map((r: any) => (
                              <div key={r.id} className="text-[12px] text-[#1A1A2E] bg-[#FAFAF8] rounded-lg p-3">
                                {r.report_date && <div className="text-[11px] text-[#1A1A2E] mb-1">Reported {format(new Date(r.report_date), 'MMM d, yyyy')}</div>}
                                <pre className="whitespace-pre-wrap font-sans text-[12px]">{typeof r.result_data === 'string' ? r.result_data : JSON.stringify(r.result_data, null, 2)}</pre>
                              </div>
                            ))}
                          </div>
                        )}

                        {order.notes && (
                          <div className="text-[12px] text-[#777] mt-2 pt-2 border-t border-[#F1EFE8]">{order.notes}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'radiology' && (
              <div className="space-y-4">
                {/* Uploaded radiology reports — surfaced first for the
                    same reason as the Labs tab. */}
                {childId && <PatientReportsSection childId={childId} kind="radiology" role="provider" />}

                {/* Header */}
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-display text-[15px] font-semibold text-[#1A1A2E]">Radiology Orders</div>
                    <div className="text-[12px] text-[#1A1A2E] mt-0.5">Order a chest x-ray or ultrasound — parent takes the PDF to any outpatient imaging center</div>
                  </div>
                  <button
                    onClick={() => { setRadOrderFormOpen(true); setRadOrderError(null) }}
                    className="flex items-center gap-1.5 px-3 py-2 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] transition-colors"
                  >
                    + New Order
                  </button>
                </div>

                {/* Order form */}
                {radOrderFormOpen && (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-5 shadow-sm">
                    <div className="flex items-center justify-between mb-4">
                      <div className="font-medium text-[14px] text-[#1A1A2E]">New Radiology Order</div>
                      <button onClick={() => setRadOrderFormOpen(false)} className="text-[#1A1A2E] hover:text-[#555]"><X size={16} /></button>
                    </div>

                    {/* Study type picker */}
                    <div className="mb-4">
                      <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide mb-2">Study</div>
                      <div className="flex gap-2 mb-2">
                        {([
                          { value: 'chest_xray', label: 'Chest X-ray' },
                          { value: 'ultrasound', label: 'Ultrasound' },
                        ] as const).map(opt => (
                          <button
                            key={opt.value}
                            onClick={() => { setRadOrderStudyType(opt.value); if (opt.value === 'chest_xray') setRadOrderBodyPart('') }}
                            className={`px-4 py-1.5 rounded-lg text-[12px] font-medium border transition-all ${radOrderStudyType === opt.value ? 'bg-[#7F77DD] text-white border-[#7F77DD]' : 'border-[#E8E8E4] text-[#666] hover:bg-[#F1EFE8]'}`}
                          >{opt.label}</button>
                        ))}
                      </div>
                      {radOrderStudyType === 'chest_xray' && (
                        <div className="flex items-center justify-between px-3 py-2 bg-[#F1EFE8] rounded-lg">
                          <span className="text-[13px] text-[#1A1A2E]">{CHEST_XRAY_TEST.name}</span>
                          <span className="text-[11px] text-[#1A1A2E] font-mono">CPT {CHEST_XRAY_TEST.code}</span>
                        </div>
                      )}
                      {radOrderStudyType === 'ultrasound' && (
                        <div>
                          <input
                            value={radOrderBodyPart}
                            onChange={e => setRadOrderBodyPart(e.target.value)}
                            placeholder="Body part (e.g. Right kidney, Abdomen complete, Scrotal)"
                            className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                          />
                          <div className="text-[11px] text-[#1A1A2E] mt-1">The imaging center bills the specific CPT off the body part.</div>
                        </div>
                      )}
                    </div>

                    {/* Diagnoses */}
                    <div className="mb-4">
                      <label className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide block mb-1">Diagnosis Codes (ICD-10)</label>
                      <input
                        value={radOrderDiagnoses}
                        onChange={e => setRadOrderDiagnoses(e.target.value)}
                        placeholder="e.g. J18.9, R05.9"
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                      <div className="text-[11px] text-[#1A1A2E] mt-1">Comma-separated</div>
                    </div>

                    {/* Priority */}
                    <div className="mb-4">
                      <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide mb-2">Priority</div>
                      <div className="flex gap-2">
                        {(['routine', 'stat'] as const).map(p => (
                          <button
                            key={p}
                            onClick={() => setRadOrderPriority(p)}
                            className={`px-4 py-1.5 rounded-lg text-[12px] font-medium border transition-all capitalize ${radOrderPriority === p ? (p === 'stat' ? 'bg-red-500 text-white border-red-500' : 'bg-[#7F77DD] text-white border-[#7F77DD]') : 'border-[#E8E8E4] text-[#666] hover:bg-[#F1EFE8]'}`}
                          >
                            {p === 'stat' ? 'STAT' : 'Routine'}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Notes */}
                    <div className="mb-4">
                      <label className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide block mb-1">Notes (optional)</label>
                      <textarea
                        value={radOrderNotes}
                        onChange={e => setRadOrderNotes(e.target.value)}
                        rows={2}
                        placeholder="Any special instructions for this order…"
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                    </div>

                    {radOrderError && (
                      <div className="text-[12px] text-red-600 bg-red-50 px-3 py-2 rounded-lg mb-3">{radOrderError}</div>
                    )}

                    <div className="flex items-center gap-2 justify-end">
                      <button onClick={() => setRadOrderFormOpen(false)} className="px-4 py-2 text-[13px] text-[#666] border border-[#E8E8E4] rounded-lg hover:bg-[#F1EFE8] transition-colors">
                        Cancel
                      </button>
                      <button
                        onClick={submitRadiologyOrder}
                        disabled={radOrderSubmitting}
                        className="px-4 py-2 text-[13px] bg-[#7F77DD] text-white rounded-lg hover:bg-[#6C64C8] transition-colors disabled:opacity-50 font-medium"
                      >
                        {radOrderSubmitting ? 'Placing…' : 'Place Order'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Order list */}
                {radiologyLoading ? (
                  <div className="text-center py-8 text-[13px] text-[#1A1A2E]">Loading…</div>
                ) : radiologyError ? (
                  <div className="text-[13px] text-red-500 bg-red-50 px-4 py-3 rounded-xl">{radiologyError}</div>
                ) : radiologyOrders.length === 0 ? (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-8 shadow-sm text-center">
                    <div className="text-[13px] text-[#1A1A2E]">No radiology orders yet for this patient.</div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {radiologyOrders.map(order => (
                      <div key={order.id} className="bg-white border border-[#E8E8E4] rounded-xl p-4 shadow-sm">
                        <div className="flex items-start justify-between mb-2">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              {(order.tests ?? []).map((t: any) => (
                                <span key={t.code} className="px-2 py-0.5 bg-[#F1EFE8] text-[#555] text-[11px] rounded-full font-medium">{t.name}</span>
                              ))}
                              {order.priority === 'stat' && (
                                <span className="px-2 py-0.5 bg-red-100 text-red-600 text-[11px] rounded-full font-semibold">STAT</span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#1A1A2E] mt-1">
                              Ordered by {order.provider_name} · {order.created_at ? format(new Date(order.created_at), 'MMM d, yyyy') : ''}
                            </div>
                            {order.diagnoses?.length > 0 && (
                              <div className="text-[11px] text-[#1A1A2E] mt-0.5">Dx: {order.diagnoses.join(', ')}</div>
                            )}
                          </div>
                          <LabStatusBadge status={order.status} />
                        </div>

                        {order.status === 'pending' && (
                          <div className="mt-3 pt-3 border-t border-[#F1EFE8] flex items-center gap-3 flex-wrap">
                            <button
                              onClick={() => handleEmailRadiologyOrder(order.id)}
                              disabled={emailingRadOrderId === order.id}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-[#7F77DD] text-[#7F77DD] rounded-lg hover:bg-[#7F77DD]/8 transition-colors disabled:opacity-50"
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
                              {emailingRadOrderId === order.id ? 'Sending…' : 'Email order to patient'}
                            </button>
                            <button
                              onClick={() => handleDownloadRadiologyOrder(order.id)}
                              disabled={downloadingRadOrderId === order.id}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-[#1A1A2E]/20 text-[#1A1A2E] rounded-lg hover:bg-[#1A1A2E]/5 transition-colors disabled:opacity-50"
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                              {downloadingRadOrderId === order.id ? 'Preparing…' : 'Download PDF'}
                            </button>
                            {emailRadResult[order.id] === 'sent' && (
                              <span className="text-[12px] text-emerald-600 font-medium">Sent ✓</span>
                            )}
                            {emailRadResult[order.id] === 'error' && (
                              <span className="text-[12px] text-red-500">Failed — check patient email on file</span>
                            )}
                          </div>
                        )}

                        {order.notes && (
                          <div className="text-[12px] text-[#777] mt-2 pt-2 border-t border-[#F1EFE8]">{order.notes}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'prescribe' && (
              <div className="space-y-4">
                {/* Notification count banner — visible to certification reviewer */}
                {dsNotifCount > 0 && (
                  <div className="flex items-center gap-3 bg-[#FEF3C7] border border-[#F59E0B]/30 rounded-xl px-4 py-3">
                    <div className="w-7 h-7 rounded-full bg-[#F59E0B] flex items-center justify-center flex-shrink-0">
                      <span className="text-white text-[12px] font-bold">{dsNotifCount}</span>
                    </div>
                    <div className="flex-1">
                      <div className="text-[13px] font-semibold text-[#92400E]">
                        {dsNotifCount} pending DoseSpot {dsNotifCount === 1 ? 'notification' : 'notifications'}
                      </div>
                      <div className="text-[11px] text-[#92400E]/70 mt-0.5 flex gap-3">
                        {dsNotifBreakdown.renewals > 0 && <span>{dsNotifBreakdown.renewals} renewal{dsNotifBreakdown.renewals !== 1 ? 's' : ''}</span>}
                        {dsNotifBreakdown.rxChanges > 0 && <span>{dsNotifBreakdown.rxChanges} RxChange{dsNotifBreakdown.rxChanges !== 1 ? 's' : ''}</span>}
                        {dsNotifBreakdown.errors > 0 && <span>{dsNotifBreakdown.errors} error{dsNotifBreakdown.errors !== 1 ? 's' : ''}</span>}
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        if (!childId) return
                        setDsLoading(true); setDsError(null); setDsUrl(null)
                        try {
                          // Open to notification summary page via RefillsErrors=1
                          const { ssoUrl } = await getDoseSpotSSO(childId)
                          const notifUrl = ssoUrl.replace(/&PatientId=\d+/, '') + '&RefillsErrors=1'
                          setDsUrl(notifUrl)
                        } catch (e: any) {
                          setDsError(e.message ?? 'Could not launch DoseSpot')
                        } finally { setDsLoading(false) }
                      }}
                      className="text-[11px] font-medium text-[#92400E] underline underline-offset-2 hover:text-[#78350F] flex-shrink-0"
                    >
                      Review in DoseSpot
                    </button>
                  </div>
                )}

                {!dsUrl && (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-8 shadow-sm text-center">
                    <div className="w-12 h-12 rounded-full bg-[#EEEDFE] flex items-center justify-center mx-auto mb-4">
                      <FlaskConical size={22} className="text-[#7F77DD]" />
                    </div>
                    <div className="font-display text-[16px] font-medium text-[#1A1A2E] mb-1">e-Prescribing via DoseSpot</div>
                    <div className="text-[13px] text-[#777] mb-6 max-w-xs mx-auto">
                      Opens DoseSpot's prescribing interface for {child ? [child.first_name, child.last_name].filter(Boolean).join(' ') : 'this patient'}.
                      The patient record will be created in DoseSpot on first launch.
                    </div>
                    {dsError && (
                      <div className="text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 rounded-lg mb-4 text-left">
                        {dsError}
                      </div>
                    )}
                    <button
                      onClick={launchDoseSpot}
                      disabled={dsLoading}
                      className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#7F77DD] text-white text-[13px] font-medium rounded-lg hover:bg-[#6C64C8] transition-colors disabled:opacity-50"
                    >
                      <FlaskConical size={14} />
                      {dsLoading ? 'Launching…' : 'Launch DoseSpot'}
                    </button>
                  </div>
                )}

                {dsUrl && (
                  // Mobile: full-screen overlay so DoseSpot gets the whole
                  // viewport instead of being squeezed inside the chart
                  // container (which caused the swipe-left/right + twitchy
                  // scroll behavior). Desktop: keeps the in-page card.
                  <div className="fixed inset-0 z-50 bg-white flex flex-col md:relative md:z-auto md:inset-auto md:border md:border-[#E8E8E4] md:rounded-xl md:shadow-sm md:overflow-hidden">
                    {dsError && (
                      <div className="text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 text-left flex-shrink-0">
                        {dsError}
                      </div>
                    )}
                    {dsPharmNote && (
                      <div className={`text-[12px] px-3 py-2 text-left flex-shrink-0 ${dsPharmNote.startsWith('Preferred pharmacy:') ? 'text-[#085041] bg-[#E1F5EE]' : 'text-[#633806] bg-[#FAEEDA]'}`}>
                        {dsPharmNote}
                      </div>
                    )}
                    <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#E8E8E4] flex-shrink-0">
                      <div className="flex items-center gap-2 text-[12px] text-[#555] min-w-0">
                        <FlaskConical size={13} className="text-[#7F77DD] flex-shrink-0" />
                        <span className="truncate">DoseSpot — {child ? [child.first_name, child.last_name].filter(Boolean).join(' ') : 'Patient'}</span>
                      </div>
                      <button
                        onClick={() => { setDsUrl(null); setDsError(null) }}
                        className="text-[13px] font-medium px-3 py-1.5 -my-1 rounded-lg bg-[#F1EFE8] text-[#1A1A2E] hover:bg-[#E8E5DE] transition-colors md:text-[11px] md:font-normal md:bg-transparent md:hover:bg-transparent md:hover:text-[#555] md:px-0 md:py-0 md:my-0 md:rounded-none"
                      >
                        Close
                      </button>
                    </div>
                    <iframe
                      src={dsUrl}
                      title="DoseSpot e-Prescribing"
                      className="w-full border-0 flex-1 md:flex-none md:h-[calc(100vh-220px)] md:min-h-[600px]"
                      allow="clipboard-write"
                    />
                  </div>
                )}
              </div>
            )}

            {activeTab === 'vaccines' && (
              <div>
                {vaccineNotes.length === 0 ? (
                  <div className="text-center py-16 text-[#1A1A2E] text-[14px]">No vaccine administrations on file.</div>
                ) : (
                  <div className="space-y-6">
                    {vaccineNotes.map(note => (
                      <div key={note.id}>
                        <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-2">
                          {formatApiDate(note.scheduled_date, 'MMMM d, yyyy')}
                          {note.provider_name && <span className="ml-2 font-normal normal-case">· {note.provider_name}</span>}
                        </div>
                        <div className="border border-[#E8E8E4] rounded-xl overflow-hidden bg-white">
                          <table className="w-full text-[13px]">
                            <thead>
                              <tr className="border-b border-[#E8E8E4] bg-[#FAFAF8]">
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Vaccine</th>
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Lot #</th>
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Exp</th>
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Dose</th>
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Route</th>
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Site</th>
                                <th className="text-left px-4 py-2 text-[11px] text-[#1A1A2E] font-medium">Given by</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(note.vaccine_administrations ?? []).map((v, i) => (
                                <tr key={i} className={i > 0 ? 'border-t border-[#F0F0EC]' : ''}>
                                  <td className="px-4 py-3 font-medium text-[#1A1A2E]">
                                    {v.vaccine_name}
                                    {v.manufacturer && <div className="text-[11px] text-[#1A1A2E] font-normal">{v.manufacturer}</div>}
                                  </td>
                                  <td className="px-4 py-3 text-[#555]">{v.lot_number || '—'}</td>
                                  <td className="px-4 py-3 text-[#555]">{v.expiration_date || '—'}</td>
                                  <td className="px-4 py-3 text-[#555]">{v.dose || '—'}</td>
                                  <td className="px-4 py-3 text-[#555]">{v.route || '—'}</td>
                                  <td className="px-4 py-3 text-[#555]">{v.site || '—'}</td>
                                  <td className="px-4 py-3 text-[#555]">{v.administered_by || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'billing' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-[16px] font-semibold text-[#1A1A2E]">Billing log</h2>
                    <p className="text-[12px] text-[#1A1A2E]/70 mt-0.5">
                      Every encounter's claim + statement in one timeline. Click a row to
                      see the ERA breakdown and statement, or open it in the full statement
                      editor to send or record a payment.
                    </p>
                  </div>
                  <button
                    onClick={loadBilling}
                    disabled={billingLoading}
                    className="text-[11px] text-[#666] border border-[#E8E8E4] px-2.5 py-1 rounded-lg hover:bg-[#F1EFE8] transition-colors disabled:opacity-50">
                    Refresh
                  </button>
                </div>
                <PatientBillingLog
                  entries={billingEntries}
                  loading={billingLoading}
                  error={billingError}
                  onOpenClaim={openBillingClaim}
                />
              </div>
            )}

            {activeTab === 'pathology_results' && (
              <ResultsTab
                items={pathologyResults}
                type="pathology"
                loaded={pathologyLoaded}
                actionBusy={resultsActionBusy}
                onSign={id => signChartResult(id, 'pathology')}
                onAck={(id, ch) => ackChartResult(id, 'pathology', ch)}
                onUpload={() => childId && navigate(`/results/pathology/new?child_id=${childId}`)}
              />
            )}

            {activeTab === 'lab_results' && (
              <ResultsTab
                items={labResults}
                type="lab"
                loaded={labResultsLoaded}
                actionBusy={resultsActionBusy}
                onSign={id => signChartResult(id, 'lab')}
                onAck={(id, ch) => ackChartResult(id, 'lab', ch)}
                onUpload={() => childId && navigate(`/results/lab/new?child_id=${childId}`)}
              />
            )}

            {activeTab === 'documents' && (
              <DocumentsTab
                items={documentResults}
                loaded={documentsLoaded}
                onUpload={() => childId && navigate(`/results/document/new?child_id=${childId}`)}
              />
            )}

            {activeTab === 'communications' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-display text-[15px] font-semibold text-[#1A1A2E]">Communications</div>
                    <div className="text-[12px] text-[#1A1A2E] mt-0.5">
                      Phone calls and text messages with this family. Not a text visit — no billing. Just documentation.
                    </div>
                  </div>
                  {!commFormOpen && (
                    <button
                      onClick={() => { setCommFormOpen(true); setCommsError(null) }}
                      className="flex items-center gap-1.5 px-3 py-2 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6C64C8] transition-colors"
                    >
                      + Log a call / text
                    </button>
                  )}
                </div>

                {commFormOpen && (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-5 shadow-sm space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="font-medium text-[14px] text-[#1A1A2E]">New entry</div>
                      <button onClick={() => setCommFormOpen(false)} className="text-[#1A1A2E] hover:text-[#555]"><X size={16} /></button>
                    </div>
                    <div>
                      <div className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide mb-2">Type</div>
                      <div className="flex gap-2">
                        {([
                          { value: 'phone' as const, label: 'Phone call' },
                          { value: 'text'  as const, label: 'Text message' },
                        ]).map(opt => (
                          <button
                            key={opt.value}
                            onClick={() => setCommType(opt.value)}
                            className={`px-4 py-1.5 rounded-lg text-[12px] font-medium border transition-all ${commType === opt.value ? 'bg-[#7F77DD] text-white border-[#7F77DD]' : 'border-[#E8E8E4] text-[#666] hover:bg-[#F1EFE8]'}`}
                          >{opt.label}</button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide block mb-1">Date & time</label>
                      <input
                        type="datetime-local"
                        value={commOccurredAt}
                        onChange={e => setCommOccurredAt(e.target.value)}
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-[#1A1A2E] uppercase tracking-wide block mb-1">Notes</label>
                      <textarea
                        value={commNotes}
                        onChange={e => setCommNotes(e.target.value)}
                        rows={4}
                        placeholder="e.g. Mom called asking about Tylenol dosing. Confirmed 160mg Q4H prn fever."
                        className="w-full px-3 py-2 text-[13px] border border-[#E8E8E4] rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-[#7F77DD]/30"
                      />
                    </div>
                    {commsError && (
                      <div className="text-[12px] text-red-600 bg-red-50 px-3 py-2 rounded-lg">{commsError}</div>
                    )}
                    <div className="flex items-center gap-2 justify-end">
                      <button onClick={() => setCommFormOpen(false)} className="px-4 py-2 text-[13px] text-[#666] border border-[#E8E8E4] rounded-lg hover:bg-[#F1EFE8] transition-colors">
                        Cancel
                      </button>
                      <button
                        onClick={submitCommunication}
                        disabled={commSubmitting}
                        className="px-4 py-2 text-[13px] bg-[#7F77DD] text-white rounded-lg hover:bg-[#6C64C8] transition-colors disabled:opacity-50 font-medium"
                      >
                        {commSubmitting ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                  </div>
                )}

                {commsError && !commFormOpen && (
                  <div className="text-[13px] text-red-500 bg-red-50 px-4 py-3 rounded-xl">{commsError}</div>
                )}

                {commsLoaded && comms.length === 0 ? (
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-8 text-center shadow-sm">
                    <div className="text-[13px] text-[#1A1A2E]">No calls or texts logged yet for this patient.</div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {comms.map(c => (
                      <div key={c.id} className="group bg-white border border-[#E8E8E4] rounded-xl p-4 shadow-sm">
                        <div className="flex items-start justify-between gap-3 mb-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#EEEDFE] text-[#3C3489]">
                              {c.communication_type === 'phone' ? '☎ Phone call' : '✉ Text message'}
                            </span>
                            <span className="text-[13px] font-semibold text-[#1A1A2E]">
                              {new Date(c.occurred_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
                            </span>
                            {c.provider_name && <span className="text-[11px] text-[#1A1A2E]/60">· {c.provider_name}</span>}
                          </div>
                          <button
                            onClick={() => removeCommunication(c.id)}
                            className="opacity-0 group-hover:opacity-100 transition-opacity p-1 text-[#1A1A2E]/60 hover:text-[#991B1B]"
                            title="Delete"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                        <div className="text-[13px] text-[#1A1A2E] whitespace-pre-wrap">{c.notes}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'growth' && child?.date_of_birth && (
              <div>
                <div className="mb-4">
                  <div className="text-[13px] text-[#555]">
                    {isMale ? 'Male' : 'Female'} · {childAgeYears}y old
                  </div>
                </div>
                <GrowthChart
                  gender={child.gender ?? ''}
                  vitalPoints={(() => {
                    const points: GrowthVitalPoint[] = []
                    const dob = String(child.date_of_birth).split('T')[0]
                    for (const note of notes) {
                      const v = vitalsByAppt[note.appointment_id]
                      if (!v || (!v.height_in && !v.weight_lbs)) continue
                      const visitDate = note.scheduled_date
                      const ageMs = new Date(visitDate).getTime() - new Date(dob).getTime()
                      const ageYears = ageMs / (365.25 * 24 * 60 * 60 * 1000)
                      if (ageYears < 2 || ageYears > 20) continue
                      points.push({
                        ageYears,
                        heightCm: v.height_in != null ? Math.round(v.height_in * 2.54 * 10) / 10 : undefined,
                        weightKg: v.weight_lbs != null ? Math.round(v.weight_lbs * 0.453592 * 10) / 10 : undefined,
                        date: formatApiDate(visitDate),
                      })
                    }
                    return points.sort((a, b) => a.ageYears - b.ageYears)
                  })()}
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* Statement / claim modal — opened from the Billing log tab */}
      {billingModalClaim && (
        <PatientStatementModal
          claim={billingModalClaim}
          onClose={() => setBillingModalClaim(null)}
          onSent={() => { setBillingModalClaim(null); loadBilling() }}
        />
      )}

      {/* Book appointment modal */}
      {bookOpen && child && (
        <BookAppointmentModal
          child={child}
          onClose={() => setBookOpen(false)}
          onBooked={() => {
            setBookOpen(false)
            // Reload appointments tab
            if (childId) getAppointments({ child_id: childId }).then(data => {
              const appts = data ?? []
              setBookingRequests(appts.map((a: any) => ({ ...a, preferred_date: a.scheduled_date, _source: 'appointment' })))
              setActiveTab('appointments')
            }).catch(() => {})
          }}
        />
      )}

      {/* Reschedule appointment modal */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !rescheduleSaving && setRescheduleTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">Reschedule appointment</h2>
              <button onClick={() => setRescheduleTarget(null)} disabled={rescheduleSaving} className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E]"><X size={16} /></button>
            </div>
            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] text-[#555] mb-4 space-y-1">
              <div className="font-medium text-[#1A1A2E]">{rescheduleTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">Currently {formatApiDate(rescheduleTarget.preferred_date || rescheduleTarget.scheduled_date)} at {rescheduleTarget.scheduled_time || 'unknown'}</div>
            </div>
            <div className="space-y-3 mb-4">
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1.5">New date</label>
                <input
                  type="date"
                  value={rescheduleDate}
                  onChange={e => setRescheduleDate(e.target.value)}
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD]"
                />
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1.5">New time (24-hour, e.g. 14:30)</label>
                <input
                  type="text"
                  value={rescheduleTime}
                  onChange={e => setRescheduleTime(e.target.value)}
                  placeholder="e.g. 14:30"
                  className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD]"
                />
              </div>
            </div>
            {rescheduleError && (
              <div className="text-[12px] text-[#DC2626] bg-[#FEE2E2] border border-[#FECACA] rounded-lg px-3 py-2 mb-3">{rescheduleError}</div>
            )}
            <div className="flex gap-2">
              <button
                onClick={() => setRescheduleTarget(null)}
                disabled={rescheduleSaving}
                className="flex-1 py-2 px-3 border border-[#E8E8E4] rounded-lg text-[13px] font-medium text-[#555] hover:bg-[#FAFAF8] transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  if (!rescheduleTarget || !rescheduleDate || !rescheduleTime) return
                  setRescheduleSaving(true)
                  setRescheduleError(null)
                  try {
                    await updateAppointment(rescheduleTarget.id, { scheduled_date: rescheduleDate, scheduled_time: rescheduleTime })
                    invokeNotifications({ type: 'appointment_rescheduled', appointmentId: rescheduleTarget.id }).catch(() => {})
                    // Reload appointments so change reflects
                    if (childId) {
                      const data = await getAppointments({ child_id: childId })
                      const appts = data ?? []
                      setBookingRequests(appts.map((a: any) => ({ ...a, preferred_date: a.scheduled_date, _source: 'appointment' })))
                    }
                    setRescheduleTarget(null)
                  } catch (e: any) {
                    setRescheduleError(e?.message ?? 'Failed to reschedule. Please try again.')
                  } finally {
                    setRescheduleSaving(false)
                  }
                }}
                disabled={rescheduleSaving || !rescheduleDate || !rescheduleTime}
                className="flex-1 py-2 px-3 bg-[#7F77DD] text-white rounded-lg text-[13px] font-medium hover:bg-[#6C64C8] transition-colors disabled:opacity-50"
              >
                {rescheduleSaving ? 'Saving…' : 'Save new time'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel appointment modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !cancelSaving && setCancelTarget(null)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">Cancel this appointment?</h2>
              <button onClick={() => setCancelTarget(null)} disabled={cancelSaving} className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E]"><X size={16} /></button>
            </div>
            <div className="p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] text-[#555] mb-4 space-y-1">
              <div className="font-medium text-[#1A1A2E]">{cancelTarget.visit_type}</div>
              <div className="text-[#1A1A2E]">{formatApiDate(cancelTarget.preferred_date || cancelTarget.scheduled_date)} at {cancelTarget.scheduled_time || 'unknown'}</div>
            </div>
            <p className="text-[13px] text-[#555] mb-4">
              The parent and admins will be notified of the cancellation.
            </p>
            {cancelError && (
              <div className="text-[12px] text-[#DC2626] bg-[#FEE2E2] border border-[#FECACA] rounded-lg px-3 py-2 mb-3">{cancelError}</div>
            )}
            <div className="flex gap-2">
              <button
                onClick={() => setCancelTarget(null)}
                disabled={cancelSaving}
                className="flex-1 py-2 px-3 border border-[#E8E8E4] rounded-lg text-[13px] font-medium text-[#555] hover:bg-[#FAFAF8] transition-colors"
              >
                Keep
              </button>
              <button
                onClick={async () => {
                  if (!cancelTarget) return
                  setCancelSaving(true)
                  setCancelError(null)
                  try {
                    await updateAppointment(cancelTarget.id, { status: 'cancelled' })
                    invokeNotifications({ type: 'appointment_cancelled', appointmentId: cancelTarget.id }).catch(() => {})
                    if (childId) {
                      const data = await getAppointments({ child_id: childId })
                      const appts = data ?? []
                      setBookingRequests(appts.map((a: any) => ({ ...a, preferred_date: a.scheduled_date, _source: 'appointment' })))
                    }
                    setCancelTarget(null)
                  } catch (e: any) {
                    setCancelError(e?.message ?? 'Failed to cancel. Please try again.')
                  } finally {
                    setCancelSaving(false)
                  }
                }}
                disabled={cancelSaving}
                className="flex-1 py-2 px-3 bg-[#DC2626] text-white rounded-lg text-[13px] font-medium hover:bg-[#B91C1C] transition-colors disabled:opacity-50"
              >
                {cancelSaving ? 'Cancelling…' : 'Cancel visit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Encounter note edit modal */}
      {editNote && currentProvider && (
        <EncounterNoteModal
          appointment={{
            id: editNote.appointment_id,
            provider_id: currentProvider.id,
            visit_type: editNote.visit_type,
            zone: editNote.zone,
            scheduled_time: editNote.scheduled_time,
            scheduled_date: editNote.scheduled_date,
            status: 'done',
            charm_appointment_id: null,
            charm_patient_id: null,
            notes: null,
            after_visit_instructions: null,
            duration_minutes: null,
            child_id: editNote.child_id,
            created_at: '',
          }}
          childId={editNote.child_id}
          providerId={currentProvider.id}
          onClose={() => {
            setEditNote(null)
            // Reload notes so any edits show up
            if (childId) getEncounterNotes({ child_id: childId }).then(data => setNotes((data ?? []) as NoteWithVisit[])).catch(() => {})
          }}
        />
      )}

      {/* Add sibling modal */}
      {siblingOpen && child && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => !siblingSubmitting && setSiblingOpen(false)} />
          <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-y-auto max-h-[90vh]">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E8E8E4]">
              <div className="flex items-center gap-2">
                <UserPlus size={16} className="text-[#7F77DD]" />
                <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">Add sibling of {name}</h2>
              </div>
              <button onClick={() => setSiblingOpen(false)} className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E]"><X size={16} /></button>
            </div>

            <div className="p-6 space-y-5">
              {/* New child fields */}
              <div>
                <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-3">New child — required</div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">First name <span className="text-[#991B1B]">*</span></label>
                    <input autoFocus className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                      value={sibling.first_name} onChange={e => setSibling(s => ({ ...s, first_name: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Last name <span className="text-[#991B1B]">*</span></label>
                    <input className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                      value={sibling.last_name} onChange={e => setSibling(s => ({ ...s, last_name: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Date of birth <span className="text-[#991B1B]">*</span></label>
                    <input type="date" className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] focus:border-[#7F77DD] outline-none"
                      value={sibling.date_of_birth} onChange={e => setSibling(s => ({ ...s, date_of_birth: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Sex <span className="text-[#991B1B]">*</span></label>
                    <select className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white focus:border-[#7F77DD] outline-none"
                      value={sibling.gender} onChange={e => setSibling(s => ({ ...s, gender: e.target.value }))}>
                      <option value="">Select…</option>
                      <option value="M">Male</option>
                      <option value="F">Female</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                </div>

                {/* Per-child clinical fields — can't inherit from a sibling */}
                <div className="mt-3 space-y-3">
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Drug &amp; food allergies <span className="text-[#991B1B]">*</span></label>
                    <textarea rows={2} placeholder='Type "NKDA" if none'
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none focus:border-[#7F77DD] outline-none"
                      value={sibling.allergies} onChange={e => setSibling(s => ({ ...s, allergies: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Current medications <span className="text-[#991B1B]">*</span></label>
                    <textarea rows={2} placeholder='Type "None" if none'
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none focus:border-[#7F77DD] outline-none"
                      value={sibling.current_medications} onChange={e => setSibling(s => ({ ...s, current_medications: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Medical history <span className="text-[#991B1B]">*</span></label>
                    <textarea rows={2} placeholder='Type "None" if no significant history'
                      className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] resize-none focus:border-[#7F77DD] outline-none"
                      value={sibling.medical_history} onChange={e => setSibling(s => ({ ...s, medical_history: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#1A1A2E] block mb-1">Vaccination status <span className="text-[#991B1B]">*</span></label>
                    <select className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] bg-white focus:border-[#7F77DD] outline-none"
                      value={sibling.vaccination_status} onChange={e => setSibling(s => ({ ...s, vaccination_status: e.target.value }))}>
                      <option value="">Select…</option>
                      <option value="fully_vaccinated">Fully vaccinated on schedule</option>
                      <option value="delayed">Delayed / alternative schedule</option>
                      <option value="unvaccinated">Not vaccinated</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Pre-filled shared info (read-only preview) */}
              <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-xl p-4 space-y-3">
                <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider">Pre-filled from {name.split(' ')[0]}'s chart</div>
                <div className="grid grid-cols-2 gap-3 text-[12px]">
                  {[
                    { label: 'Phone', value: child.family_phone || child.parent_phone },
                    { label: 'Email', value: child.family_email || child.parent_email },
                    { label: 'Address', value: [child.family_address_line1 || child.parent_address, child.family_city || child.parent_city, child.family_state || child.parent_state, child.family_zip || child.parent_zip].filter(Boolean).join(', ') },
                    { label: 'PCP', value: child.pcp },
                    { label: 'Pharmacy', value: child.preferred_pharmacy },
                    { label: 'Insurance', value: child.insurance_provider },
                    { label: 'Member ID', value: child.insurance_member_id },
                    { label: 'Group #', value: child.insurance_group_number },
                    { label: 'Subscriber', value: child.insurance_subscriber_name },
                    { label: 'Sub. DOB', value: child.insurance_subscriber_dob ? formatDob(String(child.insurance_subscriber_dob).split('T')[0]) : null },
                    { label: 'Sub. sex', value: child.insurance_subscriber_gender === 'M' ? 'Male' : child.insurance_subscriber_gender === 'F' ? 'Female' : child.insurance_subscriber_gender },
                  ].map(({ label, value }) => value ? (
                    <div key={label}>
                      <div className="text-[10px] text-[#1A1A2E]">{label}</div>
                      <div className="text-[#1A1A2E] truncate">{value}</div>
                    </div>
                  ) : null)}
                </div>
                <p className="text-[10px] text-[#1A1A2E] mt-1">These fields are copied automatically. You can edit them from the new patient's chart after saving.</p>
              </div>

              {siblingError && <div className="text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 rounded-lg">{siblingError}</div>}
              {siblingDone && (
                <div className="flex items-center gap-2 text-[13px] text-[#085041] bg-[#E1F5EE] px-3 py-2 rounded-lg">
                  <CheckCircle2 size={14} /> Sibling added successfully!
                </div>
              )}
            </div>

            <div className="flex gap-2 px-6 pb-6">
              <button onClick={() => setSiblingOpen(false)} disabled={siblingSubmitting}
                className="flex-1 px-4 py-2.5 border border-[#E8E8E4] rounded-lg text-[13px] text-[#555] hover:bg-[#F1EFE8] transition-colors disabled:opacity-50">
                Cancel
              </button>
              <button
                onClick={submitSibling}
                disabled={siblingSubmitting || !sibling.first_name.trim() || !sibling.last_name.trim() || !sibling.date_of_birth || !sibling.gender}
                className="flex-1 px-4 py-2.5 bg-[#7F77DD] text-white rounded-lg text-[13px] font-medium hover:bg-[#6C64C8] transition-colors disabled:opacity-50">
                {siblingSubmitting ? 'Adding…' : 'Add sibling'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Insurance card lightbox — clicking anywhere outside the image
          closes it; clicking on the image itself does not. */}
      {cardZoomUrl && (
        <div
          className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setCardZoomUrl(null)}>
          <img
            src={cardZoomUrl}
            alt="Insurance card enlarged"
            onClick={e => e.stopPropagation()}
            className="max-w-full max-h-full object-contain rounded-lg cursor-default" />
          <button
            type="button"
            onClick={() => setCardZoomUrl(null)}
            className="absolute top-4 right-4 bg-white/90 hover:bg-white text-[#1A1A2E] p-2 rounded-lg shadow-sm">
            <X size={20} />
          </button>
        </div>
      )}

      {referralOpen && child && (
        <ReferralModal
          childId={child.id}
          childName={[child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label || 'this patient'}
          onClose={() => setReferralOpen(false)}
        />
      )}
      {/* AI agent sidebar — knows which patient chart is open via context. Sara 2026-11-10. */}
      {child && <AgentChat context={{ child_id: child.id }} />}
    </div>
  )
}

// Dedicated Medical History tab — same source column as the Overview
// tab's medical section (children.medical_history), so edits from
// either surface stay in sync. Every provider and admin can edit
// (add, update, delete). The value here also auto-populates the
// Medical History section on every new encounter note.
function MedicalHistoryTab({ child, setChild }: { child: any; setChild: (updater: any) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<string>(String(child?.medical_history ?? ''))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const payload: any = draft.trim().length ? { medical_history: draft } : { _clear: ['medical_history'] }
      const updated = await apiFetch<any>(`/api/children/${child.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
      setChild((prev: any) => ({ ...prev, ...updated }))
      setEditing(false)
    } catch (e: any) {
      setError(e?.message ?? 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const current = String(child?.medical_history ?? '').trim()

  return (
    <div className="max-w-4xl">
      <div className="bg-white border border-[#E8E8E4] rounded-xl overflow-hidden">
        <div className="p-5 border-b border-[#F1EFE8] flex items-center justify-between">
          <div>
            <h3 className="text-[15px] font-semibold text-[#1A1A2E]">Medical History</h3>
            <p className="text-[12px] text-[#1A1A2E] mt-0.5">Auto-populated into every new encounter note. Any provider or admin can edit.</p>
          </div>
          {!editing && (
            <button
              onClick={() => { setDraft(current); setEditing(true) }}
              className="text-[12px] px-3 py-1.5 rounded-md border border-[#E8E8E4] hover:bg-[#F1EFE8] text-[#555]">
              Edit
            </button>
          )}
        </div>
        <div className="p-5">
          {editing ? (
            <div className="space-y-3">
              <textarea
                rows={10}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                placeholder="Past medical history (chronic conditions, hospitalizations, surgeries, developmental history, family history, etc.)"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 bg-white" />
              {error && <div className="text-[12px] text-[#DC2626]">{error}</div>}
              <div className="flex justify-end gap-2">
                <button onClick={() => setEditing(false)} disabled={saving}
                  className="text-[12px] px-3 py-1.5 rounded-md border border-[#E8E8E4] text-[#555] hover:bg-[#F1EFE8] disabled:opacity-60">
                  Cancel
                </button>
                <button onClick={save} disabled={saving}
                  className="text-[12px] px-3 py-1.5 rounded-md bg-[#7F77DD] text-white hover:bg-[#534AB7] disabled:opacity-60">
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          ) : (
            current
              ? <div className="text-[14px] text-[#1A1A2E] whitespace-pre-wrap leading-relaxed">{current}</div>
              : <div className="text-[13px] text-[#1A1A2E] italic">No medical history recorded yet. Click Edit to add.</div>
          )}
        </div>
      </div>
    </div>
  )
}

// Inline editable badge for child.previously_seen_by_phc. Shows the
// current state as a colored pill; clicking opens a select that lets
// any provider flip between Established / New patient / Not set.
// Saves immediately on change via the existing PATCH endpoint.
// Provider-only sticky notes section — yellow sticky-note styling,
// edit/save flow, shows who last edited + when. Server audits every
// edit to phi_audit_log. Family portal never receives this field.
// Sara 2026-11-11.
function StickyNotes({ child, onSaved }: {
  child: any
  onSaved: (updated: any) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!child) return null

  const current = String(child.provider_sticky_notes ?? '').trim()
  const lastEditedAt = child.provider_sticky_notes_updated_at
  const lastEditedBy = child.provider_sticky_notes_updated_by_name

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const updated = await updateStickyNotes(child.id, draft.trim() || null)
      onSaved(updated)
      setEditing(false)
    } catch (e: any) {
      setError(e?.message ?? 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  function startEdit() {
    setDraft(current)
    setError(null)
    setEditing(true)
  }

  return (
    <div className="bg-[#FFF8DC] border border-[#F4D35E] rounded-xl p-4 shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <FileText size={14} className="text-[#8B6914]" />
          <div className="text-[10px] font-semibold text-[#8B6914] uppercase tracking-wider">Sticky notes</div>
          <span className="text-[10px] text-[#8B6914]/70 italic">(provider-only — family never sees this)</span>
        </div>
        {!editing && (
          <button onClick={startEdit} className="flex items-center gap-1 text-[11px] text-[#8B6914] font-medium hover:underline">
            <Pencil size={11} /> {current ? 'Edit' : 'Add a note'}
          </button>
        )}
      </div>
      {error && (
        <div className="mb-2 text-[12px] text-[#991B1B] bg-[#FEE2E2] border border-[#FCA5A5] rounded px-2 py-1">{error}</div>
      )}
      {editing ? (
        <div className="space-y-2">
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            rows={5}
            placeholder="Private details about this patient only the clinical team should see…"
            className="w-full px-3 py-2 border border-[#F4D35E] rounded-lg text-[13px] bg-white focus:border-[#8B6914] outline-none resize-y"
          />
          <div className="flex items-center justify-end gap-2">
            <button onClick={() => { setEditing(false); setError(null) }} disabled={saving}
              className="px-3 py-1.5 text-[12px] text-[#8B6914] hover:bg-[#F4D35E]/20 rounded-md">
              Cancel
            </button>
            <button onClick={() => void save()} disabled={saving}
              className="px-3 py-1.5 text-[12px] bg-[#8B6914] text-white rounded-md hover:bg-[#6D5410] disabled:opacity-50">
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      ) : current ? (
        <div>
          <p className="text-[13px] text-[#1A1A2E] whitespace-pre-wrap leading-snug">{current}</p>
          {lastEditedAt && (
            <div className="text-[10px] text-[#8B6914]/70 mt-2">
              Last updated {formatDob(String(lastEditedAt).split('T')[0])}{lastEditedBy ? ` by ${lastEditedBy}` : ''}
            </div>
          )}
        </div>
      ) : (
        <div className="text-[12px] text-[#8B6914]/70 italic">No sticky notes yet.</div>
      )}
    </div>
  )
}

function PriorVisitStatus({ child, onSaved }: { child: any; onSaved: (next: boolean | null) => void }) {
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const value = child.previously_seen_by_phc
  const label = value === true ? 'Established' : value === false ? 'New patient' : 'Prior visit: not set'
  const pillCls = value === true
    ? 'bg-[#F1EFE8] text-[#1A1A2E]'
    : value === false
      ? 'bg-[#FFF4E5] text-[#8A4B00]'
      : 'bg-[#FAFAF8] text-[#1A1A2E]/60 border border-dashed border-[#E8E8E4]'

  async function handleChange(raw: string) {
    const next: boolean | null = raw === 'true' ? true : raw === 'false' ? false : null
    if (next === value) return
    setSaving(true); setErr(null)
    try {
      await apiFetch<any>(`/api/children/${child.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ previously_seen_by_phc: next }),
      })
      onSaved(next)
    } catch (e: any) {
      setErr(e?.message ?? 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <span className="inline-flex items-center gap-1">
      <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${pillCls}`}>{label}</span>
      <select
        value={value === true ? 'true' : value === false ? 'false' : ''}
        onChange={e => handleChange(e.target.value)}
        disabled={saving}
        aria-label="Set prior-visit status"
        className="text-[11px] bg-transparent text-[#7F77DD] hover:underline cursor-pointer border-0 outline-none px-0 py-0"
      >
        <option value="">— set —</option>
        <option value="true">Established</option>
        <option value="false">New patient</option>
      </select>
      {saving && <span className="text-[10px] text-[#1A1A2E]/50">Saving…</span>}
      {err && <span className="text-[10px] text-[#991B1B]">{err}</span>}
    </span>
  )
}

// Chronological list of results for a single patient, one row per
// report. Mirrors the inbox card pattern from AdminResultsInbox but
// scoped to this patient. Sara 2026-11-15.
function ResultsTab(props: {
  items: ResultRow[]
  type: 'pathology' | 'lab'
  loaded: boolean
  actionBusy: string | null
  onSign: (id: string) => void
  onAck: (id: string, channel: string) => void
  onUpload: () => void
}) {
  const { items, type, loaded, actionBusy, onSign, onAck, onUpload } = props
  const [expanded, setExpanded] = useState<string | null>(null)
  const uploadLabel = type === 'pathology' ? 'Upload pathology report' : 'Upload lab result'

  if (!loaded) {
    return <div className="text-[13px] text-[#1A1A2E]/60 py-8 text-center">Loading…</div>
  }
  if (items.length === 0) {
    return (
      <div className="text-center bg-white rounded-xl border border-[#E8E8E4] py-12 px-6">
        <div className="text-[13px] text-[#1A1A2E]/60 mb-4">
          No {type} results for this patient yet.
        </div>
        <button onClick={onUpload}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6B64C8]">
          + {uploadLabel}
        </button>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex justify-end">
        <button onClick={onUpload}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6B64C8]">
          + {uploadLabel}
        </button>
      </div>
      {items.map(r => {
        const isOpen = expanded === r.id
        const statusChip =
          r.status === 'pending_review' ? { label: 'Pending review', cls: 'bg-[#FEF3C7] text-[#78350F] border-[#F5B041]' }
          : r.status === 'signed'       ? { label: 'Signed',         cls: 'bg-[#EEEDFE] text-[#3C3489] border-[#AFA9EC]' }
          :                               { label: 'Acknowledged',   cls: 'bg-[#D1FAE5] text-[#065F46] border-[#A7E3B8]' }
        return (
          <div key={r.id} className="bg-white border border-[#E8E8E4] rounded-xl overflow-hidden">
            <button
              onClick={() => setExpanded(isOpen ? null : r.id)}
              className="w-full text-left px-4 py-3 flex items-start justify-between gap-3 hover:bg-[#FAFAF8]">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[13px] font-medium text-[#1A1A2E]">
                    {type === 'pathology'
                      ? (r.specimen_type ?? 'Specimen')
                      : (r.test_name ?? 'Lab test')}
                  </span>
                  <span className={`inline-flex items-center text-[10px] font-medium px-2 py-0.5 rounded-full border ${statusChip.cls}`}>
                    {statusChip.label}
                  </span>
                </div>
                <div className="text-[12px] text-[#1A1A2E]/70 truncate">
                  {type === 'pathology' ? (
                    <>
                      {r.specimen_site ? `${r.specimen_site} · ` : ''}
                      {r.source_lab ?? ''}
                    </>
                  ) : (
                    <>
                      {r.result_value ? `${r.result_value}${r.result_unit ? ' ' + r.result_unit : ''} · ` : ''}
                      {r.abnormal_flag ? `${r.abnormal_flag} · ` : ''}
                      {r.source_lab ?? ''}
                    </>
                  )}
                </div>
                <div className="text-[11px] text-[#1A1A2E]/50 mt-0.5">
                  {r.specimen_date ? `Specimen ${r.specimen_date}` : ''}
                  {r.received_at && ` · received ${r.received_at.slice(0, 10)}`}
                </div>
              </div>
            </button>

            {isOpen && (
              <div className="px-4 py-3 border-t border-[#F1EFE8] bg-[#FAFAF8] space-y-3">
                {r.report_pdf_url && (
                  <a href={r.report_pdf_url} target="_blank" rel="noopener noreferrer"
                     className="inline-block text-[12px] text-[#7F77DD] hover:underline">Open report PDF</a>
                )}
                {r.report_text && (
                  <div className="text-[12px] text-[#1A1A2E] whitespace-pre-wrap bg-white rounded-lg border border-[#E8E8E4] p-3 max-h-64 overflow-y-auto">
                    {r.report_text}
                  </div>
                )}
                {type === 'pathology' && (r.margins_status || r.breslow_depth_mm || r.clark_level) && (
                  <div className="flex flex-wrap gap-3 text-[12px]">
                    {r.margins_status && <div><span className="text-[#1A1A2E]/60">Margins:</span> <span className="font-medium">{r.margins_status}</span></div>}
                    {r.breslow_depth_mm != null && <div><span className="text-[#1A1A2E]/60">Breslow:</span> <span className="font-medium font-mono">{r.breslow_depth_mm} mm</span></div>}
                    {r.clark_level != null && <div><span className="text-[#1A1A2E]/60">Clark:</span> <span className="font-medium">{r.clark_level}</span></div>}
                  </div>
                )}
                {type === 'lab' && r.reference_range && (
                  <div className="text-[12px]"><span className="text-[#1A1A2E]/60">Reference:</span> <span className="font-mono">{r.reference_range}</span></div>
                )}
                {/* Diagnosis + plan audit — shows the clinician's assessment
                    and the plan that went out to the callback queue.
                    Sara 2026-11-16. */}
                {(r.diagnosis_label || r.plan) && (
                  <div className="bg-white border border-[#E8E8E4] rounded-lg p-3 space-y-1.5">
                    {r.diagnosis_label && (
                      <div>
                        <div className="text-[10px] font-semibold text-[#1A1A2E]/60 uppercase tracking-wide">Diagnosis</div>
                        <div className="text-[13px] text-[#1A1A2E]">{r.diagnosis_label}</div>
                      </div>
                    )}
                    {r.plan && (
                      <div>
                        <div className="text-[10px] font-semibold text-[#1A1A2E]/60 uppercase tracking-wide">Plan</div>
                        <div className="text-[13px] text-[#1A1A2E] whitespace-pre-wrap">{r.plan}</div>
                      </div>
                    )}
                  </div>
                )}
                {r.signed_at && (
                  <div className="text-[11px] text-[#1A1A2E]/60">
                    Reviewed {r.signed_at.slice(0, 10)}{r.signed_by_name ? ` by ${r.signed_by_name}` : ''}
                  </div>
                )}
                {r.acknowledged_at && (
                  <div className="text-[11px] text-[#1A1A2E]/60">
                    Patient notified {r.acknowledged_at.slice(0, 10)}
                    {r.ack_channel ? ` via ${r.ack_channel}` : ''}
                  </div>
                )}
                <div className="flex items-center gap-2 pt-1">
                  {r.status === 'pending_review' && (
                    <button onClick={() => onSign(r.id)} disabled={actionBusy === r.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6B64C8] disabled:opacity-50">
                      Review in inbox
                    </button>
                  )}
                  {r.status === 'signed' && (
                    <>
                      <button onClick={() => onAck(r.id, 'phone')} disabled={actionBusy === r.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E8E8E4] text-[12px] font-medium rounded-lg bg-white hover:bg-[#F1EFE8] disabled:opacity-50">
                        Mark notified by phone
                      </button>
                      <button onClick={() => onAck(r.id, 'email')} disabled={actionBusy === r.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E8E8E4] text-[12px] font-medium rounded-lg bg-white hover:bg-[#F1EFE8] disabled:opacity-50">
                        Mark notified by email
                      </button>
                      <button onClick={() => onAck(r.id, 'portal')} disabled={actionBusy === r.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E8E8E4] text-[12px] font-medium rounded-lg bg-white hover:bg-[#F1EFE8] disabled:opacity-50">
                        Via portal
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// Documents tab — simpler than ResultsTab since documents are filed
// paperwork, not clinical results awaiting review/sign. Just list +
// upload + view. Sara 2026-12-07.
function DocumentsTab(props: {
  items: ResultRow[]
  loaded: boolean
  onUpload: () => void
}) {
  const { items, loaded, onUpload } = props
  if (!loaded) {
    return <div className="text-[13px] text-[#1A1A2E]/60 py-8 text-center">Loading…</div>
  }
  if (items.length === 0) {
    return (
      <div className="text-center bg-white rounded-xl border border-[#E8E8E4] py-12 px-6">
        <div className="text-[13px] text-[#1A1A2E]/60 mb-2">
          No other clinical documents on this chart yet.
        </div>
        <div className="text-[12px] text-[#1A1A2E]/50 mb-4">
          Referral summaries, outside records, prior-practice notes, insurance letters — anything that isn't a lab or pathology result.
        </div>
        <button onClick={onUpload}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6B64C8]">
          + Upload clinical document
        </button>
      </div>
    )
  }
  const formatDate = (s: string | null | undefined) => {
    if (!s) return '—'
    try { return new Date(String(s) + (String(s).length <= 10 ? 'T12:00:00' : '')).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) } catch { return s ?? '—' }
  }
  return (
    <div className="space-y-2">
      <div className="flex justify-end">
        <button onClick={onUpload}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#7F77DD] text-white text-[12px] font-medium rounded-lg hover:bg-[#6B64C8]">
          + Upload clinical document
        </button>
      </div>
      {items.map(r => (
        <div key={r.id} className="bg-white border border-[#E8E8E4] rounded-xl p-4 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium text-[#1A1A2E]">{(r as any).title || 'Untitled document'}</div>
            <div className="text-[12px] text-[#1A1A2E]/60 mt-0.5">
              Received {formatDate((r as any).specimen_date ?? r.created_at)}
            </div>
            {(r as any).description && (
              <div className="text-[13px] text-[#1A1A2E] mt-2 whitespace-pre-wrap">{(r as any).description}</div>
            )}
          </div>
          <div className="flex flex-col gap-2 flex-shrink-0">
            {r.report_pdf_url && (
              <a href={r.report_pdf_url} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E8E8E4] text-[12px] font-medium text-[#1A1A2E] rounded-lg hover:bg-[#F1EFE8]">
                Open PDF
              </a>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
