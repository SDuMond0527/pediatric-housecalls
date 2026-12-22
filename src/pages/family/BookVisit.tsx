import { useState, useRef, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { ChevronLeft, Check, Plus, User, Upload, X, Camera } from 'lucide-react'
import {
  getProviderByName,
  getCprAvailability,
  getProvidersByRole,
  getProvidersByNamesWithSecureText,
  getSchedulingData,
  familyCreateAppointment,
  familyCreateBookingRequest,
  familyCreateWaitlistEntry,
  createChild,
  updateMyFamily,
  updateChild,
  familyInvokeNotifications,
  invokeCharmAppointment,
  getFamilyPcps,
  familyAddPcp,
  getFamilyPharmacies,
  familyUploadInsuranceCard,
  familySearchPharmacies,
  familyGetPairedMdAvailability,
} from '../../lib/api'
import {
  ChildIntakeForm,
  emptyChild,
  emptyChildInheritingFrom,
  childIsComplete,
  buildChildCreatePayload,
  type ChildEntry,
} from '../../components/ChildIntakeForm'
import { useFamilyAuth } from '../../contexts/FamilyAuthContext'
import { getFamilyAccessToken } from '../../contexts/FamilyAuthContext'
import { Button } from '../../components/ui/Button'
import { Input } from '../../components/ui/Input'
import { ProviderAvatar } from '../../components/ProviderAvatar'
import { VISIT_TYPE_INFO, TIME_SLOTS } from '../../lib/zipData'
import { usePracticeZones } from '../../hooks/usePracticeZones'
import { getProvidersByZone, getProvidersByState, getStudOptionsPublic, logSiblingPrompt } from '../../lib/api'
import { usePracticeVisitTypes } from '../../hooks/usePracticeVisitTypes'
import { isCmaTelePair, isIvFluidsPair, CMA_TELE_ALIASES } from '../../lib/dualVisitTypes'
import { CompleteChildProfileGate } from '../../components/CompleteChildProfileGate'
import { INSURANCE_PROVIDERS } from '../../components/InsuranceEditor'
import { isChildComplete } from '../../lib/childCompleteness'
import { format } from 'date-fns'
import { PRACTICE_NAME, VENMO_HANDLE } from '../../lib/practice'

// ─── Types ────────────────────────────────────────────────────────────────────

const STEPS_DEFAULT = ['Who & visit type', 'About each child', 'When & where', 'Confirm']
const STEPS_IV      = ['Who & visit type', 'About each child', 'IV Fluids screening', 'When & where', 'Confirm']
const STEPS_CPR     = ['Visit type', 'Participants', 'When & where', 'Confirm']

interface ChildIntake {
  childId: string
  displayLabel: string
  hasProfile: boolean
  cardOnFile: boolean
  // Profile fields (first booking only — saved to Charm)
  firstName: string
  lastName: string
  nickname: string
  dateOfBirth: string
  gender: string
  insuranceProvider: string
  insuranceMemberId: string
  insuranceGroupNumber: string
  insuranceSubscriberName: string
  insuranceSubscriberDob: string
  insuranceSubscriberGender: string
  insuranceSubscriberRelationship: string
  insuranceCardFrontUrl: string
  insuranceCardBackUrl: string
  selfPay: boolean
  allergies: string
  currentMedications: string
  medicalHistory: string
  preferredPharmacy: string
  pcp: string
  pcp_id: string | null
  pcpNoPcp: boolean
  vaccinationStatus: string
  phiSharingConsent: boolean
  // Per-appointment (every booking)
  chiefComplaint: string
  additionalInfo: string
  textVisitPhotos: string[]
}


function timeStrToMinutes(t: string): number {
  const parts = t.trim().split(' ')
  const [hStr, mStr] = parts[0].split(':')
  let h = Number(hStr)
  const m = Number(mStr)
  if (parts[1] === 'PM' && h !== 12) h += 12
  if (parts[1] === 'AM' && h === 12) h = 0
  return h * 60 + m
}

function toMin(t: string) { const [h, m] = t.split(':').map(Number); return h * 60 + m }
function fromMin(min: number) { return `${Math.floor(min / 60).toString().padStart(2, '0')}:${(min % 60).toString().padStart(2, '0')}` }
function intersectWindows(
  a: { start: string; end: string },
  b: { start: string; end: string } | null
): { start: string; end: string } | null {
  if (!b || !b.start || !b.end) return a
  const start = Math.max(toMin(a.start), toMin(b.start))
  const end = Math.min(toMin(a.end), toMin(b.end))
  if (end <= start) return null
  return { start: fromMin(start), end: fromMin(end) }
}

function localDateStr(): string {
  const n = new Date()
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
}

// Clinical safety gate for IV fluids self-booking. When a parent types the
// symptoms their child is having, we want to catch anything that suggests
// an MD/NP evaluation would be more appropriate than straight to IV
// hydration — sore throat (strep risk), cough (respiratory), rash
// (infectious), headache, abdominal pain, ear pain, etc. Returns true if
// ANY of these red-flag phrases appear. Vomiting / diarrhea / dehydration
// mentions alone do NOT trigger (that IS what IV fluids are for).
// Sara 2026-10-06. Keyword list is intentionally broad — false positives
// just show a prompt the parent can decline; false negatives miss a case
// where the child actually needs an in-person evaluation.
function symptomsIndicateMoreThanDehydration(text: string): boolean {
  const t = text.toLowerCase()
  if (!t.trim()) return false
  const RED_FLAG_PHRASES = [
    // ENT / throat
    'sore throat', 'throat hurt', 'throat pain', 'scratchy throat', 'throat is sore',
    // Respiratory
    'cough', 'wheez', 'trouble breathing', 'hard to breathe', 'short of breath', 'shortness of breath', 'difficulty breathing',
    // Dermatologic
    'rash', 'hives', 'red spots', 'bumps on',
    // Head
    'headache', 'head ache', 'head hurt', 'head pain', 'migraine',
    // Abdominal (NB: 'stomach pain' doesn't mean "stomach bug" — that'd be caught by diarrhea/vomiting separately)
    'belly pain', 'belly hurt', 'bellyache', 'belly ache',
    'stomach pain', 'stomach hurt', 'stomach ache', 'stomachache',
    'tummy pain', 'tummy hurt', 'tummy ache', 'tummyache',
    'abdomin', // abdominal, abdomen
    // Ear
    'ear pain', 'ear hurt', 'earache', 'ear ache', 'ears hurt',
    // Nasal
    'congest', 'stuffy', 'runny nose', 'snotty',
    // Musculoskeletal
    'back pain', 'back hurt', 'leg pain', 'leg hurt', 'arm pain', 'arm hurt', 'joint pain', 'body ache', 'body aches',
    // Neuro / behavioral red flags
    'stiff neck', 'confused', 'lethargic',
  ]
  return RED_FLAG_PHRASES.some(phrase => t.includes(phrase))
}

function getAvailableSlots(leadMin: number, date: string): string[] {
  const today = localDateStr()
  if (date !== today) return TIME_SLOTS

  const cutoff = new Date(Date.now() + leadMin * 60_000)

  return TIME_SLOTS.filter(slot => {
    const [t, ampm] = slot.split(' ')
    let [h, m] = t.split(':').map(Number)
    if (ampm === 'PM' && h !== 12) h += 12
    if (ampm === 'AM' && h === 12) h = 0
    const slotTime = new Date()
    slotTime.setHours(h, m, 0, 0)
    return slotTime > cutoff
  })
}

interface IvFluidsIntake {
  weight: string
  symptomOnset: string
  symptoms: string
  fluidIntake: string
  oralRehydration: string
  lastUrination: string
  diarrhea: string
  vomiting: string
  activityLevel: string
  mouthDryness: string
  tears: string
  hasFever: string
  highestTemp: string
  redFlags: string[]
  otherConditions: string
  recentIvFluids: string
  consentUnderstood: boolean
  availableTimes: string
}

interface BookingState {
  visitType: string
  selectedChildIds: string[]
  childIntakes: Record<string, ChildIntake>
  activeChildTab: string
  ivFluidsIntake: IvFluidsIntake
  zip: string
  state: string
  zone: string
  provider: string
  visitAddress: string
  city: string
  phone: string
  date: string
  time: string
  participantCount: number
  participantNames: string
  // CPR-class-only fields (Sara 2026-09-20)
  cprAgeRange: string          // e.g. "18-65", "kids 10-14", etc.
  cprPriorTraining: 'none' | 'expired' | 'current' | ''
  cprClassLocation: string     // "living room", "outdoor patio", etc.
  cprInstructorNotes: string   // freeform for Melissa
  contactEmail: string         // defaults to family.email; editable so
                               // the booking party can route replies
                               // to a different address than the
                               // account owner (e.g. work email).
  cprTimeOfDay: 'morning' | 'afternoon' | ''  // CPR uses a preference,
                                              // not a specific slot;
                                              // Melissa picks the real
                                              // time on approval.
}

const RED_FLAGS = [
  'Severe belly pain',
  'Stiff neck',
  'Trouble breathing',
  'Confusion',
  'Severe relentless headache',
  'Bloody vomit or stool',
  'Blue lips or skin',
  'Seizures',
  'Diabetes',
  'Known kidney disease',
  'None of the above',
]

function emptyIvFluids(): IvFluidsIntake {
  return {
    weight: '', symptomOnset: '', symptoms: '', fluidIntake: '',
    oralRehydration: '', lastUrination: '', diarrhea: '',
    vomiting: '', activityLevel: '', mouthDryness: '',
    tears: '', hasFever: '', highestTemp: '',
    redFlags: [], otherConditions: '', recentIvFluids: '',
    consentUnderstood: false, availableTimes: '',
  }
}


const VAX_OPTIONS = [
  { value: 'fully_vaccinated', label: 'Fully vaccinated to date', desc: 'Following the CDC/AAP recommended schedule' },
  { value: 'delayed',          label: 'Delayed or alternative schedule', desc: 'Modified timeline or selected vaccines' },
  { value: 'unvaccinated',     label: 'We do not vaccinate', desc: 'This child has not received vaccines' },
]

function to24hr(time: string) {
  const [t, ampm] = time.split(' ')
  let [h, m] = t.split(':').map(Number)
  if (ampm === 'PM' && h !== 12) h += 12
  if (ampm === 'AM' && h === 12) h = 0
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`
}

// Postgres `date` columns come back through the Neon driver either as
// a plain YYYY-MM-DD string OR as a Date/ISO timestamp. `<input
// type="date">` requires YYYY-MM-DD or it silently renders blank —
// which is why previously-saved DOBs looked "not saved" to parents.
function toDateInputValue(v: any): string {
  if (!v) return ''
  if (v instanceof Date) return v.toISOString().split('T')[0]
  return String(v).split('T')[0]
}

// Self-pay is derived from insurance_provider, not stored as its own
// column. Detect it from any of the common spellings so the toggle
// restores on subsequent bookings without the parent re-clicking it.
function detectSelfPay(providerValue?: string | null): boolean {
  const v = String(providerValue || '').toLowerCase().trim()
  return v === 'self-pay' || v === 'selfpay' || v === 'self pay' || v === 'self'
}

function emptyIntake(
  childId: string,
  displayLabel: string,
  hasProfile: boolean,
  child?: import('../../../src/types/family').Child,
  // Newly-added siblings inherit family-wide fields (insurance, PCP,
  // pharmacy, subscriber info, cards) from an existing sibling's row.
  // Matches the FAMILY_WIDE_KEYS propagation in api/children/[id].ts,
  // so the client-side pre-fill mirrors what the server would set
  // anyway after the first save. Parents can still override on the
  // rare "siblings on different plans" case.
  sibling?: import('../../../src/types/family').Child | null,
): ChildIntake {
  const provider = child?.insurance_provider || sibling?.insurance_provider
  const isSelfPay = detectSelfPay(provider)
  return {
    childId, displayLabel, hasProfile,
    cardOnFile: !!((child?.insurance_card_front_url ?? sibling?.insurance_card_front_url) && (child?.insurance_card_back_url ?? sibling?.insurance_card_back_url)),
    // Per-child fields — no sibling fallback.
    firstName: child?.first_name || '', lastName: child?.last_name || '', nickname: child?.nickname || '',
    dateOfBirth: toDateInputValue(child?.date_of_birth),
    gender: child?.gender || '',
    // Family-wide fields — fall back to sibling data on new-child add.
    insuranceProvider: isSelfPay ? '' : (provider || ''),
    insuranceMemberId: child?.insurance_member_id || sibling?.insurance_member_id || '',
    insuranceGroupNumber: child?.insurance_group_number || sibling?.insurance_group_number || '',
    insuranceSubscriberName: child?.insurance_subscriber_name || sibling?.insurance_subscriber_name || '',
    insuranceSubscriberDob: toDateInputValue(child?.insurance_subscriber_dob || sibling?.insurance_subscriber_dob),
    insuranceSubscriberGender: child?.insurance_subscriber_gender || sibling?.insurance_subscriber_gender || '',
    insuranceSubscriberRelationship: child?.insurance_subscriber_relationship || sibling?.insurance_subscriber_relationship || '',
    insuranceCardFrontUrl: child?.insurance_card_front_url || sibling?.insurance_card_front_url || '',
    insuranceCardBackUrl: child?.insurance_card_back_url || sibling?.insurance_card_back_url || '',
    selfPay: isSelfPay,
    // Per-child clinical — no sibling fallback (differs per kid).
    allergies: child?.allergies || '', currentMedications: child?.current_medications || '',
    medicalHistory: child?.medical_history || '',
    // Family-wide: pharmacy and PCP shared per family record.
    preferredPharmacy: child?.preferred_pharmacy || sibling?.preferred_pharmacy || '',
    pcp: child?.pcp || sibling?.pcp || '',
    pcp_id: child?.pcp_id || sibling?.pcp_id || null,
    pcpNoPcp: false,
    // Per-child vax + consent.
    vaccinationStatus: (child as any)?.vaccination_status || '',
    phiSharingConsent: !!(child as any)?.phi_sharing_consent,
    chiefComplaint: '', additionalInfo: '', textVisitPhotos: [],
  }
}

// ─── Main component ────────────────────────────────────────────────────────────

export function BookVisit() {
  const { user, family, children, refreshFamily } = useFamilyAuth()
  const { zipToZone, zipToState, waitlistZones } = usePracticeZones()
  const { byType } = usePracticeVisitTypes()
  // The practice may have named its paired visit types anything from the
  // aliases (older `CMA + telemedicine`, current `CMA + tele`, or the new
  // explicit rename). Pick whichever one actually exists in this practice's
  // catalog so downstream API calls and duration/lead-time lookups hit.
  const cmaVisitTypeKey = CMA_TELE_ALIASES.find(k => byType[k]) ?? CMA_TELE_ALIASES[0]
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [expandedCprType, setExpandedCprType] = useState<string | null>(null)
  const [booking, setBooking] = useState<BookingState>({
    visitType: '', selectedChildIds: [], childIntakes: {},
    activeChildTab: '', ivFluidsIntake: emptyIvFluids(),
    zip: family?.zip || '', state: family?.state || zipToState[family?.zip || ''] || '',
    zone: zipToZone[family?.zip || ''] || '', provider: '', visitAddress: family?.address_line1 || '', city: family?.city || '',
    phone: (family as any)?.phone || '', date: '', time: '',
    participantCount: 1, participantNames: '',
    cprAgeRange: '', cprPriorTraining: '', cprClassLocation: '', cprInstructorNotes: '',
    contactEmail: family?.email || '',
    cprTimeOfDay: '',
  })

  const isIvFluids = isIvFluidsPair(booking.visitType)
  const isEarPiercing = booking.visitType === 'In-home ear piercing'
  // DB is source-of-truth for is_cpr, but fall back to a name heuristic
  // for legacy setups where the practice_visit_types row is missing or
  // misnamed. Verified 2026-09-20: prod only had a single legacy
  // "In-home CPR class" row with is_cpr=true but the frontend uses two
  // long-form descriptive names (Heartsaver + BLS) that never matched,
  // so is_cpr fell through to false and the whole CPR-specific code
  // path (Melissa hardcode, participants intake, etc.) was skipped.
  const isCpr = (byType[booking.visitType]?.is_cpr ?? false)
    || booking.visitType.toLowerCase().includes('cpr class')
  // BLS runs $90/person; Heartsaver stays $80/person. Keep in sync with
  // the price string in zipData.ts and the price lookup in
  // api/notifications.ts cprApprovedEmail. Sara 2026-10-12.
  const cprPricePerPerson = booking.visitType.includes('(BLS') ? 90 : 80
  const STEPS = isIvFluids ? STEPS_IV : isCpr ? STEPS_CPR : STEPS_DEFAULT

  // Logical step indices adjust when IV fluids step is inserted
  const STEP_INTAKE   = 1
  const STEP_IV       = 2
  const STEP_LOCATION = isIvFluids ? 3 : 2
  const STEP_CONFIRM  = isIvFluids ? 4 : 3
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<string | null>(null)
  const [referralSource, setReferralSource] = useState('')
  const [agreementsAccepted, setAgreementsAccepted] = useState(false)
  const needsAgreements = !(family as any)?.agreements_accepted_at
  const [paymentPolicyAccepted, setPaymentPolicyAccepted] = useState(false)
  const needsPaymentPolicy = !(family as any)?.payment_policy_accepted_at
  const [convFee, setConvFee] = useState<{ fee: number; code: string; basis: string } | null>(null)
  const [convFeeLoading, setConvFeeLoading] = useState(false)
  const [waitlistOpen, setWaitlistOpen] = useState(false)
  const [waitlistDone, setWaitlistDone] = useState(false)
  // Clinical safety gate: if the parent's IV intake symptoms list anything
  // beyond vomiting/diarrhea/dehydration (sore throat, cough, rash, belly
  // pain, headache, etc.), interrupt the IV booking and offer an in-person
  // sick visit first. If they switch, remember so the appointment gets a
  // note explaining why. Sara 2026-10-06.
  const [showIvSwitchModal, setShowIvSwitchModal] = useState(false)
  const [wasSwitchedFromIv, setWasSwitchedFromIv] = useState(false)
  const [originalIvSymptoms, setOriginalIvSymptoms] = useState('')
  // Preferred time window — required so Sara + providers can see a
  // conscious choice, not a defaulted "Any time" that may or may not
  // reflect the family's real availability. Sara 2026-11-20.
  const [waitlistTime, setWaitlistTime] = useState('')
  const [waitlistNotes, setWaitlistNotes] = useState('')
  const [waitlistComplaint, setWaitlistComplaint] = useState('')
  const [waitlistChildId, setWaitlistChildId] = useState('')
  const [waitlistPatient, setWaitlistPatient] = useState('')
  const [waitlistDOB, setWaitlistDOB] = useState('')
  const [waitlistPhone, setWaitlistPhone] = useState('')
  const [waitlistAddress, setWaitlistAddress] = useState('')
  const [waitlistAllergies, setWaitlistAllergies] = useState('')
  const [waitlistMedications, setWaitlistMedications] = useState('')
  const [waitlistPMH, setWaitlistPMH] = useState('')
  const [waitlistPCP, setWaitlistPCP] = useState('')
  const [waitlistPharmacy, setWaitlistPharmacy] = useState('')
  const [waitlistInsurance, setWaitlistInsurance] = useState('')
  const [waitlistInsuranceMemberId, setWaitlistInsuranceMemberId] = useState('')
  const [waitlistInsuranceGroupNum, setWaitlistInsuranceGroupNum] = useState('')
  const [waitlistInsuranceSubscriber, setWaitlistInsuranceSubscriber] = useState('')
  const [waitlistSubmitting, setWaitlistSubmitting] = useState(false)
  // Any failure inside submitWaitlist now surfaces here instead of
  // vanishing. Prior code chained .catch(() => null) on the actual
  // waitlist POST and had no try/catch around the preceding profile /
  // child updates, so a 400 "phone required" or any server 5xx just
  // left the modal open with no explanation. Sara 2026-11-25 — a mom
  // trying to join the waitlist for 28075 was seeing an "error code"
  // with no way for us to see what it was.
  const [waitlistError, setWaitlistError] = useState<string | null>(null)
  const [secureTextProviders, setSecureTextProviders] = useState<{name: string; role: string; secure_text_number: string}[]>([])
  const [studOptions, setStudOptions] = useState<Array<{ id: string; name: string; photo_url: string; price: number | string }>>([])
  const [selectedStudOptionId, setSelectedStudOptionId] = useState<string | null>(null)
  // Sibling add-on prompt — surfaced on STEP_CONFIRM to invite the parent
  // to bring another child in the household onto the visit. Rules Sara
  // locked 2026-11-02: the parent still clicks Yes (no auto-booking from
  // the system's side), writes only run through the existing add-child
  // flow, usage is logged separately. See project_feature_ground_rules_
  // 2026-11-02.md.
  const [siblingPromptAccepted, setSiblingPromptAccepted] = useState<null | boolean>(null)
  const [siblingChildCountAtPrompt, setSiblingChildCountAtPrompt] = useState<number>(0)
  const [addingChild, setAddingChild] = useState(false)
  const [bookedSlots, setBookedSlots] = useState<{ time: string; duration: number }[]>([])
  const [allSlotsBooked, setAllSlotsBooked] = useState(false)
  const [slotsChecking, setSlotsChecking] = useState(false)
  const [forwardAvail, setForwardAvail] = useState<{ date: string; firstSlot: string }[]>([])
  const [forwardChecking, setForwardChecking] = useState(false)
  const [zoneLookahead, setZoneLookahead] = useState<{ date: string; firstSlot: string; providerCount: number }[]>([])
  const [zoneLookaheadLoading, setZoneLookaheadLoading] = useState(false)
  const [showDatePicker, setShowDatePicker] = useState(false)
  const [visitTypeWindow, setVisitTypeWindow] = useState<{ start: string; end: string } | null>(null)
  const [firstAvailResult, setFirstAvailResult] = useState<{ provider: string; time: string } | null>(null)
  const [findingFirstAvail, setFindingFirstAvail] = useState(false)
  const [cmaAvailResult, setCmaAvailResult] = useState<{ name: string; firstSlot: string } | null>(null)
  // Mirror of cmaAvailResult but for the reverse direction: when a parent
  // picked CMA+telemedicine and no CMA is available on the chosen date,
  // we look for a regular MD/NP in-person sick visit as the alternative.
  // Sara 2026-10-06 — Evelyn Elmore 28269 case where UI silently booked
  // Megan solo instead of showing the real alternative.
  const [mdSickFallbackResult, setMdSickFallbackResult] = useState<{ name: string; firstSlot: string } | null>(null)
  const [cmaProvidersForZone, setCmaProvidersForZone] = useState<{ name: string; role: string; initials: string; color: string; textColor: string; photo_url?: string | null; sees_adults?: boolean }[]>([])
  const [regularZoneProviders, setRegularZoneProviders] = useState<{ name: string; role: string; initials: string; color: string; textColor: string; photo_url?: string | null; sees_adults?: boolean }[]>([])
  // Melissa's weekly working schedule was previously used for helper
  // text under the date picker; superseded by the calendar grid below,
  // which reads richer per-day data from getCprAvailability.
  // Melissa's day-by-day availability for the next 14 days — powers the
  // CPR class 2-week visual grid (Sara 2026-09-20). Includes both her
  // weekly working days AND real appointment conflicts on those dates,
  // so families see "already booked" vs "likely available" before
  // submitting a request. Melissa still has the final say on approval.
  const [melissaCprGrid, setMelissaCprGrid] = useState<{ date: string; day_of_week: number; working: boolean; hasConflict: boolean; start_time: string | null; end_time: string | null }[]>([])
  const [melissaId, setMelissaId] = useState<string | null>(null)
  const [ivZoneProviders, setIvZoneProviders] = useState<{ name: string; role: string; initials: string; color: string; textColor: string; photo_url?: string | null; sees_adults?: boolean }[]>([])
  const [providersLoading, setProvidersLoading] = useState(false)

  const isTelemedicine = (vt: string) => vt === 'Video telemedicine' || vt === 'Text visit'

  // Refresh family + children on mount so booking always starts from a
  // DB-fresh snapshot. The family context otherwise persists across page
  // navigations within the SPA, so a parent who uploaded insurance cards
  // (via FamilyProfile, provider portal update, or an earlier booking
  // attempt) and then came to Book Visit was seeing a stale children
  // list where card URLs were empty — the booking step then prompted
  // them to re-upload cards that were already on file. Sara 2026-10-08
  // after Nash Martirano's parent texted about this exact scenario.
  useEffect(() => {
    refreshFamily().catch(() => { /* non-fatal — stale data falls back to existing behavior */ })
    // Mount-only intentionally; refresh helper is stable from context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // If `children` updates AFTER an intake was initialized (refresh landed
  // mid-flow), patch the already-selected intakes with the freshest card
  // URLs / cardOnFile flag so the UI stops prompting for uploads that
  // are actually on file. Guards: never overwrite URLs the parent has
  // just entered in this session.
  useEffect(() => {
    setBooking(b => {
      let changed = false
      const nextIntakes = { ...b.childIntakes }
      for (const cid of Object.keys(nextIntakes)) {
        const intake = nextIntakes[cid]
        if (!intake) continue
        const child = children.find(c => c.id === cid)
        if (!child) continue
        const fresh = {
          front: child.insurance_card_front_url || '',
          back:  child.insurance_card_back_url  || '',
        }
        const freshBoth = !!(fresh.front && fresh.back)
        // Only patch if the intake currently thinks there's no card and
        // the parent hasn't entered one in this session. Avoids
        // clobbering an in-progress upload.
        if (!intake.cardOnFile && freshBoth && !intake.insuranceCardFrontUrl && !intake.insuranceCardBackUrl) {
          nextIntakes[cid] = {
            ...intake,
            cardOnFile: true,
            insuranceCardFrontUrl: fresh.front,
            insuranceCardBackUrl:  fresh.back,
          }
          changed = true
        }
      }
      return changed ? { ...b, childIntakes: nextIntakes } : b
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [children])

  // Pre-fill waitlist phone from family profile once it loads
  useEffect(() => {
    if ((family as any)?.phone && !waitlistPhone) setWaitlistPhone((family as any).phone)
  }, [(family as any)?.phone])


  useEffect(() => {
    const isIv = isIvFluidsPair(booking.visitType)
    const isCma = isCmaTelePair(booking.visitType)
    const isTele = isTelemedicine(booking.visitType)
    const isCprHere = booking.visitType.toLowerCase().includes('cpr class')
    // CPR classes: only Melissa Jesse offers them, and her CPR coverage
    // area is wider than her sick-visit zones (all of Charlotte, not
    // just the specific sick-visit zones). Bypass the zip→zone→provider
    // lookup entirely and just load Melissa. Zone confirmation lives
    // with Melissa when she approves the pending request.
    if (isCprHere) {
      setProvidersLoading(true)
      setCmaProvidersForZone([])
      setCmaAvailResult(null)
      setIvZoneProviders([])
      getProviderByName('Melissa Jesse')
        .then(mel => {
          if (mel) {
            setRegularZoneProviders([{
              name: mel.name, role: mel.role, initials: mel.initials || 'MJ',
              color: mel.avatar_color || '#FDEDEC', textColor: mel.avatar_text_color || '#922B21',
              photo_url: mel.photo_url ?? null,
              sees_adults: !!mel.sees_adults,
            }])
            setMelissaId(mel.id ?? null)
          } else {
            setRegularZoneProviders([])
            setMelissaId(null)
          }
        })
        .catch(() => { setRegularZoneProviders([]); setMelissaId(null) })
        .finally(() => setProvidersLoading(false))
      return
    }
    if (isTele) {
      if (!booking.state) { setRegularZoneProviders([]); return }
      setProvidersLoading(true)
      // Pass visit_type so the server also excludes providers whose
      // visit_type_availability for this type is toggled off — fixes
      // the Schaefer case where she had Video telemedicine off but
      // was still showing up in the parent's picker because this
      // endpoint only filtered on state + role. Sara 2026-12-16.
      getProvidersByState(booking.state, booking.visitType)
        .then(providers => setRegularZoneProviders(
          providers.map((p: any) => ({
            name: p.name, role: p.role, initials: p.initials,
            color: p.avatar_color, textColor: p.avatar_text_color,
            photo_url: p.photo_url ?? null,
            sees_adults: !!p.sees_adults,
          }))
        ))
        .catch(() => setRegularZoneProviders([]))
        .finally(() => setProvidersLoading(false))
      return
    }
    if (!booking.zone) { setRegularZoneProviders([]); setIvZoneProviders([]); setCmaProvidersForZone([]); setCmaAvailResult(null); setProvidersLoading(false); return }
    setProvidersLoading(true)
    const fetches: Promise<any>[] = []
    if (isCma) {
      // CMA + telemedicine: show CMAs as the primary schedulable providers
      setCmaProvidersForZone([])
      setCmaAvailResult(null)
      fetches.push(
        getProvidersByRole({ role: 'CMA', is_active: 'true', zone: booking.zone })
          .then(rows => setCmaProvidersForZone((rows ?? []).map((r: any) => ({
            name: r.name, role: r.role,
            initials: r.initials || r.name.split(' ').map((w: string) => w[0]).join('').slice(0, 2),
            color: r.avatar_color || '#EEEDFE',
            textColor: r.avatar_text_color || '#3C3489',
            photo_url: r.photo_url ?? null,
          }))))
          .catch(() => {})
      )
    } else if (!isIv) {
      const capturedZone = booking.zone
      fetches.push(
        // Pass visit_type so the zone picker also excludes providers
        // whose visit_type_availability for this type is toggled off —
        // mirrors the state-branch fix in c794fca. Sara 2026-12-16.
        getProvidersByZone(capturedZone, booking.visitType)
          .then(providers => setRegularZoneProviders(
            providers
              .filter((p: any) => p.role !== 'RN' && p.role !== 'CMA')
              .map((p: any) => ({
                name: p.name, role: p.role, initials: p.initials,
                color: p.avatar_color, textColor: p.avatar_text_color,
                photo_url: p.photo_url ?? null,
                sees_adults: !!p.sees_adults,
              }))
          ))
          .catch(() => setRegularZoneProviders([]))
      )
      // Preload CMAs so we know immediately whether this is a CMA-only zone
      setCmaProvidersForZone([])
      setCmaAvailResult(null)
      fetches.push(
        getProvidersByRole({ role: 'CMA', is_active: 'true', zone: capturedZone })
          .then(rows => setCmaProvidersForZone((rows ?? []).map((r: any) => ({
            name: r.name, role: r.role,
            initials: r.initials || r.name.split(' ').map((w: string) => w[0]).join('').slice(0, 2),
            color: r.avatar_color || '#EEEDFE',
            textColor: r.avatar_text_color || '#3C3489',
            photo_url: r.photo_url ?? null,
          }))))
          .catch(() => {})
      )
    }
    fetches.push(
      getProvidersByRole({ role: 'RN', is_active: 'true', zone: booking.zone })
        .then(providers => setIvZoneProviders(providers.map((p: any) => ({
          name: p.name, role: p.role, initials: p.initials,
          color: p.avatar_color || '#E1F5EE', textColor: p.avatar_text_color || '#085041',
          photo_url: p.photo_url ?? null,
        }))))
        .catch(() => setIvZoneProviders([]))
    )
    Promise.all(fetches).finally(() => setProvidersLoading(false))
  }, [booking.zone, booking.state, booking.visitType])

  // When zipToZone loads async (after mount), initialize zone if zip was pre-filled but zone is still empty
  useEffect(() => {
    if (booking.zip.length === 5 && !booking.zone && zipToZone[booking.zip]) {
      const zone = zipToZone[booking.zip]
      const st = zipToState[booking.zip] || booking.state
      setBooking(b => ({ ...b, zone, state: st }))
    }
  }, [zipToZone])

  // Load extra-stud options whenever the parent picks the ear-piercing
  // visit type. Clear the selection if they switch away.
  useEffect(() => {
    if (!isEarPiercing) { setStudOptions([]); setSelectedStudOptionId(null); return }
    getStudOptionsPublic().then(setStudOptions).catch(() => setStudOptions([]))
  }, [isEarPiercing])

  // Fetch Melissa's next 14 days of availability whenever we know her
  // provider id and we're on a CPR flow. Aligns the window to the
  // current week's Sunday so the calendar grid always shows two full
  // weeks (Sun..Sat rows) rather than a rolling 14 days that would
  // start mid-week and look ragged.
  const isCprForGrid = booking.visitType.toLowerCase().includes('cpr class')
  useEffect(() => {
    if (!isCprForGrid || !melissaId) { setMelissaCprGrid([]); return }
    let cancelled = false
    // Compute local Sunday of this week (day_of_week 0..6, Sunday=0).
    const now = new Date()
    now.setHours(0, 0, 0, 0)
    const sunday = new Date(now)
    sunday.setDate(now.getDate() - now.getDay())
    const startDate = `${sunday.getFullYear()}-${String(sunday.getMonth()+1).padStart(2,'0')}-${String(sunday.getDate()).padStart(2,'0')}`
    getCprAvailability(melissaId, startDate)
      .then(res => { if (!cancelled) setMelissaCprGrid(res.days ?? []) })
      .catch(() => { if (!cancelled) setMelissaCprGrid([]) })
    return () => { cancelled = true }
  }, [isCprForGrid, melissaId])

  useEffect(() => {
    setAllSlotsBooked(false)
    setSlotsChecking(false)
    setForwardAvail([])
    setBookedSlots([])
    setVisitTypeWindow(null)
    if (booking.provider === '__first_available__') {
      if (booking.date) findFirstAvailable(booking.date)
    } else if (booking.provider && booking.date) {
      loadBookedTimes(booking.provider, booking.date)
    }
  }, [booking.provider, booking.date, cmaProvidersForZone.length])

  // Check CMA availability whenever no in-person slots exist on the selected date/zone
  useEffect(() => {
    setCmaAvailResult(null)
    if (!booking.date || !booking.zone || isCmaTelePair(booking.visitType)) return
    const noLeadSlots = getAvailableSlots(byType[booking.visitType]?.lead_minutes ?? 60, booking.date).length === 0
    if (noLeadSlots) findCmaAvailability(booking.date, booking.zone)
  }, [booking.date, booking.zone, booking.visitType])

  // Reverse direction: parent picked CMA+tele, no CMA has availability on
  // this date → check if an MD/NP is available for in-person sick visit
  // so we can offer the switch instead of a dead-end "no availability"
  // screen. Sara 2026-10-06.
  useEffect(() => {
    setMdSickFallbackResult(null)
    if (!booking.date || !booking.zone || !isCmaTelePair(booking.visitType)) return
    findMdSickFallback(booking.date, booking.zone)
  }, [booking.date, booking.zone, booking.visitType])

  useEffect(() => {
    if (!allSlotsBooked || !booking.date || !booking.zone || isCmaTelePair(booking.visitType)) return
    findCmaAvailability(booking.date, booking.zone)
  }, [allSlotsBooked])

  // For CMA-only zones (no regular providers), check CMA availability whenever date changes
  useEffect(() => {
    if (!booking.date || !booking.zone || isCmaTelePair(booking.visitType)) return
    if (waitlistZones.includes(booking.zone)) return
    if (regularZoneProviders.length === 0) {
      setCmaAvailResult(null)
      findCmaAvailability(booking.date, booking.zone)
    }
  }, [booking.date, booking.zone, regularZoneProviders.length, booking.visitType])

  // Reset date/time/provider only when the USER actually changes zone or
  // visit type. Previously this was combined with the "provider list
  // arrived, reload the look-ahead" effect below, which meant any transient
  // change to regularZoneProviders.length also wiped the user's picked
  // date — the exact symptom Sara hit on mobile for zones with < 3 MD/PNPs
  // (Huntersville/Mooresville/University 2026-09-17). Splitting the two
  // responsibilities so provider-list churn no longer clears user input.
  useEffect(() => {
    const isInHome = !isCpr && !isTelemedicine(booking.visitType) &&
      !isCmaTelePair(booking.visitType) && !isIvFluidsPair(booking.visitType)
    if (!isInHome) return
    setShowDatePicker(false)
    setBooking(b => ({ ...b, date: '', time: '', provider: '' }))
  }, [booking.zone, booking.visitType])

  // Proactive 3-day look-ahead: fires when zone providers load. No longer
  // touches booking.date — that's the sibling effect above.
  useEffect(() => {
    const isInHome = !isCpr && !isTelemedicine(booking.visitType) &&
      !isCmaTelePair(booking.visitType) && !isIvFluidsPair(booking.visitType)
    if (!isInHome || regularZoneProviders.length === 0) {
      setZoneLookahead([])
      setZoneLookaheadLoading(false)
      return
    }
    setZoneLookahead([])
    loadZoneLookahead(regularZoneProviders, booking.visitType)
  }, [regularZoneProviders.length, booking.visitType, booking.zone])

  useEffect(() => {
    if (step !== STEP_CONFIRM) return
    if (!(byType[booking.visitType]?.has_convenience_fee ?? true)) return
    const resolvedProvider = booking.provider === '__first_available__' ? firstAvailResult?.provider : booking.provider
    if (!resolvedProvider || !booking.visitAddress || !booking.date || !booking.time) return
    setConvFee(null)
    setConvFeeLoading(true)
    void (async () => {
      try {
        const prov = await getProviderByName(resolvedProvider)
        if (!prov) { setConvFeeLoading(false); return }
        const res = await fetch('/api/convenience-fee', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Full address with city/state/zip so Google Maps doesn't
          // geocode a bare street to a random town hundreds of miles
          // away. Sara 2026-10-21 — "123 Main St." was resolving to
          // 2957 miles out, blowing the fee into the $150 top tier.
          body: JSON.stringify({
            providerId: prov.id,
            appointmentAddress: [booking.visitAddress, booking.city, booking.state, booking.zip].filter(Boolean).join(', '),
            date: booking.date,
            time: to24hr(booking.time),
            visitType: booking.visitType,
            state: booking.state,
          }),
        })
        const data = res.ok ? await res.json() : null
        if (data?.ok) setConvFee({ fee: data.fee, code: data.code, basis: data.basis })
      } catch { /* silent */ }
      setConvFeeLoading(false)
    })()
  // Re-fire when ANY input the fetch depends on changes — not just step.
  // Previously `[step]` only, which meant a parent who went back to the
  // Location step, corrected address / city / state / zip, then returned
  // to Confirm would see a stale estimate from the first entry. Sara
  // 2026-10-21.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, booking.visitAddress, booking.city, booking.state, booking.zip, booking.date, booking.time, booking.visitType, booking.provider, firstAvailResult?.provider])
  const [newChild, setNewChild] = useState<ChildEntry>(emptyChild())
  const [addingChildError, setAddingChildError] = useState('')
  const [addingChildSaving, setAddingChildSaving] = useState(false)

  // ─── Child selection ─────────────────────────────────────────────────────────

  function toggleChild(childId: string, displayLabel: string, hasProfile: boolean) {
    const isSelected = booking.selectedChildIds.includes(childId)
    const newIds = isSelected
      ? booking.selectedChildIds.filter(id => id !== childId)
      : [...booking.selectedChildIds, childId]

    const newIntakes = { ...booking.childIntakes }
    if (!isSelected && !newIntakes[childId]) {
      const child = children.find(c => c.id === childId)
      // Fallback sibling: the first OTHER child in the family that has
      // any family-wide field populated. Used to pre-fill insurance,
      // subscriber info, PCP, pharmacy, and card URLs onto brand-new
      // siblings so parents don't re-enter shared data.
      const sibling = children.find(c => c.id !== childId && (
        c.insurance_provider || c.insurance_member_id ||
        c.pcp_id || c.pcp || c.preferred_pharmacy ||
        c.insurance_subscriber_name || c.insurance_card_front_url
      )) ?? null
      newIntakes[childId] = emptyIntake(childId, displayLabel, hasProfile, child, sibling)
    }

    setBooking(b => ({
      ...b,
      selectedChildIds: newIds,
      childIntakes: newIntakes,
      activeChildTab: newIds[0] || '',
    }))
  }

  async function addNewChild() {
    if (!family) return
    const missing = childIsComplete(newChild)
    if (missing) {
      setAddingChildError(`${missing} is required. Every field must be filled in to add this child.`)
      return
    }
    setAddingChildError('')
    setAddingChildSaving(true)
    try {
      const parent = {
        phone:   (family.phone || '').replace(/\D/g, ''),
        email:   user?.email ?? null,
        address: family.address_line1 || '',
        city:    family.city || '',
        state:   family.state || '',
        zip:     family.zip || '',
      }
      const data = await createChild(buildChildCreatePayload(newChild, parent))
      if (data) {
        await refreshFamily()
        toggleChild(data.id, data.display_label || `${newChild.first_name} ${newChild.last_name}`, false)
      }
      setNewChild(emptyChild())
      setAddingChild(false)
    } catch (e: any) {
      setAddingChildError(e?.message || 'Failed to add child. Please try again.')
    } finally {
      setAddingChildSaving(false)
    }
  }

  function updateNewChildField(field: keyof ChildEntry, value: string | boolean | number | null) {
    setNewChild(prev => ({ ...prev, [field]: value } as ChildEntry))
  }

  // ─── Intake field update ──────────────────────────────────────────────────────

  function setIntake(childId: string, field: keyof ChildIntake, value: string) {
    setBooking(b => ({
      ...b,
      childIntakes: {
        ...b.childIntakes,
        [childId]: { ...b.childIntakes[childId], [field]: value },
      },
    }))
  }

  function setIntakePhotos(childId: string, photos: string[]) {
    setBooking(b => ({
      ...b,
      childIntakes: {
        ...b.childIntakes,
        [childId]: { ...b.childIntakes[childId], textVisitPhotos: photos },
      },
    }))
  }

  // ─── Location ────────────────────────────────────────────────────────────────

  // Returns the provider's effective working window for a date, or null if they're off.
  // Checks day-of-week availability and date-specific overrides.
  async function getProviderDayWindow(providerId: string, date: string): Promise<{ start: string; end: string } | null> {
    const sched = await getSchedulingData(providerId, { date })
    const override = sched?.override
    if (!override || !override.is_available) return null
    if (!override.start_time || !override.end_time) return null
    return { start: override.start_time, end: override.end_time }
  }

  async function loadBookedTimes(providerName: string, date: string, prevTime?: string) {
    if (!providerName || !date) { setBookedSlots([]); setAllSlotsBooked(false); setSlotsChecking(false); setVisitTypeWindow(null); setForwardAvail([]); return }
    setAllSlotsBooked(false)
    setSlotsChecking(true)
    setForwardAvail([])
    try {
    const provRow = await getProviderByName(providerName)
    if (!provRow) { setBookedSlots([]); setAllSlotsBooked(true); setSlotsChecking(false); setVisitTypeWindow(null); return }

    // Check day-of-week / override availability first
    const dayWindow = await getProviderDayWindow(provRow.id, date)
    if (!dayWindow) {
      setBookedSlots([]); setAllSlotsBooked(true); setSlotsChecking(false); setVisitTypeWindow(null)
      return
    }

    // Fetch this provider's scheduling data for the selected visit type (includes visitTypeAvail + bookedTimes).
    // Pass zone so the server also folds any zone_restrictions ("In Fort Mill I only work 8-noon")
    // into bookedSlots — tele visits send no zone and the restriction read is a no-op. Sara 2026-12-16.
    const sched = await getSchedulingData(provRow.id, { date, visit_type: booking.visitType, ...(booking.zone ? { zone: booking.zone } : {}) })
    const vtaRow = sched?.visitTypeAvail
    // Intersect visit-type window with the day window — never let vta expand beyond the day's hours
    const vtaWindow = vtaRow?.is_active && vtaRow.start_time && vtaRow.end_time
      ? { start: vtaRow.start_time as string, end: vtaRow.end_time as string }
      : null
    const window = intersectWindows(dayWindow, vtaWindow)
    if (!window) {
      setBookedSlots([]); setAllSlotsBooked(true); setSlotsChecking(false); setVisitTypeWindow(null)
      return
    }
    setVisitTypeWindow(window)

    let bookedSlotsList = sched?.bookedSlots ?? []
    // For paired visits (CMA+tele, IV fluids), the server auto-pairs an
    // on-call MD/NP at submit. If that MD/NP already has an appointment at
    // the parent's chosen time, the submit fails with "no longer available"
    // — but only AFTER the parent picks the slot. To prevent ghost slots,
    // merge the paired MD/NP's booked blocks into the overlap check so the
    // slot grid only shows times when BOTH sides are free. Twigg family
    // 2026-10-06 had 9 cancelled attempts fighting Megan's hidden calendar.
    // Sara 2026-10-06.
    const isPairedVisit = isCmaTelePair(booking.visitType) || isIvFluidsPair(booking.visitType)
    if (isPairedVisit && booking.state) {
      try {
        const paired = await familyGetPairedMdAvailability(date, booking.state)
        if (paired?.bookedSlots?.length) {
          bookedSlotsList = [...bookedSlotsList, ...paired.bookedSlots]
        }
      } catch { /* non-fatal — fall back to RN-only computation */ }
    }
    setBookedSlots(bookedSlotsList)

    const leadTimeSlots = getAvailableSlots(byType[booking.visitType]?.lead_minutes ?? 60, date)
    const visitDur = byType[booking.visitType]?.duration_minutes ?? 60
    const freeSlots = leadTimeSlots.filter(slot => {
      const [t, ampm] = slot.split(' ')
      let [h, m] = t.split(':').map(Number)
      if (ampm === 'PM' && h !== 12) h += 12
      if (ampm === 'AM' && h === 12) h = 0
      const slotMin = h * 60 + m
      const [wsh, wsm] = window.start.split(':').map(Number)
      const [weh, wem] = window.end.split(':').map(Number)
      if (slotMin < wsh * 60 + wsm || slotMin + visitDur > weh * 60 + wem) return false
      return !bookedSlotsList.some(({ time: bt, duration }) => {
        const bookedMin = timeStrToMinutes(bt)
        return slotMin < bookedMin + duration && slotMin + visitDur > bookedMin
      })
    })
    setAllSlotsBooked(freeSlots.length === 0)
    setSlotsChecking(false)
    if (freeSlots.length === 0) findForwardAvailability(providerName, date, booking.visitType)
    // If caller preserved a previously chosen time, keep it only if it's still open for this provider
    if (prevTime !== undefined) {
      setBooking(b => ({ ...b, time: freeSlots.includes(prevTime) ? prevTime : '' }))
    }
    } catch {
      setBookedSlots([]); setAllSlotsBooked(true); setSlotsChecking(false); setVisitTypeWindow(null)
    }
  }

  async function findForwardAvailability(providerName: string, fromDate: string, visitType: string) {
    setForwardChecking(true)
    try {
      const provRow = await getProviderByName(providerName)
      if (!provRow) return
      const dates = [1, 2, 3].map(d => {
        const dt = new Date(fromDate + 'T12:00:00')
        dt.setDate(dt.getDate() + d)
        return dt.toISOString().slice(0, 10)
      })
      const results = await Promise.all(dates.map(async dateStr => {
        try {
          const dayWindow = await getProviderDayWindow(provRow.id, dateStr)
          if (!dayWindow) return null
          const sched = await getSchedulingData(provRow.id, { date: dateStr, visit_type: visitType, ...(booking.zone ? { zone: booking.zone } : {}) })
          const vtaRow = sched?.visitTypeAvail
          const vtaWindow = vtaRow?.is_active && vtaRow.start_time && vtaRow.end_time
            ? { start: vtaRow.start_time as string, end: vtaRow.end_time as string }
            : null
          const window = intersectWindows(dayWindow, vtaWindow)
          if (!window) return null
          const bookedSlotsList = sched?.bookedSlots ?? []
          const fwdVisitDur = byType[visitType]?.duration_minutes ?? 60
          const freeSlots = TIME_SLOTS.filter(slot => {
            const [t, ampm] = slot.split(' ')
            let [h, m] = t.split(':').map(Number)
            if (ampm === 'PM' && h !== 12) h += 12
            if (ampm === 'AM' && h === 12) h = 0
            const slotMin = h * 60 + m
            const [wsh, wsm] = window.start.split(':').map(Number)
            const [weh, wem] = window.end.split(':').map(Number)
            if (slotMin < wsh * 60 + wsm || slotMin + fwdVisitDur > weh * 60 + wem) return false
            return !bookedSlotsList.some(({ time: bt, duration }) => {
              const bookedMin = timeStrToMinutes(bt)
              return slotMin < bookedMin + duration && slotMin + fwdVisitDur > bookedMin
            })
          })
          return freeSlots.length > 0 ? { date: dateStr, firstSlot: freeSlots[0] } : null
        } catch { return null }
      }))
      setForwardAvail(results.filter((r): r is { date: string; firstSlot: string } => r !== null))
    } finally {
      setForwardChecking(false)
    }
  }

  async function onZipChange(zip: string) {
    const st = zipToState[zip] || ''
    const zone = zipToZone[zip] || ''
    // Preserve existing state when zip isn't in our zone map (e.g. telemedicine patients outside in-home service area)
    setBooking(b => ({ ...b, zip, state: st || b.state, zone, provider: '' }))
    setWaitlistDone(false)
    setAllSlotsBooked(false)
    setSlotsChecking(false)
    setSecureTextProviders([])
    setCmaAvailResult(null)
    setCmaProvidersForZone([])

    if (zip.length === 5 && zone) {
      // Served zip — load secure text numbers for providers assigned to this zone
      // (IV fluids: show only the RNs who cover this specific zone)
      const ivRows = isIvFluidsPair(booking.visitType)
        ? await getProvidersByRole({ role: 'RN', is_active: 'true', zone }).catch(() => [] as any[])
        : []
      const providerNames = isIvFluidsPair(booking.visitType)
        ? (ivRows as any[]).map((p: any) => p.name)
        : regularZoneProviders.map(p => p.name)
      if (providerNames.length > 0) {
        const data = await getProvidersByNamesWithSecureText(providerNames).catch(() => [])
        setSecureTextProviders((data ?? []).filter((p: any) => p.secure_text_number) as any)
      }
    }
    // Unserved zip — no provider numbers shown (waitlist only)
  }

  async function findFirstAvailable(date: string) {
    const providers = zoneProviders
    if (!date || providers.length === 0) return
    setFindingFirstAvail(true)
    setFirstAvailResult(null)
    setAllSlotsBooked(false)

    const leadTimeSlots = getAvailableSlots(byType[booking.visitType]?.lead_minutes ?? 60, date)

    const slotMin = (slot: string) => {
      const [t, ampm] = slot.split(' ')
      let [h, m] = t.split(':').map(Number)
      if (ampm === 'PM' && h !== 12) h += 12
      if (ampm === 'AM' && h === 12) h = 0
      return h * 60 + m
    }

    const results = await Promise.all(providers.map(async p => {
      const provRow = await getProviderByName(p.name)
      if (!provRow) return null
      const dayWindow = await getProviderDayWindow(provRow.id, date)
      if (!dayWindow) return null
      const sched = await getSchedulingData(provRow.id, { date, visit_type: booking.visitType, ...(booking.zone ? { zone: booking.zone } : {}) })
      const vtaRow = sched?.visitTypeAvail
      const vtaWindow2 = vtaRow?.is_active && vtaRow.start_time && vtaRow.end_time
        ? { start: vtaRow.start_time as string, end: vtaRow.end_time as string }
        : null
      const window = intersectWindows(dayWindow, vtaWindow2)
      if (!window) return null
      const bookedList = sched?.bookedSlots ?? []
      const faVisitDur = byType[booking.visitType]?.duration_minutes ?? 60
      const free = leadTimeSlots.filter(slot => {
        const sm = slotMin(slot)
        const [wsh, wsm] = window.start.split(':').map(Number)
        const [weh, wem] = window.end.split(':').map(Number)
        if (sm < wsh * 60 + wsm || sm + faVisitDur > weh * 60 + wem) return false
        return !bookedList.some(({ time: bt, duration }) => {
          const bm2 = timeStrToMinutes(bt)
          return sm < bm2 + duration && sm + faVisitDur > bm2
        })
      })
      return free.length > 0 ? { name: p.name, firstSlot: free[0] } : null
    }))

    const available = results.filter(Boolean) as { name: string; firstSlot: string }[]
    if (available.length === 0) {
      setAllSlotsBooked(true)
      setFindingFirstAvail(false)
      return
    }
    available.sort((a, b) => slotMin(a.firstSlot) - slotMin(b.firstSlot))
    const winner = available[0]
    setFirstAvailResult({ provider: winner.name, time: winner.firstSlot })
    setBooking(b => ({ ...b, time: winner.firstSlot }))
    setFindingFirstAvail(false)
    // Load the winner's full availability window so the slot grid
    // correctly enforces that provider's hours. Without this, visitTypeWindow
    // stays null and every time slot appears — including out-of-hours ones.
    loadBookedTimes(winner.name, date, winner.firstSlot)
  }

  async function findCmaAvailability(date: string, zone: string) {
    if (!date || !zone) return
    // Query CMAs from DB whose zones include this zone
    const cmaRows = await getProvidersByRole({ role: 'CMA', is_active: 'true', zone }).catch(() => [])
    if (!cmaRows?.length) return

    setCmaProvidersForZone(
      (cmaRows ?? []).map((r: any) => ({
        name: r.name, role: r.role,
        initials: r.initials || r.name.split(' ').map((w: string) => w[0]).join('').slice(0, 2),
        color: r.avatar_color || '#EEEDFE',
        textColor: r.avatar_text_color || '#3C3489',
      }))
    )
    const cmaNames = (cmaRows ?? []).map((r: any) => r.name as string)

    const leadTimeSlots = getAvailableSlots(byType[cmaVisitTypeKey]?.lead_minutes ?? 60, date)
    if (leadTimeSlots.length === 0) return

    const slotMin = (slot: string) => {
      const [t, ampm] = slot.split(' ')
      let [h, m] = t.split(':').map(Number)
      if (ampm === 'PM' && h !== 12) h += 12
      if (ampm === 'AM' && h === 12) h = 0
      return h * 60 + m
    }

    const results = await Promise.all(cmaNames.map(async name => {
      const provRow = await getProviderByName(name)
      if (!provRow) return null
      const dayWindow = await getProviderDayWindow(provRow.id, date)
      if (!dayWindow) return null
      const sched = await getSchedulingData(provRow.id, { date, visit_type: cmaVisitTypeKey, ...(zone ? { zone } : {}) })
      const vtaRow = sched?.visitTypeAvail
      const vtaWindow3 = vtaRow?.is_active && vtaRow.start_time && vtaRow.end_time
        ? { start: vtaRow.start_time as string, end: vtaRow.end_time as string }
        : null
      const window = intersectWindows(dayWindow, vtaWindow3)
      if (!window) return null
      const bookedList = sched?.bookedSlots ?? []
      const cmaVisitDur = byType[cmaVisitTypeKey]?.duration_minutes ?? 60
      const free = leadTimeSlots.filter(slot => {
        const sm = slotMin(slot)
        const [wsh, wsm] = window.start.split(':').map(Number)
        const [weh, wem] = window.end.split(':').map(Number)
        if (sm < wsh * 60 + wsm || sm + cmaVisitDur > weh * 60 + wem) return false
        return !bookedList.some(({ time: bt, duration }) => {
          const bm2 = timeStrToMinutes(bt)
          return sm < bm2 + duration && sm + cmaVisitDur > bm2
        })
      })
      return free.length > 0 ? { name, firstSlot: free[0] } : null
    }))

    const available = results.filter(Boolean) as { name: string; firstSlot: string }[]
    if (available.length > 0) {
      available.sort((a, b) => slotMin(a.firstSlot) - slotMin(b.firstSlot))
      setCmaAvailResult(available[0])
    }
  }

  // Mirror of findCmaAvailability for the reverse flow: parent picked
  // CMA+tele but no CMA has availability on the chosen date. If a regular
  // MD/NP is available in-person for 'In-home sick visit', surface that
  // slot so the parent gets a real option instead of a dead end.
  // Sara 2026-10-06.
  async function findMdSickFallback(date: string, zone: string) {
    if (!date || !zone) return
    const mdRows = await getProvidersByZone(zone, 'In-home sick visit').catch(() => [])
    const mdFiltered = (mdRows ?? []).filter((p: any) => p.role !== 'RN' && p.role !== 'CMA')
    if (mdFiltered.length === 0) return

    const sickVisitTypeKey = 'In-home sick visit'
    const leadTimeSlots = getAvailableSlots(byType[sickVisitTypeKey]?.lead_minutes ?? 60, date)
    if (leadTimeSlots.length === 0) return

    const slotMin = (slot: string) => {
      const [t, ampm] = slot.split(' ')
      let [h, m] = t.split(':').map(Number)
      if (ampm === 'PM' && h !== 12) h += 12
      if (ampm === 'AM' && h === 12) h = 0
      return h * 60 + m
    }

    const results = await Promise.all(mdFiltered.map(async (p: any) => {
      const name = p.name as string
      const provRow = await getProviderByName(name)
      if (!provRow) return null
      const dayWindow = await getProviderDayWindow(provRow.id, date)
      if (!dayWindow) return null
      const sched = await getSchedulingData(provRow.id, { date, visit_type: sickVisitTypeKey, ...(zone ? { zone } : {}) })
      const vtaRow = sched?.visitTypeAvail
      const vtaWindow = vtaRow?.is_active && vtaRow.start_time && vtaRow.end_time
        ? { start: vtaRow.start_time as string, end: vtaRow.end_time as string }
        : null
      const window = intersectWindows(dayWindow, vtaWindow)
      if (!window) return null
      const bookedList = sched?.bookedSlots ?? []
      const sickVisitDur = byType[sickVisitTypeKey]?.duration_minutes ?? 60
      const free = leadTimeSlots.filter(slot => {
        const sm = slotMin(slot)
        const [wsh, wsm] = window.start.split(':').map(Number)
        const [weh, wem] = window.end.split(':').map(Number)
        if (sm < wsh * 60 + wsm || sm + sickVisitDur > weh * 60 + wem) return false
        return !bookedList.some(({ time: bt, duration }: any) => {
          const bm2 = timeStrToMinutes(bt)
          return sm < bm2 + duration && sm + sickVisitDur > bm2
        })
      })
      return free.length > 0 ? { name, firstSlot: free[0] } : null
    }))

    const available = results.filter(Boolean) as { name: string; firstSlot: string }[]
    if (available.length > 0) {
      available.sort((a, b) => slotMin(a.firstSlot) - slotMin(b.firstSlot))
      setMdSickFallbackResult(available[0])
    }
  }

  async function loadZoneLookahead(providers: typeof regularZoneProviders, visitType: string) {
    if (!providers.length) return
    setZoneLookaheadLoading(true)
    const leadMin = byType[visitType]?.lead_minutes ?? 60
    const slotMin = (slot: string) => {
      const [t, ampm] = slot.split(' ')
      let [h, m] = t.split(':').map(Number)
      if (ampm === 'PM' && h !== 12) h += 12
      if (ampm === 'AM' && h === 12) h = 0
      return h * 60 + m
    }
    const today = localDateStr()
    const dates = [0, 1, 2].map(d => {
      const dt = new Date(today + 'T12:00:00')
      dt.setDate(dt.getDate() + d)
      return dt.toISOString().slice(0, 10)
    })
    const dayResults = await Promise.all(dates.map(async dateStr => {
      const leadSlots = getAvailableSlots(leadMin, dateStr)
      if (leadSlots.length === 0) return null
      const provResults = await Promise.all(providers.map(async p => {
        try {
          const provRow = await getProviderByName(p.name)
          if (!provRow) return null
          const dayWindow = await getProviderDayWindow(provRow.id, dateStr)
          if (!dayWindow) return null
          const sched = await getSchedulingData(provRow.id, { date: dateStr, visit_type: visitType, ...(booking.zone ? { zone: booking.zone } : {}) })
          const vtaRow = sched?.visitTypeAvail
          const vtaWin = vtaRow?.is_active && vtaRow.start_time && vtaRow.end_time
            ? { start: vtaRow.start_time as string, end: vtaRow.end_time as string } : null
          const win = intersectWindows(dayWindow, vtaWin)
          if (!win) return null
          const booked = sched?.bookedSlots ?? []
          const laVisitDur = byType[visitType]?.duration_minutes ?? 60
          const free = leadSlots.filter(slot => {
            const sm = slotMin(slot)
            const [wsh, wsm] = win.start.split(':').map(Number)
            const [weh, wem] = win.end.split(':').map(Number)
            if (sm < wsh * 60 + wsm || sm + laVisitDur > weh * 60 + wem) return false
            return !booked.some(({ time: bt, duration }) => {
              const bm = timeStrToMinutes(bt)
              return sm >= bm && sm < bm + duration
            })
          })
          return free.length > 0 ? { firstSlot: free[0] } : null
        } catch { return null }
      }))
      const available = provResults.filter(Boolean) as { firstSlot: string }[]
      if (available.length === 0) return null
      available.sort((a, b) => slotMin(a.firstSlot) - slotMin(b.firstSlot))
      return { date: dateStr, firstSlot: available[0].firstSlot, providerCount: available.length }
    }))
    setZoneLookahead(dayResults.filter(Boolean) as { date: string; firstSlot: string; providerCount: number }[])
    setZoneLookaheadLoading(false)
  }

  async function submitWaitlist() {
    if (!family) return
    if (!waitlistTime) {
      alert('Please choose a preferred time window so we know when to look for an opening.')
      return
    }
    setWaitlistSubmitting(true)
    setWaitlistError(null)
    try {
      await submitWaitlistInner()
    } catch (e: any) {
      const msg = e?.message ?? String(e ?? 'Unknown error — please text us at 704-560-4169.')
      console.error('[submitWaitlist] failed:', e)
      setWaitlistError(msg)
      setWaitlistSubmitting(false)
    }
  }

  async function submitWaitlistInner() {
    if (!family) return

    // Waitlist is offered AFTER the parent has already gone through step 1
    // (visit type + kids), step 2 (full intake), and step 3 (chose date/
    // provider). All the patient data is in booking.childIntakes. We use it
    // to save the child + family profiles AND to build the waitlist entry.
    // No separate re-entry from the parent — waitlist is just a button.
    const selectedIds = booking.selectedChildIds
    const primaryChildId = selectedIds[0]
    const primaryIntake = primaryChildId ? booking.childIntakes[primaryChildId] : null
    const patientNames = selectedIds.map(id => booking.childIntakes[id]?.displayLabel).filter(Boolean).join(', ')
    const effectivePhone = booking.phone || (family as any).phone || ''

    // Save the full intake to child + family profiles — same code the
    // successful-book path runs so no matter which door the family goes
    // through, the profile is populated. See memory:
    // feedback_save_all_patient_data.md
    const familyPatch: Record<string, any> = {}
    if (effectivePhone)     familyPatch.phone         = effectivePhone
    if (booking.visitAddress) familyPatch.address_line1 = booking.visitAddress
    if (booking.city)       familyPatch.city          = booking.city
    if (booking.state)      familyPatch.state         = booking.state
    if (booking.zip)        familyPatch.zip           = booking.zip
    if (Object.keys(familyPatch).length) await updateMyFamily(familyPatch)

    for (const childId of selectedIds) {
      const intake = booking.childIntakes[childId]
      if (!intake) continue

      // Identity fields — write for every selected child. Intake
      // form is now always visible so parents can edit identity on
      // returning kids too. COALESCE keeps existing values when a
      // field is null.
      // Silent `.catch(() => {})` removed 2026-12-07. Previously a 500
      // on this update let the waitlist entry succeed while the child's
      // identity edits silently failed — parent thought they'd corrected
      // the name/DOB, chart stayed stale. Let the error propagate to the
      // outer submitWaitlist try/catch so the parent sees it.
      await updateChild(childId, {
        first_name:  intake.firstName || null,
        last_name:   intake.lastName || null,
        nickname:    intake.nickname || null,
        date_of_birth: intake.dateOfBirth || null,
        gender:      intake.gender || null,
        phi_sharing_consent: intake.phiSharingConsent,
      })

      // Full profile save — runs for ALL children (new + returning) so any
      // updates the parent made in intake persist.
      await updateChild(childId, {
        // Self-pay guards every insurance field consistent with the
        // normal submit path (line ~1286). Prior asymmetry meant a
        // self-pay family using the waitlist could write stale
        // subscriber/card data. Now both paths behave identically.
        insurance_provider:                intake.selfPay ? 'Self-Pay' : (intake.insuranceProvider || null),
        insurance_member_id:               intake.selfPay ? null : (intake.insuranceMemberId || null),
        insurance_group_number:            intake.selfPay ? null : (intake.insuranceGroupNumber || null),
        insurance_subscriber_name:         intake.selfPay ? null : (intake.insuranceSubscriberName || null),
        insurance_subscriber_dob:          intake.selfPay ? null : (intake.insuranceSubscriberDob || null),
        insurance_subscriber_gender:       intake.selfPay ? null : (intake.insuranceSubscriberGender || null),
        insurance_subscriber_relationship: intake.selfPay ? null : (intake.insuranceSubscriberRelationship || null),
        insurance_card_front_url:          intake.selfPay ? null : (intake.insuranceCardFrontUrl || null),
        insurance_card_back_url:           intake.selfPay ? null : (intake.insuranceCardBackUrl || null),
        preferred_pharmacy:                intake.preferredPharmacy || null,
        pcp:                               intake.pcp || null,
        pcp_id:                            intake.pcp_id || null,
        allergies:                         intake.allergies || null,
        current_medications:               intake.currentMedications || null,
        medical_history:                   intake.medicalHistory || null,
        vaccination_status:                intake.vaccinationStatus || null,
        parent_name:                       family.display_name || null,
        parent_email:                      family.email || null,
        parent_phone:                      effectivePhone || null,
        parent_address:                    booking.visitAddress || null,
        parent_city:                       booking.city || null,
        parent_state:                      booking.state || null,
        parent_zip:                        booking.zip || null,
      })
      // Silent `.catch(() => {})` removed 2026-12-07 — same reason as
      // the identity-only call above: a 500 on the child profile save
      // was silently discarded while the waitlist entry still succeeded,
      // leaving the family convinced their updates had persisted when
      // they hadn't.
    }

    // If the parent chose CMA + telemedicine but their zone has no active
    // CMA, we redirect the waitlist to an in-person sick visit (Sara
    // 2026-12-14). The CMA+tele waitlist is pointless — nobody would
    // ever pick them up — and the parent is better served by a human
    // clinician at the door. The note records the original ask so Pam
    // knows what happened.
    const isCmaRedirect = isCmaTelePair(booking.visitType) && !!booking.zone && cmaProvidersForZone.length === 0
    const waitlistVisitType = isCmaRedirect ? 'In-home sick visit' : (booking.visitType || null)

    // Build waitlist notes from the ALREADY-COLLECTED intake data (not from a
    // separate waitlist form).
    const noteParts: string[] = []
    if (isCmaRedirect) {
      noteParts.push(`Original request: CMA + telemedicine — redirected to in-person since no CMA in ${booking.zone}`)
    }
    noteParts.push(`Family: ${family.display_name || family.email}`)
    noteParts.push(`Email: ${family.email}`)
    if (effectivePhone) noteParts.push(`Phone: ${effectivePhone}`)
    if (patientNames)   noteParts.push(`Patient: ${patientNames}`)
    // DOB in the notes payload so the admin waitlist card renders it
    // via noteMap['DOB'] when the child-record join hasn't resolved yet
    // (e.g., brand-new family where the child row was just created).
    // Sara 2026-12-01.
    if (primaryIntake?.dateOfBirth) noteParts.push(`DOB: ${primaryIntake.dateOfBirth}`)
    if (booking.visitAddress) noteParts.push(`Address: ${booking.visitAddress}`)
    if (primaryIntake?.chiefComplaint) noteParts.push(`Complaint: ${primaryIntake.chiefComplaint}`)
    if (booking.date) noteParts.push(`Requested date: ${booking.date}`)

    // Any failure here (400 phone required, 500, etc.) propagates to
    // submitWaitlist's try/catch so the parent sees the real error in
    // the modal instead of the modal silently doing nothing. Sara
    // 2026-11-25 — we had no visibility into why a 28075 mom was
    // seeing an "error code."
    const waitlistEntry = await familyCreateWaitlistEntry({
      family_id: family.id,
      // Pass the selected child_ids so the admin waitlist card can
      // JOIN directly to the child record for DOB / allergies / etc.
      // instead of falling back to a name-search that may not resolve
      // on brand-new families. Sara 2026-12-01.
      child_ids: booking.selectedChildIds,
      visit_type: waitlistVisitType,
      zip: booking.zip,
      // Zone was previously dropped from the waitlist payload even
      // though BookVisit already resolved zip → zone. That meant every
      // waitlist entry landed with zone=NULL on the server, which broke
      // admin-side CMA / zone matching on the waitlist queue. Sara
      // 2026-12-14 (Ivey case).
      zone: booking.zone || null,
      state: booking.state || null,
      preferred_time_window: waitlistTime || null,
      notes: noteParts.join(' | '),
      status: 'waiting',
    })

    if (waitlistEntry?.id) {
      familyInvokeNotifications({ type: 'waitlist', waitlistEntryId: waitlistEntry.id }).catch(() => {})
    }

    setWaitlistSubmitting(false)
    setWaitlistOpen(false)
    setWaitlistDone(true)
  }

  const isCmaVisit = isCmaTelePair(booking.visitType)
  const isTele = isTelemedicine(booking.visitType)
  const cmaOnlyZone = !!booking.zone && !waitlistZones.includes(booking.zone) && regularZoneProviders.length === 0 && !isCmaVisit
  // Hardcoded Melissa fallback for CPR — the useEffect that loads her
  // from getProviderByName can 401/500/return-null in edge cases (env
  // misconfig, silent network failure), and if regularZoneProviders
  // stays empty the whole date/time/provider UI is hidden and the
  // family sees a page they can't advance from. Hardcoded fallback
  // means CPR flow never gets stuck even when the fetch fails.
  const CPR_MELISSA_FALLBACK = { name: 'Melissa Jesse', role: 'PNP', initials: 'MJ', color: '#FDEDEC', textColor: '#922B21', photo_url: null, sees_adults: false }
  // CMA+tele MUST only ever offer CMAs. Previously this fell through to
  // regularZoneProviders when no CMA was configured for the zone — which
  // let an MD/NP appear as a "bookable" slot for a CMA+tele visit, and
  // the server then created a solo-NP appointment with no CMA twin
  // (Evelyn Elmore 28269, 2026-10-06). Now returns [] instead, which
  // trips the no-availability fallback and offers in-person sick visit
  // via mdSickFallbackResult below.
  // Ear piercing is offered by Becca Jones + Megan Heilemann only.
  // Narrow the zone providers list by name. Sara 2026-11-22.
  const EAR_PIERCING_PROVIDERS = new Set(['Becca Jones', 'Megan Heilemann'])
  const zoneProviders = isIvFluids
    ? ivZoneProviders
    : isCmaVisit
      ? cmaProvidersForZone
      : isEarPiercing
        ? regularZoneProviders.filter(p => EAR_PIERCING_PROVIDERS.has(p.name))
        : isCpr && regularZoneProviders.length === 0
          ? [CPR_MELISSA_FALLBACK]
          : regularZoneProviders
  const noAvailableSlots = booking.date
    ? getAvailableSlots(byType[booking.visitType]?.lead_minutes ?? 60, booking.date).length === 0
    : false

  // ─── Validation ──────────────────────────────────────────────────────────────

  function step1Valid() {
    if (!booking.visitType) return false
    if (!isCpr && booking.selectedChildIds.length === 0) return false
    return true
  }

  function step2Valid() {
    return booking.selectedChildIds.every(id => {
      const intake = booking.childIntakes[id]
      if (!intake) return false
      // Every field required to be non-empty on the intake object.
      // The intake pre-fills from the child record on load — so
      // fields already saved from a previous visit pass automatically.
      // Empty fields (never filled before, or blanked out) block submit
      // and the form section now always renders so the parent can fill
      // them in. See feedback_all_patient_info_required_and_displayed.md
      // and feedback_no_branches_on_entry_origin.md.
      if (!intake.chiefComplaint) return false
      if (!intake.selfPay && !intake.cardOnFile && (!intake.insuranceCardFrontUrl || !intake.insuranceCardBackUrl)) return false
      if (!intake.firstName || !intake.lastName || !intake.dateOfBirth || !intake.gender) return false
      if (!intake.selfPay && (!intake.insuranceProvider || !intake.insuranceMemberId || !intake.insuranceGroupNumber || !intake.insuranceSubscriberName || !intake.insuranceSubscriberDob || !intake.insuranceSubscriberGender || !intake.insuranceSubscriberRelationship)) return false
      if (!intake.allergies || !intake.currentMedications || !intake.medicalHistory || !intake.preferredPharmacy) return false
      if (!intake.pcp_id && !intake.pcpNoPcp) return false
      if (!intake.vaccinationStatus) return false
      if (!intake.phiSharingConsent) return false
      return true
    })
  }

  // ── Missing-field enumerators (Sara 2026-09-25) ────────────────────────
  // For every stepXValid() that returns false, the "Continue" button used
  // to just disable silently with no signal about WHAT'S MISSING — same
  // trap that hit Danielle. These helpers return a plain-English list of
  // what's still needed so the button can show it under itself and the
  // parent knows exactly what to fill in. Booleans are preserved so
  // downstream logic that depended on the boolean form (e.g., disabling
  // NavButtons) still works.

  function step1Missing(): string[] {
    const m: string[] = []
    if (!booking.visitType) m.push('Choose a visit type')
    if (!isCpr && booking.selectedChildIds.length === 0) m.push('Select at least one child')
    return m
  }

  // Returns e.g. ["Emma: Allergies, Current medications", "Jack: Phone"] —
  // one string per selected child, grouped so the parent knows which
  // child's card to scroll to.
  function step2Missing(): string[] {
    const out: string[] = []
    for (const id of booking.selectedChildIds) {
      const intake = booking.childIntakes[id]
      const missing: string[] = []
      if (!intake) { out.push('Fill in every field for this child'); continue }
      if (!intake.chiefComplaint)         missing.push('Chief complaint / reason for visit')
      if (!intake.firstName)              missing.push('First name')
      if (!intake.lastName)               missing.push('Last name')
      if (!intake.dateOfBirth)            missing.push('Date of birth')
      if (!intake.gender)                 missing.push('Sex')
      if (!intake.allergies)              missing.push('Allergies (type "NKDA" if none)')
      if (!intake.currentMedications)     missing.push('Current medications (type "None" if none)')
      if (!intake.medicalHistory)         missing.push('Medical history (type "None" if none)')
      if (!intake.preferredPharmacy)      missing.push('Preferred pharmacy')
      if (!intake.pcp_id && !intake.pcpNoPcp) missing.push('Primary care provider (or check "no PCP")')
      if (!intake.vaccinationStatus)      missing.push('Vaccination status')
      if (!intake.phiSharingConsent)      missing.push('Check the PHI-sharing consent box')
      if (!intake.selfPay) {
        if (!intake.insuranceProvider)             missing.push('Insurance provider')
        if (!intake.insuranceMemberId)             missing.push('Member ID')
        if (!intake.insuranceGroupNumber)          missing.push('Group #')
        if (!intake.insuranceSubscriberName)       missing.push('Subscriber name')
        if (!intake.insuranceSubscriberDob)        missing.push('Subscriber DOB')
        if (!intake.insuranceSubscriberGender)     missing.push('Subscriber sex')
        if (!intake.insuranceSubscriberRelationship) missing.push('Subscriber relationship')
        if (!intake.cardOnFile && (!intake.insuranceCardFrontUrl || !intake.insuranceCardBackUrl)) {
          missing.push('Insurance card photos (front + back)')
        }
      }
      if (missing.length) {
        const label = intake.firstName?.trim() || 'This child'
        out.push(`${label}: ${missing.join(', ')}`)
      }
    }
    return out
  }

  function cprIntakeMissing(): string[] {
    const m: string[] = []
    if (!booking.visitAddress)             m.push('Home address')
    if (!booking.participantNames.trim())  m.push('Participant names')
    if (!booking.cprAgeRange.trim())       m.push('Age range of participants')
    if (!booking.cprPriorTraining)         m.push('Prior CPR training level')
    if (!booking.cprClassLocation.trim())  m.push('Class location details')
    return m
  }

  function ivFluidsMissing(): string[] {
    const m: string[] = []
    const iv: any = booking.ivFluidsIntake ?? {}
    if (!iv.symptomOnset)      m.push('Symptom onset')
    if (!iv.symptoms)          m.push('Symptoms')
    if (!iv.fluidIntake)       m.push('Recent fluid intake')
    if (!iv.oralRehydration)   m.push('Oral rehydration attempts')
    if (!iv.lastUrination)     m.push('Time of last urination')
    if (!iv.diarrhea)          m.push('Diarrhea')
    if (!iv.vomiting)          m.push('Vomiting')
    if (!iv.activityLevel)     m.push('Activity level')
    if (!iv.mouthDryness)      m.push('Mouth dryness')
    if (!iv.tears)             m.push('Tears when crying')
    if (!iv.hasFever)          m.push('Fever status')
    if (!iv.redFlags || iv.redFlags.length === 0) m.push('Red flags checklist (check all that apply, or "None")')
    if (!iv.recentIvFluids)    m.push('Recent IV fluids')
    if (!iv.availableTimes)    m.push('Available times')
    if (!iv.consentUnderstood) m.push('Consent understood checkbox')
    return m
  }

  // Translate common raw server error messages from the booking submit
  // path into plain-English text the parent can act on. Falls through
  // to the original message if we don't recognize the shape.
  // Sara 2026-09-25.
  function friendlyBookingSubmitError(raw: unknown): string {
    const s = String(raw ?? '')
    if (/no availability configured/i.test(s))          return "This provider isn't set up to see patients on that date. Please pick a different date or a different provider."
    if (/not available on this day/i.test(s))           return "This provider doesn't work on that day of the week. Please pick a different date."
    if (/not available on this date/i.test(s))          return "This provider isn't available on that date. Please pick a different date or provider."
    if (/outside this provider's available hours/i.test(s)) return s  // already lists the exact hours
    if (/no availability for this visit type/i.test(s)) return "This provider isn't offering that visit type on that date. Please pick a different date, provider, or visit type."
    if (/overlap|already booked|already at that time/i.test(s)) return "That time slot was just booked by someone else. Please pick a different time."
    if (/Family not found/i.test(s))                    return "There's a mismatch on your account. Please text us at 704-560-4169 and we'll fix it for you right away."
    if (/Provider not found/i.test(s))                  return "That provider isn't in our system. Please pick a different provider, or text us at 704-560-4169."
    if (/session expired|please log in/i.test(s))       return "Your session expired. Please refresh the page and log in again — text 704-560-4169 if you keep hitting this."
    if (/Failed to fetch|NetworkError|network request failed|load failed/i.test(s)) {
      return "Your internet connection dropped mid-submit. Your info is still filled in — just press Confirm again. Text 704-560-4169 if it keeps failing."
    }
    if (!s) return 'Something went wrong submitting your appointment. Please try again, or text us at 704-560-4169.'
    return s
  }

  function locationMissing(): string[] {
    const m: string[] = []
    if (isCpr) {
      if (!booking.date)              m.push('Class date')
      if (!booking.cprTimeOfDay)      m.push('Morning or afternoon')
      if (!booking.phone)             m.push('Phone number')
      if (!booking.contactEmail.trim()) m.push('Contact email')
      return m
    }
    if (!booking.date)    m.push('Appointment date')
    if (!booking.time)    m.push('Appointment time')
    if (!booking.phone)   m.push('Phone number')
    if (!booking.zone)    m.push('Enter a valid service ZIP')
    if (booking.zone && waitlistZones.includes(booking.zone)) m.push('This ZIP is on our waitlist — see below to join')
    if (booking.zone && !waitlistZones.includes(booking.zone) && zoneProviders.length === 0) m.push('No providers available for this ZIP right now — join the waitlist below')
    if (booking.zone && zoneProviders.length > 0 && !booking.provider) m.push('Pick a provider')
    if (booking.provider === '__first_available__' && !firstAvailResult) m.push('Choose a specific provider or wait for first-available search to complete')
    // In-home visits also need street + city (telemedicine / CPR bypass this).
    const needsAddress = (byType[booking.visitType]?.is_in_home ?? true)
    if (needsAddress && !booking.visitAddress) m.push('Home street address')
    if (needsAddress && !booking.city)         m.push('City')
    return m
  }

  // ─── Submit ───────────────────────────────────────────────────────────────────

  async function submit() {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    const ref = 'PUC-' + Math.floor(10000 + Math.random() * 90000)

    if (isCpr) {
      // CPR class booking — pending-approval flow (Sara 2026-09-20).
      // Melissa Jesse is the only CPR instructor; her CPR coverage is
      // wider than her sick-visit zones but not unlimited. Instead of
      // auto-confirming, we file the booking as PENDING and route it
      // to Melissa for approval. She approves once she confirms the
      // address is within her Charlotte-area range. No appointment is
      // created here — approval flow (AdminBookings) creates it.
      const melissaRow = await getProviderByName('Melissa Jesse')
      const melissaUid = melissaRow?.id || null

      const cprNotes = [
        `Ref: ${ref}`,
        `ADDR:${booking.visitAddress}`,
        // Use the user-provided contact email if they entered one on
        // STEP_LOCATION; fall back to the account email. Melissa's
        // approval/decline notifications will fire to this address.
        `PARENTEMAIL:${(booking.contactEmail || family!.email).trim()}`,
        booking.phone ? `PARENTPHONE:${booking.phone}` : ((family as any)?.phone ? `PARENTPHONE:${(family as any).phone}` : ''),
        `PARTICIPANTS:${booking.participantCount}`,
        booking.participantNames ? `ATTENDEES:${booking.participantNames}` : '',
        booking.cprAgeRange ? `AGE_RANGE:${booking.cprAgeRange}` : '',
        booking.cprPriorTraining ? `PRIOR_TRAINING:${booking.cprPriorTraining}` : '',
        booking.cprClassLocation ? `CLASS_LOCATION:${booking.cprClassLocation}` : '',
        booking.cprInstructorNotes ? `INSTRUCTOR_NOTES:${booking.cprInstructorNotes}` : '',
        booking.cprTimeOfDay ? `TIME_OF_DAY:${booking.cprTimeOfDay}` : '',
      ].filter(Boolean).join('|')

      // preferred_time on booking_requests: stash the fuzzy time-of-day
      // preference so it renders in AdminBookings and Melissa's email
      // in a human-readable form. Melissa picks the real time on
      // approval and it goes onto the appointment then.
      const preferredTimeLabel = booking.cprTimeOfDay === 'morning'
        ? 'Morning'
        : booking.cprTimeOfDay === 'afternoon'
          ? 'Afternoon'
          : ''

      const newBooking = await familyCreateBookingRequest({
        family_id: family!.id,
        child_ids: [],
        visit_type: booking.visitType,
        preferred_provider: 'Melissa Jesse',
        zone: 'CPR Class',
        state: 'NC',
        preferred_date: booking.date,
        preferred_time: preferredTimeLabel,
        status: 'pending',
        confirmed_provider_id: melissaUid,
        reference_code: ref,
        notes: cprNotes,
      }).catch(() => null)

      if (newBooking?.id) {
        familyInvokeNotifications({ type: 'cpr_booking', bookingRequestId: newBooking.id }).catch(() => {})
      }

      // Compliance timestamps — must persist. Previously silent-failed
      // which meant families could complete bookings without their
      // agreements/payment-policy acceptance being recorded.
      if (needsAgreements) {
        await updateMyFamily({ agreements_accepted_at: new Date().toISOString() })
      }
      if (needsPaymentPolicy) {
        await updateMyFamily({ payment_policy_accepted_at: new Date().toISOString() })
      }

      submittingRef.current = false
      setSubmitting(false)
      setConfirmed(ref)
      return
    }

    const effectiveProvider = booking.provider === '__first_available__'
      ? (firstAvailResult?.provider || '')
      : booking.provider
    const providerRow = await getProviderByName(effectiveProvider)
    const providerUid = providerRow?.id || null
    let appointmentDbId: string | null = null

    if (providerUid) {
      const noteParts = [`Ref: ${ref}`]
      // Flag that this sick visit started as an IV fluids booking but was
      // redirected because the parent reported symptoms beyond
      // vomiting/diarrhea/dehydration. Admin + provider card parsers in
      // Today.tsx and AdminSchedule.tsx surface this as a dedicated banner.
      // Sara 2026-10-06.
      if (wasSwitchedFromIv) {
        const original = originalIvSymptoms ? ` Originally reported symptoms: ${originalIvSymptoms}` : ''
        noteParts.push(`SWITCHED_FROM_IV:Parent was originally booking an in-home IV fluids appointment but based on other symptoms reported, an in-person sick visit house call was recommended first instead.${original}`)
      }
      if (booking.visitAddress) noteParts.push(`ADDR:${booking.visitAddress}${booking.city ? `, ${booking.city}` : ''}${booking.state ? `, ${booking.state}` : ''}${booking.zip ? ` ${booking.zip}` : ''}`)
      if (isEarPiercing && selectedStudOptionId) {
        const picked = studOptions.find(s => s.id === selectedStudOptionId)
        if (picked) noteParts.push(`STUD_OPTION:${picked.name} (+$${Number(picked.price).toFixed(0)})`)
      }
      noteParts.push(`PARENTEMAIL:${family!.email}`)
      const effectivePhone = booking.phone || (family as any)?.phone || ''
      if (effectivePhone) noteParts.push(`PARENTPHONE:${effectivePhone}`)

      // Store clinical intake data for all selected children
      const childCount = booking.selectedChildIds.length
      if (childCount > 1) noteParts.push(`CHILDREN:${childCount} children`)
      const firstIntake = booking.childIntakes[booking.selectedChildIds[0]] || {}
      if (firstIntake.firstName || firstIntake.lastName) noteParts.push(`PATIENT:${firstIntake.firstName || ''} ${firstIntake.lastName || ''}`.trim())
      if (firstIntake.dateOfBirth) noteParts.push(`DOB:${firstIntake.dateOfBirth}`)
      if (firstIntake.chiefComplaint)    noteParts.push(`CC:${firstIntake.chiefComplaint}`)
      if (firstIntake.additionalInfo)    noteParts.push(`NOTES:${firstIntake.additionalInfo}`)
      if (firstIntake.textVisitPhotos?.length) firstIntake.textVisitPhotos.filter(Boolean).forEach(url => noteParts.push(`PHOTO:${url}`))
      if (firstIntake.allergies)         noteParts.push(`ALLERGY:${firstIntake.allergies}`)
      if (firstIntake.currentMedications) noteParts.push(`MEDS:${firstIntake.currentMedications}`)
      if (firstIntake.medicalHistory)    noteParts.push(`PMH:${firstIntake.medicalHistory}`)
      if (firstIntake.vaccinationStatus) noteParts.push(`VAX:${firstIntake.vaccinationStatus}`)
      if (firstIntake.pcp)               noteParts.push(`PCP:${firstIntake.pcp}`)
      if (firstIntake.preferredPharmacy) noteParts.push(`PHARMACY:${firstIntake.preferredPharmacy}`)
      if (firstIntake.insuranceProvider) {
        const ins = [
          firstIntake.insuranceProvider,
          firstIntake.insuranceMemberId ? `MID:${firstIntake.insuranceMemberId}` : '',
          firstIntake.insuranceGroupNumber ? `GRP:${firstIntake.insuranceGroupNumber}` : '',
          firstIntake.insuranceSubscriberName ? `SUB:${firstIntake.insuranceSubscriberName}` : '',
          firstIntake.insuranceSubscriberDob ? `SUBDOB:${firstIntake.insuranceSubscriberDob}` : '',
          firstIntake.insuranceSubscriberGender ? `SUBGENDER:${firstIntake.insuranceSubscriberGender}` : '',
          firstIntake.insuranceSubscriberRelationship ? `SUBREL:${firstIntake.insuranceSubscriberRelationship}` : '',
        ].filter(Boolean).join(' | ')
        noteParts.push(`INSURANCE:${ins}`)
      }
      if (firstIntake.insuranceCardFrontUrl) noteParts.push(`CARDFRONT:${firstIntake.insuranceCardFrontUrl}`)
      if (firstIntake.insuranceCardBackUrl)  noteParts.push(`CARDBACK:${firstIntake.insuranceCardBackUrl}`)
      if (!firstIntake.hasProfile) noteParts.push(`PHI_CONSENT:${firstIntake.phiSharingConsent ? 'yes' : 'no'}`)

      if (isIvFluids) {
        const iv = booking.ivFluidsIntake
        noteParts.push([
          `IV SCREENING`,
          iv.weight ? `Weight: ${iv.weight}` : '',
          `Onset: ${iv.symptomOnset}`,
          `Symptoms: ${iv.symptoms}`,
          `Fluid intake: ${iv.fluidIntake}`,
          `ORS tried: ${iv.oralRehydration}`,
          `Last urination: ${iv.lastUrination}`,
          `Diarrhea: ${iv.diarrhea}`,
          `Vomiting: ${iv.vomiting}`,
          `Activity: ${iv.activityLevel}`,
          `Mouth dry: ${iv.mouthDryness}`,
          `Tears: ${iv.tears}`,
          `Fever: ${iv.hasFever}${iv.highestTemp ? ` (${iv.highestTemp})` : ''}`,
          `Red flags: ${iv.redFlags.join(', ')}`,
          iv.otherConditions ? `Other conditions: ${iv.otherConditions}` : '',
          `Recent IV: ${iv.recentIvFluids}`,
          `Available: ${iv.availableTimes}`,
        ].filter(Boolean).join(' | '))
      }
      let apptRecord: any = null
      try {
        apptRecord = await familyCreateAppointment({
          provider_id: providerUid,
          visit_type: booking.visitType,
          zone: booking.zone,
          scheduled_time: to24hr(booking.time),
          scheduled_date: booking.date,
          status: 'upcoming',
          notes: noteParts.join('|'),
          duration_minutes: (byType[booking.visitType]?.duration_minutes ?? 60) + ((byType[booking.visitType]?.per_child_extra_minutes ?? 0) * Math.max(0, booking.selectedChildIds.length - 1)),
          child_id: booking.selectedChildIds[0] || null,
          // Extra kids on a sibling-group booking. Primary child_id stays
          // the first — this list is only the additional siblings so the
          // schedule card can render each of them. Sara 2026-11-23.
          sibling_child_ids: booking.selectedChildIds.length > 1 ? booking.selectedChildIds.slice(1) : null,
          ...((isCmaVisit || isIvFluids) ? { state: booking.state } : {}),
        })
      } catch (e: any) {
        setSubmitError(friendlyBookingSubmitError(e?.message))
        submittingRef.current = false
        setSubmitting(false)
        return
      }
      // CMA+tele returns { cma, md }; IV fluids returns { rn, md }; all other visit types return the appointment row directly
      appointmentDbId = (isCmaVisit ? apptRecord?.cma?.id : isIvFluids ? apptRecord?.rn?.id : apptRecord?.id) || null
    }

    // Log the sibling-prompt outcome — one row per booking that saw the
    // prompt. Never blocks the booking. Non-prompt bookings (CPR classes
    // or multi-child bookings that never saw the prompt because they
    // already had >1 child selected on the intake step) don't log —
    // siblingPromptAccepted stays null and we skip.
    if (!isCpr && siblingPromptAccepted !== null) {
      const after = booking.selectedChildIds.length
      logSiblingPrompt({
        visit_type: booking.visitType || null,
        zone: booking.zone || null,
        accepted: siblingPromptAccepted,
        sibling_added: after > siblingChildCountAtPrompt,
        child_count_before: siblingChildCountAtPrompt,
        child_count_after: after,
        appointment_id: appointmentDbId,
      }).catch(() => { /* non-fatal */ })
    }

    // Save contact info immediately after appointment is created — before anything else
    // that might fail. This ensures phone/address land on the record even if later steps error.
    const contactUpdate: Record<string, unknown> = {}
    if (booking.visitAddress) contactUpdate.address_line1 = booking.visitAddress
    if (booking.city)         contactUpdate.city          = booking.city
    if (booking.state)        contactUpdate.state         = booking.state
    if (booking.zip)          contactUpdate.zip           = booking.zip
    if (booking.phone)        contactUpdate.phone         = booking.phone
    if (Object.keys(contactUpdate).length) await updateMyFamily(contactUpdate)

    const parentContactPatch: Record<string, unknown> = {}
    if (family?.display_name)             parentContactPatch.parent_name    = family.display_name
    if (user?.email || family?.email)     parentContactPatch.parent_email   = user?.email || family?.email
    if (booking.phone || (family as any)?.phone) parentContactPatch.parent_phone = booking.phone || (family as any)?.phone
    if (booking.visitAddress)             parentContactPatch.parent_address = booking.visitAddress
    if (booking.city)                     parentContactPatch.parent_city    = booking.city
    if (booking.state)                    parentContactPatch.parent_state   = booking.state
    if (booking.zip)                      parentContactPatch.parent_zip     = booking.zip
    // Parent-contact patch and every child update below must succeed —
    // silent failures previously meant the booking confirmed but the
    // intake data (allergies, insurance, PCP, etc.) never landed on the
    // child chart, leaving skeleton records. See memory:
    // feedback_all_patient_info_required_and_displayed.md.
    if (Object.keys(parentContactPatch).length) {
      for (const cid of booking.selectedChildIds) {
        await updateChild(cid, parentContactPatch)
      }
    }

    // Save identity fields (name, DOB, gender) for every selected
    // child. Previously skipped when hasProfile was true — but the
    // intake form is now always visible, so parents CAN update
    // identity data even on kids with a partial profile, and those
    // edits must persist. Empty intake fields are sent as null and
    // preserved by the COALESCE-based PATCH endpoint. See
    // feedback_all_patient_info_required_and_displayed.md.
    for (const childId of booking.selectedChildIds) {
      const intake = booking.childIntakes[childId]
      if (!intake) continue
      const identity = {
        first_name: intake.firstName || null,
        last_name: intake.lastName || null,
        nickname: intake.nickname || null,
        date_of_birth: intake.dateOfBirth || null,
        gender: intake.gender || null,
        phi_sharing_consent: intake.phiSharingConsent,
      }
      try {
        await updateChild(childId, identity)
      } catch {
        await updateChild(childId, identity)
      }
    }

    // Save ALL remaining patient profile data. Self-pay overrides EVERY
    // insurance field (previously only provider + member_id respected the
    // toggle — group, subscriber, cards would still write stale values).
    for (const childId of booking.selectedChildIds) {
      const intake = booking.childIntakes[childId]
      if (!intake) continue
      await updateChild(childId, {
        insurance_provider:                intake.selfPay ? 'Self-Pay' : (intake.insuranceProvider || null),
        insurance_member_id:               intake.selfPay ? null : (intake.insuranceMemberId || null),
        insurance_group_number:            intake.selfPay ? null : (intake.insuranceGroupNumber || null),
        insurance_subscriber_name:         intake.selfPay ? null : (intake.insuranceSubscriberName || null),
        insurance_subscriber_dob:          intake.selfPay ? null : (intake.insuranceSubscriberDob || null),
        insurance_subscriber_gender:       intake.selfPay ? null : (intake.insuranceSubscriberGender || null),
        insurance_subscriber_relationship: intake.selfPay ? null : (intake.insuranceSubscriberRelationship || null),
        preferred_pharmacy: intake.preferredPharmacy || null,
        pcp: intake.pcp || null,
        pcp_id: intake.pcp_id || null,
        allergies: intake.allergies || null,
        current_medications: intake.currentMedications || null,
        medical_history: intake.medicalHistory || null,
        vaccination_status: intake.vaccinationStatus || null,
      })
    }
    // Card photos — also gated by self-pay.
    for (const [childId, intake] of Object.entries(booking.childIntakes)) {
      if (intake.selfPay) continue
      if (!intake.insuranceCardFrontUrl || !intake.insuranceCardBackUrl) continue
      await updateChild(childId, {
        insurance_card_front_url: intake.insuranceCardFrontUrl,
        insurance_card_back_url: intake.insuranceCardBackUrl,
      })
    }

    // Once the appointment row exists in the DB, the visit IS booked.
    // Any failure below must go straight to confirmation — never reset the
    // guard, which would let the parent resubmit and create a duplicate.
    let newBooking: any = null
    try {
      newBooking = await familyCreateBookingRequest({
        family_id: family!.id,
        child_ids: booking.selectedChildIds,
        visit_type: booking.visitType,
        preferred_provider: effectiveProvider || null,
        zone: booking.zone || null,
        state: booking.state || null,
        preferred_date: booking.date,
        preferred_time: booking.time,
        status: 'confirmed',
        confirmed_provider_id: providerUid,
        reference_code: ref,
        ...(convFee ? { convenience_fee: convFee.fee } : {}),
      })
    } catch (e) {
      console.error('familyCreateBookingRequest failed — falling back to appointment_added notification:', e)
    }

    // Fire appointment_added as a fallback whenever the booking_request path didn't
    // produce an id — otherwise the provider never learns about the appointment.
    // The appointment row itself already exists at this point.
    if (!newBooking?.id) {
      if (providerUid) {
        familyInvokeNotifications({
          type: 'appointment_added',
          providerId: providerUid,
          providerName: effectiveProvider || '',
          visitType: booking.visitType,
          date: booking.date,
          time: to24hr(booking.time),
          zone: booking.zone || '',
          parentEmail: family?.email || '',
        }).catch(e => console.error('Fallback appointment_added notification failed:', e))
      }
      setSubmitting(false)
      setConfirmed(ref)
      return
    }

    // Sync to Charm Health (non-blocking)
    invokeCharmAppointment({ bookingRequestId: newBooking.id, childIntakes: booking.childIntakes, appointmentDbId }).catch(() => {})

    // Send confirmation email to parent + notification to provider (non-blocking)
    familyInvokeNotifications({ bookingRequestId: newBooking.id }).catch(e => console.error('Notification failed:', e))

    await refreshFamily()

    // Compliance timestamps + referral source — all awaited. Silent-fail
    // previously meant families booked visits without their consent
    // acceptance being recorded.
    if (referralSource.trim() && !(family as any)?.referral_source) {
      await updateMyFamily({ referral_source: referralSource.trim() })
    }
    if (needsAgreements) {
      await updateMyFamily({ agreements_accepted_at: new Date().toISOString() })
    }
    if (needsPaymentPolicy) {
      await updateMyFamily({ payment_policy_accepted_at: new Date().toISOString() })
    }

    setSubmitting(false)
    setConfirmed(ref)
  }

  // ─── Confirmation screen ──────────────────────────────────────────────────────

  if (confirmed) {
    const selectedChildren = children.filter(c => booking.selectedChildIds.includes(c.id))
    return (
      <div className="bg-white border border-[#E8E8E4] rounded-xl p-8 shadow-sm text-center">
        <div className="w-14 h-14 rounded-full bg-[#EAF3DE] flex items-center justify-center mx-auto mb-4">
          <Check size={24} className="text-[#27500A]" strokeWidth={2.5} />
        </div>
        <h2 className="font-display text-2xl font-medium text-[#1A1A2E] mb-2">
          {isCpr ? 'Request sent!' : "You're confirmed!"}
        </h2>
        <p className="text-[13px] text-[#555] mb-5 leading-relaxed max-w-sm mx-auto">
          {isCpr
            ? "Melissa will review your request and confirm within 24 hours. Watch your email for confirmation."
            : "Your appointment is booked. You'll receive a reminder before your visit."}
        </p>
        <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg p-4 max-w-xs mx-auto text-left text-[13px] text-[#555] space-y-1 mb-4">
          <div><strong className="text-[#1A1A2E]">{booking.visitType}</strong></div>
          {isCpr ? (
            <>
              <div>{booking.participantCount} participant{booking.participantCount > 1 ? 's' : ''}</div>
              {booking.participantNames && <div>{booking.participantNames}</div>}
              <div>Melissa Jesse</div>
            </>
          ) : (
            <>
              <div>{selectedChildren.map(c => c.display_label).join(' & ')}</div>
              {booking.provider && <div>{booking.provider === '__first_available__' ? firstAvailResult?.provider : booking.provider}</div>}
              {booking.zone && <div>{booking.zone}</div>}
            </>
          )}
          <div>{format(new Date(booking.date + 'T12:00:00'), 'EEEE, MMMM d, yyyy')}</div>
          <div>{isCpr
            ? (booking.cprTimeOfDay === 'morning' ? 'Morning (Melissa will confirm time)'
               : booking.cprTimeOfDay === 'afternoon' ? 'Afternoon (Melissa will confirm time)'
               : '')
            : booking.time}</div>
          {booking.visitAddress && <div>{booking.visitAddress}</div>}
        </div>
        <div className="text-[11px] text-[#1A1A2E] font-mono mb-6">Reference: {confirmed}</div>
        {isCpr ? (
          <div className="bg-[#FDEDEC] border border-[#F5B7B1] rounded-lg p-3 max-w-sm mx-auto text-[13px] text-[#922B21] text-left mb-6 space-y-2">
            <div><strong>Your request has been sent to Melissa Jesse.</strong> She'll review your date, time, and address and confirm within 24 hours. You'll get an email when she does.</div>
            <div className="pt-1"><strong>Once confirmed:</strong></div>
            <div>1. Check your email for the e-learning link — all attendees must complete it before class.</div>
            <div>2. Send payment via Venmo <strong>@{VENMO_HANDLE}</strong> (${booking.participantCount * cprPricePerPerson}).</div>
            <div>3. Email attendee names to <strong>deeringmel@me.com</strong>.</div>
          </div>
        ) : (
          <div className="bg-[#E1F5EE] border border-[#5DCAA5] rounded-lg p-3 max-w-sm mx-auto text-[13px] text-[#085041] text-left mb-6">
            {booking.visitType === 'Video telemedicine' ? (
              <span>Check your email for a confirmation with a link to our virtual visit room. Please log in at your scheduled time. Once you check in to the virtual waiting room, your provider will be notified and your video visit will begin shortly after that.</span>
            ) : booking.visitType === 'Text visit' ? (
              <span>Your provider will text you at your scheduled time.</span>
            ) : (
              <span><strong>What happens next:</strong> Your provider will arrive at your home at your scheduled time!</span>
            )}
          </div>
        )}
        <div className="flex gap-2 justify-center">
          <Button variant="secondary" onClick={() => navigate('/family/dashboard')}>Back to dashboard</Button>
          <Button onClick={() => {
            setConfirmed(null); setStep(0)
            setBooking({ visitType: '', selectedChildIds: [], childIntakes: {}, activeChildTab: '', ivFluidsIntake: emptyIvFluids(), zip: family?.zip || '', state: family?.state || zipToState[family?.zip || ''] || '', zone: zipToZone[family?.zip || ''] || '', provider: '', visitAddress: family?.address_line1 || '', city: family?.city || '', phone: (family as any)?.phone || '', date: '', time: '', participantCount: 1, participantNames: '', cprAgeRange: '', cprPriorTraining: '', cprClassLocation: '', cprInstructorNotes: '', contactEmail: family?.email || '', cprTimeOfDay: '' })
          }}>Book another visit</Button>
        </div>
      </div>
    )
  }

  // ─── Step renders ─────────────────────────────────────────────────────────────

  const selectedChildren = children.filter(c => booking.selectedChildIds.includes(c.id))

  // Same completion gate as FamilyDashboard — parents cannot proceed to
  // booking (or waitlist submit, since it lives in this same page) until
  // every child on their account has every required field filled in.
  const anyIncomplete = children.some(c => !isChildComplete(c, family))
  if (anyIncomplete) {
    return (
      <CompleteChildProfileGate
        children={children}
        family={family}
        onAllComplete={() => { refreshFamily().catch(() => {}) }}
      />
    )
  }

  return (
    <div>
      <ProgressBar step={step} steps={STEPS} />

      {/* ── STEP 0: Who + visit type ── */}
      {step === 0 && (
        <Step
          title={isCpr ? 'Select visit type' : 'Who needs to be seen?'}
          sub={isCpr ? 'CPR classes are available to households anywhere — Melissa Jesse will come to you.' : 'Select all children being seen at this visit. You can book multiple siblings at once.'}>

          {/* Visit type — canonical bookable list only. VISIT_TYPE_INFO
              also contains alias entries (CMA + tele, RN IV fluids, etc.)
              registered for backend lookups; parents should never see
              those duplicates. Picker iterates an explicit allow-list
              instead of the full map. Sara 2026-11-05. */}
          <p className="text-[12px] font-semibold text-[#555] uppercase tracking-wider mb-2">Visit type</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
            {([
              'In-home sick visit',
              'Video telemedicine',
              'Sports physical',
              'CMA + telemedicine',
              'Text visit',
              'In-home IV fluids',
              'In-home ear piercing',
              'In-home CPR class (Heartsaver Child and Infant First Aid, CPR, AED, choking, injury/environmental emergencies, opioid-associated emergencies (including how to use Narcan) with optional modules in adult CPR/AED)',
              'In-home CPR class (BLS - Adult CPR/AED use, first aid basics, medical/injury/environmental emergencies, choking, opioid-associated emergencies (including how to use Narcan), recognizing mental health crisis signs in the workplace, with optional modules for child & infant CPR/AED)',
            ] as const)
              .filter(t => (VISIT_TYPE_INFO as any)[t])
              .map(t => [t, (VISIT_TYPE_INFO as any)[t]] as const)
              .map(([type, info]) => {
              const infoAny = info as any
              const displayName: string = infoAny.shortName ?? type
              const details: string[] | undefined = infoAny.details
              const isExpanded = expandedCprType === type
              const showNote = isCmaTelePair(type) && !!infoAny.note
              return (
                <button key={type} onClick={() => setBooking(b => ({ ...b, visitType: type }))}
                  className={`text-left p-4 rounded-xl border-2 transition-all ${booking.visitType === type ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl flex items-center justify-center text-lg flex-shrink-0" style={{ background: info.bg }}>{info.icon}</div>
                    <div className="flex-1 min-w-0">
                      <div className="font-display text-[14px] font-medium text-[#1A1A2E]">{displayName}</div>
                      <div className="text-[11px] text-[#555] mt-0.5">{info.duration}</div>
                      {showNote && (
                        <div className="text-[11px] text-[#555] mt-1.5 leading-snug">{infoAny.note}</div>
                      )}
                      {details && (
                        <span
                          onClick={e => { e.stopPropagation(); setExpandedCprType(isExpanded ? null : type) }}
                          className="inline-flex items-center gap-1 text-[11px] text-[#7F77DD] mt-1.5 hover:underline cursor-pointer select-none"
                        >
                          {isExpanded ? '▲ Hide details' : '▼ What\'s covered'}
                        </span>
                      )}
                      {details && isExpanded && (
                        <ul className="mt-2 space-y-0.5 pl-3 list-disc">
                          {details.map((d, i) => (
                            <li key={i} className="text-[11px] text-[#444] leading-relaxed">{d}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                    {booking.visitType === type && <div className="w-5 h-5 rounded-full bg-[#7F77DD] flex items-center justify-center flex-shrink-0"><Check size={10} className="text-white" /></div>}
                  </div>
                </button>
              )
            })}
          </div>

          {/* Child selection — hidden for CPR */}
          {!isCpr && <p className="text-[12px] font-semibold text-[#555] uppercase tracking-wider mb-2">
            Which children? <span className="normal-case font-normal text-[#1A1A2E]">Select all being seen today</span>
          </p>}
          {!isCpr && <>
          <div className="space-y-2">
            {children.length === 0 && (
              <div className="p-4 border border-[#E8E8E4] rounded-xl text-[13px] text-[#1A1A2E] text-center">
                No children on file. Please update your profile first.
              </div>
            )}
            {children.map(c => {
              const selected = booking.selectedChildIds.includes(c.id)
              const hasProfile = !!(c.charm_patient_id || (c.first_name && c.date_of_birth && (c.insurance_provider || c.insurance_card_front_url)))
              return (
                <button key={c.id} onClick={() => toggleChild(c.id, c.display_label, hasProfile)}
                  className={`w-full flex items-center gap-3 p-3.5 rounded-xl border-2 transition-all text-left ${selected ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
                  <div className="w-10 h-10 rounded-full flex items-center justify-center text-[13px] font-medium flex-shrink-0"
                    style={{ background: selected ? '#7F77DD' : '#F1EFE8', color: selected ? '#fff' : '#555' }}>
                    {c.display_label.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1">
                    <div className="text-[14px] font-medium text-[#1A1A2E]">{c.display_label}</div>
                    {hasProfile && <div className="text-[11px] text-[#1D9E75]">Profile on file</div>}
                    {!hasProfile && <div className="text-[11px] text-[#1A1A2E]">Profile needed at booking</div>}
                  </div>
                  <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-all ${selected ? 'bg-[#7F77DD] border-[#7F77DD]' : 'border-[#D0D0CC]'}`}>
                    {selected && <Check size={12} className="text-white" strokeWidth={3} />}
                  </div>
                </button>
              )
            })}

            {/* Add new child inline — full intake required per rule */}
            {addingChild ? (
              <div className="space-y-3">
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
                {addingChildError && <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">{addingChildError}</div>}
                <p className="text-[11px] text-[#1A1A2E]">Every field is required. Nothing is saved until this child's profile is complete.</p>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" disabled={addingChildSaving}
                    onClick={() => { setAddingChild(false); setNewChild(emptyChild()); setAddingChildError('') }}>
                    Cancel
                  </Button>
                  <Button size="sm" loading={addingChildSaving} onClick={addNewChild}>Add &amp; select</Button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => {
                  const sibling = children[0]
                  setNewChild(sibling ? emptyChildInheritingFrom(sibling) : emptyChild())
                  setAddingChildError('')
                  setAddingChild(true)
                }}
                className="w-full flex items-center gap-3 p-3.5 rounded-xl border-2 border-dashed border-[#E8E8E4] hover:border-[#7F77DD] hover:bg-[#FAFAF8] transition-all text-[#1A1A2E] hover:text-[#7F77DD]">
                <div className="w-10 h-10 rounded-full bg-[#F1EFE8] flex items-center justify-center flex-shrink-0">
                  <Plus size={16} />
                </div>
                <span className="text-[14px] font-medium">Add another child</span>
              </button>
            )}
          </div>

          {booking.selectedChildIds.length > 1 && (
            <div className="mt-3 p-3 bg-[#E1F5EE] border border-[#5DCAA5] rounded-lg text-[12px] text-[#085041]">
              <strong>{booking.selectedChildIds.length} children selected</strong> — we see siblings together at the same house call visit.
            </div>
          )}
          </>}

          <NavButtons nextDisabled={!step1Valid()} missingItems={step1Missing()} onNext={() => setStep(STEP_INTAKE)} />
        </Step>
      )}

      {/* ── STEP 1: CPR participants OR child profiles ── */}
      {step === STEP_INTAKE && isCpr && (
        <Step title="Participants" sub="Tell us who will be attending the CPR class. Maximum 6 participants.">
          <div className="space-y-5">
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-2">Number of participants <span className="text-[#E74C3C]">*</span></label>
              <div className="flex gap-2">
                {[1,2,3,4,5,6].map(n => (
                  <button key={n} onClick={() => setBooking(b => ({ ...b, participantCount: n }))}
                    className={`w-10 h-10 rounded-lg border-2 text-[15px] font-medium transition-all ${booking.participantCount === n ? 'bg-[#E74C3C] border-[#E74C3C] text-white' : 'border-[#E8E8E4] bg-white text-[#1A1A2E] hover:border-[#E74C3C]'}`}>
                    {n}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-[#aeaeb2] mt-2">${cprPricePerPerson} per person · {booking.participantCount} × ${cprPricePerPerson} = <strong>${booking.participantCount * cprPricePerPerson}</strong></p>
            </div>

            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Attendee names and email addresses <span className="text-[#E74C3C]">*</span>
              </label>
              <textarea value={booking.participantNames}
                onChange={e => setBooking(b => ({ ...b, participantNames: e.target.value }))}
                placeholder={"e.g.\nJane Smith, jane@email.com\nJohn Smith, john@email.com"}
                rows={4}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#E74C3C] bg-white" />
            </div>

            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Visit address <span className="text-[#E74C3C]">*</span>
              </label>
              <input value={booking.visitAddress}
                onChange={e => setBooking(b => ({ ...b, visitAddress: e.target.value }))}
                placeholder="123 Main St, Charlotte, NC 28078"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#E74C3C] focus:ring-2 focus:ring-[#E74C3C]/10 outline-none" />
              <p className="text-[11px] text-[#aeaeb2] mt-1">Melissa will arrive 30 minutes early to set up.</p>
            </div>

            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Age range of participants <span className="text-[#E74C3C]">*</span>
              </label>
              <input value={booking.cprAgeRange}
                onChange={e => setBooking(b => ({ ...b, cprAgeRange: e.target.value }))}
                placeholder="e.g. 18–65, or 12–70 (mixed adults + one teen)"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#E74C3C] focus:ring-2 focus:ring-[#E74C3C]/10 outline-none" />
            </div>

            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-2">
                Prior CPR training <span className="text-[#E74C3C]">*</span>
              </label>
              <div className="flex gap-2 flex-wrap">
                {([
                  { v: 'none',    label: 'None' },
                  { v: 'expired', label: 'Expired' },
                  { v: 'current', label: 'Current' },
                ] as const).map(opt => (
                  <button key={opt.v} type="button"
                    onClick={() => setBooking(b => ({ ...b, cprPriorTraining: opt.v }))}
                    className={`px-4 py-2 rounded-lg border-2 text-[13px] font-medium transition-all ${booking.cprPriorTraining === opt.v ? 'bg-[#E74C3C] border-[#E74C3C] text-white' : 'border-[#E8E8E4] bg-white text-[#1A1A2E] hover:border-[#E74C3C]'}`}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Where in the home will the class be held? <span className="text-[#E74C3C]">*</span>
              </label>
              <input value={booking.cprClassLocation}
                onChange={e => setBooking(b => ({ ...b, cprClassLocation: e.target.value }))}
                placeholder="e.g. living room, outdoor patio, basement rec room"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#E74C3C] focus:ring-2 focus:ring-[#E74C3C]/10 outline-none" />
              <p className="text-[11px] text-[#aeaeb2] mt-1">Melissa needs floor space for CPR practice on mannequins.</p>
            </div>

            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Any other notes for the instructor?
              </label>
              <textarea value={booking.cprInstructorNotes}
                onChange={e => setBooking(b => ({ ...b, cprInstructorNotes: e.target.value }))}
                placeholder="Optional — pets, parking, accessibility notes, specific certification needed, etc."
                rows={3}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#E74C3C] bg-white" />
            </div>

            <div className="p-3.5 bg-[#FDEDEC] border border-[#F5B7B1] rounded-xl text-[13px] text-[#922B21]">
              <strong>Before class day:</strong> All participants must complete the online e-learning module. You'll receive a link by email after Melissa confirms your booking.
            </div>
          </div>

          <NavButtons
            onBack={() => setStep(0)}
            missingItems={cprIntakeMissing()}
            nextDisabled={
              !booking.visitAddress
              || !booking.participantNames.trim()
              || !booking.cprAgeRange.trim()
              || !booking.cprPriorTraining
              || !booking.cprClassLocation.trim()
            }
            onNext={() => {
              setBooking(b => ({ ...b, provider: 'Melissa Jesse' }))
              loadBookedTimes('Melissa Jesse', booking.date)
              setStep(STEP_LOCATION)
            }}
          />
        </Step>
      )}

      {step === STEP_INTAKE && !isCpr && (
        <Step
          title="About each child"
          sub={selectedChildren.length > 1 ? "Complete a profile and describe today's symptoms for each child." : "Complete the profile and describe today's symptoms."}>

          {/* Tabs for multiple children */}
          {selectedChildren.length > 1 && (
            <div className="flex gap-1 mb-5 border-b border-[#E8E8E4]">
              {selectedChildren.map(c => (
                <button key={c.id} onClick={() => setBooking(b => ({ ...b, activeChildTab: c.id }))}
                  className={`px-4 py-2 text-[13px] font-medium transition-all border-b-2 -mb-px ${booking.activeChildTab === c.id ? 'border-[#7F77DD] text-[#7F77DD]' : 'border-transparent text-[#1A1A2E] hover:text-[#555]'}`}>
                  {c.display_label}
                  {booking.childIntakes[c.id]?.chiefComplaint &&
                   (booking.childIntakes[c.id]?.hasProfile || booking.childIntakes[c.id]?.firstName) && (
                    <span className="ml-1.5 w-4 h-4 rounded-full bg-[#1D9E75] inline-flex items-center justify-center">
                      <Check size={9} className="text-white" strokeWidth={3} />
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Show intake form for active (or only) child */}
          {selectedChildren
            .filter(c => selectedChildren.length === 1 || c.id === booking.activeChildTab)
            .map(c => {
              const intake = booking.childIntakes[c.id]
              if (!intake) return null
              return (
                <ChildIntakeFormSection
                  key={c.id}
                  intake={intake}
                  visitType={booking.visitType}
                  onChange={(field, value) => setIntake(c.id, field, value)}
                  onConsentChange={val => setBooking(b => ({
                    ...b,
                    childIntakes: { ...b.childIntakes, [c.id]: { ...b.childIntakes[c.id], phiSharingConsent: val } },
                  }))}
                  onPhotosChange={photos => setIntakePhotos(c.id, photos)}
                  onSelfPayChange={val => setBooking(b => ({
                    ...b,
                    childIntakes: { ...b.childIntakes, [c.id]: { ...b.childIntakes[c.id], selfPay: val } },
                  }))}
                  onPcpChange={(pcpId, pcpNoPcp) => setBooking(b => ({
                    ...b,
                    childIntakes: { ...b.childIntakes, [c.id]: { ...b.childIntakes[c.id], pcp_id: pcpId, pcpNoPcp } },
                  }))}
                />
              )
            })
          }

          <NavButtons onBack={() => setStep(0)} nextDisabled={!step2Valid()} missingItems={step2Missing()} onNext={() => setStep(isIvFluids ? STEP_IV : STEP_LOCATION)} />
        </Step>
      )}

      {/* ── STEP 2 (IV only): IV Fluids Pre-Screening ── */}
      {isIvFluids && step === STEP_IV && (
        <Step title="IV Fluids Pre-Screening" sub="Please answer all questions so our provider can prepare for your visit.">
          <div className="space-y-6">

            <div className="bg-[#FEF3E8] border border-[#F5943A]/30 rounded-xl p-4">
              <p className="text-[13px] font-semibold text-[#633806] mb-1">Weight requirement</p>
              <p className="text-[13px] text-[#633806]/80">We can only administer in-home IV fluids to children who weigh <strong>55 lbs (25 kg) or more</strong>. If your child weighs less than 55 lbs, we will not be able to provide this service.</p>
            </div>

            <IvQ label="1. What is your child's current weight?">
              <input value={booking.ivFluidsIntake.weight}
                onChange={e => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, weight: e.target.value } }))}
                placeholder="e.g. 62 lbs"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
            </IvQ>

            <IvQ label="2. When did symptoms begin?">
              <IvRadios field="symptomOnset" options={['Today', 'Yesterday', '2–3 days ago', 'More than 3 days ago']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="3. What symptoms is your child having?">
              <textarea value={booking.ivFluidsIntake.symptoms}
                onChange={e => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, symptoms: e.target.value } }))}
                placeholder="Describe all symptoms..."
                rows={3}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
            </IvQ>

            <IvQ label="4. Has your child been able to drink fluids today?">
              <IvRadios field="fluidIntake" options={['Yes, normally', 'Some, but much less than usual', 'Very little', 'Not at all / all oral fluids are coming back up']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="5. Have you tried oral rehydration solution (Pedialyte or electrolyte drinks — small, frequent sips)?">
              <IvRadios field="oralRehydration" options={['Yes — and it helped', 'Yes — but child vomits it up', 'Yes — but child refuses', 'No']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="6. When did your child last urinate?">
              <IvRadios field="lastUrination" options={['Within the last 4 hours', '4–8 hours ago', '8–12 hours ago', 'More than 12 hours ago', 'Not sure']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="7. Has your child had diarrhea?">
              <IvRadios field="diarrhea" options={['No', 'Yes — mild (1–3 times/day)', 'Yes — frequent (4+ times/day)']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="8. Has your child been vomiting?">
              <IvRadios field="vomiting" options={['No', 'Yes — 1–2 times', 'Yes — 3–5 times', 'Yes — more than 5 times']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="9. How is your child acting right now?">
              <IvRadios field="activityLevel" options={['Normal', 'A little tired', 'Very tired / weak', 'Hard to wake up / unusually sleepy']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="10. Are their lips or mouth dry?">
              <IvRadios field="mouthDryness" options={['No', 'A little', 'Very dry / cracked', 'Not sure']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="11. Do they make tears when crying?">
              <IvRadios field="tears" options={['Yes', 'No', 'Not sure']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="12. Has your child had a fever?">
              <IvRadios field="hasFever" options={['Yes', 'No']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
              {booking.ivFluidsIntake.hasFever === 'Yes' && (
                <div className="mt-2">
                  <input value={booking.ivFluidsIntake.highestTemp}
                    onChange={e => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, highestTemp: e.target.value } }))}
                    placeholder="What was the highest temperature? (e.g. 102.4°F)"
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
                </div>
              )}
            </IvQ>

            <IvQ label="13. Does your child have any of the following? (Check all that apply)">
              <div className="space-y-2">
                {RED_FLAGS.map(flag => {
                  const isNone = flag === 'None of the above'
                  const checked = booking.ivFluidsIntake.redFlags.includes(flag)
                  return (
                    <button key={flag} onClick={() => setBooking(b => {
                      const current = b.ivFluidsIntake.redFlags
                      let next: string[]
                      if (isNone) {
                        next = checked ? [] : ['None of the above']
                      } else {
                        const withoutNone = current.filter(f => f !== 'None of the above')
                        next = checked ? withoutNone.filter(f => f !== flag) : [...withoutNone, flag]
                      }
                      return { ...b, ivFluidsIntake: { ...b.ivFluidsIntake, redFlags: next } }
                    })}
                      className={`w-full flex items-center gap-3 p-3 rounded-xl border-2 transition-all text-left
                        ${checked
                          ? isNone ? 'border-[#1D9E75] bg-[#E1F5EE]' : 'border-[#F09595] bg-[#FCEBEB]'
                          : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
                      <div className={`w-4 h-4 rounded border-2 flex-shrink-0 flex items-center justify-center transition-all
                        ${checked ? (isNone ? 'bg-[#1D9E75] border-[#1D9E75]' : 'bg-[#791F1F] border-[#791F1F]') : 'border-[#D0D0CC]'}`}>
                        {checked && <Check size={10} className="text-white" strokeWidth={3} />}
                      </div>
                      <span className={`text-[13px] font-medium ${checked ? (isNone ? 'text-[#085041]' : 'text-[#791F1F]') : 'text-[#1A1A2E]'}`}>{flag}</span>
                    </button>
                  )
                })}
              </div>
            </IvQ>

            <IvQ label="14. Any other chronic medical conditions?">
              <input value={booking.ivFluidsIntake.otherConditions}
                onChange={e => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, otherConditions: e.target.value } }))}
                placeholder="List any conditions, or leave blank if none"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
            </IvQ>

            <IvQ label="15. Has your child received IV fluids recently?">
              <IvRadios field="recentIvFluids" options={['Yes', 'No']} iv={booking.ivFluidsIntake} set={f => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, ...f } }))} />
            </IvQ>

            <IvQ label="16. Available times for your nurse visit">
              <input value={booking.ivFluidsIntake.availableTimes}
                onChange={e => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, availableTimes: e.target.value } }))}
                placeholder='e.g. "Any time today" or "Any time before 5pm"'
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD]" />
              <p className="text-[11px] text-[#aeaeb2] mt-1">Your RN will come to your home after a video visit with one of our providers.</p>
            </IvQ>

            <button onClick={() => setBooking(b => ({ ...b, ivFluidsIntake: { ...b.ivFluidsIntake, consentUnderstood: !b.ivFluidsIntake.consentUnderstood } }))}
              className={`w-full flex items-start gap-3 p-4 rounded-xl border-2 transition-all text-left ${booking.ivFluidsIntake.consentUnderstood ? 'border-[#1D9E75] bg-[#E1F5EE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
              <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center mt-0.5 transition-all ${booking.ivFluidsIntake.consentUnderstood ? 'bg-[#1D9E75] border-[#1D9E75]' : 'border-[#D0D0CC]'}`}>
                {booking.ivFluidsIntake.consentUnderstood && <Check size={11} className="text-white" strokeWidth={3} />}
              </div>
              <span className={`text-[13px] leading-relaxed ${booking.ivFluidsIntake.consentUnderstood ? 'text-[#085041] font-medium' : 'text-[#555]'}`}>
                I understand that IV fluids will only be provided if medically necessary after a video visit with one of the {PRACTICE_NAME} providers.
              </span>
            </button>

          </div>

          <NavButtons
            onBack={() => setStep(STEP_INTAKE)}
            nextDisabled={
              !booking.ivFluidsIntake.symptomOnset ||
              !booking.ivFluidsIntake.symptoms ||
              !booking.ivFluidsIntake.fluidIntake ||
              !booking.ivFluidsIntake.oralRehydration ||
              !booking.ivFluidsIntake.lastUrination ||
              !booking.ivFluidsIntake.diarrhea ||
              !booking.ivFluidsIntake.vomiting ||
              !booking.ivFluidsIntake.activityLevel ||
              !booking.ivFluidsIntake.mouthDryness ||
              !booking.ivFluidsIntake.tears ||
              !booking.ivFluidsIntake.hasFever ||
              booking.ivFluidsIntake.redFlags.length === 0 ||
              !booking.ivFluidsIntake.recentIvFluids ||
              !booking.ivFluidsIntake.availableTimes ||
              !booking.ivFluidsIntake.consentUnderstood
            }
            missingItems={ivFluidsMissing()}
            onNext={() => {
              if (symptomsIndicateMoreThanDehydration(booking.ivFluidsIntake.symptoms)) {
                setShowIvSwitchModal(true)
                return
              }
              setStep(STEP_LOCATION)
            }}
          />
        </Step>
      )}

      {/* IV → in-person sick visit switch modal. Fires when the parent
          enters symptoms beyond vomiting/diarrhea/dehydration while booking
          IV fluids. Yes switches to 'In-home sick visit' (solo, not paired).
          No continues with the IV booking as planned. Sara 2026-10-06. */}
      {showIvSwitchModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setShowIvSwitchModal(false)}>
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="font-display text-[18px] font-medium text-[#1A1A2E] mb-3">A quick check first</div>
            <p className="text-[14px] text-[#1A1A2E] leading-relaxed mb-5">
              It sounds like your child may benefit from an evaluation in-person first by an NP/MD to address some of their other symptoms aside from dehydration. Would you like me to check the availability schedule for an in-person sick visit house call before automatically booking the IV fluids?
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  // Capture the original IV symptoms so we can note them on
                  // the resulting sick-visit appointment, then switch the
                  // booking shape to a solo in-person sick visit.
                  setOriginalIvSymptoms(booking.ivFluidsIntake.symptoms || '')
                  setWasSwitchedFromIv(true)
                  setBooking(b => {
                    // Merge IV symptoms into chief complaint for the first
                    // selected child if the CC is empty — gives the MD/NP
                    // the context the parent already typed.
                    const firstChildId = b.selectedChildIds[0]
                    const nextIntakes = { ...b.childIntakes }
                    if (firstChildId) {
                      const existing = nextIntakes[firstChildId] ?? {} as any
                      if (!existing.chiefComplaint && b.ivFluidsIntake.symptoms) {
                        nextIntakes[firstChildId] = { ...existing, chiefComplaint: b.ivFluidsIntake.symptoms }
                      }
                    }
                    return {
                      ...b,
                      visitType: 'In-home sick visit',
                      childIntakes: nextIntakes,
                      // Clear slot picks — the sick-visit provider list +
                      // availability grid is different from the IV one.
                      date: '',
                      time: '',
                      provider: '',
                    }
                  })
                  setShowIvSwitchModal(false)
                  setStep(STEP_LOCATION)
                }}
                className="flex-1 py-2.5 bg-[#7F77DD] text-white rounded-xl text-[14px] font-semibold hover:bg-[#534AB7] transition-colors">
                Yes, check sick visit
              </button>
              <button
                onClick={() => { setShowIvSwitchModal(false); setStep(STEP_LOCATION) }}
                className="flex-1 py-2.5 border border-[#AFA9EC] text-[#1A1A2E] rounded-xl text-[14px] font-semibold hover:bg-[#EEEDFE] transition-colors">
                No, continue with IV
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── When + where ── */}
      {step === STEP_LOCATION && (
        <Step title="When & where" sub="Choose your address, date, provider, and time.">

          {/* 1. Visit address (non-CPR in-home visits) */}
          {!isCpr && (byType[booking.visitType]?.is_in_home ?? true) && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Visit address <span className="text-[#ff3b30]">*</span>
              </label>
              <input value={booking.visitAddress}
                onChange={e => setBooking(b => ({ ...b, visitAddress: e.target.value }))}
                placeholder="123 Main St"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none" />
              <p className="text-[11px] text-[#aeaeb2] mt-1">Where should your provider come? This is shared with your provider for navigation.</p>
            </div>
          )}
          {!isCpr && (byType[booking.visitType]?.is_in_home ?? true) && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                City <span className="text-[#ff3b30]">*</span>
              </label>
              <input value={booking.city}
                onChange={e => setBooking(b => ({ ...b, city: e.target.value }))}
                placeholder="Charlotte"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none" />
            </div>
          )}
          {!isCpr && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Contact phone number <span className="text-[#ff3b30]">*</span>
              </label>
              <input type="tel" value={booking.phone}
                onChange={e => setBooking(b => ({ ...b, phone: e.target.value }))}
                placeholder="(704) 555-0000"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none" />
            </div>
          )}

          {/* CPR: show selected address as read-only confirmation */}
          {isCpr && booking.visitAddress && (
            <div className="mb-5 p-3 bg-[#FDEDEC] border border-[#F5B7B1] rounded-lg text-[13px] text-[#922B21]">
              <span className="font-semibold">Address: </span>{booking.visitAddress}
            </div>
          )}

          {/* CPR: phone number — required for Melissa to confirm the
              booking with the family. Not collected on the CPR intake
              step (unlike sick visits, which collect it on the child
              intake step), so we ask here. */}
          {isCpr && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Contact phone number <span className="text-[#ff3b30]">*</span>
              </label>
              <input type="tel" value={booking.phone}
                onChange={e => setBooking(b => ({ ...b, phone: e.target.value }))}
                placeholder="(704) 555-0000"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#E74C3C] focus:ring-2 focus:ring-[#E74C3C]/10 outline-none" />
              <p className="text-[11px] text-[#aeaeb2] mt-1">Melissa will use this to confirm your booking.</p>
            </div>
          )}
          {isCpr && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Contact email <span className="text-[#ff3b30]">*</span>
              </label>
              <input type="email" value={booking.contactEmail}
                onChange={e => setBooking(b => ({ ...b, contactEmail: e.target.value }))}
                placeholder="you@example.com"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans focus:border-[#E74C3C] focus:ring-2 focus:ring-[#E74C3C]/10 outline-none" />
              <p className="text-[11px] text-[#aeaeb2] mt-1">We'll send confirmation and the e-learning link here. Defaults to your account email — change it if you'd rather use another address.</p>
            </div>
          )}

          {/* CPR: date + time-of-day preference. Melissa reviews and
              picks the exact time on approval, so we collect a fuzzy
              "morning / afternoon" preference here, not a specific
              slot. Instructor is always Melissa so no provider list.
              Sara 2026-09-20. */}
          {isCpr && (() => {
            const DAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
            const today = new Date()
            today.setHours(0, 0, 0, 0)
            const todayIso = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`

            // Format "09:00" → "9am", "13:30" → "1:30pm"
            const fmtTime = (t: string | null) => {
              if (!t) return null
              const [h, m] = t.split(':').map(Number)
              const suffix = h >= 12 ? 'pm' : 'am'
              const hour12 = ((h + 11) % 12) + 1
              return m ? `${hour12}:${String(m).padStart(2,'0')}${suffix}` : `${hour12}${suffix}`
            }

            const monthLabel = melissaCprGrid.length > 0
              ? (() => {
                  const first = new Date(melissaCprGrid[0].date + 'T12:00:00')
                  const last  = new Date(melissaCprGrid[melissaCprGrid.length-1].date + 'T12:00:00')
                  const sameMonth = first.getMonth() === last.getMonth()
                  return sameMonth
                    ? first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
                    : `${first.toLocaleDateString(undefined, { month: 'short' })} – ${last.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`
                })()
              : ''

            return (
              <>
                {/* Calendar-style 2-week view — appears BEFORE the raw
                    date input so families pick a day from Melissa's
                    actual availability first, and only fall back to
                    the text picker if they want a specific out-of-view
                    date. Bigger cells so per-day time windows fit.
                    Sara 2026-09-20 (Option A). */}
                {melissaCprGrid.length > 0 && (
                  <div className="mb-5">
                    <div className="flex items-baseline justify-between mb-2">
                      <p className="text-[12px] font-semibold text-[#555] uppercase tracking-wider">
                        Melissa's availability <span className="text-[#ff3b30]">*</span>
                      </p>
                      <span className="text-[12px] text-[#1A1A2E]/60">{monthLabel}</span>
                    </div>
                    {/* Day-of-week header row */}
                    <div className="grid grid-cols-7 gap-1.5 mb-1">
                      {DAY_HEADERS.map(h => (
                        <div key={h} className="text-[10px] font-semibold text-[#555] uppercase tracking-wide text-center">{h}</div>
                      ))}
                    </div>
                    {/* 2 rows of 7 day cells */}
                    <div className="grid grid-cols-7 gap-1.5">
                      {melissaCprGrid.map(d => {
                        const dt = new Date(d.date + 'T12:00:00')
                        const dayNum = dt.getDate()
                        const isPast = d.date < todayIso
                        const isSelected = booking.date === d.date
                        // Four visual states:
                        //   past                    → disabled, greyed
                        //   working + no conflict   → "open" (green)
                        //   working + conflict      → "busy" (amber)
                        //   not working             → "off" (muted)
                        const state = isPast ? 'past' : !d.working ? 'off' : d.hasConflict ? 'busy' : 'open'
                        const stateCls =
                          isSelected
                            ? 'bg-[#E74C3C] border-[#E74C3C] text-white'
                            : state === 'past'
                              ? 'bg-[#FAFAF8] border-[#E8E8E4] text-[#1A1A2E]/30 cursor-not-allowed'
                              : state === 'open'
                                ? 'bg-[#E1F5EE] border-[#5DCAA5] text-[#085041] hover:bg-[#C7EEDD]'
                                : state === 'busy'
                                  ? 'bg-[#FFF4E5] border-[#F5D5A6] text-[#8A4B00] hover:bg-[#FFE9C7]'
                                  : 'bg-white border-[#E8E8E4] text-[#1A1A2E]/60 hover:bg-[#FAFAF8]'
                        const title =
                          isSelected ? 'Selected'
                            : state === 'past' ? 'In the past'
                            : state === 'open' ? 'Likely available'
                            : state === 'busy' ? 'Melissa already has bookings this day'
                            : 'Not usually scheduled — Melissa will decide on approval'
                        const timeLine = state === 'past' ? null
                          : state === 'busy' ? 'Booked'
                          : (d.start_time && d.end_time)
                            ? `${fmtTime(d.start_time)}–${fmtTime(d.end_time)}`
                            : null
                        return (
                          <button
                            key={d.date}
                            type="button"
                            title={title}
                            disabled={state === 'past'}
                            onClick={() => setBooking(b => ({ ...b, date: d.date, provider: 'Melissa Jesse' }))}
                            className={`min-h-[64px] px-1 py-2 rounded-lg border-2 text-center transition-all flex flex-col justify-center gap-0.5 ${stateCls}`}
                          >
                            <div className="text-[16px] font-semibold leading-none">{dayNum}</div>
                            {timeLine && <div className="text-[10px] leading-none">{timeLine}</div>}
                          </button>
                        )
                      })}
                    </div>
                    <div className="flex items-center gap-3 mt-2 text-[10px] text-[#555] flex-wrap">
                      <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#E1F5EE] border border-[#5DCAA5]"></span> Likely available</span>
                      <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#FFF4E5] border border-[#F5D5A6]"></span> Already has bookings</span>
                      <span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-white border border-[#E8E8E4]"></span> Not usually scheduled</span>
                    </div>
                  </div>
                )}

                {/* Native date input remains as a fallback for families
                    who want a specific date outside the 2-week window
                    (Melissa can decline if it doesn't work). */}
                <div className="mb-5">
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                    Preferred date for your class <span className="text-[#ff3b30]">*</span>
                  </label>
                  <input type="date" value={booking.date} min={localDateStr()}
                    onChange={e => { setBooking(b => ({ ...b, date: e.target.value, provider: 'Melissa Jesse' })) }}
                    className="px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans" />
                  <p className="text-[11px] text-[#aeaeb2] mt-1">
                    {melissaCprGrid.length > 0
                      ? 'Or type any date beyond the 2 weeks above — Melissa will confirm. Class runs about 3 hours.'
                      : 'Melissa will confirm this date based on her calendar. Class runs about 3 hours.'}
                  </p>
                </div>

                <div className="mb-5">
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-2">
                    Preferred time of day <span className="text-[#ff3b30]">*</span>
                  </label>
                  <div className="flex gap-2 flex-wrap">
                    {([
                      { v: 'morning',   label: 'Morning' },
                      { v: 'afternoon', label: 'Afternoon' },
                    ] as const).map(opt => (
                      <button key={opt.v} type="button"
                        onClick={() => setBooking(b => ({ ...b, cprTimeOfDay: opt.v }))}
                        className={`px-4 py-2 rounded-lg border-2 text-[13px] font-medium transition-all ${booking.cprTimeOfDay === opt.v ? 'bg-[#E74C3C] border-[#E74C3C] text-white' : 'border-[#E8E8E4] bg-white text-[#1A1A2E] hover:border-[#E74C3C]'}`}>
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-[#aeaeb2] mt-2">
                    Melissa will pick the exact start time when she confirms your booking.
                  </p>
                </div>
              </>
            )
          })()}

          {isCpr && (
            <div className="mb-5 p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] text-[#1A1A2E]">
              <span className="text-[#555]">Instructor: </span><span className="font-semibold">Melissa Jesse, PNP</span>
            </div>
          )}

          {/* 2. Zip / zone / provider selection — hidden for CPR */}
          {!isCpr && <>
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">State</label>
              <select value={booking.state} onChange={e => setBooking(b => ({ ...b, state: e.target.value }))}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white">
                <option value="">Select state</option>
                <option value="NC">North Carolina</option>
                <option value="SC">South Carolina</option>
                <option value="VA">Virginia</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Zip code</label>
              <input value={booking.zip} onChange={e => onZipChange(e.target.value)} maxLength={5} placeholder="e.g. 28078"
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans" />
            </div>
          </div>

          {/* Waitlist banner — three distinct cases, three distinct copy
              treatments. Sara 2026-12-05: parents were seeing "we don't
              currently serve this area" even when their ZIP was in a
              covered zone but every provider was fully booked that day
              — which sent the wrong "sorry, not in your area" message
              to a family we absolutely do serve. */}
          {booking.zip.length === 5 && !waitlistDone && !isTele && !providersLoading &&
           (!booking.zone || waitlistZones.includes(booking.zone) || (regularZoneProviders.length === 0 && cmaProvidersForZone.length === 0 && !(isIvFluids && ivZoneProviders.length > 0))) && (
            <div className="border border-[#FAC775] bg-[#FAEEDA] rounded-xl p-4 mb-4 space-y-3">
              <div>
                {(!booking.zone || waitlistZones.includes(booking.zone)) ? (
                  <>
                    <p className="text-[14px] font-semibold text-[#633806]">We don't currently serve zip code {booking.zip}.</p>
                    <p className="text-[13px] text-[#633806] mt-1 leading-relaxed">
                      We're always expanding — join our waitlist and we'll contact you as soon as we have a provider in your area.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-[14px] font-semibold text-[#633806]">We cover zip code {booking.zip}, but all of our providers are currently booked.</p>
                    <p className="text-[13px] text-[#633806] mt-1 leading-relaxed">
                      Join our waitlist in case an opening or cancellation occurs — we'll contact you the moment a slot frees up.
                    </p>
                  </>
                )}
              </div>
              {/* Open the modal where the parent picks a preferred-time
                  window etc. Submitting directly from here would fire the
                  "please choose a time window" alert before they've even
                  seen the dropdown. Sara 2026-12-01. */}
              <button onClick={() => { setWaitlistError(null); setWaitlistOpen(true) }}
                disabled={waitlistSubmitting || !(booking.phone || (family as any)?.phone)}
                title={!(booking.phone || (family as any)?.phone) ? 'Add a phone number to your profile before joining the waitlist' : undefined}
                className="w-full py-2.5 bg-[#EF9F27] text-white rounded-xl text-[13px] font-semibold hover:bg-[#BA7517] transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
                Join the waitlist
              </button>
              {!(booking.phone || (family as any)?.phone) && (
                <p className="text-[12px] text-[#633806] leading-relaxed">
                  You need a mobile phone number on your family profile before you can join the waitlist. <Link to="/family/dashboard" className="underline font-medium">Add one on your dashboard</Link> and come back.
                </p>
              )}
            </div>
          )}

          {/* Waitlist done */}
          {waitlistDone && (
            <div className="border border-[#5DCAA5] bg-[#E1F5EE] rounded-xl p-4 mb-4">
              <p className="text-[14px] font-semibold text-[#085041]">You're on the waitlist!</p>
              <p className="text-[13px] text-[#085041] mt-1">We'll reach out as soon as we have a provider available in your area.</p>
            </div>
          )}

          {/* Zone display */}
          {booking.zone && (
            <div className="p-3 rounded-lg bg-[#EEEDFE] border border-[#AFA9EC] text-[13px] text-[#3C3489] mb-4">
              Zone: <strong>{booking.zone}</strong>
            </div>
          )}

          {/* 3a. Date picker — shown before provider for all in-home visits */}
          {!isCpr && !isTelemedicine(booking.visitType) && zoneProviders.length > 0 && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-2">Visit date</label>
              {booking.date && !showDatePicker ? (
                <div className="flex items-center justify-between px-3 py-2.5 border-2 border-[#7F77DD] rounded-xl bg-[#EEEDFE]">
                  <span className="text-[14px] font-semibold text-[#3C3489]">
                    {format(new Date(booking.date + 'T12:00:00'), 'EEE, MMM d')}
                  </span>
                  <button className="text-[12px] text-[#7F77DD] underline"
                    onClick={() => {
                      // Keep booking.date so the <input type="date"> below
                      // renders with a valid, non-empty value — critical for
                      // mobile Safari + Chrome, which mishandle controlled
                      // date inputs whose value is an empty string (the
                      // native picker refuses to commit new selections
                      // reliably in that state). Just flip showDatePicker
                      // so the input branch takes over; the input's
                      // onChange handler already sets showDatePicker=false
                      // once the user picks a new date. Sara 2026-09-17.
                      setShowDatePicker(true)
                      setBooking(b => ({ ...b, time: '', provider: '' }))
                    }}>
                    Change
                  </button>
                </div>
              ) : zoneLookaheadLoading ? (
                <p className="text-[13px] text-[#1A1A2E]">Checking availability…</p>
              ) : zoneLookahead.length > 0 && !showDatePicker ? (
                <div className="flex flex-col gap-2">
                  {zoneLookahead.map(({ date: ld, firstSlot, providerCount }) => {
                    const dt = new Date(ld + 'T12:00:00')
                    const today2 = new Date(); today2.setHours(0, 0, 0, 0)
                    const diffDays = Math.floor((dt.getTime() - today2.getTime()) / 86400000)
                    const label = diffDays === 0 ? 'Today' : diffDays === 1 ? 'Tomorrow' : format(dt, 'EEE, MMM d')
                    return (
                      <button key={ld}
                        onClick={() => setBooking(b => ({ ...b, date: ld, time: '', provider: '' }))}
                        className="w-full flex items-center justify-between px-4 py-3 rounded-xl border-2 border-[#E8E8E4] bg-white hover:border-[#7F77DD] hover:bg-[#EEEDFE] transition-all text-left">
                        <div>
                          <div className="text-[14px] font-semibold text-[#1A1A2E]">{label}</div>
                          <div className="text-[12px] text-[#555]">{providerCount} provider{providerCount !== 1 ? 's' : ''} available</div>
                        </div>
                        <span className="text-[13px] font-medium text-[#7F77DD]">from {firstSlot}</span>
                      </button>
                    )
                  })}
                  <button className="text-[12px] text-[#1A1A2E] underline text-center mt-1"
                    onClick={() => setShowDatePicker(true)}>
                    Need a different date?
                  </button>
                </div>
              ) : (
                <div>
                  <input type="date" value={booking.date} min={localDateStr()}
                    onChange={e => {
                      const v = e.target.value
                      if (!v) return
                      setBooking(b => ({ ...b, date: v, time: '' }))
                      setShowDatePicker(false)
                      if (booking.provider) loadBookedTimes(booking.provider, v)
                    }}
                    className="px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans" />
                  {zoneLookahead.length === 0 && !zoneLookaheadLoading && (
                    <p className="text-[12px] text-[#1A1A2E] mt-1.5">No openings in the next 3 days — choose any date below.</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 3a-alt. Date picker for telemedicine only — CPR has its
              own copy above (outside the {!isCpr} wrapper). */}
          {isTelemedicine(booking.visitType) && zoneProviders.length > 0 && (
            <div className="mb-5">
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit date</label>
              <input type="date" value={booking.date} min={localDateStr()}
                onChange={e => { setBooking(b => ({ ...b, date: e.target.value, time: '', provider: '' })); }}
                className="px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans" />
            </div>
          )}

          {/* 3b. Provider list — shown after date is chosen (all visit types) */}
          {zoneProviders.length > 0 && booking.date && (
            <div className="mb-5">
              <p className="text-[12px] font-semibold text-[#555] uppercase tracking-wider mb-2">Provider</p>
              <div className="space-y-2 mb-4">
                {zoneProviders.length > 1 && (
                  <button
                    onClick={() => {
                      setFirstAvailResult(null)
                      setBooking(b => ({ ...b, provider: '__first_available__', time: '' }))
                      if (booking.date) findFirstAvailable(booking.date)
                    }}
                    className={`w-full flex items-center gap-3 p-3 rounded-xl border-2 transition-all text-left ${booking.provider === '__first_available__' ? 'border-[#1D9E75] bg-[#E1F5EE]' : 'border-[#E8E8E4] bg-white hover:border-[#A8DDD0]'}`}>
                    <div className="w-10 h-10 rounded-full flex items-center justify-center text-[16px] flex-shrink-0 bg-[#E1F5EE]">⚡</div>
                    <div className="flex-1">
                      <div className="font-display text-[14px] font-medium text-[#1A1A2E]">First available provider</div>
                      <div className="text-[12px] text-[#555]">
                        {booking.provider === '__first_available__'
                          ? findingFirstAvail
                            ? 'Checking availability…'
                            : firstAvailResult
                              ? `${firstAvailResult.provider} · ${firstAvailResult.time}`
                              : booking.date ? 'No availability on this date — try another' : 'Select a date first'
                          : 'Automatically assigned to the soonest available'}
                      </div>
                    </div>
                    {booking.provider === '__first_available__' && firstAvailResult && (
                      <div className="w-5 h-5 rounded-full bg-[#1D9E75] flex items-center justify-center flex-shrink-0"><Check size={10} className="text-white" /></div>
                    )}
                  </button>
                )}
                {zoneProviders.map(p => (
                  <button key={p.name} onClick={() => { setFirstAvailResult(null); setBooking(b => ({ ...b, provider: p.name, time: '' })); if (booking.date) loadBookedTimes(p.name, booking.date) }}
                    className={`w-full flex items-center gap-3 p-3 rounded-xl border-2 transition-all text-left ${booking.provider === p.name ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
                    <ProviderAvatar photoUrl={p.photo_url} name={p.name} size="sm" />
                    <div className="flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="font-display text-[14px] font-medium text-[#1A1A2E]">{p.name}</div>
                        {p.sees_adults && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#E1F5EE] text-[#085041] text-[10px] font-semibold uppercase tracking-wide">
                            Sees kids &amp; adults
                          </span>
                        )}
                      </div>
                      <div className="text-[12px] text-[#555]">{p.role}</div>
                    </div>
                    {booking.provider === p.name && <div className="w-5 h-5 rounded-full bg-[#7F77DD] flex items-center justify-center"><Check size={10} className="text-white" /></div>}
                  </button>
                ))}
              </div>

              {secureTextProviders.length > 0 && (
                <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8] mb-4">
                  <p className="text-[12px] font-semibold text-[#555] uppercase tracking-wider mb-1">Need to reach a provider directly?</p>
                  <p className="text-[12px] text-[#1A1A2E] mb-3">Text your zone's providers using their secure numbers — separate from their personal cell phones.</p>
                  <div className="space-y-2">
                    {secureTextProviders.map((p: any) => (
                      <a key={p.name} href={`sms:${p.secure_text_number}`}
                        className="flex items-center justify-between p-3 bg-white rounded-lg border border-[#E8E8E4] hover:border-[#7F77DD] hover:bg-[#EEEDFE] transition-all">
                        <div>
                          <div className="text-[13px] font-medium text-[#1A1A2E]">{p.name}</div>
                          <div className="text-[11px] text-[#1A1A2E]">{p.role}</div>
                        </div>
                        <div className="text-[13px] font-semibold text-[#7F77DD]">{p.secure_text_number}</div>
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          </>}

          {/* 5. Time slots — shown after provider + date are both set */}
          {booking.date && (isCpr || isTelemedicine(booking.visitType) || booking.provider) && (() => {
            const availableSlots = (slotsChecking || allSlotsBooked) ? [] : getAvailableSlots(byType[booking.visitType]?.lead_minutes ?? 60, booking.date).filter(slot => {
              const [t, ampm] = slot.split(' ')
              let [h, m] = t.split(':').map(Number)
              if (ampm === 'PM' && h !== 12) h += 12
              if (ampm === 'AM' && h === 12) h = 0
              const slotMin = h * 60 + m
              if (visitTypeWindow) {
                const [wsh, wsm] = visitTypeWindow.start.split(':').map(Number)
                const [weh, wem] = visitTypeWindow.end.split(':').map(Number)
                const renderVisitDur = byType[booking.visitType]?.duration_minutes ?? 60
                if (slotMin < wsh * 60 + wsm || slotMin + renderVisitDur > weh * 60 + wem) return false
              }
              const renderVisitDur2 = byType[booking.visitType]?.duration_minutes ?? 60
              return !bookedSlots.some(({ time: bt, duration }) => {
                const bookedMin = timeStrToMinutes(bt)
                return slotMin < bookedMin + duration && slotMin + renderVisitDur2 > bookedMin
              })
            })
            return (
              <div className="mb-5">
                <p className="text-[12px] font-semibold text-[#555] uppercase tracking-wider mb-2">Available times</p>
                {slotsChecking ? (
                  <div className="text-center py-5 border border-[#E8E8E4] rounded-lg bg-[#FAFAF8]">
                    <p className="text-[13px] text-[#1A1A2E]">Checking availability…</p>
                  </div>
                ) : availableSlots.length === 0 ? (
                  <div className="py-5 border border-[#E8E8E4] rounded-lg bg-[#FAFAF8] px-4">
                    <p className="text-[13px] text-[#1A1A2E] text-center">
                      {allSlotsBooked ? 'No availability on this date.' : 'No more same-day slots available.'}
                    </p>
                    <p className="text-[12px] text-[#1A1A2E] mt-1 text-center">
                      {allSlotsBooked ? 'This provider is not available on the selected date.' : 'Please select a future date to continue.'}
                    </p>
                    {allSlotsBooked && (forwardChecking || forwardAvail.length > 0) && (
                      <div className="mt-3 border-t border-[#EEEEE9] pt-3">
                        <p className="text-[11px] font-semibold text-[#777] uppercase tracking-wider mb-2 text-center">Upcoming availability</p>
                        {forwardChecking ? (
                          <p className="text-[12px] text-[#1A1A2E] text-center">Checking…</p>
                        ) : forwardAvail.length === 0 ? (
                          <p className="text-[12px] text-[#1A1A2E] text-center">No openings in the next 3 days.</p>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {forwardAvail.map(({ date: fd, firstSlot }) => {
                              const dt = new Date(fd + 'T12:00:00')
                              const today2 = new Date(); today2.setHours(0,0,0,0)
                              const diffDays = Math.round((dt.getTime() - today2.getTime()) / 86400000)
                              const label = diffDays === 1 ? 'Tomorrow' : dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
                              return (
                                <button key={fd}
                                  onClick={() => { setBooking(b => ({ ...b, date: fd, time: '' })); loadBookedTimes(booking.provider, fd) }}
                                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg border border-[#C8C4F0] bg-[#F2F1FB] hover:bg-[#E8E5F7] transition-colors">
                                  <span className="text-[13px] font-semibold text-[#5B54C7]">{label}</span>
                                  <span className="text-[12px] text-[#7F77DD]">from {firstSlot}</span>
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-1.5">
                    {availableSlots.map(slot => (
                      <button key={slot} onClick={() => setBooking(b => ({ ...b, time: slot }))}
                        className={`py-2 text-center text-[12px] rounded-lg border-2 transition-all font-sans ${booking.time === slot ? 'bg-[#7F77DD] border-[#7F77DD] text-white' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC] text-[#1A1A2E]'}`}>
                        {slot}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })()}

          {/* 6. No-availability / waitlist / CMA cards. Never shown for
              CPR — those bookings route to Melissa's approval queue and
              she decides feasibility, so falling back to a CMA visit
              would be nonsensical (Sara 2026-09-20).

              Also fires for CMA+tele visits with ZERO cma providers in
              the zone (zoneProviders.length === 0) — otherwise the
              family would see nothing after my fix that stops the fall-
              through to regularZoneProviders. Sara 2026-10-06. */}
          {!isCpr && booking.zone && !waitlistZones.includes(booking.zone) && !waitlistDone &&
           ((booking.date && zoneProviders.length > 0 && (noAvailableSlots || allSlotsBooked))
            || (cmaOnlyZone && cmaProvidersForZone.length > 0)
            || (isCmaVisit && booking.date && zoneProviders.length === 0)
            || (isCmaVisit && cmaProvidersForZone.length === 0)) && (
            <div className="mb-4 space-y-2">
              {!cmaOnlyZone && (
                <p className="text-[13px] font-semibold text-[#633806]">
                  {isCmaVisit && cmaProvidersForZone.length === 0
                    ? `CMA + telemedicine visits aren't available in ${booking.zone} right now. You can join the waitlist for an in-person sick visit with one of our providers instead.`
                    : isCmaVisit
                      ? 'No in-home tech available on this date in your area.'
                      : booking.provider && booking.provider !== '__first_available__'
                        ? `No availability with ${booking.provider} on this date.`
                        : 'No availability on this date.'}
                </p>
              )}
              <div className="flex gap-3 items-stretch">
                {!cmaOnlyZone && (
                  <div className="flex-1 border border-[#FAC775] bg-[#FAEEDA] rounded-xl p-4 flex flex-col gap-3">
                    <div>
                      <p className="text-[13px] font-semibold text-[#633806]">
                        {isCmaVisit && cmaProvidersForZone.length === 0
                          ? 'Join the waitlist for an in-person sick visit'
                          : 'Join our waitlist'}
                      </p>
                      <p className="text-[12px] text-[#633806] mt-1 leading-relaxed">
                        {isCmaVisit && cmaProvidersForZone.length === 0
                          ? "We'll put you on the waitlist for an in-person sick visit with one of our providers (MD or NP) and reach out as soon as a spot opens."
                          : "We'll reach out as soon as a spot opens up on your preferred date."}
                      </p>
                    </div>
                    {/* Same fix as the other inline Join button — open
                        the modal, let the parent fill in the time-window
                        there. Sara 2026-12-01. */}
                    <button onClick={() => { setWaitlistError(null); setWaitlistOpen(true) }}
                      disabled={waitlistSubmitting || !(booking.phone || (family as any)?.phone)}
                      title={!(booking.phone || (family as any)?.phone) ? 'Add a phone number to your profile before joining the waitlist' : undefined}
                      className="mt-auto w-full py-2.5 bg-[#EF9F27] text-white rounded-xl text-[13px] font-semibold hover:bg-[#BA7517] transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
                      {isCmaVisit && cmaProvidersForZone.length === 0
                        ? 'Join the in-person waitlist'
                        : 'Join the waitlist'}
                    </button>
                    {!(booking.phone || (family as any)?.phone) && (
                      <p className="mt-2 text-[12px] text-[#633806] leading-relaxed">
                        You need a mobile phone number on your family profile before you can join the waitlist. <Link to="/family/dashboard" className="underline font-medium">Add one on your dashboard</Link> and come back.
                      </p>
                    )}
                  </div>
                )}

                {/* Mirror panel: parent picked CMA+tele but no CMA has
                    hours on this date → offer the in-person sick visit
                    alternative with the MD/NP that IS available. If
                    neither CMA nor MD/NP is available, both panels sit
                    dark and the family only sees the waitlist. Sara 2026-10-06. */}
                {isCmaVisit && mdSickFallbackResult && (
                  <div className="flex-1 bg-[#EEEDFE] border border-[#AFA9EC] rounded-xl p-4 flex flex-col gap-3">
                    <div>
                      <p className="text-[13px] font-semibold text-[#3C3489]">In-person sick visit</p>
                      <p className="text-[12px] text-[#1A1A2E] mt-1 leading-relaxed">
                        Our provider comes to you for an in-person visit — same at-home convenience, with the exam done directly by the clinician.
                      </p>
                      <p className="text-[12px] text-[#1A1A2E] mt-2">
                        <strong>{mdSickFallbackResult.name}</strong> available at <strong>{mdSickFallbackResult.firstSlot}</strong>.
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        const result = mdSickFallbackResult
                        if (!result) return
                        setMdSickFallbackResult(null)
                        setBooking(b => ({ ...b, visitType: 'In-home sick visit', provider: result.name, time: result.firstSlot }))
                        loadBookedTimes(result.name, booking.date)
                      }}
                      className="mt-auto w-full py-2.5 bg-[#3C3489] text-white rounded-xl text-[13px] font-semibold hover:bg-[#2a2560] transition-colors">
                      Switch to in-person
                    </button>
                  </div>
                )}

                {!isCmaVisit && cmaProvidersForZone.length > 0 && !isIvFluids && (
                  <div className={`${cmaOnlyZone ? 'w-full' : 'flex-1'} bg-[#E6F1FB] border border-[#A3C4E8] rounded-xl p-4 flex flex-col gap-3`}>
                    <div>
                      <p className="text-[13px] font-semibold text-[#0C447C]">CMA + telemedicine visit</p>
                      <p className="text-[12px] text-[#1A3560] mt-1 leading-relaxed">
                        {cmaOnlyZone
                          ? 'This area is served by our CMA + telemedicine model. One of our in-home techs comes to you for diagnostics (ear exam, strep, urine, flu/COVID testing) while our provider sees you virtually.'
                          : 'One of our in-home techs comes to you for diagnostics (ear exam, strep, urine, flu/COVID testing) while our provider sees you virtually.'}
                      </p>
                      <div className="mt-2 bg-[#FFF8EC] border border-[#F0C97A] rounded-lg px-3 py-2">
                        <p className="text-[11px] text-[#7A4A00] leading-relaxed">
                          <span className="font-semibold">Please note:</span> Our in-home techs are able to perform strep tests, flu/COVID tests, urine tests (with send-off for urine culture), and digital ear exams with images transmitted to the on-call provider. They are <span className="font-semibold">not</span> able to assess respiratory issues or order other lab or radiology tests.
                        </p>
                      </div>
                      {cmaAvailResult && (
                        <p className="text-[12px] text-[#1A3560] mt-1">
                          <strong>{cmaAvailResult.name}</strong> available at <strong>{cmaAvailResult.firstSlot}</strong>.
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => {
                        const result = cmaAvailResult
                        setCmaAvailResult(null)
                        if (result) {
                          setBooking(b => ({ ...b, visitType: cmaVisitTypeKey, provider: result.name, time: result.firstSlot }))
                          loadBookedTimes(result.name, booking.date)
                        } else {
                          setBooking(b => ({ ...b, visitType: cmaVisitTypeKey, provider: '' }))
                        }
                      }}
                      className="mt-auto w-full py-2.5 bg-[#0C447C] text-white rounded-xl text-[13px] font-semibold hover:bg-[#0a3666] transition-colors">
                      Schedule this option
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <NavButtons
            onBack={() => setStep(isCpr ? STEP_INTAKE : isIvFluids ? STEP_IV : STEP_INTAKE)}
            missingItems={locationMissing()}
            nextDisabled={
              isCpr
                ? (!booking.date || !booking.cprTimeOfDay || !booking.phone || !booking.contactEmail.trim())
                : (!booking.date || !booking.time || !booking.phone || !booking.zone ||
                   waitlistZones.includes(booking.zone) ||
                   zoneProviders.length === 0 ||
                   (!booking.provider && zoneProviders.length > 0) ||
                   (booking.provider === '__first_available__' && !firstAvailResult) ||
                   ((byType[booking.visitType]?.is_in_home ?? true) && (!booking.visitAddress || !booking.city)))
            }
            onNext={() => setStep(STEP_CONFIRM)} />

          {/* Ear-piercing: optional extra set of studs. Shown only when
              the parent picked that visit type and the admin has at
              least one active stud option on file. */}
          {isEarPiercing && studOptions.length > 0 && (
            <div className="mt-6 pt-5 border-t border-[#E8E8E4]">
              <div className="mb-3">
                <div className="font-display text-[16px] font-semibold text-[#1A1A2E]">Want to upgrade your studs?</div>
                <div className="text-[12px] text-[#1A1A2E]/70 mt-0.5">
                  Your appointment already includes medical-grade titanium starter studs. If you'd like to upgrade to a premium pair, pick one below for an additional $60.
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedStudOptionId(null)}
                  className={`relative border-2 rounded-xl p-3 text-left transition-colors ${selectedStudOptionId === null ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] hover:border-[#AFA9EC]'}`}
                >
                  <div className="aspect-square bg-[#FAFAF8] rounded-lg flex items-center justify-center mb-2 text-[11px] text-[#1A1A2E]/50">Keep starter studs</div>
                  <div className="text-[12px] font-medium text-[#1A1A2E]">No upgrade</div>
                  <div className="text-[11px] text-[#1A1A2E]/60">—</div>
                </button>
                {studOptions.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedStudOptionId(s.id)}
                    className={`relative border-2 rounded-xl p-3 text-left transition-colors ${selectedStudOptionId === s.id ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] hover:border-[#AFA9EC]'}`}
                  >
                    <img src={s.photo_url} alt={s.name} className="aspect-square object-cover rounded-lg mb-2 w-full" />
                    <div className="text-[12px] font-medium text-[#1A1A2E]">{s.name}</div>
                    <div className="text-[11px] text-[#1A1A2E]/60">+${Number(s.price).toFixed(0)}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </Step>
      )}

      {/* ── STEP 3: Confirm ── */}
      {step === STEP_CONFIRM && (
        <Step title="Review your appointment" sub="Confirm everything looks correct before submitting.">
          <div className="divide-y divide-[#E8E8E4] mb-5">
            {(isCpr ? [
              ['Visit type', booking.visitType],
              ['Instructor', 'Melissa Jesse'],
              ['Participants', `${booking.participantCount} person${booking.participantCount > 1 ? 's' : ''}`],
              ['Date', format(new Date(booking.date + 'T12:00:00'), 'EEEE, MMMM d, yyyy')],
              // CPR: family picks a fuzzy time-of-day (Melissa sets the
              // real start on approval), so show the preference here
              // rather than booking.time which is empty on CPR.
              ['Time', booking.cprTimeOfDay === 'morning' ? 'Morning (Melissa will confirm exact time)'
                     : booking.cprTimeOfDay === 'afternoon' ? 'Afternoon (Melissa will confirm exact time)'
                     : ''],
              ['Address', booking.visitAddress],
              ...(booking.participantNames ? [['Attendees', booking.participantNames]] : []),
            ] : [
              ['Visit type', booking.visitType],
              ['Children', selectedChildren.map(c => c.display_label).join(' & ')],
              ['Provider', booking.provider === '__first_available__' ? (firstAvailResult?.provider || 'Any available') : (booking.provider || 'Any available')],
              ['Zone', booking.zone],
              ['Date', format(new Date(booking.date + 'T12:00:00'), 'EEEE, MMMM d, yyyy')],
              ['Time', booking.time],
              ...(booking.visitAddress ? [['Address', booking.visitAddress]] : []),
            ]).map(([label, value]) => (
              <div key={label} className="flex justify-between py-3 text-[14px]">
                <span className="text-[#555]">{label}</span>
                <span className="font-medium text-[#1A1A2E] text-right max-w-[55%]">{value}</span>
              </div>
            ))}
            {!isCpr && (byType[booking.visitType]?.has_convenience_fee ?? true) && (
              <div className="flex justify-between py-3 text-[14px]">
                <span className="text-[#555]">Estimated convenience fee</span>
                <span className="font-medium text-[#1A1A2E]">
                  {convFeeLoading ? <span className="text-[#1A1A2E] text-[12px]">Calculating…</span>
                    : convFee ? `$${convFee.fee}`
                    : <span className="text-[#1A1A2E] text-[12px]">Unavailable</span>}
                </span>
              </div>
            )}
          </div>

          {isCpr ? (
            <div className="space-y-3 mb-5">
              <div className="p-3.5 bg-[#FFF4E5] border border-[#F5D5A6] rounded-xl text-[13px] text-[#8A4B00]">
                <strong>Next step:</strong> Melissa Jesse, PNP will review your request and confirm your booking within 24 hours. If she can't accommodate your preferred date or address, she'll reach out to you directly.
              </div>
              <div className="p-3.5 bg-[#FDEDEC] border border-[#F5B7B1] rounded-xl text-[13px] text-[#922B21]">
                <strong>After Melissa confirms:</strong> You'll receive an e-learning link by email. All participants must complete it before class day.
              </div>
              <div className="p-3.5 bg-[#E8F8F5] border border-[#A9DFBF] rounded-xl text-[13px] text-[#1E8449]">
                <strong>Payment (after confirmation):</strong> Venmo <strong>@{VENMO_HANDLE}</strong> — ${booking.participantCount * cprPricePerPerson} total (${booking.participantCount} × ${cprPricePerPerson}). Don't send payment until Melissa confirms.
              </div>
              <div className="p-3.5 bg-[#EBF5FB] border border-[#AED6F1] rounded-xl text-[13px] text-[#1A5276]">
                <strong>Attendee names:</strong> Please email the full names of all attendees to <strong>deeringmel@me.com</strong> so Melissa can prepare completion cards.
              </div>
            </div>
          ) : (
            <>
              {selectedChildren.map(c => {
                const intake = booking.childIntakes[c.id]
                if (!intake?.chiefComplaint) return null
                return (
                  <div key={c.id} className="mb-3 p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg">
                    <div className="text-[12px] font-semibold text-[#555] mb-1">{c.display_label}</div>
                    <div className="text-[13px] text-[#1A1A2E]"><span className="text-[#1A1A2E]">Complaint: </span>{intake.chiefComplaint}</div>
                  </div>
                )
              })}

              {!(family as any)?.referral_source && (
                <div className="mb-4">
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1.5">
                    How did you hear about us? <span className="text-[#1A1A2E] normal-case font-normal">(optional)</span>
                  </label>
                  <input type="text" value={referralSource} onChange={e => setReferralSource(e.target.value)}
                    placeholder="e.g. Google, friend referral, pediatrician..."
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#00B5B8]" />
                </div>
              )}
              <div className="p-3 rounded-lg bg-[#FAEEDA] border border-[#FAC775] text-[12px] text-[#633806] mb-5">
                <strong>Cancellation policy:</strong> Cancellations within 2 hours of your appointment for in-person visits are subject to a $75 fee.
              </div>
              {isIvFluids && (
                <div className="mb-4 p-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-lg text-[13px] space-y-1">
                  <div className="text-[12px] font-semibold text-[#555] uppercase tracking-wider mb-2">IV Fluids screening</div>
                  <div><span className="text-[#1A1A2E]">Symptoms: </span>{booking.ivFluidsIntake.symptoms}</div>
                  <div><span className="text-[#1A1A2E]">Onset: </span>{booking.ivFluidsIntake.symptomOnset}</div>
                  <div><span className="text-[#1A1A2E]">Fluid intake: </span>{booking.ivFluidsIntake.fluidIntake}</div>
                  <div><span className="text-[#1A1A2E]">Vomiting: </span>{booking.ivFluidsIntake.vomiting}</div>
                  <div><span className="text-[#1A1A2E]">Last urination: </span>{booking.ivFluidsIntake.lastUrination}</div>
                  <div><span className="text-[#1A1A2E]">Available times: </span>{booking.ivFluidsIntake.availableTimes}</div>
                </div>
              )}
            </>
          )}
          {needsAgreements && (
            <button onClick={() => setAgreementsAccepted(v => !v)}
              className={`w-full flex items-start gap-3 p-4 rounded-xl border-2 transition-all text-left mb-2 ${agreementsAccepted ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
              <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center mt-0.5 transition-all ${agreementsAccepted ? 'bg-[#7F77DD] border-[#7F77DD]' : 'border-[#D0D0CC]'}`}>
                {agreementsAccepted && <Check size={11} className="text-white" strokeWidth={3} />}
              </div>
              <span className={`text-[13px] leading-relaxed ${agreementsAccepted ? 'text-[#3C3489] font-medium' : 'text-[#555]'}`}>
                By checking, you accept our{' '}
                <span className="underline">Terms of Service</span>, acknowledge that you have read and understood our{' '}
                <span className="underline">Privacy Policy</span>, and consent to receive SMS communications about your appointments and/or waitlist availability from {PRACTICE_NAME}. Message frequency may vary. Message and data rates may apply. Reply HELP for help or STOP to opt-out.{' '}
                <span className="text-[#ff3b30]">*</span>
              </span>
            </button>
          )}

          {needsPaymentPolicy && (
            <div className="mb-2">
              <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-1.5">Payment Policy</div>
              <div className="max-h-48 overflow-y-auto border border-[#E8E8E4] rounded-xl bg-[#FAFAF8] p-4 text-[12px] text-[#555] leading-relaxed mb-3 space-y-3">
                <p className="font-bold text-[#1A1A2E] uppercase">WE NOW REQUIRE ALL FAMILIES TO HAVE AN UPDATED CREDIT CARD SAVED ON FILE, EVEN IF YOU ONLY PLAN ON USING US ONE TIME.</p>
                <p>{PRACTICE_NAME} requires a valid credit card number at the time of the appointment request but no charges will be made to the card at that time. A convenience fee will be charged to this credit card after the visit has been completed. This is a non-covered service, meaning that it is in addition to your copay, and is simply the cost to cover our time and travel to your home. If the provider assigned to your area is unavailable, we are often able to pull other providers from other areas, but there may be an added convenience fee to offset the extra distance/travel time. We will make every effort to accommodate an appointment with a provider in your area to help keep cost down, but please understand the constraints of travel time, particularly during busy times of year.</p>
                <p>If using insurance, we will file the claim for the visit with your insurance company for you, and it often takes the insurance company 90 days to process the claims. Once the claim has been processed, we will email a billing statement to you, to notify you if any portion of the cost of the visit was applied toward your deductible, leaving you responsible for the remaining (or full) amount. We will give you the choice of paying online through Bill Flash. If not paid online through Bill Flash within 2 weeks, your credit card on file will automatically be charged for the amount owed and an itemized receipt will automatically be emailed to you.</p>
                <p>Many employee-sponsored health insurance plans have moved to high-deductible plans, leaving a large burden of the cost to the patient. Knowing whether or not you have met your annual deductible, and knowing your particular plan's policy regarding urgent care visits, will allow you to anticipate what percentage of the cost of a housecall visit you will be responsible for.</p>
                <p>Your credit card information will always be fully protected and encrypted by our off-site, card-processing partner, and not on our computers, as required by industry standards (Payment Card Industry Data Security Standard – PCI-DSS).</p>
                <p>For questions about billing, text or call <strong>704-315-7697</strong>.</p>
              </div>
              <button onClick={() => setPaymentPolicyAccepted(v => !v)}
                className={`w-full flex items-start gap-3 p-4 rounded-xl border-2 transition-all text-left ${paymentPolicyAccepted ? 'border-[#1D9E75] bg-[#E1F5EE]' : 'border-[#E8E8E4] bg-white hover:border-[#7DCFB8]'}`}>
                <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center mt-0.5 transition-all ${paymentPolicyAccepted ? 'bg-[#1D9E75] border-[#1D9E75]' : 'border-[#D0D0CC]'}`}>
                  {paymentPolicyAccepted && <Check size={11} className="text-white" strokeWidth={3} />}
                </div>
                <span className={`text-[13px] leading-relaxed ${paymentPolicyAccepted ? 'text-[#085041] font-medium' : 'text-[#555]'}`}>
                  I have read and understand the payment policy.{' '}
                  <span className="text-[#ff3b30]">*</span>
                </span>
              </button>
            </div>
          )}

          {/* ─── Sibling add-on prompt ──────────────────────────────────
              Only shown when the booking has exactly one child selected AND
              it isn't a CPR class (CPR classes use participantCount, not
              child selection). Nothing writes to the booking from here —
              tapping Yes bounces the parent back to the intake step with
              the existing Add Child / Pick Sibling UI already open, and
              from there the normal booking flow handles duration
              extension + chart creation + household-info inheritance. */}
          {!isCpr && booking.selectedChildIds.length === 1 && (() => {
            const otherChildren = children.filter(c => !booking.selectedChildIds.includes(c.id))
            return (
              <div className="mb-4 border-2 border-[#7F77DD]/30 rounded-xl p-4 bg-[#F6F3EE]">
                <div className="flex items-start gap-2 mb-2">
                  <span className="text-[16px]">👯</span>
                  <div className="flex-1">
                    <div className="font-display text-[15px] font-semibold text-[#1A1A2E]">
                      Is anyone else at home feeling sick?
                    </div>
                    <div className="text-[12px] text-[#1A1A2E]/70 mt-0.5">
                      You can add another child to this visit — same slot, same provider. Your visit length will extend to cover the second patient.
                    </div>
                  </div>
                </div>
                {siblingPromptAccepted !== false ? (
                  <div className="flex flex-wrap gap-2 mt-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSiblingPromptAccepted(true)
                        setSiblingChildCountAtPrompt(booking.selectedChildIds.length)
                        // Preseed the Add Child form with household info
                        // from the primary child (same as the intake-step
                        // "Add another child" button does).
                        const primary = children.find(c => c.id === booking.selectedChildIds[0]) ?? children[0]
                        setNewChild(primary ? emptyChildInheritingFrom(primary) : emptyChild())
                        setAddingChildError('')
                        setAddingChild(true)
                        setStep(STEP_INTAKE)
                      }}
                      className="flex items-center gap-1.5 px-4 py-2 bg-[#7F77DD] text-white text-[13px] font-medium rounded-lg hover:bg-[#6B61C7]"
                    >
                      Yes, add a sibling
                    </button>
                    {otherChildren.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSiblingPromptAccepted(true)
                          setSiblingChildCountAtPrompt(booking.selectedChildIds.length)
                          setStep(STEP_INTAKE)
                        }}
                        className="flex items-center gap-1.5 px-4 py-2 border border-[#7F77DD] text-[#7F77DD] text-[13px] font-medium rounded-lg hover:bg-[#EEEDFE]"
                      >
                        Pick an existing sibling
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSiblingPromptAccepted(false)}
                      className="flex items-center gap-1.5 px-4 py-2 text-[#1A1A2E]/70 text-[13px] font-medium rounded-lg hover:bg-white/60"
                    >
                      No, continue
                    </button>
                  </div>
                ) : (
                  <div className="mt-2 flex items-center gap-2 text-[12px] text-[#1A1A2E]/70">
                    <Check size={12} /> No sibling added — you can still change your mind by tapping
                    {' '}
                    <button type="button" onClick={() => setSiblingPromptAccepted(null)} className="underline">here</button>.
                  </div>
                )}
              </div>
            )
          })()}

          {submitError && (
            <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F] mb-3">{submitError}</div>
          )}
          <NavButtons
            onBack={() => setStep(STEP_LOCATION)}
            nextLabel={isCpr ? 'Submit request' : 'Confirm appointment'}
            loading={submitting}
            nextDisabled={(needsAgreements && !agreementsAccepted) || (needsPaymentPolicy && !paymentPolicyAccepted)}
            missingItems={[
              ...(needsAgreements && !agreementsAccepted ? ['Check the "I agree to the terms above" box'] : []),
              ...(needsPaymentPolicy && !paymentPolicyAccepted ? ['Check the payment policy acknowledgment box'] : []),
            ]}
            onNext={() => { setSubmitError(null); submit() }}
          />
        </Step>
      )}

      {/* ── Waitlist modal ── */}
      {waitlistOpen && (() => {
        const profiledChildren = children.filter(c => c.first_name || c.charm_patient_id)
        const hasProfiles = profiledChildren.length > 0
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={() => setWaitlistOpen(false)} />
            <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 max-h-[90vh] overflow-y-auto">
              <h2 className="font-display text-lg font-medium text-[#1A1A2E] mb-1">Join the waitlist</h2>
              <p className="text-[13px] text-[#555] mb-3 leading-relaxed">
                We'll notify you as soon as we have a provider available in <strong>{booking.zip}</strong>.
              </p>
              <div className="bg-[#FEF3C7] border border-[#FDE68A] rounded-lg px-3 py-2.5 text-[12px] text-[#92400E] leading-relaxed mb-5">
                During busy cold &amp; flu season and around the holidays, waitlist pickups can take longer than usual. If you haven't heard from us within a couple of business hours, please don't delay care — go ahead and make other arrangements. If you do, kindly remove yourself from the waitlist from your <Link to="/family/dashboard" className="font-medium underline" onClick={() => setWaitlistOpen(false)}>dashboard</Link>.
              </div>
              <div className="space-y-4">

                {hasProfiles ? (
                  <>
                    {/* Returning family — simplified form */}
                    {profiledChildren.length > 1 && (
                      <div>
                        <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Which child is this for? <span className="text-[#ff3b30]">*</span></label>
                        <select value={waitlistChildId} onChange={e => setWaitlistChildId(e.target.value)}
                          className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white outline-none focus:border-[#7F77DD]">
                          <option value="">Select a child</option>
                          {profiledChildren.map(c => (
                            <option key={c.id} value={c.id}>{c.display_label}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {profiledChildren.length === 1 && !waitlistChildId && (() => { setTimeout(() => setWaitlistChildId(profiledChildren[0].id), 0); return null })()}

                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit address <span className="text-[#ff3b30]">*</span></label>
                      <input value={waitlistAddress} onChange={e => setWaitlistAddress(e.target.value)}
                        placeholder="123 Main St, City, State"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>

                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Symptoms / chief complaint <span className="text-[#ff3b30]">*</span></label>
                      <textarea value={waitlistComplaint} onChange={e => setWaitlistComplaint(e.target.value)}
                        placeholder="Describe what's going on..."
                        rows={3}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
                    </div>

                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                        Preferred time window <span className="text-[#ff3b30]">*</span>
                      </label>
                      <select value={waitlistTime} onChange={e => setWaitlistTime(e.target.value)}
                        className={`w-full px-3 py-2.5 border rounded-lg text-[14px] font-sans bg-white ${waitlistTime ? 'border-[#E8E8E4]' : 'border-[#ff3b30]'}`}>
                        <option value="" disabled>Choose one…</option>
                        <option>Any time</option>
                        <option>Morning (before noon)</option>
                        <option>Afternoon (noon–5pm)</option>
                        <option>After 5pm</option>
                        <option>Weekdays only</option>
                        <option>Weekends OK</option>
                      </select>
                    </div>

                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Additional notes</label>
                      <textarea value={waitlistNotes} onChange={e => setWaitlistNotes(e.target.value)}
                        placeholder="Anything else we should know..."
                        rows={2}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                  </>
                ) : (
                  <>
                    {/* New family — full form */}
                    <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-widest pt-1">Patient information</div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Patient name <span className="text-[#ff3b30]">*</span></label>
                      <input value={waitlistPatient} onChange={e => setWaitlistPatient(e.target.value)}
                        placeholder="Child's full name"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Date of birth</label>
                      <input type="date" value={waitlistDOB} onChange={e => setWaitlistDOB(e.target.value)}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Contact phone number</label>
                      <input type="tel" value={waitlistPhone} onChange={e => setWaitlistPhone(e.target.value)}
                        placeholder="(704) 555-0000"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Visit address</label>
                      <input value={waitlistAddress} onChange={e => setWaitlistAddress(e.target.value)}
                        placeholder="123 Main St, City, State"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>

                    <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-widest pt-2">Clinical information</div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Symptoms / chief complaint <span className="text-[#ff3b30]">*</span></label>
                      <textarea value={waitlistComplaint} onChange={e => setWaitlistComplaint(e.target.value)}
                        placeholder="Describe what's going on..."
                        rows={2}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Allergies</label>
                      <input value={waitlistAllergies} onChange={e => setWaitlistAllergies(e.target.value)}
                        placeholder="e.g. Penicillin, peanuts — or 'NKDA'"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Current medications</label>
                      <textarea value={waitlistMedications} onChange={e => setWaitlistMedications(e.target.value)}
                        placeholder="List any current medications and doses..."
                        rows={2}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Past medical history</label>
                      <textarea value={waitlistPMH} onChange={e => setWaitlistPMH(e.target.value)}
                        placeholder="Chronic conditions, prior hospitalizations, surgeries..."
                        rows={2}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
                    </div>

                    <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-widest pt-2">Providers & pharmacy</div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Primary care provider</label>
                      <input value={waitlistPCP} onChange={e => setWaitlistPCP(e.target.value)}
                        placeholder="e.g. Dr. Smith, Charlotte Pediatrics, 456 Park Rd, Charlotte, NC 28209"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Preferred pharmacy</label>
                      <input value={waitlistPharmacy} onChange={e => setWaitlistPharmacy(e.target.value)}
                        placeholder="e.g. CVS, 123 Main St, Charlotte, NC 28078"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>

                    <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-widest pt-2">Insurance</div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Insurance provider</label>
                      <input value={waitlistInsurance} onChange={e => setWaitlistInsurance(e.target.value)}
                        placeholder="e.g. Blue Cross Blue Shield"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Member ID</label>
                      <input value={waitlistInsuranceMemberId} onChange={e => setWaitlistInsuranceMemberId(e.target.value)}
                        placeholder="Member / subscriber ID"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Group number</label>
                      <input value={waitlistInsuranceGroupNum} onChange={e => setWaitlistInsuranceGroupNum(e.target.value)}
                        placeholder="Group #"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Subscriber name (if different from patient)</label>
                      <input value={waitlistInsuranceSubscriber} onChange={e => setWaitlistInsuranceSubscriber(e.target.value)}
                        placeholder="Subscriber's full name"
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white" />
                    </div>

                    <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-widest pt-2">Scheduling</div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                        Preferred time window <span className="text-[#ff3b30]">*</span>
                      </label>
                      <select value={waitlistTime} onChange={e => setWaitlistTime(e.target.value)}
                        className={`w-full px-3 py-2.5 border rounded-lg text-[14px] font-sans bg-white ${waitlistTime ? 'border-[#E8E8E4]' : 'border-[#ff3b30]'}`}>
                        <option value="" disabled>Choose one…</option>
                        <option>Any time</option>
                        <option>Morning (before noon)</option>
                        <option>Afternoon (noon–5pm)</option>
                        <option>After 5pm</option>
                        <option>Weekdays only</option>
                        <option>Weekends OK</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Additional notes</label>
                      <textarea value={waitlistNotes} onChange={e => setWaitlistNotes(e.target.value)}
                        placeholder="Anything else we should know..."
                        rows={2}
                        className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none outline-none focus:border-[#7F77DD] bg-white" />
                    </div>
                  </>
                )}

                <div className="flex gap-2 pt-1">
                  <Button variant="secondary" size="sm" className="flex-1" onClick={() => setWaitlistOpen(false)}>Cancel</Button>
                  <Button size="sm" className="flex-1" loading={waitlistSubmitting} disabled={!(booking.phone || (family as any)?.phone)} onClick={submitWaitlist}>
                    Join waitlist
                  </Button>
                </div>
                {waitlistError && (
                  <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">
                    {waitlistError}
                  </div>
                )}
                {!(booking.phone || (family as any)?.phone) && (
                  <p className="text-[12px] text-[#791F1F] leading-relaxed">
                    You need a mobile phone number on your family profile before you can join the waitlist. <Link to="/family/dashboard" className="underline font-medium">Add one on your dashboard</Link> and come back.
                  </p>
                )}
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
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

function PcpAddForm({ name, onNameChange, adding, onAdd, onCancel }: {
  name: string; onNameChange: (v: string) => void
  adding: boolean; onAdd: () => void; onCancel: () => void
}) {
  return (
    <div className="space-y-2">
      <input
        autoFocus
        value={name}
        onChange={e => onNameChange(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') onAdd() }}
        placeholder="Enter practice name"
        className="w-full px-3 py-2.5 border border-[#7F77DD] rounded-lg text-[14px] outline-none focus:ring-2 focus:ring-[#7F77DD]/10 bg-white"
      />
      <div className="flex gap-2">
        <button type="button" onClick={onAdd} disabled={adding || !name.trim()}
          className="flex-1 py-2 bg-[#7F77DD] text-white text-[13px] font-medium rounded-lg hover:bg-[#6B63C9] disabled:opacity-50 transition-colors">
          {adding ? 'Adding…' : 'Add practice'}
        </button>
        <button type="button" onClick={onCancel}
          className="px-4 py-2 text-[13px] text-[#1A1A2E] hover:text-[#555] border border-[#E8E8E4] rounded-lg">
          Back
        </button>
      </div>
    </div>
  )
}

// ─── Child intake form section ─────────────────────────────────────────────────

function ChildIntakeFormSection({ intake, visitType, onChange, onConsentChange, onPhotosChange, onSelfPayChange, onPcpChange }: {
  intake: ChildIntake
  visitType: string
  onChange: (field: keyof ChildIntake, value: string) => void
  onConsentChange: (val: boolean) => void
  onPhotosChange: (photos: string[]) => void
  onSelfPayChange: (val: boolean) => void
  onPcpChange: (pcpId: string | null, pcpNoPcp: boolean) => void
}) {
  const frontRef = useRef<HTMLInputElement>(null)
  const backRef = useRef<HTMLInputElement>(null)
  const photoRefs = [useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null)]
  const [uploading, setUploading] = useState<'front' | 'back' | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [photoUploading, setPhotoUploading] = useState<number | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [pcpList, setPcpList] = useState<any[]>([])
  const [pcpSearch, setPcpSearch] = useState('')
  const [pcpDropdownOpen, setPcpDropdownOpen] = useState(false)
  const [pcpSelectedName, setPcpSelectedName] = useState<string | null>(null)
  const [pcpAdding, setPcpAdding] = useState(false)
  const [pcpAddFormOpen, setPcpAddFormOpen] = useState(false)
  const [pcpAddName, setPcpAddName] = useState('')
  const pcpInputRef = useRef<HTMLInputElement>(null)
  const [pharmacySuggestions, setPharmacySuggestions] = useState<string[]>([])

  useEffect(() => {
    getFamilyPcps().then(list => {
      setPcpList(list)
      if (intake.pcp_id && !pcpSelectedName) {
        const found = list.find((p: any) => p.id === intake.pcp_id)
        if (found) setPcpSelectedName(found.name)
      }
    }).catch(() => {})
    getFamilyPharmacies().then(setPharmacySuggestions).catch(() => {})
  }, [])

  const filteredPcps = pcpSearch.trim()
    ? pcpList.filter(p =>
        p.name.toLowerCase().includes(pcpSearch.toLowerCase()) ||
        (p.aliases || []).some((a: string) => a.toLowerCase().includes(pcpSearch.toLowerCase()))
      )
    : pcpList

  async function uploadVisitPhoto(file: File, slot: number) {
    setPhotoUploading(slot)
    setPhotoError(null)
    try {
      const token = await getFamilyAccessToken()
      const data = await compressToJpeg(file)
      const filename = `visit-photos/${intake.childId || 'unknown'}/${Date.now()}-${slot}.jpg`
      const res = await fetch('/api/upload-insurance-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ data, filename }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Upload failed')
      const next = [...(intake.textVisitPhotos || [])]
      next[slot] = json.url
      onPhotosChange(next)
    } catch (e: any) {
      setPhotoError(e?.message || 'Upload failed')
    } finally {
      setPhotoUploading(null)
    }
  }

  async function uploadCard(file: File, side: 'front' | 'back') {
    setUploading(side)
    setUploadError(null)
    try {
      const token = await getFamilyAccessToken()
      const data = await compressToJpeg(file)
      const filename = `insurance-cards/${intake.childId || 'unknown'}/${side}-${Date.now()}.jpg`
      const res = await fetch('/api/upload-insurance-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ data, filename }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Upload failed')
      onChange(side === 'front' ? 'insuranceCardFrontUrl' : 'insuranceCardBackUrl', json.url)
    } catch (e: any) {
      setUploadError(e?.message || 'Upload failed')
    } finally {
      setUploading(null)
    }
  }

  return (
    <div className="space-y-5">

      {/* Profile section — always rendered (see
         feedback_all_patient_info_required_and_displayed.md).
         Previously hidden whenever `hasProfile` was true, which
         silently blocked bookings for kids whose record had *some*
         data but was missing any of the 15+ fields step2Valid()
         requires. Parents saw NO form and NO way to fill in what
         was missing, only a disabled Continue button. */}
      {(
        <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
          <div className="flex items-center gap-2 mb-3">
            <User size={14} className="text-[#7F77DD]" />
            <p className="text-[12px] font-semibold text-[#1A1A2E] uppercase tracking-wider">Child's profile</p>
            <span className="text-[11px] text-[#1A1A2E]">— saved for future visits</span>
          </div>

          {/* Name + DOB */}
          <div className="grid grid-cols-2 gap-3 mb-3">
            <Input label="Given first name" placeholder="Emma" required value={intake.firstName} onChange={e => onChange('firstName', e.target.value)} />
            <Input label="Last name" placeholder="Smith" required value={intake.lastName} onChange={e => onChange('lastName', e.target.value)} />
          </div>
          <div className="mb-3">
            <Input label="Nickname (optional)" placeholder="What they go by" value={intake.nickname || ''} onChange={e => onChange('nickname', e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3 mb-4">
            <Input label="Date of birth" type="date" required value={intake.dateOfBirth} onChange={e => onChange('dateOfBirth', e.target.value)} />
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Sex <span className="text-[#ff3b30]">*</span></label>
              <select value={intake.gender} onChange={e => onChange('gender', e.target.value)}
                className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white focus:border-[#7F77DD] outline-none">
                <option value="">Select</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Unknown">Prefer not to say</option>
              </select>
            </div>
          </div>

          {/* Insurance */}
          <div className="border-t border-[#E8E8E4] pt-4 mt-1">
            <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-3">Insurance</p>

            {/* Self-pay toggle */}
            <button
              type="button"
              onClick={() => onSelfPayChange(!intake.selfPay)}
              className={`w-full flex items-start gap-3 p-3.5 rounded-xl border-2 transition-all text-left mb-3 ${intake.selfPay ? 'border-[#1D9E75] bg-[#E1F5EE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}
            >
              <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center mt-0.5 transition-all ${intake.selfPay ? 'bg-[#1D9E75] border-[#1D9E75]' : 'border-[#D0D0CC]'}`}>
                {intake.selfPay && <Check size={11} className="text-white" strokeWidth={3} />}
              </div>
              <div>
                <span className={`text-[13px] font-medium block ${intake.selfPay ? 'text-[#085041]' : 'text-[#333]'}`}>
                  We are self-pay
                </span>
                <span className="text-[12px] text-[#1A1A2E]">No insurance — card photos and insurance info are not required</span>
              </div>
            </button>

            {!intake.selfPay && (
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                    Insurance provider <span className="text-[#ff3b30]">*</span>
                  </label>
                  <select
                    value={INSURANCE_PROVIDERS.includes(intake.insuranceProvider as any) ? intake.insuranceProvider : (intake.insuranceProvider ? '__other__' : '')}
                    onChange={e => {
                      const v = e.target.value
                      if (v === '__other__') { onChange('insuranceProvider', '') }
                      else { onChange('insuranceProvider', v) }
                    }}
                    required
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white focus:border-[#7F77DD] outline-none"
                  >
                    <option value="">— Choose insurance —</option>
                    {INSURANCE_PROVIDERS.map(p => <option key={p} value={p}>{p}</option>)}
                    <option value="__other__">Other (type below)</option>
                  </select>
                  {(intake.insuranceProvider && !INSURANCE_PROVIDERS.includes(intake.insuranceProvider as any)) && (
                    <input
                      type="text"
                      placeholder="Type the insurance company name"
                      value={intake.insuranceProvider}
                      onChange={e => onChange('insuranceProvider', e.target.value)}
                      className="mt-2 w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#7F77DD]"
                    />
                  )}
                </div>
                <Input label="Member ID" placeholder="ABC123456789" required value={intake.insuranceMemberId} onChange={e => onChange('insuranceMemberId', e.target.value)} />
                <Input label="Group number" placeholder="GRP001" required value={intake.insuranceGroupNumber} onChange={e => onChange('insuranceGroupNumber', e.target.value)} />
                <Input label="Subscriber name" placeholder="Jennifer Smith" required value={intake.insuranceSubscriberName} onChange={e => onChange('insuranceSubscriberName', e.target.value)} />
                <Input label="Subscriber date of birth" type="date" required value={intake.insuranceSubscriberDob} onChange={e => onChange('insuranceSubscriberDob', e.target.value)} />
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Subscriber sex <span className="text-[#ff3b30]">*</span></label>
                  <select value={intake.insuranceSubscriberGender} onChange={e => onChange('insuranceSubscriberGender', e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white focus:border-[#7F77DD] outline-none">
                    <option value="">Select</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Subscriber relationship to patient <span className="text-[#ff3b30]">*</span></label>
                  <select value={intake.insuranceSubscriberRelationship || ''} onChange={e => onChange('insuranceSubscriberRelationship', e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white focus:border-[#7F77DD] outline-none">
                    <option value="">Select</option>
                    <option value="Self">Self</option>
                    <option value="Spouse">Spouse</option>
                    <option value="Child">Child</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Medical background */}
          <div className="border-t border-[#E8E8E4] pt-4 mt-4">
            <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-3">Medical background</p>
            <div className="space-y-3">
              <Input label="Drug & food allergies" placeholder="e.g. Penicillin, peanuts — or NKDA" required value={intake.allergies} onChange={e => onChange('allergies', e.target.value)} />
              <Input label="Current medications" placeholder="e.g. Zyrtec 5mg daily — or None" required value={intake.currentMedications} onChange={e => onChange('currentMedications', e.target.value)} />
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Medical history <span className="text-[#ff3b30]">*</span></label>
                <textarea value={intake.medicalHistory} onChange={e => onChange('medicalHistory', e.target.value)}
                  placeholder="Chronic conditions, past surgeries, hospitalizations, significant health history — or None"
                  rows={3}
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none bg-white" />
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Preferred pharmacy — include full address <span className="text-[#ff3b30]">*</span></label>
                <input list="pharmacy-suggestions" value={intake.preferredPharmacy}
                  onChange={e => onChange('preferredPharmacy', e.target.value)}
                  placeholder="e.g. CVS, 123 Main St, Charlotte, NC 28078"
                  className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 bg-white" />
                <datalist id="pharmacy-suggestions">
                  {pharmacySuggestions.map(s => <option key={s} value={s} />)}
                </datalist>
              </div>
              <div>
                <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Primary care physician <span className="text-[#ff3b30]">*</span></label>
                {intake.pcp_id ? (
                  <div className="flex items-center justify-between px-3 py-2.5 border border-[#1D9E75] bg-[#E1F5EE] rounded-lg">
                    <span className="text-[13px] text-[#085041] font-medium">{pcpSelectedName}</span>
                    <button type="button" onClick={() => { onPcpChange(null, false); setPcpSelectedName(null); setPcpSearch('') }} className="text-[#1A1A2E] hover:text-[#333]"><X size={14} /></button>
                  </div>
                ) : intake.pcpNoPcp ? (
                  <div className="flex items-center justify-between px-3 py-2.5 border border-[#E8E8E4] bg-[#FAFAF8] rounded-lg">
                    <span className="text-[13px] text-[#1A1A2E] italic">No PCP</span>
                    <button type="button" onClick={() => onPcpChange(null, false)} className="text-[#1A1A2E] hover:text-[#333] text-[11px]">Change</button>
                  </div>
                ) : pcpAddFormOpen ? (
                  <PcpAddForm name={pcpAddName} onNameChange={setPcpAddName} adding={pcpAdding}
                    onAdd={async () => {
                      if (!pcpAddName.trim()) return
                      setPcpAdding(true)
                      try {
                        const newPcp = await familyAddPcp(pcpAddName.trim())
                        setPcpList(prev => [...prev, newPcp])
                        onPcpChange(newPcp.id, false)
                        setPcpSelectedName(newPcp.name)
                        setPcpAddFormOpen(false)
                        setPcpAddName('')
                      } catch {} finally { setPcpAdding(false) }
                    }}
                    onCancel={() => { setPcpAddFormOpen(false); setPcpDropdownOpen(true) }} />
                ) : (
                  <div className="relative">
                    <input
                      ref={pcpInputRef}
                      value={pcpSearch}
                      onChange={e => { setPcpSearch(e.target.value); setPcpDropdownOpen(true) }}
                      onFocus={() => setPcpDropdownOpen(true)}
                      placeholder="Search by practice name…"
                      className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 bg-white"
                    />
                    {pcpDropdownOpen && (
                      <div className="absolute z-20 w-full mt-1 bg-white border border-[#E8E8E4] rounded-xl shadow-lg max-h-48 overflow-y-auto">
                        {filteredPcps.map(p => (
                          <button key={p.id} type="button" onMouseDown={e => e.preventDefault()}
                            onClick={() => { onPcpChange(p.id, false); setPcpSelectedName(p.name); setPcpSearch(''); setPcpDropdownOpen(false) }}
                            className="w-full text-left px-3 py-2.5 text-[13px] hover:bg-[#F5F4FF] border-b border-[#F0F0EE] last:border-0">
                            <div className="font-medium text-[#1A1A2E]">{p.name}</div>
                            {p.fax_number && <div className="text-[11px] text-[#1A1A2E]">Fax: {p.fax_number}</div>}
                          </button>
                        ))}
                        <button type="button" onMouseDown={e => e.preventDefault()}
                          onClick={async () => {
                            if (!pcpSearch.trim()) {
                              setPcpAddName('')
                              setPcpAddFormOpen(true)
                              setPcpDropdownOpen(false)
                              return
                            }
                            setPcpAdding(true)
                            try {
                              const newPcp = await familyAddPcp(pcpSearch.trim())
                              setPcpList(prev => [...prev, newPcp])
                              onPcpChange(newPcp.id, false)
                              setPcpSelectedName(newPcp.name)
                              setPcpSearch('')
                              setPcpDropdownOpen(false)
                            } catch {} finally { setPcpAdding(false) }
                          }}
                          className="w-full text-left px-3 py-2.5 text-[13px] text-[#7F77DD] font-medium hover:bg-[#F5F4FF] border-t border-[#E8E8E4]">
                          {pcpAdding ? 'Adding…' : pcpSearch.trim() ? `+ Add "${pcpSearch.trim()}"` : '+ Add a new practice'}
                        </button>
                        <button type="button" onMouseDown={e => e.preventDefault()}
                          onClick={() => { onPcpChange(null, true); setPcpDropdownOpen(false) }}
                          className="w-full text-left px-3 py-2.5 text-[13px] text-[#1A1A2E] hover:bg-[#F5F4FF] italic border-t border-[#E8E8E4]">
                          My child does not currently have a PCP
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Vaccination status */}
          <div className="border-t border-[#E8E8E4] pt-4 mt-4">
            <p className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-3">Vaccination status <span className="text-[#ff3b30]">*</span></p>
            <div className="space-y-2">
              {VAX_OPTIONS.map(v => (
                <button key={v.value} onClick={() => onChange('vaccinationStatus', v.value)}
                  className={`w-full flex items-center gap-3 p-3 rounded-lg border-2 transition-all text-left ${intake.vaccinationStatus === v.value ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
                  <div className={`w-4 h-4 rounded-full border-2 flex-shrink-0 transition-all ${intake.vaccinationStatus === v.value ? 'border-[#7F77DD] bg-[#7F77DD]' : 'border-[#D0D0CC]'}`}>
                    {intake.vaccinationStatus === v.value && <div className="w-1.5 h-1.5 rounded-full bg-white m-auto mt-[2px]" />}
                  </div>
                  <div>
                    <div className="text-[13px] font-medium text-[#1A1A2E]">{v.label}</div>
                    <div className="text-[11px] text-[#555]">{v.desc}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Profile on file */}
      {intake.hasProfile && (
        <div className="p-3 bg-[#E1F5EE] border border-[#5DCAA5] rounded-lg flex items-center gap-2 text-[13px] text-[#085041]">
          <Check size={14} />
          <span><strong>{intake.displayLabel}'s</strong> profile is on file — just tell us what's going on today.</span>
        </div>
      )}


      {/* Pharmacy — shown for existing patients missing it */}
      {intake.hasProfile && !intake.preferredPharmacy && (
        <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
          <p className="text-[12px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Preferred pharmacy</p>
          <input list="pharmacy-suggestions" value={intake.preferredPharmacy}
            onChange={e => onChange('preferredPharmacy', e.target.value)}
            placeholder="e.g. CVS, 123 Main St, Charlotte, NC 28078"
            className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 bg-white" />
          <datalist id="pharmacy-suggestions">
            {pharmacySuggestions.map(s => <option key={s} value={s} />)}
          </datalist>
        </div>
      )}

      {/* PCP picker — shown for existing patients with no PCP linked */}
      {intake.hasProfile && !intake.pcp_id && !intake.pcpNoPcp && (
        <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
          <p className="text-[12px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">Primary care physician</p>
          {pcpAddFormOpen ? (
            <PcpAddForm name={pcpAddName} onNameChange={setPcpAddName} adding={pcpAdding}
              onAdd={async () => {
                if (!pcpAddName.trim()) return
                setPcpAdding(true)
                try {
                  const newPcp = await familyAddPcp(pcpAddName.trim())
                  setPcpList(prev => [...prev, newPcp])
                  onPcpChange(newPcp.id, false)
                  setPcpSelectedName(newPcp.name)
                  setPcpAddFormOpen(false)
                  setPcpAddName('')
                } catch {} finally { setPcpAdding(false) }
              }}
              onCancel={() => { setPcpAddFormOpen(false); setPcpDropdownOpen(true) }} />
          ) : (
          <div className="relative">
            <input
              value={pcpSearch}
              onChange={e => { setPcpSearch(e.target.value); setPcpDropdownOpen(true) }}
              onFocus={() => setPcpDropdownOpen(true)}
              placeholder="Search by practice name…"
              className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 bg-white"
            />
            {pcpDropdownOpen && (
              <div className="absolute z-20 w-full mt-1 bg-white border border-[#E8E8E4] rounded-xl shadow-lg max-h-48 overflow-y-auto">
                {filteredPcps.map(p => (
                  <button key={p.id} type="button" onMouseDown={e => e.preventDefault()}
                    onClick={() => { onPcpChange(p.id, false); setPcpSelectedName(p.name); setPcpSearch(''); setPcpDropdownOpen(false) }}
                    className="w-full text-left px-3 py-2.5 text-[13px] hover:bg-[#F5F4FF] border-b border-[#F0F0EE] last:border-0">
                    <div className="font-medium text-[#1A1A2E]">{p.name}</div>
                    {p.fax_number && <div className="text-[11px] text-[#1A1A2E]">Fax: {p.fax_number}</div>}
                  </button>
                ))}
                <button type="button" onMouseDown={e => e.preventDefault()}
                  onClick={async () => {
                    if (!pcpSearch.trim()) {
                      setPcpAddName('')
                      setPcpAddFormOpen(true)
                      setPcpDropdownOpen(false)
                      return
                    }
                    setPcpAdding(true)
                    try {
                      const newPcp = await familyAddPcp(pcpSearch.trim())
                      setPcpList(prev => [...prev, newPcp])
                      onPcpChange(newPcp.id, false)
                      setPcpSelectedName(newPcp.name)
                      setPcpSearch('')
                      setPcpDropdownOpen(false)
                    } catch {} finally { setPcpAdding(false) }
                  }}
                  className="w-full text-left px-3 py-2.5 text-[13px] text-[#7F77DD] font-medium hover:bg-[#F5F4FF] border-t border-[#E8E8E4]">
                  {pcpAdding ? 'Adding…' : pcpSearch.trim() ? `+ Add "${pcpSearch.trim()}"` : '+ Add a new practice'}
                </button>
                <button type="button" onMouseDown={e => e.preventDefault()}
                  onClick={() => { onPcpChange(null, true); setPcpDropdownOpen(false) }}
                  className="w-full text-left px-3 py-2.5 text-[13px] text-[#1A1A2E] hover:bg-[#F5F4FF] italic border-t border-[#E8E8E4]">
                  My child does not currently have a PCP
                </button>
              </div>
            )}
          </div>
          )}
        </div>
      )}
      {intake.hasProfile && intake.pcp_id && (
        <div className="flex items-center justify-between px-3 py-2.5 border border-[#1D9E75] bg-[#E1F5EE] rounded-lg">
          <span className="text-[13px] text-[#085041] font-medium">PCP: {pcpSelectedName}</span>
          <button type="button" onClick={() => { onPcpChange(null, false); setPcpSelectedName(null); setPcpSearch('') }} className="text-[#1A1A2E] hover:text-[#333]"><X size={14} /></button>
        </div>
      )}

      {/* Symptoms — every visit */}
      <div className="border border-[#E8E8E4] rounded-xl p-4">
        <p className="text-[12px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-3">
          Today's visit — {intake.displayLabel}
        </p>
        <div className="space-y-3">
          <div>
            <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
              Chief complaint / symptoms <span className="text-[#ff3b30]">*</span>
            </label>
            <textarea value={intake.chiefComplaint} onChange={e => onChange('chiefComplaint', e.target.value)}
              placeholder="Describe what's going on — e.g. fever of 102°F since yesterday morning, ear pain on the right side, fussy and not eating..."
              rows={3}
              className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none bg-white" />
          </div>
          <div>
            <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">Anything else we should know?</label>
            <textarea value={intake.additionalInfo} onChange={e => onChange('additionalInfo', e.target.value)}
              placeholder="Recent exposures, medications tried at home, relevant history..."
              rows={2}
              className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans resize-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 outline-none bg-white" />
          </div>

          {/* Photo upload — text visits only, up to 2 photos */}
          {visitType === 'Text visit' && (
            <div>
              <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">
                Photos <span className="normal-case font-normal text-[#1A1A2E]">optional — up to 2 (e.g. rash, wound)</span>
              </label>
              <div className="grid grid-cols-2 gap-3">
                {[0, 1].map(slot => {
                  const url = (intake.textVisitPhotos || [])[slot]
                  return (
                    <div key={slot}>
                      <input ref={photoRefs[slot]} type="file" accept="image/*" className="hidden"
                        onChange={e => { if (e.target.files?.[0]) uploadVisitPhoto(e.target.files[0], slot) }} />
                      {url ? (
                        <div className="relative rounded-lg overflow-hidden border border-[#E8E8E4] aspect-square">
                          <img src={url} alt={`Photo ${slot + 1}`} className="w-full h-full object-cover" />
                          <button
                            onClick={() => { const next = [...(intake.textVisitPhotos || [])]; next[slot] = ''; onPhotosChange(next) }}
                            className="absolute top-1 right-1 w-6 h-6 bg-black/50 rounded-full flex items-center justify-center hover:bg-black/70 transition-colors">
                            <X size={12} className="text-white" />
                          </button>
                        </div>
                      ) : (
                        <button onClick={() => photoRefs[slot].current?.click()}
                          disabled={photoUploading === slot}
                          className="w-full aspect-square border-2 border-dashed border-[#E8E8E4] rounded-lg flex flex-col items-center justify-center gap-1 hover:border-[#AFA9EC] transition-colors bg-white disabled:opacity-50">
                          {photoUploading === slot
                            ? <span className="text-[12px] text-[#1A1A2E]">Uploading…</span>
                            : <>
                                <Camera size={20} className="text-[#D0D0CC]" />
                                <span className="text-[11px] text-[#1A1A2E]">Add photo</span>
                              </>}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              {photoError && <p className="text-[11px] text-[#DC2626] mt-1">{photoError}</p>}
            </div>
          )}

          {/* Insurance card upload — always shown when not self-pay.
             Label switches from "on file — tap to update" (cardOnFile
             true) to "*" required (no cards on file, since
             step2Valid requires cards for any non-self-pay booking).
             Previously hidden for returning patients without cards on
             file, which silently blocked step2Valid with no visible
             upload UI. */}
          {!intake.selfPay && <div>
            <p className="text-[11px] font-medium text-[#555] uppercase tracking-wider mb-2">
              Insurance card photos — front & back{' '}
              {intake.cardOnFile
                ? <span className="normal-case font-normal text-[#1D9E75]">on file — tap to update</span>
                : <span className="text-[#ff3b30]">*</span>}
            </p>
            <div className="grid grid-cols-2 gap-3">
              {(['front', 'back'] as const).map(side => {
                const url = side === 'front' ? intake.insuranceCardFrontUrl : intake.insuranceCardBackUrl
                const ref = side === 'front' ? frontRef : backRef
                return (
                  <div key={side}>
                    <input ref={ref} type="file" accept="image/*" className="hidden"
                      onChange={e => { if (e.target.files?.[0]) uploadCard(e.target.files[0], side) }} />
                    {url ? (
                      <div className="relative rounded-lg overflow-hidden border border-[#E8E8E4] aspect-[1.6/1]">
                        <img src={url} alt={`Insurance card ${side}`} className="w-full h-full object-cover" />
                        <button onClick={() => onChange(side === 'front' ? 'insuranceCardFrontUrl' : 'insuranceCardBackUrl', '')}
                          className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/50 flex items-center justify-center text-white hover:bg-black/70">
                          <X size={12} />
                        </button>
                        <div className="absolute bottom-0 left-0 right-0 bg-black/40 text-white text-[10px] text-center py-1 capitalize">{side}</div>
                      </div>
                    ) : (
                      <button onClick={() => ref.current?.click()}
                        className="w-full aspect-[1.6/1] border-2 border-dashed border-[#E8E8E4] rounded-lg flex flex-col items-center justify-center gap-1.5 hover:border-[#7F77DD] hover:bg-[#FAFAF8] transition-all text-[#1A1A2E] hover:text-[#7F77DD]">
                        {uploading === side ? (
                          <div className="text-[12px]">Uploading...</div>
                        ) : (
                          <>
                            <Upload size={16} />
                            <div className="text-[12px] font-medium capitalize">{side} of card</div>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            {uploadError && (
              <p className="text-[12px] text-[#791F1F] mt-2">{uploadError}</p>
            )}
          </div>}

          {/* PHI sharing consent — always shown. Pre-checked from
             child.phi_sharing_consent if previously consented. Was
             hidden for returning patients via `!intake.hasProfile`
             which silently blocked step2Valid() because the required
             field could never be set. */}
          {(
            <div className="border-t border-[#E8E8E4] pt-4 mt-1">
              <p className="text-[11px] font-medium text-[#555] uppercase tracking-wider mb-2">PHI sharing consent <span className="text-[#ff3b30]">*</span></p>
              <button
                type="button"
                onClick={() => onConsentChange(!intake.phiSharingConsent)}
                className={`w-full flex items-start gap-3 p-4 rounded-xl border-2 transition-all text-left ${intake.phiSharingConsent ? 'border-[#1D9E75] bg-[#E1F5EE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}
              >
                <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center mt-0.5 transition-all ${intake.phiSharingConsent ? 'bg-[#1D9E75] border-[#1D9E75]' : 'border-[#D0D0CC]'}`}>
                  {intake.phiSharingConsent && <Check size={11} className="text-white" strokeWidth={3} />}
                </div>
                <span className={`text-[13px] leading-relaxed ${intake.phiSharingConsent ? 'text-[#085041] font-medium' : 'text-[#555]'}`}>
                  I give {PRACTICE_NAME} permission to share this patient's health information with other doctors and providers involved in the patient's care.
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

// ─── IV fluids helpers ────────────────────────────────────────────────────────

function IvQ({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[13px] font-semibold text-[#1A1A2E] block mb-2 leading-snug">{label}</label>
      {children}
    </div>
  )
}

function IvRadios({ field, options, iv, set }: {
  field: keyof IvFluidsIntake
  options: string[]
  iv: IvFluidsIntake
  set: (partial: Partial<IvFluidsIntake>) => void
}) {
  return (
    <div className="space-y-1.5">
      {options.map(opt => (
        <button key={opt} onClick={() => set({ [field]: opt })}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border-2 transition-all text-left
            ${iv[field] === opt ? 'border-[#7F77DD] bg-[#EEEDFE]' : 'border-[#E8E8E4] bg-white hover:border-[#AFA9EC]'}`}>
          <div className={`w-4 h-4 rounded-full border-2 flex-shrink-0 transition-all flex items-center justify-center
            ${iv[field] === opt ? 'border-[#7F77DD] bg-[#7F77DD]' : 'border-[#D0D0CC]'}`}>
            {iv[field] === opt && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
          </div>
          <span className={`text-[13px] ${iv[field] === opt ? 'font-medium text-[#3C3489]' : 'text-[#1A1A2E]'}`}>{opt}</span>
        </button>
      ))}
    </div>
  )
}

// ─── Progress bar ─────────────────────────────────────────────────────────────

function ProgressBar({ step, steps }: { step: number; steps: string[] }) {
  return (
    <div className="flex items-center mb-8">
      {steps.map((label, i) => (
        <div key={i} className="flex items-center flex-1 last:flex-none">
          <div className="flex items-center gap-1.5">
            <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-semibold transition-all ${i < step ? 'bg-[#1D9E75] text-white' : i === step ? 'bg-[#7F77DD] text-white' : 'bg-white border border-[#D0D0CC] text-[#1A1A2E]'}`}>
              {i < step ? <Check size={11} strokeWidth={3} /> : i + 1}
            </div>
            <span className={`text-[11px] hidden sm:block ${i === step ? 'font-medium text-[#1A1A2E]' : i < step ? 'text-[#1D9E75]' : 'text-[#1A1A2E]'}`}>{label}</span>
          </div>
          {i < steps.length - 1 && <div className={`flex-1 h-px mx-2 ${i < step ? 'bg-[#1D9E75]' : 'bg-[#E8E8E4]'}`} />}
        </div>
      ))}
    </div>
  )
}

function Step({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="bg-white border border-[#E8E8E4] rounded-xl p-6 shadow-sm">
      <h2 className="font-display text-xl font-medium text-[#1A1A2E] mb-1">{title}</h2>
      <p className="text-[13px] text-[#555] mb-5 leading-relaxed">{sub}</p>
      {children}
    </div>
  )
}

function NavButtons({ onBack, onNext, nextDisabled = false, nextLabel = 'Continue', loading = false, missingItems }: {
  onBack?: () => void
  onNext: () => void
  nextDisabled?: boolean
  nextLabel?: string
  loading?: boolean
  // Plain-English list of what the parent still needs to fill in
  // before the button becomes clickable. Renders as a yellow
  // "Still needed" box under the button so the parent knows exactly
  // what's blocking them — no more silent-disabled trap. Sara 2026-09-25.
  missingItems?: string[]
}) {
  const showMissing = nextDisabled && missingItems && missingItems.length > 0
  return (
    <div className="mt-6 pt-5 border-t border-[#E8E8E4]">
      <div className="flex items-center gap-3">
        {onBack && (
          <button onClick={onBack} className="flex items-center gap-1.5 text-[13px] text-[#555] hover:text-[#1A1A2E]">
            <ChevronLeft size={15} /> Back
          </button>
        )}
        <div className="ml-auto">
          <Button onClick={onNext} disabled={nextDisabled} loading={loading}>{nextLabel}</Button>
        </div>
      </div>
      {showMissing && (
        <div className="mt-3 bg-[#FAEEDA] border border-[#EFC98A] rounded-lg p-3">
          <div className="text-[12px] font-semibold text-[#633806] mb-1">Still needed before you can continue:</div>
          <ul className="list-disc list-inside space-y-0.5 text-[12px] text-[#633806]">
            {missingItems!.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
