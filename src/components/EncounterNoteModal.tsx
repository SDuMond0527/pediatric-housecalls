import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X, Search, UserRound, Camera, Trash2, BookmarkPlus, ChevronDown, FlaskConical, Pencil, Droplet, TestTube, Star, Plus, CheckCircle2, AlertTriangle, FileText, Download } from 'lucide-react'
import { DictationMic, appendDictation } from './DictationMic'
import { AgentChat } from './AgentChat'
import { RnIvOrderModal, type RnIvOrderContext } from './RnIvOrderModal'
import { CmaOrderModal, type CmaOrderContext } from './CmaOrderModal'
import { formatApiDate } from '../lib/dateUtils'
import { filterBlockedIcdResults } from '../lib/icd10Blocklist'
import { Button } from './ui/Button'
import { getEncounterNote, createEncounterNote, updateEncounterNote, getVitals, saveVitals, searchChildren, getFeeSchedule, uploadNotePhoto, uploadNoteFile, getChildrenByIds, getNoteTemplates, createNoteTemplate, updateNoteTemplate, deleteNoteTemplate, getDoseSpotSSO, logAudit, draftEncounterNote, coSignEncounterNote, undoCoSignEncounterNote, getChronicProblems, addChronicProblem, resolveChronicProblem, providerGenerateSchoolNote, downloadEncounterNoteHtml, getSupplies, type ChronicProblem } from '../lib/api'
import { useAuth } from '../contexts/AuthContext'
import { FlagGate, useSettings } from '../contexts/PracticeSettingsContext'
import type { Appointment } from '../types'

const NOTE_TYPES = [
  'In-home sick visit',
  'Telemedicine video visit',
  'IV fluids telemedicine screening',
  'Text visit',
  'Sports physical',
  'RN IV fluids',
  'In-home vaccine administration',
] as const
type NoteType = typeof NOTE_TYPES[number]

const TELE_ASSESSMENT_BASE = `This visit was completed as a virtual video using a synchronous two-way, audio-video tele-health platform. A virtual video appointment is an accepted method of medical assessment. All issues as above were discussed and addressed. Due to the nature of a video-only modality, the only components of a physical exam that could be done are the elements supported by direct visual observation. If it was felt that a patient should be evaluated in a clinic or in an emergency setting then they were directed there.`

const TELE_DURATION_OPTIONS = [
  { label: '20-29 minutes', cpt: '99213' },
  { label: '30-39 minutes', cpt: '99214' },
  { label: '40-54 minutes', cpt: '99215' },
] as const

const NOTE_TEMPLATES: Record<NoteType, { subjective: string; objective: string; assessment?: string; plan: string }> = {
  'In-home sick visit': {
    subjective: 'Parent reports ',
    objective: `General: Alert, in no acute distress, well-nourished, well-hydrated child.
HEENT: Normocephalic, atraumatic. PERRL. Conjunctivae clear. TMs: [clear bilaterally / erythematous / effusion]. Nose: [patent / congested]. Oropharynx: [clear / erythematous / tonsillar exudate noted].
Neck: Supple. No lymphadenopathy.
Respiratory: [Clear to auscultation bilaterally / wheezing / rhonchi]. No retractions. RR age-appropriate.
Cardiovascular: Regular rate and rhythm. No murmurs. Cap refill < 2 sec.
Abdomen: Soft, non-tender, non-distended. Normal bowel sounds. No hepatosplenomegaly.
Skin: Warm, dry. [No rash / rash noted — describe].
Neurological: Alert, age-appropriate.`,
    plan: '',
  },
  'Telemedicine video visit': {
    subjective: 'Parent reports ',
    objective: `Patient seen via secure HIPAA-compliant video telemedicine visit. Physical exam limited to visual assessment.
General: [Alert, interactive, in no apparent distress / appears ill] as observed via video.
Respiratory: [No visible work of breathing / increased work of breathing noted].
Skin: [No visible rash / rash visible — described as...].
Note: Unable to assess ears, throat, or auscultate lungs/heart remotely.`,
    assessment: TELE_ASSESSMENT_BASE,
    plan: '',
  },
  'IV fluids telemedicine screening': {
    subjective: `Onset: [Today / Yesterday / 2-3 days ago / More than 3 days ago]
Symptoms:

Oral fluid intake: [Yes normally / Some but much less than usual / Very little / Not at all — all oral fluids coming back up]
Oral rehydration solution (Pedialyte/electrolyte drink) tried: [Yes and it helped / Yes but child vomits it up / Yes but child refuses / No]
Last urination: [Within the last 4 hours / 4-8 hours ago / 8-12 hours ago / More than 12 hours ago / Not sure]
Diarrhea: [No / Yes — mild 1-3x/day / Yes — frequent 4+x/day]
Vomiting: [No / Yes — 1-2 times / Yes — 3-5 times / Yes — more than 5 times]
Current behavior/energy: [Normal / A little tired / Very tired/weak / Hard to wake up/unusually sleepy]
Lips/mouth dryness: [No / A little / Very dry/cracked / Not sure]
Tears when crying: [Yes / No / Not sure]
Highest fever:

Red flag symptoms present: [None of the above / Severe belly pain / Stiff neck / Trouble breathing / Confusion / Severe relentless headache / Bloody vomit/stool / Blue lips/skin / Seizures / Diabetes / Known kidney disease]
Chronic medical conditions:
Medication allergies:
Has child recently received IV fluids: [Yes / No]`,
    objective: `Patient seen via secure HIPAA-compliant video telemedicine visit for IV fluids eligibility screening. Physical exam limited to visual assessment.
General: [Alert, interactive, in no apparent distress / appears mildly ill / appears moderately ill] as observed via video.
Mucous membranes: [Lips appear moist / Lips appear dry / Lips appear very dry or cracked].
Behavior/responsiveness: [Age-appropriate and interactive / Lethargic but arousable / Difficult to arouse].
Weight on file: [___] lbs — [meets / does not meet] 55 lb minimum for in-home IV fluids.`,
    assessment: TELE_ASSESSMENT_BASE,
    plan: `[ ] APPROVED for in-home IV fluids: In-home IV fluids visit scheduled with RN. Family instructed to continue small sips of oral fluids until RN arrival.
[ ] NOT APPROVED — refer to ED: Child referred to nearest emergency department for IV fluid administration and further evaluation.
[ ] NOT APPROVED — continue oral rehydration: Continue Pedialyte/electrolyte solution, small frequent sips. Return precautions reviewed.

Return precautions: Return to ED or call 911 immediately if child develops trouble breathing, seizures, loss of consciousness, blue lips/skin, or worsening confusion.`,
  },
  'Text visit': {
    subjective: 'Parent reports via secure text: ',
    objective: `Patient/parent communication conducted via secure HIPAA-compliant text. No visual or physical examination performed.
Assessment based on history and information provided via text communication.`,
    plan: '',
  },
  'Sports physical': {
    subjective: 'Patient presenting for pre-participation sports physical. No current complaints.',
    objective: `General: Alert, in no acute distress, well-appearing athlete.
Vital Signs: See above.
Eyes: Normal.
Ears, Nose, and Throat: Normal.
Mouth and Teeth: Normal.
Neck: Normal.
Cardiovascular: Normal.
Chest and Lungs: Normal.
Abdomen: Normal.
Skin: Normal.
Genitals-Hernia: Normal.
Musculoskeletal: Normal.
Neurological: Normal.`,
    plan: `1. Cleared for full athletic participation without restrictions.
2. Return precautions reviewed with patient and parent.
3. Follow up with PCP for routine care.`,
  },
  'RN IV fluids': {
    subjective: 'Parent/patient reports ',
    objective: `IV access: [20g / 22g / 24g] peripheral IV established in [right / left] [hand / antecubital / forearm] on [first / second] attempt.
IV site: No swelling, redness, or signs of infiltration.
[Normal saline / Lactated Ringer's] infusing at [___] mL/hr.
Patient tolerating infusion without complaint.
Post-infusion: Patient tolerated fluids well. Improved hydration status.`,
    plan: `1. IV fluid infusion administered as ordered.
2. Patient monitored throughout infusion — no adverse reactions.
3. Encourage PO fluids as tolerated.
4. Return precautions discussed with family.
5. Follow up with PCP or return to ED if symptoms worsen.`,
  },
  'In-home vaccine administration': {
    subjective: `Patient presenting for in-home vaccine administration per immunization schedule. No current illness or fever. No recent exposure to sick contacts. No known allergies to vaccine components. Parent denies any prior adverse vaccine reactions.`,
    objective: `General: Alert, in no acute distress, well-nourished, well-hydrated child. No acute illness.
Vital Signs: See above.

Vaccine(s) administered:
1. [Vaccine name] — Lot #: [___] · Exp: [___] · Site: [right / left] [deltoid / vastus lateralis / gluteus] · Route: [IM / SQ / intranasal]
2. [Vaccine name] — Lot #: [___] · Exp: [___] · Site: [right / left] [deltoid / vastus lateralis / gluteus] · Route: [IM / SQ / intranasal]

Patient/parent tolerated procedure well. No immediate adverse reaction.`,
    assessment: `Patient presents for in-home vaccine administration. No contraindications to vaccination identified. Vaccines administered per current ACIP immunization schedule.`,
    plan: `1. Vaccine(s) administered as documented above.
2. Vaccine Information Statement(s) (VIS) provided and reviewed with parent prior to administration.
3. Patient observed for 15 minutes post-vaccination — no adverse reactions noted.
4. Next vaccines due: [age/date]
5. Return precautions reviewed: local site reactions (redness, swelling, soreness) are common and expected. Administer age-appropriate dose of acetaminophen or ibuprofen for discomfort or low-grade fever as needed.
6. Call 911 immediately for signs of anaphylaxis: difficulty breathing, swelling of face/throat, rapid heartbeat, dizziness, or loss of consciousness.`,
  },
}

const VACCINE_NAMES = [
  'Meningococcal polysaccharide (groups A, C, Y, W-135) TT conjugate',
  'TDaP (tetanus diphtheria pertussis)',
  'HPV 9-valent',
  'Meningococcal group B',
  'Seasonal influenza',
] as const

interface VaccineEntry {
  id: string
  vaccine_name: string
  lot_number: string
  expiration_date: string
  dose_ml: string
  route: string
  site: string
  admin_date: string
  admin_time: string
}

function emptyVaccine(): VaccineEntry {
  return {
    id: Math.random().toString(36).slice(2),
    vaccine_name: '', lot_number: '', expiration_date: '',
    dose_ml: '', route: '', site: '',
    admin_date: new Date().toISOString().split('T')[0],
    admin_time: '',
  }
}

// ── Labs state ─────────────────────────────────────────────────────────────
// The five point-of-care tests the practice actually runs. Each entry is a
// simple checkbox — when checked, the relevant result inputs render below.
// Stored on encounter_notes.labs as JSONB so we can add / remove tests
// without a schema migration each time.
type LabsState = {
  rapid_strep:         { checked: boolean; result: string }
  rapid_flu_covid:     { checked: boolean; result: string }
  rapid_flu_rsv_covid: { checked: boolean; result: string }
  urine_dipstick: {
    checked: boolean
    ph: string
    leukocyte_esterase: string
    nitrite: string
    ketones: string
    specific_gravity: string
    blood: string
    glucose: string
  }
  fingerstick_glucose: { checked: boolean; value: string }
}

function emptyLabs(): LabsState {
  return {
    rapid_strep:         { checked: false, result: '' },
    rapid_flu_covid:     { checked: false, result: '' },
    rapid_flu_rsv_covid: { checked: false, result: '' },
    urine_dipstick: {
      checked: false,
      ph: '', leukocyte_esterase: '', nitrite: '', ketones: '',
      specific_gravity: '', blood: '', glucose: '',
    },
    fingerstick_glucose: { checked: false, value: '' },
  }
}

interface IVFluidsRNForm {
  orderingProvider: string
  symptoms: string[]
  symptomsOther: string
  generalAppearance: string[]
  generalAppearanceOther: string
  hydrationStatus: string[]
  hydrationStatusOther: string
  ivSite: string
  ivGauge: string
  ivAttempts: string
  fluidType: string
  totalVolume: string
  startTime: string
  endTime: string
  midTemp: string
  midHR: string
  midRR: string
  midSystolic: string
  midDiastolic: string
  midSpO2: string
  patientResponse: string[]
  patientResponseOther: string
  postAssessment: string[]
  postAssessmentOther: string
  postTemp: string
  postHR: string
  postRR: string
  postSystolic: string
  postDiastolic: string
  postSpO2: string
  disposition: string
  rnName: string
  noteDateTime: string
}

function emptyIVFluidsRN(): IVFluidsRNForm {
  return {
    orderingProvider: '',
    symptoms: [], symptomsOther: '',
    generalAppearance: [], generalAppearanceOther: '',
    hydrationStatus: [], hydrationStatusOther: '',
    ivSite: '', ivGauge: '', ivAttempts: '',
    fluidType: '', totalVolume: '', startTime: '', endTime: '',
    midTemp: '', midHR: '', midRR: '', midSystolic: '', midDiastolic: '', midSpO2: '',
    patientResponse: [], patientResponseOther: '',
    postAssessment: [], postAssessmentOther: '',
    postTemp: '', postHR: '', postRR: '', postSystolic: '', postDiastolic: '', postSpO2: '',
    disposition: 'Stable',
    rnName: '',
    noteDateTime: '',
  }
}

function visitTypeToNoteType(visitType: string): NoteType {
  const v = visitType.toLowerCase()
  if (v.includes('screening') && (v.includes('iv') || v.includes('fluid'))) return 'IV fluids telemedicine screening'
  if (v.includes('video') || v.includes('telemedicine')) return 'Telemedicine video visit'
  if (v.includes('text')) return 'Text visit'
  if (v.includes('sports') || v.includes('physical')) return 'Sports physical'
  if (v.includes('iv') || v.includes('fluid')) return 'RN IV fluids'
  if (v.includes('vaccine')) return 'In-home vaccine administration'
  return 'In-home sick visit'
}

interface SportsPxHx {
  shortOfBreath: 'yes' | 'no' | 'other' | ''
  shortOfBreathOther: string
  doctorRestricted: 'yes' | 'no' | 'other' | ''
  doctorRestrictedOther: string
  medConditions: string[]
  medConditionsOther: string
  headInjury: 'yes' | 'no' | 'other' | ''
  headInjuryOther: string
  familySuddenDeath: string[]
  familySuddenDeathOther: string
  familyHeartProblem: string[]
  familyHeartProblemOther: string
  familyFainting: string[]
  familyFaintingOther: string
  supplements: 'yes' | 'no' | 'other' | ''
  supplementsOther: string
  weightConcern: 'yes' | 'no' | 'other' | ''
  weightConcernOther: string
}

const emptySportsHx = (): SportsPxHx => ({
  shortOfBreath: '', shortOfBreathOther: '',
  doctorRestricted: '', doctorRestrictedOther: '',
  medConditions: [], medConditionsOther: '',
  headInjury: '', headInjuryOther: '',
  familySuddenDeath: [], familySuddenDeathOther: '',
  familyHeartProblem: [], familyHeartProblemOther: '',
  familyFainting: [], familyFaintingOther: '',
  supplements: '', supplementsOther: '',
  weightConcern: '', weightConcernOther: '',
})

interface ExamFinding {
  val: 'normal' | 'abnormal' | 'other' | ''
  correctedLenses: boolean
  notes: string
}
type ExamFindings = Record<string, ExamFinding>

const EXAM_SYSTEMS: { key: string; label: string; hasCorrectLenses?: boolean }[] = [
  { key: 'Eyes', label: 'Eyes', hasCorrectLenses: true },
  { key: 'Ears, Nose, and Throat', label: 'Ears, Nose, and Throat' },
  { key: 'Mouth and Teeth', label: 'Mouth and Teeth' },
  { key: 'Neck', label: 'Neck' },
  { key: 'Cardiovascular', label: 'Cardiovascular' },
  { key: 'Chest and Lungs', label: 'Chest and Lungs' },
  { key: 'Abdomen', label: 'Abdomen' },
  { key: 'Skin', label: 'Skin' },
  { key: 'Genitals-Hernia', label: 'Genitals-Hernia' },
  { key: 'Musculoskeletal', label: 'Musculoskeletal: ROM, Strength' },
  { key: 'Neurological', label: 'Neurological' },
]

const emptyExamFindings = (): ExamFindings =>
  Object.fromEntries(EXAM_SYSTEMS.map(s => [s.key, { val: '', correctedLenses: false, notes: '' }]))

interface IvScreeningHx {
  onset: string
  symptoms: string
  fluidIntake: string
  orsTrialed: string
  lastUrination: string
  diarrhea: string
  vomiting: string
  behavior: string
  lipsDryness: string
  tearsCrying: string
  highestFever: string
  redFlags: string[]
  chronicConditions: string
  medicationAllergies: string
  priorIvFluids: string
}

const emptyIvScreeningHx = (): IvScreeningHx => ({
  onset: '', symptoms: '', fluidIntake: '', orsTrialed: '', lastUrination: '',
  diarrhea: '', vomiting: '', behavior: '', lipsDryness: '', tearsCrying: '',
  highestFever: '', redFlags: [], chronicConditions: '', medicationAllergies: '',
  priorIvFluids: '',
})

function compileIvScreeningSubjective(hx: IvScreeningHx): string {
  const f = (label: string, val: string) => val ? `${label}: ${val}` : `${label}: —`
  const flags = hx.redFlags.length ? hx.redFlags.join(', ') : 'None of the above'
  return [
    f('Symptom onset', hx.onset),
    `Symptoms: ${hx.symptoms || '—'}`,
    f('Oral fluid intake', hx.fluidIntake),
    f('Oral rehydration solution (Pedialyte/electrolyte) tried', hx.orsTrialed),
    f('Last urination', hx.lastUrination),
    f('Diarrhea', hx.diarrhea),
    f('Vomiting', hx.vomiting),
    f('Current behavior/energy', hx.behavior),
    f('Lips/mouth dryness', hx.lipsDryness),
    f('Tears when crying', hx.tearsCrying),
    `Highest fever: ${hx.highestFever || '—'}`,
    `Red flag symptoms: ${flags}`,
    `Chronic medical conditions: ${hx.chronicConditions || 'None reported'}`,
    `Medication allergies: ${hx.medicationAllergies || 'NKDA'}`,
    f('Prior IV fluids', hx.priorIvFluids),
  ].join('\n')
}

function compileIvScreeningPlan(disposition: string): string {
  if (disposition === 'approved') {
    return `APPROVED for in-home IV fluids.\nChild meets weight requirement (≥55 lbs). In-home IV fluids visit scheduled with RN. Family instructed to continue small sips of oral fluids until RN arrival.\n\nReturn precautions: Return to ED or call 911 immediately if child develops trouble breathing, seizures, loss of consciousness, blue lips/skin, or worsening confusion.`
  }
  if (disposition === 'ed') {
    return `NOT APPROVED — refer to ED.\nChild referred to nearest emergency department for IV fluid administration and further evaluation.\n\nReturn precautions: Return to ED or call 911 immediately if child develops trouble breathing, seizures, loss of consciousness, blue lips/skin, or worsening confusion.`
  }
  if (disposition === 'oral') {
    return `NOT APPROVED — continue oral rehydration.\nContinue Pedialyte/electrolyte solution, small frequent sips. Reassess in 1-2 hours. If unable to keep fluids down or condition worsens, proceed to ED.\n\nReturn precautions: Return to ED or call 911 immediately if child develops trouble breathing, seizures, loss of consciousness, blue lips/skin, or worsening confusion.`
  }
  return `[ ] APPROVED for in-home IV fluids — RN visit scheduled.\n[ ] NOT APPROVED — refer to ED.\n[ ] NOT APPROVED — continue oral rehydration.\n\nReturn precautions: Return to ED or call 911 immediately if child develops trouble breathing, seizures, loss of consciousness, blue lips/skin, or worsening confusion.`
}

function compileSportsHx(hx: SportsPxHx): string {
  const yno = (val: string, other: string) =>
    val === 'yes' ? 'Yes' : val === 'no' ? 'No' : val === 'other' ? (other || 'Other') : '—'
  const multi = (vals: string[], other: string) => {
    if (!vals.length) return '—'
    const parts = vals.filter(v => v !== 'Other')
    if (vals.includes('Other')) parts.push(other || 'Other')
    return parts.join(', ')
  }
  return [
    'PERSONAL HEALTH HISTORY:',
    `• Exercise intolerance/dyspnea faster than peers: ${yno(hx.shortOfBreath, hx.shortOfBreathOther)}`,
    `• Prior physician restriction from sports: ${yno(hx.doctorRestricted, hx.doctorRestrictedOther)}`,
    `• Ongoing medical conditions: ${multi(hx.medConditions, hx.medConditionsOther)}`,
    `• History of head injury or concussion: ${yno(hx.headInjury, hx.headInjuryOther)}`,
    '',
    'FAMILY HISTORY:',
    `• Cardiac death or sudden death <50yo (incl. drowning, unexplained MVA, SIDS): ${multi(hx.familySuddenDeath, hx.familySuddenDeathOther)}`,
    `• Heart disease, pacemaker, or ICD: ${multi(hx.familyHeartProblem, hx.familyHeartProblemOther)}`,
    `• Unexplained syncope, seizures, or near drowning: ${multi(hx.familyFainting, hx.familyFaintingOther)}`,
    '',
    'SOCIAL HISTORY:',
    `• Performance-enhancing supplements: ${yno(hx.supplements, hx.supplementsOther)}`,
    `• Weight concerns: ${yno(hx.weightConcern, hx.weightConcernOther)}`,
  ].join('\n')
}

interface Diagnosis {
  code: string
  name: string
}

interface CptCode {
  code: string
  description: string
  category: string
  charge_amount: number
  modifier?: string
  units?: number
  // Place of service override for this line. Telemedicine visits auto-set
  // this to '10' (patient's home via telemed) via applyAutoModifier.
  // When unset, the server defaults based on visit type at claim-gen.
  place_of_service?: string
  // NDC (National Drug Code) attached to this line for vaccines/drugs
  // that payers require it for. Sourced from fee_schedule.ndc_code on
  // pick; flows through to encounter_notes.cpt_codes[i].ndc_code, then
  // to claims.cpt_codes[i].ndc_code, then to the Stedi payload.
  ndc_code?: string | null
  // Per-dose mL amount (from fee_schedule.ndc_unit_count). Multiplied
  // by CPT units at Stedi payload emission to produce
  // nationalDrugUnitCount.
  ndc_unit_count?: number | null
}

const AUTO_MODIFIERS: Record<string, string> = { '87880': 'QW', '87812': 'QW', '94640': '25', 'A7003': 'NU' }
// Telemedicine visits (Video telemedicine, CMA + telemedicine, Video
// telemedicine screening for IV fluids) require modifier 95 (synchronous
// audio/video telemed) on every billed CPT AND place_of_service 10
// (patient's home via telemed) on the claim. Sara 2026-10-06. Previously
// the modifier was manual — provider had to remember to add it on every
// 99213 tele note, which was error-prone.
function isTelemedicineVisitType(visitType?: string | null): boolean {
  return /\btele(?:medicine|health)?\b/i.test(String(visitType ?? ''))
}
const applyAutoModifier = (c: CptCode, visitType?: string | null): CptCode => {
  // Telemedicine takes precedence over the CPT-code-specific modifiers
  // (QW/25) because those apply to in-home-only tests that wouldn't be
  // billed from a tele visit anyway. Preserve any explicit modifier/POS
  // the provider or biller already set.
  if (isTelemedicineVisitType(visitType)) {
    return {
      ...c,
      modifier:         c.modifier         ?? '95',
      place_of_service: c.place_of_service ?? '10',
    }
  }
  if (AUTO_MODIFIERS[c.code]) {
    return { ...c, modifier: c.modifier ?? AUTO_MODIFIERS[c.code] }
  }
  return c
}

interface Props {
  appointment: Appointment
  childId: string | null
  providerId: string
  onClose: () => void
}

interface VitalsForm {
  temperature_f: string
  heart_rate: string
  respiratory_rate: string
  oxygen_saturation: string
  weight_lbs: string
  height_in: string
  systolic_bp: string
  diastolic_bp: string
}

const emptyVitals = (): VitalsForm => ({
  temperature_f: '',
  heart_rate: '',
  respiratory_rate: '',
  oxygen_saturation: '',
  weight_lbs: '',
  height_in: '',
  systolic_bp: '',
  diastolic_bp: '',
})

export function EncounterNoteModal({ appointment, childId, providerId, onClose }: Props) {
  const { settings } = useSettings()
  // Practice-model gates for the header button strip. Hide school note
  // for non-pediatric practices (they don't write school excuses), and
  // the two in-home order buttons for practices that don't offer those
  // services. Sara 2026-11-16 — Dr. Cash's derm practice.
  const showSchoolNote = settings.uses_pediatric_patients !== false
  const showIvFluids   = settings.uses_iv_fluids === true
  const showCmaOrder   = settings.uses_hybrid_tele_visits === true
  const showLabOrders  = settings.uses_lab_orders === true
  const showPocLabs    = settings.uses_pediatric_patients !== false
  const [noteId, setNoteId] = useState<string | null>(null)
  const [isSigned, setIsSigned] = useState(false)
  const [saving, setSaving] = useState(false)
  const [signing, setSigning] = useState(false)
  const [signError, setSignError] = useState<string | null>(null)
  // Supervising-physician co-signature (optional). Shown only for
  // notes whose rendering provider is a nurse practitioner (PNP).
  // Only providers with role='MD' can add or clear it.
  const [providerRole, setProviderRole] = useState<string | null>(null)
  const [coSignedAt, setCoSignedAt] = useState<string | null>(null)
  const [coSignedByName, setCoSignedByName] = useState<string | null>(null)
  const [coSigning, setCoSigning] = useState(false)
  const [coSignError, setCoSignError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [dsLaunching, setDsLaunching] = useState(false)

  // Provider-initiated school note (shipped 2026-10-06). Opens a small
  // modal; provider types excuse dates + optional notes; POST to
  // /api/providers/school-note which generates the PDF + emails parent.
  const [schoolNoteOpen, setSchoolNoteOpen] = useState(false)
  const [schoolNoteDates, setSchoolNoteDates] = useState('')
  const [schoolNoteNotes, setSchoolNoteNotes] = useState('')
  const [schoolNoteEmailOverride, setSchoolNoteEmailOverride] = useState('')
  const [schoolNoteSubmitting, setSchoolNoteSubmitting] = useState(false)
  const [schoolNoteError, setSchoolNoteError] = useState<string | null>(null)
  const [schoolNoteSentTo, setSchoolNoteSentTo] = useState<string | null>(null)

  async function submitSchoolNote() {
    if (!schoolNoteDates.trim()) {
      setSchoolNoteError('Which dates need to be excused?')
      return
    }
    setSchoolNoteSubmitting(true)
    setSchoolNoteError(null)
    try {
      const result = await providerGenerateSchoolNote({
        appointment_id: appointment.id,
        excuse_dates: schoolNoteDates.trim(),
        additional_notes: schoolNoteNotes.trim() || undefined,
        parent_email_override: schoolNoteEmailOverride.trim() || undefined,
      })
      setSchoolNoteSentTo(result.sent_to ?? null)
    } catch (e: any) {
      setSchoolNoteError(e?.message ?? 'Failed to generate school note')
    } finally {
      setSchoolNoteSubmitting(false)
    }
  }

  function closeSchoolNoteModal() {
    setSchoolNoteOpen(false)
    setSchoolNoteDates('')
    setSchoolNoteNotes('')
    setSchoolNoteEmailOverride('')
    setSchoolNoteError(null)
    setSchoolNoteSentTo(null)
  }

  async function launchDoseSpot() {
    if (!linkedChildId) return
    setDsLaunching(true)
    try {
      const { ssoUrl } = await getDoseSpotSSO(linkedChildId)
      window.open(ssoUrl, '_blank', 'noopener,noreferrer')
    } catch (e: any) {
      alert(e.message || 'Could not launch DoseSpot')
    } finally {
      setDsLaunching(false)
    }
  }

  // Linked patient (may be null for manually-added appointments)
  const [linkedChildId, setLinkedChildId] = useState<string | null>(childId)
  const [linkedChildName, setLinkedChildName] = useState<string | null>(null)
  const [linkedChildDob, setLinkedChildDob] = useState<string | null>(null)
  // Sibling-group bookings: appointment.sibling_children carries the
  // extra kids. We fetch all of them (primary + siblings) once at mount
  // so the tab bar above the note can switch between whose chart /
  // vitals / note is being worked on. Each kid gets their own note row
  // and their own claim — see Sara 2026-11-23 build note.
  const [allKids, setAllKids] = useState<Array<{ id: string; name: string }>>([])
  // Self-pay warning: pops up the first time anyone opens an encounter
  // note on a self-pay patient so the provider is reminded to pick
  // self-pay CPT codes (Selfpay, SelfStre, etc.) instead of insurance
  // codes (99349, 87880). Dismissed per-note via the
  // self_pay_warning_acknowledged_at column. Sara 2026-12-01 — the
  // Robert Lutz case went out at $670 instead of the self-pay rate
  // because the provider typed 99349 at the insurance gross charge.
  const [isSelfPayPatient, setIsSelfPayPatient] = useState(false)
  const [showSelfPayWarning, setShowSelfPayWarning] = useState(false)
  const [selfPayAckSaving, setSelfPayAckSaving] = useState(false)
  // Sign-gate: the hard block fired when the provider tries to sign a
  // self-pay note that still has insurance-category CPTs on it. Lists
  // the offending codes + suggested self-pay swaps. No "Sign anyway"
  // button — the only way through is Cancel + fix the codes.
  const [showSignBlockModal, setShowSignBlockModal] = useState(false)
  const [signBlockRows, setSignBlockRows] = useState<Array<{ code: string; desc: string }>>([])
  // Soft CV-fee reminder modal. Fires on the first Sign click when no
  // CV* code is on the note; provider can X-out to add one or press
  // "Sign anyway" to proceed. Sara 2026-12-07.
  const [showCvReminder, setShowCvReminder] = useState(false)
  // Soft POC-test reminder modal. Fires on the first Sign click when a
  // POC-test checkbox is checked but no matching CPT code is on the
  // note. Non-blocking — same X-out / Sign anyway UX as the CV one.
  // Sara 2026-12-07.
  const [showPocReminder, setShowPocReminder] = useState(false)
  const [pocMissingList, setPocMissingList] = useState<string[]>([])
  const [rnIvOpen, setRnIvOpen] = useState(false)
  const [rnIvCtx, setRnIvCtx] = useState<RnIvOrderContext | null>(null)
  const [rnIvOpening, setRnIvOpening] = useState(false)
  const [cmaOpen, setCmaOpen] = useState(false)
  const [cmaCtx, setCmaCtx] = useState<CmaOrderContext | null>(null)
  const [cmaOpening, setCmaOpening] = useState(false)

  async function buildOrderCtx(): Promise<RnIvOrderContext | null> {
    if (!linkedChildId) return null
    const rows = await getChildrenByIds([linkedChildId]).catch(() => [])
    const child: any = rows?.[0] ?? {}
    const address = [child.parent_address || child.family_address_line1, child.parent_city || child.family_city].filter(Boolean).join(', ') || null
    return {
      patientFirstName: child.first_name || (linkedChildName?.split(' ')[0] ?? 'Patient'),
      patientLastName:  child.last_name  || (linkedChildName?.split(' ').slice(1).join(' ') ?? ''),
      patientDob:       child.date_of_birth ? String(child.date_of_birth).split('T')[0] : (linkedChildDob ?? null),
      patientAddress:   address,
      familyPhone:      child.parent_phone || child.family_phone || null,
      familyEmail:      child.parent_email || child.family_email || null,
      state:            child.parent_state || child.family_state || null,
      zone:             child.parent_zip   || child.family_zip   || null,
      relatedAppointmentId: appointment.id,
    }
  }

  async function openRnIvOrder() {
    if (!linkedChildId) return
    setRnIvOpening(true)
    try {
      const ctx = await buildOrderCtx()
      if (ctx) { setRnIvCtx(ctx); setRnIvOpen(true) }
    } finally {
      setRnIvOpening(false)
    }
  }

  async function openCmaOrder() {
    if (!linkedChildId) return
    setCmaOpening(true)
    try {
      const ctx = await buildOrderCtx()
      if (ctx) { setCmaCtx(ctx); setCmaOpen(true) }
    } finally {
      setCmaOpening(false)
    }
  }
  const [patientQuery, setPatientQuery] = useState('')
  const [patientResults, setPatientResults] = useState<any[]>([])
  const [patientSearching, setPatientSearching] = useState(false)
  const patientTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Vaccine encounters — and RN IV fluids administration encounters — can
  // only be signed by Dr. Sara DuMond. She's the supervising physician and
  // the rendering provider on those bills. The administering staff (RN/CMA)
  // can draft the note, but the Sign button is disabled for them.
  const { provider: currentProvider } = useAuth()
  const isVaccineVisit = appointment.visit_type === 'In-home vaccine administration'
  // Match the RN in-home IV fluids administration visit type (contains both
  // "iv" and "rn" or "in-home", case-insensitive). The MD/NP's paired tele
  // screening row is NOT restricted this way — that gets signed by whoever
  // did the video screening.
  const isRnIvFluidsVisit = /iv/i.test(appointment.visit_type || '')
    && /fluid/i.test(appointment.visit_type || '')
    && /(rn|administration|in-home)/i.test(appointment.visit_type || '')
    && !/screening/i.test(appointment.visit_type || '')
  const requiresSupervisingSigner = isVaccineVisit || isRnIvFluidsVisit
  const canSignVaccineNote = !requiresSupervisingSigner || currentProvider?.name === 'Dr. Sara DuMond'
  // CMAs can draft notes (vitals, in-home observations) but never
  // sign them. On a paired CMA + telemedicine visit, only the MD/NP's
  // tele note is a billable encounter — the CMA's note is support
  // documentation that lives in the chart but should never trigger
  // claim-gen. Sara 2026-10-05.
  const isCmaSigner = currentProvider?.role === 'CMA'
  const canSign = !isCmaSigner && canSignVaccineNote

  // Note type + template
  const [noteType, setNoteType] = useState<NoteType>(visitTypeToNoteType(appointment.visit_type))
  const [showTemplatePrompt, setShowTemplatePrompt] = useState(false)

  // Custom templates
  const [customTemplates, setCustomTemplates] = useState<any[]>([])
  const [showCustomTemplateMenu, setShowCustomTemplateMenu] = useState(false)
  const [showSaveForm, setShowSaveForm] = useState(false)
  const [saveFormName, setSaveFormName] = useState('')
  const [saveFormShare, setSaveFormShare] = useState(false)
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null)

  // Sports physical questionnaire
  const [sportsHx, setSportsHx] = useState<SportsPxHx>(emptySportsHx())
  const [examFindings, setExamFindings] = useState<ExamFindings>(emptyExamFindings())

  function updateSportsHx(update: Partial<SportsPxHx>) {
    setSportsHx(prev => {
      const next = { ...prev, ...update }
      setSubjective(compileSportsHx(next))
      return next
    })
  }

  // IV fluids screening questionnaire
  const [ivScreeningHx, setIvScreeningHx] = useState<IvScreeningHx>(emptyIvScreeningHx())
  const [ivDisposition, setIvDisposition] = useState('')

  function updateIvScreeningHx(update: Partial<IvScreeningHx>) {
    setIvScreeningHx(prev => {
      const next = { ...prev, ...update }
      setSubjective(compileIvScreeningSubjective(next))
      return next
    })
  }

  function setIvDispositionAndPlan(d: string) {
    setIvDisposition(d)
    setPlan(compileIvScreeningPlan(d))
  }

  function updateExamFinding(key: string, update: Partial<ExamFinding>) {
    setExamFindings(prev => {
      const finding = { ...prev[key], ...update }
      const next = { ...prev, [key]: finding }
      if (finding.val) {
        const suffix =
          finding.val === 'normal'
            ? finding.correctedLenses ? 'Normal (corrected lenses).' : 'Normal.'
            : finding.val === 'abnormal'
            ? `Abnormal${finding.notes ? ' — ' + finding.notes : ''}.`
            : `${finding.notes || 'see notes'}.`
        const newLine = `${key}: ${suffix}`
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        setObjective(prev => {
          const replaced = prev.replace(new RegExp(`^${escaped}:.*$`, 'm'), newLine)
          return replaced !== prev ? replaced : `${prev}\n${newLine}`
        })
      }
      return next
    })
  }

  function applyCustomTemplate(t: any) {
    setSubjective(t.subjective || '')
    setObjective(t.objective || '')
    setPlan(t.plan || '')
    setShowCustomTemplateMenu(false)
  }

  async function saveAsTemplate() {
    if (!saveFormName.trim()) return
    setSavingTemplate(true)
    try {
      if (editingTemplateId) {
        const updated = await updateNoteTemplate(editingTemplateId, {
          name: saveFormName,
          subjective,
          objective,
          plan,
          is_shared: saveFormShare,
        })
        setCustomTemplates(prev => prev.map(t => t.id === editingTemplateId ? updated : t))
      } else {
        const created = await createNoteTemplate({
          name: saveFormName,
          subjective,
          objective,
          plan,
          is_shared: saveFormShare,
        })
        setCustomTemplates(prev => [...prev, created])
      }
      setShowSaveForm(false)
      setSaveFormName('')
      setSaveFormShare(false)
      setEditingTemplateId(null)
    } catch (e: any) {
      alert(`Couldn't save template: ${e?.message ?? 'unknown error'}. Please try again.`)
    } finally {
      setSavingTemplate(false)
    }
  }

  async function deleteCustomTemplate(id: string) {
    try {
      await deleteNoteTemplate(id)
      setCustomTemplates(prev => prev.filter(t => t.id !== id))
    } catch (e: any) {
      alert(`Couldn't delete template: ${e?.message ?? 'unknown error'}. Please try again.`)
    }
  }

  function openSaveForm(template?: any) {
    if (template) {
      setEditingTemplateId(template.id)
      setSaveFormName(template.name)
      setSaveFormShare(template.is_shared)
    } else {
      setEditingTemplateId(null)
      setSaveFormName('')
      setSaveFormShare(false)
    }
    setShowSaveForm(true)
    setShowCustomTemplateMenu(false)
  }

  function applyTemplate(type: NoteType) {
    if (type === 'RN IV fluids') {
      setIVFluidsRN(emptyIVFluidsRN())
      setSubjective('')
      setObjective('')
      setAssessment('')
      setPlan('')
      setShowTemplatePrompt(false)
      return
    }
    if (type === 'In-home vaccine administration') {
      setSubjective(''); setObjective(''); setAssessment(''); setPlan('')
      setVaccineEntries([emptyVaccine()])
      setLabs(emptyLabs())
      setShowTemplatePrompt(false)
      return
    }
    const t = NOTE_TEMPLATES[type]
    setSubjective(t.subjective)
    setObjective(t.objective)
    if (t.assessment != null) setAssessment(t.assessment)
    if (t.plan) setPlan(t.plan)
    if (type !== 'Sports physical') { setSportsHx(emptySportsHx()); setExamFindings(emptyExamFindings()) }
    setTeleDuration('')
    setShowTemplatePrompt(false)
  }

  function onNoteTypeChange(type: NoteType) {
    setNoteType(type)
    const hasContent = subjective.trim() || objective.trim() || plan.trim()
    if (hasContent) {
      setShowTemplatePrompt(true)
    } else {
      applyTemplate(type)
    }
  }

  // Note fields
  const [vaccineEntries, setVaccineEntries] = useState<VaccineEntry[]>([emptyVaccine()])
  const [labs, setLabs] = useState<LabsState>(emptyLabs())
  // Lab send-outs — tag strings checked at sign-time to signal which
  // Luxor-type supplies were consumed. Tags are sourced from
  // supplies_catalog.associated_sendout_tag. Sara 2026-11-19.
  const [labSendouts, setLabSendouts] = useState<string[]>([])
  const [sendoutTagOptions, setSendoutTagOptions] = useState<string[]>([])
  const [ivFluidsRN, setIVFluidsRN] = useState<IVFluidsRNForm>(emptyIVFluidsRN())

  // Fetch distinct send-out tags from the practice catalog on mount.
  // Each distinct tag becomes one checkbox. Reads the array column
  // associated_sendout_tags (plural) and falls back to the legacy
  // scalar associated_sendout_tag for any rows that haven't been
  // migrated yet. Section auto-hides if no tags found.
  useEffect(() => {
    getSupplies().then((rows: any[]) => {
      const tags = new Set<string>()
      for (const r of rows) {
        const arr = Array.isArray(r?.associated_sendout_tags) ? r.associated_sendout_tags : null
        if (arr && arr.length > 0) {
          for (const t of arr) {
            const s = String(t ?? '').trim()
            if (s) tags.add(s)
          }
        } else {
          const t = String(r?.associated_sendout_tag ?? '').trim()
          if (t) tags.add(t)
        }
      }
      setSendoutTagOptions(Array.from(tags).sort())
    }).catch(() => {})
  }, [])

  const [chiefComplaint, setChiefComplaint] = useState('')
  const [subjective, setSubjective] = useState('')
  const [objective, setObjective] = useState('')
  const [assessment, setAssessment] = useState('')
  const [plan, setPlan] = useState('')
  const [diagnoses, setDiagnoses] = useState<Diagnosis[]>([])
  const [teleDuration, setTeleDuration] = useState('')
  // Chronic problem list for this child. Shown above the diagnosis
  // picker so provider can one-click carry over asthma/eczema/etc. from
  // prior visits. Dx pills in this note get a star toggle that promotes
  // them into the chronic list on click. Sara 2026-10-01.
  const [chronicProblems, setChronicProblems] = useState<ChronicProblem[]>([])
  const [togglingChronic, setTogglingChronic] = useState<string | null>(null)

  useEffect(() => {
    if (!linkedChildId) { setChronicProblems([]); return }
    getChronicProblems(linkedChildId).then(r => setChronicProblems(r.problems ?? [])).catch(() => {})
  }, [linkedChildId])

  const chronicByCode = new Map(chronicProblems.filter(p => p.icd10_code).map(p => [p.icd10_code as string, p]))

  async function addDxFromChronic(p: ChronicProblem) {
    if (!p.icd10_code) return
    if (diagnoses.find(d => d.code === p.icd10_code)) return
    setDiagnoses(prev => [...prev, { code: p.icd10_code as string, name: p.label }])
  }

  async function toggleDxChronic(dx: Diagnosis) {
    if (!linkedChildId || togglingChronic === dx.code) return
    setTogglingChronic(dx.code)
    try {
      const existing = chronicByCode.get(dx.code)
      if (existing) {
        await resolveChronicProblem(existing.id)
        setChronicProblems(prev => prev.filter(p => p.id !== existing.id))
      } else {
        const row = await addChronicProblem({
          child_id: linkedChildId,
          label: dx.name,
          icd10_code: dx.code,
          source_kind: 'provider_dx',
          source_encounter_note_id: noteId || undefined,
        })
        setChronicProblems(prev => [row, ...prev])
      }
    } catch (e: any) {
      alert('Couldn\'t update chronic status: ' + (e?.message ?? 'unknown'))
    } finally {
      setTogglingChronic(null)
    }
  }

  function setTeleDurationAndAssessment(cpt: string) {
    const next = teleDuration === cpt ? '' : cpt
    setTeleDuration(next)
    const base = assessment.replace(/\n\nDuration of visit:.*$/s, '').trimEnd()
    const opt = TELE_DURATION_OPTIONS.find(o => o.cpt === next)
    setAssessment(opt ? `${base}\n\nDuration of visit: ${opt.label} (${opt.cpt})` : base)
  }

  // Vitals
  const [vitals, setVitals] = useState<VitalsForm>(emptyVitals())

  // AI draft
  const [aiDrafting, setAiDrafting] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  async function handleAiDraft() {
    setAiDrafting(true)
    setAiError(null)
    try {
      const patientAge = linkedChildDob
        ? `${Math.floor((Date.now() - new Date(linkedChildDob).getTime()) / (365.25 * 24 * 60 * 60 * 1000))} years old`
        : undefined
      const draft = await draftEncounterNote({
        chief_complaint: chiefComplaint,
        note_type: noteType,
        patient_age: patientAge,
        vitals: Object.fromEntries(Object.entries(vitals).filter(([, v]) => v !== '')),
        existing_subjective: subjective,
        existing_objective: objective,
      })
      if (draft.subjective) setSubjective(draft.subjective)
      if (draft.objective)  setObjective(draft.objective)
      if (draft.assessment) setAssessment(draft.assessment)
      if (draft.plan)       setPlan(draft.plan)
    } catch (e: any) {
      setAiError(e.message ?? 'AI draft failed')
    } finally {
      setAiDrafting(false)
    }
  }

  // ICD-10 search
  const [icdQuery, setIcdQuery] = useState('')
  const [icdResults, setIcdResults] = useState<Diagnosis[]>([])
  const [icdSearching, setIcdSearching] = useState(false)
  const icdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [editingDx, setEditingDx] = useState(false)
  const [savingDx, setSavingDx] = useState(false)

  // CPT codes
  const [cptCodes, setCptCodes] = useState<CptCode[]>([])
  const [feeSchedule, setFeeSchedule] = useState<CptCode[]>([])
  const [cptTab, setCptTab] = useState<'Procedure' | 'Non-Covered Services'>('Procedure')
  const [cptSearch, setCptSearch] = useState('')
  const [cptOpen, setCptOpen] = useState(false)

  // Medical history — frozen-at-sign design. For a draft: initializes
  // from the child's current chart value; provider can edit here and
  // it syncs back to the chart on sign. For a signed note: shows
  // note.medical_history_snapshot (immutable historical record).
  const [medicalHistory, setMedicalHistory] = useState<string>('')

  // Photos
  const [photos, setPhotos] = useState<{ url: string; caption: string }[]>([])
  const [photoUploading, setPhotoUploading] = useState(false)
  const photoInputRef = useRef<HTMLInputElement>(null)

  async function handlePhotoFile(file: File) {
    setPhotoUploading(true)
    try {
      const url = await uploadNotePhoto(file)
      setPhotos(prev => [...prev, { url, caption: '' }])
    } finally {
      setPhotoUploading(false)
    }
  }

  // Files — any file type (PDF, doc, scan, lab result export, etc.)
  // attached to the encounter note. Companion to photos. Sara 2026-10-07.
  const [files, setFiles] = useState<{ url: string; name: string; content_type?: string }[]>([])
  const [fileUploading, setFileUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  async function handleFileAttach(file: File) {
    setFileUploading(true)
    try {
      const uploaded = await uploadNoteFile(file)
      setFiles(prev => [...prev, uploaded])
    } catch (e: any) {
      alert('File upload failed: ' + (e?.message ?? String(e)))
    } finally {
      setFileUploading(false)
    }
  }

  function onPatientQueryChange(q: string) {
    setPatientQuery(q)
    if (patientTimer.current) clearTimeout(patientTimer.current)
    if (!q.trim()) { setPatientResults([]); return }
    patientTimer.current = setTimeout(async () => {
      setPatientSearching(true)
      const results = await searchChildren(q).catch(() => [])
      setPatientResults(results)
      setPatientSearching(false)
    }, 300)
  }

  function selectPatient(child: any) {
    const name = [child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label
    setLinkedChildId(child.id)
    setLinkedChildName(name)
    if (child.date_of_birth) setLinkedChildDob(child.date_of_birth)
    setPatientQuery('')
    setPatientResults([])
  }

  useEffect(() => {
    async function load() {
      setLoading(true)
      // Reset note-scoped state before loading — critical when the
      // active child changes (sibling tab switch). Without this, form
      // fields from the previous child's note leak into the new one.
      setNoteId(null)
      setIsSigned(false)
      setChiefComplaint('')
      setSubjective('')
      setObjective('')
      setAssessment('')
      setPlan('')
      setDiagnoses([])
      setCptCodes([])
      setPhotos([])
      setFiles([])
      setVaccineEntries([])
      setLabSendouts([])
      setLabs(emptyLabs())
      setVitals(emptyVitals())
      setMedicalHistory('')
      setProviderRole(null)
      setCoSignedAt(null)
      setCoSignedByName(null)

      const [note, vitalsData, schedule, templates, childData] = await Promise.all([
        getEncounterNote({ appointment_id: appointment.id, ...(linkedChildId ? { child_id: linkedChildId } : {}) }).catch(() => null),
        getVitals({ appointment_id: appointment.id, ...(linkedChildId ? { child_id: linkedChildId } : {}) }).catch(() => null),
        getFeeSchedule().catch(() => []),
        getNoteTemplates().catch(() => []),
        // Fetch child so we can pre-fill Medical History when the note
        // doesn't yet exist (fresh visit). For existing notes, the
        // GET already returns child_medical_history via JOIN.
        linkedChildId ? getChildrenByIds([linkedChildId]).catch(() => []) : Promise.resolve([]),
      ])
      setCustomTemplates(templates)
      setFeeSchedule(schedule as unknown as typeof feeSchedule)
      const childRecord = Array.isArray(childData) && childData.length ? childData[0] : null
      let resolvedChildId = linkedChildId
      logAudit('view_encounter_note', 'appointment', appointment.id)
      if (note) {
        setNoteId(note.id)
        setIsSigned(note.is_signed)
        setProviderRole(note.provider_role ?? null)
        setCoSignedAt(note.co_signed_at ?? null)
        setCoSignedByName(note.co_signed_by_name ?? null)
        // Medical history: signed notes lock to the snapshot taken at
        // sign time; drafts and new notes pre-fill from the child's
        // current chart value returned by the JOIN.
        setMedicalHistory(note.is_signed
          ? (note.medical_history_snapshot ?? '')
          : (note.medical_history_snapshot ?? note.child_medical_history ?? ''))
        setChiefComplaint(note.chief_complaint ?? '')
        setSubjective(note.subjective ?? '')
        setObjective(note.objective ?? '')
        setAssessment(note.assessment ?? '')
        const durMatch = (note.assessment ?? '').match(/Duration of visit: \S+ \((\d+)\)/)
        if (durMatch) setTeleDuration(durMatch[1])
        setPlan(note.plan ?? '')
        setDiagnoses(Array.isArray(note.diagnoses) ? note.diagnoses : [])
        setCptCodes(Array.isArray(note.cpt_codes) ? note.cpt_codes.map((c: any) => applyAutoModifier({ ...c, charge_amount: parseFloat(c.charge_amount) }, appointment.visit_type)) : [])
        setPhotos(Array.isArray(note.photos) ? note.photos : [])
        setFiles(Array.isArray((note as any).files) ? (note as any).files : [])
        if (Array.isArray(note.vaccine_administrations) && note.vaccine_administrations.length > 0)
          setVaccineEntries(note.vaccine_administrations)
        if (note.iv_administration) setIVFluidsRN(note.iv_administration)
        if (note.labs && typeof note.labs === 'object') setLabs({ ...emptyLabs(), ...note.labs })
        if (Array.isArray(note.lab_sendouts)) setLabSendouts(note.lab_sendouts.filter((x: unknown): x is string => typeof x === 'string'))
        if (note.note_type && NOTE_TYPES.includes(note.note_type)) setNoteType(note.note_type as NoteType)
        if (note.child_id && !childId) {
          resolvedChildId = note.child_id
          setLinkedChildId(note.child_id)
          if (note.child_first_name || note.child_last_name) {
            setLinkedChildName([note.child_first_name, note.child_last_name].filter(Boolean).join(' '))
          }
        }
      } else {
        // New note — auto-apply template + pre-fill Medical History
        // from the child's current chart value.
        setMedicalHistory(childRecord?.medical_history ?? '')
        const type = visitTypeToNoteType(appointment.visit_type)
        if (type === 'In-home vaccine administration') {
          setVaccineEntries([emptyVaccine()])
        } else if (type === 'RN IV fluids') {
          setIVFluidsRN(emptyIVFluidsRN())
        } else {
          const t = NOTE_TEMPLATES[type]
          setSubjective(t.subjective)
          setObjective(t.objective)
          if (t.assessment != null) setAssessment(t.assessment)
          if (t.plan) setPlan(t.plan)
        }

        // Default CPT codes to pre-fill per visit type. Only applies to
        // BRAND-NEW notes (this `else` branch means no existing note was
        // loaded). Provider edits/removes freely if the visit was higher/
        // lower complexity than the default. Sara 2026-10-05: removes
        // the "forgot to add the CPT" failure mode entirely.
        //
        // Paired visits: Sara 2026-10-05 confirmed CMAs can't sign notes,
        // so any CMA + telemedicine note that reaches this modal is the
        // MD/NP side — same E/M as a solo tele visit. The CVTech $50
        // convenience fee is attached silently at claim-gen time (see
        // api/encounter-notes/[id].ts), NOT in this pre-fill, so the
        // provider isn't dragged into billing-side convenience codes.
        //
        // RN in-home IV fluids (every alias) defaults to 96360 (hydration
        // IV infusion, initial 31-60 min) and ICD-10 E86.0 (dehydration).
        // Rendering provider gets forced to Dr. Sara DuMond server-side
        // (see api/encounter-notes/[id].ts) since RNs can't bill
        // independently. Sara 2026-10-06.
        // Every RN IV fluids variant defaults to BOTH 96360 (hydration IV
        // infusion, insurance-billable) AND CV11 (convenience fee for
        // in-home RN visit, non-covered → patient responsibility, charged
        // via Square auto-charge pipeline at claim-gen). Added CV11 to the
        // defaults 2026-10-07 after Karen Hinkle had to add it manually
        // and the system flipped the claim to self-pay on first sign
        // because 96360 wasn't on the note yet. Keep all 4 visit_type
        // aliases in sync — including the en-dash variant
        // "In-home IV fluids – RN only" that's used by the family-booking
        // flow (not a hyphen; U+2013).
        const DEFAULT_CPTS_FOR_VISIT_TYPE: Record<string, string[]> = {
          'In-home sick visit':              ['99349'],
          'Video telemedicine':              ['99213'],
          'CMA + telemedicine':              ['99213'],  // MD/NP paired side (CMA can't sign)
          'CMA + tele':                      ['99213'],  // alias (see CMA_TELE_ALIASES)
          'CMA visit — paired with MD/NP telemedicine screening': ['99213'],  // alias
          'Video telemedicine screening for IV fluids':           ['99213'],  // MD/NP screening side of IV pair
          'In-home vaccine administration':  ['90471'],
          'RN in-home IV fluids administration':             ['96360', 'CV11'],
          'In-home IV fluids':                               ['96360', 'CV11'],
          'In-home IV fluids – RN only':                     ['96360', 'CV11'],
          'RN IV fluids':                                    ['96360', 'CV11'],
          'RN IV fluid visit — paired with MD/NP screening': ['96360', 'CV11'],
          'RN IV fluids (outside referral)':                 ['96360', 'CV11'],
        }
        const defaultCodes = DEFAULT_CPTS_FOR_VISIT_TYPE[appointment.visit_type] ?? []
        if (defaultCodes.length > 0) {
          const defaultsFromSchedule = defaultCodes
            .map(code => schedule.find((s: any) => String(s.code) === code))
            .filter(Boolean)
            .map((s: any) => applyAutoModifier({
              ...s,
              charge_amount: parseFloat(s.charge_amount),
            }, appointment.visit_type))
          if (defaultsFromSchedule.length > 0) {
            setCptCodes(defaultsFromSchedule)
          }
        }
        // Default diagnosis for IV fluids visits — every one of these is
        // a dehydration treatment (E86.0). Mirrors the CPT auto-fill
        // pattern above. Keep in sync with DEFAULT_CPTS_FOR_VISIT_TYPE.
        const DEFAULT_DX_FOR_VISIT_TYPE: Record<string, Array<{ code: string; name: string }>> = {
          'RN in-home IV fluids administration':             [{ code: 'E86.0', name: 'Dehydration' }],
          'In-home IV fluids':                               [{ code: 'E86.0', name: 'Dehydration' }],
          'In-home IV fluids – RN only':                     [{ code: 'E86.0', name: 'Dehydration' }],
          'RN IV fluids':                                    [{ code: 'E86.0', name: 'Dehydration' }],
          'RN IV fluid visit — paired with MD/NP screening': [{ code: 'E86.0', name: 'Dehydration' }],
          'RN IV fluids (outside referral)':                 [{ code: 'E86.0', name: 'Dehydration' }],
        }
        const defaultDx = DEFAULT_DX_FOR_VISIT_TYPE[appointment.visit_type] ?? []
        if (defaultDx.length > 0) {
          setDiagnoses(defaultDx)
        }
      }
      if (vitalsData) {
        setVitals({
          temperature_f:    vitalsData.temperature_f    != null ? String(vitalsData.temperature_f)    : '',
          heart_rate:       vitalsData.heart_rate       != null ? String(vitalsData.heart_rate)       : '',
          respiratory_rate: vitalsData.respiratory_rate != null ? String(vitalsData.respiratory_rate) : '',
          oxygen_saturation:vitalsData.oxygen_saturation!= null ? String(vitalsData.oxygen_saturation): '',
          weight_lbs:       vitalsData.weight_lbs       != null ? String(vitalsData.weight_lbs)       : '',
          height_in:        vitalsData.height_in        != null ? String(vitalsData.height_in)        : '',
          systolic_bp:      vitalsData.systolic_bp      != null ? String(vitalsData.systolic_bp)      : '',
          diastolic_bp:     vitalsData.diastolic_bp     != null ? String(vitalsData.diastolic_bp)     : '',
        })
      }
      if (resolvedChildId) {
        const children = await getChildrenByIds([resolvedChildId]).catch(() => [])
        const child = children?.[0]
        if (child) {
          // Always refresh name + dob to the active child — previously
          // this was guarded on `!linkedChildName` which left the
          // previous sibling's name sticking after a tab switch.
          if (child.first_name || child.last_name) {
            setLinkedChildName([child.first_name, child.last_name].filter(Boolean).join(' '))
          } else {
            setLinkedChildName(null)
          }
          if (child.date_of_birth) setLinkedChildDob(child.date_of_birth)
          else setLinkedChildDob(null)

          // Self-pay detection — match any variation of the string
          // "self-pay" / "self pay" / "selfpay". Mirrors the server
          // resolvePayer logic so the warning and the actual payer
          // assignment agree.
          const isSelfPay = /self[\s-]*pay/i.test(String((child as any).insurance_provider ?? ''))
          setIsSelfPayPatient(isSelfPay)
          // Show the warning only when the patient is self-pay AND the
          // note hasn't been ack'd yet. If there's no note row yet
          // (fresh unsaved draft), ack is definitionally null → show it.
          const alreadyAcked = !!(note as any)?.self_pay_warning_acknowledged_at
          if (isSelfPay && !alreadyAcked) setShowSelfPayWarning(true)
          else setShowSelfPayWarning(false)
        }
      }
      setLoading(false)
    }
    load()
  }, [appointment.id, linkedChildId])

  // Build the tab list of all kids seen at this visit — primary +
  // siblings — once at mount. Driven by the sibling_children array the
  // server attached to the appointment. Separate effect from the note
  // load so tab switching doesn't re-fetch the tab list.
  useEffect(() => {
    const ids: string[] = []
    if (childId) ids.push(childId)
    const sibs: any[] = Array.isArray((appointment as any).sibling_children)
      ? (appointment as any).sibling_children : []
    for (const s of sibs) { if (s?.id) ids.push(String(s.id)) }
    if (ids.length <= 1) {
      // Solo appointment — no tab bar needed. Still populate so the
      // header can show the active kid's name consistently.
      if (!ids.length) { setAllKids([]); return }
    }
    getChildrenByIds(ids).then((rows: any[]) => {
      const byId = new Map<string, any>()
      for (const r of rows) byId.set(String(r.id), r)
      setAllKids(ids.map(id => {
        const r = byId.get(id)
        const name = r
          ? ([r.first_name, r.last_name].filter(Boolean).join(' ') || r.display_label || 'Patient')
          : 'Patient'
        return { id, name }
      }))
    }).catch(() => { /* tabs stay empty — modal still works single-kid */ })
  }, [appointment.id, childId])

  async function switchChild(newId: string) {
    if (newId === linkedChildId) return
    // Persist the current kid's work before swapping. Skipped on signed
    // notes (no edits) and when nothing has been entered yet.
    const hasWork = !!noteId || !!chiefComplaint || !!subjective || !!objective
      || !!assessment || !!plan || diagnoses.length > 0 || cptCodes.length > 0
    if (!isSigned && hasWork) {
      try { await saveDraft() } catch { /* if save failed, still switch; user keeps the edited form reloaded on tab re-click */ }
    }
    setLinkedChildId(newId)
  }

  function onIcdQueryChange(q: string) {
    setIcdQuery(q)
    if (icdTimer.current) clearTimeout(icdTimer.current)
    if (!q.trim()) { setIcdResults([]); return }
    icdTimer.current = setTimeout(async () => {
      setIcdSearching(true)
      try {
        const url = `https://clinicaltables.nlm.nih.gov/api/icd10cm/v3/search?sf=code,name&df=code,name&terms=${encodeURIComponent(q)}&maxList=8`
        const resp = await fetch(url)
        if (!resp.ok) throw new Error(`ICD-10 lookup failed (${resp.status})`)
        const data = await resp.json()
        const codes: string[] = data[1] ?? []
        const displayRows: string[][] = data[3] ?? []
        // data[1] = codes, data[3] = [[code, name], ...] with df=code,name
        setIcdResults(filterBlockedIcdResults(codes.map((code, i) => ({ code, name: displayRows[i]?.[1] ?? displayRows[i]?.[0] ?? '' }))))
      } catch {
        setIcdResults([])
      }
      setIcdSearching(false)
    }, 300)
  }

  function addDiagnosis(dx: Diagnosis) {
    if (!diagnoses.find(d => d.code === dx.code)) {
      setDiagnoses(prev => [...prev, dx])
    }
    setIcdQuery('')
    setIcdResults([])
  }

  function removeDiagnosis(code: string) {
    setDiagnoses(prev => prev.filter(d => d.code !== code))
  }

  async function saveDiagnosesEdit(updatedDiagnoses: Diagnosis[]) {
    if (!noteId) return
    setSavingDx(true)
    try {
      await updateEncounterNote(noteId, { diagnoses: updatedDiagnoses })
      setEditingDx(false)
      setIcdQuery('')
      setIcdResults([])
    } catch {
      alert('Failed to save diagnoses')
    } finally {
      setSavingDx(false)
    }
  }

  function buildNoteBody() {
    return {
      appointment_id: appointment.id,
      child_id: linkedChildId,
      provider_id: providerId,
      note_type: noteType,
      chief_complaint: chiefComplaint || null,
      subjective: (noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? null : (subjective || null),
      objective: (noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? null : (objective || null),
      assessment: (noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? null : (assessment || null),
      plan: (noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? null : (plan || null),
      vaccine_administrations: noteType === 'In-home vaccine administration' ? vaccineEntries : null,
      iv_administration: noteType === 'RN IV fluids' ? ivFluidsRN : null,
      // Labs are only meaningful on physical / sick / IV screening visits.
      // Send null on vaccine + RN IV fluids notes where the section is
      // hidden entirely so the server doesn't persist stale state.
      labs: (noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? null : labs,
      // Lab send-outs — array of tag strings (see supplies_catalog.
      // associated_sendout_tag). Signals which Luxor-type supplies
      // were consumed on this visit. Sara 2026-11-19.
      lab_sendouts: (noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? null : labSendouts,
      diagnoses,
      cpt_codes: cptCodes,
      photos,
      files,
      // Include current textarea value as the snapshot. For drafts,
      // this preserves in-progress edits. On sign, the server writes
      // this back to children.medical_history so the chart stays in
      // sync AND freezes it on the note for historical accuracy.
      medical_history_snapshot: medicalHistory,
    }
  }

  function buildVitalsBody() {
    const toNum = (s: string) => s.trim() !== '' ? parseFloat(s) : null
    const toInt = (s: string) => s.trim() !== '' ? parseInt(s, 10) : null
    return {
      appointment_id: appointment.id,
      child_id: linkedChildId,
      temperature_f: toNum(vitals.temperature_f),
      heart_rate: toInt(vitals.heart_rate),
      respiratory_rate: toInt(vitals.respiratory_rate),
      oxygen_saturation: toInt(vitals.oxygen_saturation),
      weight_lbs: toNum(vitals.weight_lbs),
      height_in: toNum(vitals.height_in),
      systolic_bp: toInt(vitals.systolic_bp),
      diastolic_bp: toInt(vitals.diastolic_bp),
    }
  }

  async function saveDraft() {
    setSaving(true)
    setSaveError(null)
    setSaveSuccess(null)
    try {
      const [note] = await Promise.all([
        noteId
          ? updateEncounterNote(noteId, buildNoteBody())
          : createEncounterNote(buildNoteBody()),
        saveVitals(buildVitalsBody()),
      ])
      if (!noteId) setNoteId(note.id)
      setSaveSuccess('Draft saved')
      setTimeout(() => setSaveSuccess(null), 3000)
    } catch (e: any) {
      console.error('[EncounterNoteModal] saveDraft failed:', e)
      setSaveError(e?.message ?? 'Failed to save draft. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function unlockNote() {
    if (!noteId) return
    setSaving(true)
    try {
      await updateEncounterNote(noteId, { is_signed: false })
      setIsSigned(false)
    } catch (e: any) {
      // Previously bubbled up uncaught — the saving spinner would reset
      // via finally but nothing on screen told the provider the unlock
      // had failed. Note-signing lifecycle is clinically / medico-legally
      // sensitive, so surface the error explicitly. Sara 2026-12-07.
      alert(`Couldn't unlock the note: ${e?.message ?? 'unknown error'}. Please try again.`)
    } finally {
      setSaving(false)
    }
  }

  // Pre-sign gate: catch coding mistakes while the provider can still fix
  // them. Previously, dirty claims (missing dx, missing CPT, $0 line,
  // missing patient DOB) silently got generated and had to be caught
  // downstream by Andrea / the auto-ready scrubber. Sara 2026-10-06:
  // "the whole idea is to flag the provider if something isn't right with
  // their codes before they close and sign the note." Blocks sign on
  // errors; the provider either fixes inline or (for chart-data issues)
  // escalates to admin.
  function preSignGate(): string[] {
    const errors: string[] = []
    if (diagnoses.length === 0) {
      errors.push('No diagnoses on the note — add at least one ICD-10 code before signing.')
    }
    if (cptCodes.length === 0) {
      errors.push('No CPT codes on the note — add at least one procedure code before signing.')
    }
    // The $0 charge check was removed 2026-10-20. Rule now: a CPT and
    // an ICD-10 are required to sign; dollar amount is not enforced.
    // NC (No Charge) and other legitimately-zero codes now sign cleanly.
    if (!linkedChildDob) {
      errors.push('Patient date of birth is missing on the chart — ask admin to add it before signing.')
    }
    return errors
  }

  async function acknowledgeSelfPayWarning() {
    setSelfPayAckSaving(true)
    try {
      let idToAck = noteId
      if (!idToAck) {
        // Create a draft so we have a row to write the ack onto, then
        // adopt its id. Minimal body — just enough for the create to
        // succeed; downstream saves will fill in the real content.
        const draft = await createEncounterNote(buildNoteBody())
        idToAck = draft.id
        setNoteId(draft.id)
      }
      if (!idToAck) throw new Error('Could not resolve note id to save the acknowledgement')
      await updateEncounterNote(idToAck, { self_pay_warning_acknowledged_at: new Date().toISOString() })
      setShowSelfPayWarning(false)
    } catch (e: any) {
      console.error('[self-pay warning] ack save failed:', e?.message)
      // Even on failure, close the modal — the warning has been seen.
      // Next reopen will show it again, which is the right behavior if
      // the ack didn't persist.
      setShowSelfPayWarning(false)
    } finally {
      setSelfPayAckSaving(false)
    }
  }

  // Hard-block sign when a self-pay patient's note still has insurance-
  // category CPTs. Returns the offending rows so the modal can list
  // them with the patient name. Sara 2026-12-01 — Robert Lutz case.
  function insuranceCodesOnSelfPayNote(): Array<{ code: string; desc: string }> {
    if (!isSelfPayPatient) return []
    return cptCodes
      .filter((c: any) => String(c?.category ?? '') === 'Procedure')
      .map((c: any) => ({ code: String(c?.code ?? ''), desc: String(c?.description ?? '') }))
  }

  async function signNote(opts: { skipCvReminder?: boolean; skipPocReminder?: boolean } = {}) {
    setSigning(true)
    setSignError(null)
    // Self-pay hard block — if the patient is self-pay AND there are
    // any insurance-category CPT codes on the note, open the block
    // modal and refuse to sign. The only way out is Cancel → fix codes.
    const offenders = insuranceCodesOnSelfPayNote()
    if (offenders.length > 0) {
      setSignBlockRows(offenders)
      setShowSignBlockModal(true)
      setSigning(false)
      return
    }
    // Run the pre-sign gate BEFORE touching the DB. If anything fails,
    // show every error at once (not one-at-a-time) so the provider can
    // fix all of them in one pass.
    const preErrors = preSignGate()
    if (preErrors.length > 0) {
      setSignError('Can\'t sign yet — fix these first:\n• ' + preErrors.join('\n• '))
      setSigning(false)
      return
    }
    // Soft CV-fee reminder. Fires the first time a provider clicks Sign
    // on a note that doesn't carry any CV* code, UNLESS the visit type
    // is one that legitimately has no CV fee (CPR class, text visit).
    // Non-blocking — "Sign anyway" proceeds, X-out returns to the note
    // so they can add the fee and click Sign again. Sara 2026-12-07.
    if (!opts.skipCvReminder) {
      const vt = String(appointment?.visit_type ?? '')
      const cvNotApplicable =
        /^text visit$/i.test(vt) ||
        /^in-home cpr class/i.test(vt)
      const hasCvCode = cptCodes.some(c => /^CV/i.test(String(c?.code ?? '')))
      if (!cvNotApplicable && !hasCvCode) {
        setShowCvReminder(true)
        setSigning(false)
        return
      }
    }
    // Soft POC-test reminder. Fires if the provider checked a POC-test
    // box in the labs section but never added the matching CPT code
    // (insurance-side OR self-pay-side) to the Procedures & Fees list.
    // Same non-blocking UX as the CV reminder. Sara 2026-12-07.
    if (!opts.skipPocReminder) {
      const codeSet = new Set(cptCodes.map(c => String(c?.code ?? '')))
      const codePresent = (...codes: string[]) => codes.some(c => codeSet.has(c))
      const missing: string[] = []
      if (labs.rapid_strep.checked         && !codePresent('87880', 'SelfStre'))                        missing.push('Rapid strep — add 87880 (or SelfStre for self-pay)')
      if (labs.rapid_flu_covid.checked     && !codePresent('87812', 'SelfFluC'))                        missing.push('Rapid flu/COVID — add 87812 (or SelfFluC for self-pay)')
      // Rapid Flu/RSV/COVID: there is no CPT that specifically covers
      // the rapid Flu + RSV + COVID panel. We bill 87428 (rapid Flu +
      // COVID, no RSV) in this scenario because it's the closest
      // match. Prior suggestion was 87637 (molecular Flu/RSV/COVID) —
      // wrong for a rapid antigen test and was generating incorrect
      // guidance. Sara 2026-12-14.
      if (labs.rapid_flu_rsv_covid.checked && !codePresent('87428', '87637', '87631', 'SelfFluRCC', 'SelfFluR')) missing.push('Rapid flu/RSV/COVID — add 87428 (or the self-pay equivalent)')
      if (labs.urine_dipstick.checked      && !codePresent('81002', 'SLFUrine'))                        missing.push('Urine dipstick — add 81002 (or SLFUrine for self-pay)')
      if (labs.fingerstick_glucose.checked && !codePresent('82962', 'SelfGluc'))                        missing.push('Fingerstick glucose — add 82962 (or the self-pay equivalent)')
      if (missing.length > 0) {
        setPocMissingList(missing)
        setShowPocReminder(true)
        setSigning(false)
        return
      }
    }
    try {
      // Save vitals FIRST and let any failure surface. Previously this was
      // wrapped in .catch(() => {}) which meant a bad vitals payload would
      // silently vanish while the note got signed successfully. Provider
      // would think the visit was documented and only discover missing
      // vitals reviewing later. See memory:
      // feedback_api_numeric_sanitization.md (empty-string-to-numeric was
      // the most common vitals-save failure).
      try {
        await saveVitals(buildVitalsBody())
      } catch (e: any) {
        setSignError(`Vitals didn't save — the note is not signed. ${e?.message ?? ''}`.trim())
        return
      }
      let note: any
      if (noteId) {
        note = await updateEncounterNote(noteId, { ...buildNoteBody(), is_signed: true })
      } else {
        const draft = await createEncounterNote(buildNoteBody())
        note = await updateEncounterNote(draft.id, { is_signed: true })
        setNoteId(draft.id)
      }
      setIsSigned(true)
      setCptOpen(false)
      if (!noteId) setNoteId(note.id)
    } catch (e: any) {
      setSignError(e.message ?? 'Failed to sign note')
    } finally {
      setSigning(false)
    }
  }

  async function handleCoSign() {
    if (!noteId) return
    setCoSigning(true); setCoSignError(null)
    try {
      const updated = await coSignEncounterNote(noteId)
      setCoSignedAt(updated.co_signed_at ?? null)
      setCoSignedByName(updated.co_signed_by_name ?? null)
    } catch (e: any) {
      setCoSignError(e?.message ?? 'Failed to co-sign note')
    } finally {
      setCoSigning(false)
    }
  }

  async function handleUndoCoSign() {
    if (!noteId) return
    if (!window.confirm('Remove your co-signature from this note?')) return
    setCoSigning(true); setCoSignError(null)
    try {
      const updated = await undoCoSignEncounterNote(noteId)
      setCoSignedAt(updated.co_signed_at ?? null)
      setCoSignedByName(updated.co_signed_by_name ?? null)
    } catch (e: any) {
      setCoSignError(e?.message ?? 'Failed to remove co-signature')
    } finally {
      setCoSigning(false)
    }
  }

  const readOnly = isSigned

  const inputCls = `w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] font-sans bg-white disabled:bg-[#F8F8F6] disabled:text-[#1A1A2E] disabled:cursor-not-allowed`
  const textareaCls = `w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] font-sans resize-none bg-white disabled:bg-[#F8F8F6] disabled:text-[#1A1A2E] disabled:cursor-not-allowed`
  const sectionHeader = `text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-3`

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => !saving && !signing && onClose()} />
      <div className="relative bg-[#FAFAF8] rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E8E8E4] bg-white flex-shrink-0">
          <div>
            <div className="font-display text-[16px] font-medium text-[#1A1A2E]">Encounter Note</div>
            <div className="text-[12px] text-[#1A1A2E] mt-0.5">
              {appointment.visit_type} · {formatApiDate(appointment.scheduled_date)}
            </div>
            {(linkedChildName || linkedChildDob) && (
              <div className="mt-1.5 flex items-center gap-2">
                {linkedChildName && (
                  <span className="text-[14px] font-semibold text-[#1A1A2E]">{linkedChildName}</span>
                )}
                {linkedChildDob && (
                  <span className="text-[12px] text-[#666]">
                    DOB {formatApiDate(linkedChildDob, 'MM/dd/yyyy')}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* Open the full chart in a new tab so the provider can look
                up allergies / meds / past visits without losing the
                draft note. Sara 2026-11-11 — she doesn't want to have
                to save draft + close modal + re-search the patient. */}
            {linkedChildId && (
              <a href={`/admin/chart/${linkedChildId}`} target="_blank" rel="noreferrer"
                title="Open the patient's full chart in a new tab — your draft stays here"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-[#7F77DD] bg-white text-[#7F77DD] hover:bg-[#EEEDFE]">
                <FileText size={11} /> Open chart
              </a>
            )}
            {isSigned && (
              <>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#E1F5EE] text-[#085041]">
                  Signed
                </span>
                {/* Download the signed note as HTML in a new tab so Sara
                    and Andrea can save-as-PDF for payer-portal uploads
                    straight from the modal — previously they had to
                    close it and route through the chart or claim card.
                    Sara 2026-10-14. */}
                {noteId && (
                  <button
                    onClick={() => downloadEncounterNoteHtml(noteId).catch(e => alert(e?.message ?? 'Download failed'))}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#F1EFE8] text-[#555] text-[12px] font-medium rounded-lg hover:bg-[#E8E4D8] transition-colors"
                    title="Opens the signed note in a new tab. Use browser Print → Save as PDF for payer-portal upload."
                  >
                    <Download size={13} /> Download
                  </button>
                )}
                <Button variant="secondary" size="sm" onClick={unlockNote} loading={saving}>
                  Unlock note
                </Button>
              </>
            )}
            {/* Supervising-physician co-signature. Optional per Sara's
                ask 2026-09-19 — visible for MDs on NP-signed notes.
                Gated by uses_cosign_workflow — solo-MD practices like
                Sarah Cash don't need this UI at all. */}
            <FlagGate flag="uses_cosign_workflow">
            {isSigned && coSignedAt && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#EEF1F8] text-[#31447A]"
                    title={`Co-signed by ${coSignedByName ?? 'supervising physician'} on ${new Date(coSignedAt).toLocaleString()}`}>
                Co-signed{coSignedByName ? ` · ${coSignedByName}` : ''}
              </span>
            )}
            {isSigned && providerRole === 'PNP' && currentProvider?.role === 'MD' && !coSignedAt && (
              <Button variant="secondary" size="sm" onClick={handleCoSign} loading={coSigning}>
                Co-sign as supervising physician
              </Button>
            )}
            {isSigned && coSignedAt && currentProvider?.role === 'MD' && (
              <Button variant="secondary" size="sm" onClick={handleUndoCoSign} loading={coSigning}>
                Remove co-signature
              </Button>
            )}
            {coSignError && (
              <span className="text-[11px] text-[#991B1B]">{coSignError}</span>
            )}
            </FlagGate>
            {!readOnly && (
              <>
                <Button variant="secondary" size="sm" onClick={saveDraft} loading={saving} disabled={signing}>
                  Save draft
                </Button>
                <Button variant="teal" size="sm" onClick={() => signNote()} loading={signing} disabled={saving}>
                  Sign note
                </Button>
              </>
            )}
            <button
              onClick={launchDoseSpot}
              disabled={dsLaunching || !linkedChildId}
              title={!linkedChildId ? 'Link a patient to prescribe' : 'Open DoseSpot e-prescribing'}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#EEEDFE] text-[#3C3489] text-[12px] font-medium rounded-lg hover:bg-[#7F77DD] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <FlaskConical size={13} />
              {dsLaunching ? 'Opening…' : 'Prescribe'}
            </button>
            {showLabOrders && (
              <button
                onClick={() => linkedChildId && window.open(`/chart/${linkedChildId}?tab=labs`, '_blank', 'noopener,noreferrer')}
                disabled={!linkedChildId}
                title={!linkedChildId ? 'Link a patient to order labs' : 'Open the Labs tab on the chart to place an outside-lab order'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#EEEDFE] text-[#3C3489] text-[12px] font-medium rounded-lg hover:bg-[#7F77DD] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <TestTube size={13} />
                Order labs
              </button>
            )}
            {showSchoolNote && (
              <button
                onClick={() => setSchoolNoteOpen(true)}
                disabled={!linkedChildId}
                title={!linkedChildId ? 'Link a patient to generate a school note' : 'Generate a school absence note and email it to the parent'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#EEEDFE] text-[#3C3489] text-[12px] font-medium rounded-lg hover:bg-[#7F77DD] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <FileText size={13} />
                School note
              </button>
            )}
            {showIvFluids && (
              <button
                onClick={openRnIvOrder}
                disabled={rnIvOpening || !linkedChildId}
                title={!linkedChildId ? 'Link a patient to order IV fluids' : 'Send an in-home RN to run IV fluids'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#EEEDFE] text-[#3C3489] text-[12px] font-medium rounded-lg hover:bg-[#7F77DD] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Droplet size={13} />
                {rnIvOpening ? 'Loading…' : 'Order IV fluids'}
              </button>
            )}
            {showCmaOrder && (
              <button
                onClick={openCmaOrder}
                disabled={cmaOpening || !linkedChildId}
                title={!linkedChildId ? 'Link a patient to order an in-home CMA visit' : 'Send an in-home CMA to collect labs / do diagnostics'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#EEEDFE] text-[#3C3489] text-[12px] font-medium rounded-lg hover:bg-[#7F77DD] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <TestTube size={13} />
                {cmaOpening ? 'Loading…' : 'Order CMA visit'}
              </button>
            )}
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[#F1EFE8] text-[#1A1A2E] ml-1">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Sibling tabs — only when the parent booked more than one kid
            at this visit. Each tab's kid gets their own note + claim.
            Switching autosaves the current draft before swapping. */}
        {allKids.length > 1 && (
          <div className="flex items-center gap-1.5 px-6 py-2 bg-white border-b border-[#E8E8E4] flex-shrink-0 overflow-x-auto">
            <span className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mr-1 flex-shrink-0">Signing for</span>
            {allKids.map(kid => {
              const isActive = linkedChildId === kid.id
              return (
                <button
                  key={kid.id}
                  onClick={() => switchChild(kid.id)}
                  disabled={saving || signing || isActive}
                  className={`px-3 py-1 rounded-full text-[12px] font-medium whitespace-nowrap transition-colors
                    ${isActive
                      ? 'bg-[#7F77DD] text-white cursor-default'
                      : 'bg-[#F1EFE8] text-[#555] hover:bg-[#E8E4D8]'}`}
                  title={isActive ? 'Currently working on this child\'s note' : `Switch to ${kid.name}'s note — autosaves current draft first`}>
                  {kid.name}
                </button>
              )
            })}
          </div>
        )}

        {/* Body */}
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-[#1A1A2E] text-[13px]">Loading…</div>
        ) : (
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">

            {/* Patient link — shown for manually-added appointments */}
            {!childId && (
              <section>
                <div className={sectionHeader}>Patient</div>
                {linkedChildId && linkedChildName ? (
                  <div className="flex items-center justify-between px-3 py-2.5 border border-[#1D9E75] rounded-lg bg-[#F0FAF6]">
                    <div className="flex items-center gap-2">
                      <UserRound size={15} className="text-[#1D9E75] flex-shrink-0" />
                      <span className="text-[14px] font-medium text-[#1A1A2E]">{linkedChildName}</span>
                      <span className="text-[11px] text-[#1A1A2E]">— note will appear in their chart</span>
                    </div>
                    {!readOnly && (
                      <button onClick={() => { setLinkedChildId(null); setLinkedChildName(null) }}
                        className="text-[11px] text-[#1A1A2E] hover:text-[#1A1A2E] ml-3 flex-shrink-0">
                        × Unlink
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="relative">
                    <div className="relative">
                      <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#1A1A2E]" />
                      <input type="text" placeholder="Search patient name to link to chart (optional)…"
                        value={patientQuery}
                        onChange={e => onPatientQueryChange(e.target.value)}
                        disabled={readOnly}
                        className="w-full pl-8 pr-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] font-sans disabled:bg-[#F8F8F6] disabled:text-[#1A1A2E]" />
                    </div>
                    {(patientSearching || patientResults.length > 0) && (
                      <div className="absolute z-10 w-full mt-1 border border-[#E8E8E4] rounded-xl bg-white shadow-lg overflow-hidden">
                        {patientSearching && (
                          <div className="px-3 py-2 text-[12px] text-[#1A1A2E]">Searching…</div>
                        )}
                        {!patientSearching && patientResults.map((child: any) => {
                          const name = [child.first_name, child.last_name].filter(Boolean).join(' ') || child.display_label
                          return (
                            <button key={child.id} onClick={() => selectPatient(child)}
                              className="w-full text-left px-3 py-2 hover:bg-[#FAFAF8] border-b border-[#F1EFE8] last:border-0 transition-colors">
                              <div className="text-[13px] font-medium text-[#1A1A2E]">{name}</div>
                              {child.family_display_name && (
                                <div className="text-[11px] text-[#1A1A2E]">{child.family_display_name}</div>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {!readOnly && !patientQuery && (
                      <p className="text-[11px] text-[#1A1A2E] mt-1">Leave blank to save without linking to a patient chart.</p>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* Note type */}
            <section>
              <div className={sectionHeader}>Note type</div>
              <select
                value={noteType}
                onChange={e => !readOnly && onNoteTypeChange(e.target.value as NoteType)}
                disabled={readOnly}
                className={`w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] font-sans outline-none focus:border-[#7F77DD] bg-white disabled:bg-[#F8F8F6] disabled:text-[#1A1A2E] disabled:cursor-not-allowed`}>
                {NOTE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
              {showTemplatePrompt && (
                <div className="mt-2 flex items-center justify-between gap-3 px-3 py-2.5 bg-[#FEF3E8] border border-[#FAC775] rounded-lg">
                  <span className="text-[12px] text-[#633806]">Apply the <strong>{noteType}</strong> template? This will replace your current note content.</span>
                  <div className="flex gap-2 flex-shrink-0">
                    <button onClick={() => setShowTemplatePrompt(false)}
                      className="text-[11px] text-[#633806] hover:underline">Keep current</button>
                    <button onClick={() => applyTemplate(noteType)}
                      className="text-[11px] font-semibold text-white bg-[#EF9F27] px-2.5 py-1 rounded-lg hover:bg-[#d98e20] transition-colors">Apply</button>
                  </div>
                </div>
              )}

              {/* Custom templates */}
              {!readOnly && (
                <div className="mt-2 relative">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <button
                        onClick={() => { setShowCustomTemplateMenu(v => !v); setShowSaveForm(false) }}
                        className="flex items-center gap-1.5 text-[12px] text-[#7F77DD] font-medium border border-[#7F77DD]/30 rounded-lg px-3 py-1.5 hover:bg-[#7F77DD]/8 transition-all w-full justify-between">
                        <span>My Templates {customTemplates.length > 0 ? `(${customTemplates.length})` : ''}</span>
                        <ChevronDown size={12} />
                      </button>
                      {showCustomTemplateMenu && (
                        <div className="absolute top-full left-0 mt-1 w-72 bg-white border border-[#E8E8E4] rounded-xl shadow-lg z-50 overflow-hidden">
                          {customTemplates.length === 0 ? (
                            <div className="px-4 py-3 text-[12px] text-[#1A1A2E]">No saved templates yet.</div>
                          ) : (
                            <>
                              {customTemplates.filter((t: any) => !t.is_shared).length > 0 && (
                                <div className="px-3 pt-2 pb-1 text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider">My Templates</div>
                              )}
                              {customTemplates.filter((t: any) => !t.is_shared).map((t: any) => (
                                <div key={t.id} className="flex items-center gap-1 px-3 py-1.5 hover:bg-[#FAFAF8] group">
                                  <button onClick={() => applyCustomTemplate(t)} className="flex-1 text-left text-[13px] text-[#1A1A2E]">{t.name}</button>
                                  <button onClick={() => openSaveForm(t)} className="text-[#1A1A2E] hover:text-[#7F77DD] p-1 opacity-0 group-hover:opacity-100 text-[11px]">Edit</button>
                                  <button onClick={() => deleteCustomTemplate(t.id)} className="text-[#1A1A2E] hover:text-[#791F1F] p-1 opacity-0 group-hover:opacity-100"><Trash2 size={11} /></button>
                                </div>
                              ))}
                              {customTemplates.filter((t: any) => t.is_shared).length > 0 && (
                                <div className="px-3 pt-2 pb-1 text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider border-t border-[#E8E8E4] mt-1">Practice Templates</div>
                              )}
                              {customTemplates.filter((t: any) => t.is_shared).map((t: any) => (
                                <div key={t.id} className="flex items-center gap-1 px-3 py-1.5 hover:bg-[#FAFAF8] group">
                                  <button onClick={() => applyCustomTemplate(t)} className="flex-1 text-left text-[13px] text-[#1A1A2E]">{t.name}</button>
                                  <button onClick={() => openSaveForm(t)} className="text-[#1A1A2E] hover:text-[#7F77DD] p-1 opacity-0 group-hover:opacity-100 text-[11px]">Edit</button>
                                  <button onClick={() => deleteCustomTemplate(t.id)} className="text-[#1A1A2E] hover:text-[#791F1F] p-1 opacity-0 group-hover:opacity-100"><Trash2 size={11} /></button>
                                </div>
                              ))}
                            </>
                          )}
                          <div className="border-t border-[#E8E8E4] px-3 py-2">
                            <button onClick={() => openSaveForm()} className="flex items-center gap-1.5 text-[12px] text-[#7F77DD] font-medium w-full">
                              <BookmarkPlus size={13} /> Save current note as template
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    <button onClick={() => { openSaveForm(); setShowCustomTemplateMenu(false) }}
                      className="flex items-center gap-1 text-[12px] text-[#7F77DD] font-medium border border-[#7F77DD]/30 rounded-lg px-3 py-1.5 hover:bg-[#7F77DD]/8 transition-all flex-shrink-0">
                      <BookmarkPlus size={13} /> Save as template
                    </button>
                  </div>

                  {showSaveForm && (
                    <div className="mt-2 border border-[#7F77DD]/30 rounded-xl p-3 bg-[#F7F6FF]">
                      <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">
                        {editingTemplateId ? 'Edit template' : 'Save as template'}
                      </div>
                      <input
                        type="text"
                        placeholder="Template name…"
                        value={saveFormName}
                        onChange={e => setSaveFormName(e.target.value)}
                        className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white mb-2"
                        autoFocus
                      />
                      <label className="flex items-center gap-2 text-[13px] text-[#555] cursor-pointer mb-3">
                        <input type="checkbox" checked={saveFormShare} onChange={e => setSaveFormShare(e.target.checked)}
                          className="w-4 h-4 accent-[#7F77DD]" />
                        Share with entire practice
                      </label>
                      <div className="flex gap-2">
                        <Button size="sm" loading={savingTemplate} onClick={saveAsTemplate}
                          disabled={!saveFormName.trim()}>
                          {editingTemplateId ? 'Update' : 'Save'}
                        </Button>
                        <Button size="sm" variant="secondary"
                          onClick={() => { setShowSaveForm(false); setEditingTemplateId(null) }}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Vitals */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && <section>
              <div className={sectionHeader}>Vitals</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">Temp (°F)</label>
                  <input type="number" step="0.1" placeholder="98.6" value={vitals.temperature_f}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, temperature_f: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">HR (bpm)</label>
                  <input type="number" placeholder="80" value={vitals.heart_rate}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, heart_rate: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">RR (br/min)</label>
                  <input type="number" placeholder="16" value={vitals.respiratory_rate}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, respiratory_rate: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">O2 sat (%)</label>
                  <input type="number" placeholder="99" value={vitals.oxygen_saturation}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, oxygen_saturation: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">Weight (lbs)</label>
                  <input type="number" step="0.1" placeholder="45.0" value={vitals.weight_lbs}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, weight_lbs: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">Height (in)</label>
                  <input type="number" step="0.1" placeholder="42.0" value={vitals.height_in}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, height_in: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">Systolic BP</label>
                  <input type="number" placeholder="120" value={vitals.systolic_bp}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, systolic_bp: e.target.value }))}
                    className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-[#555] block mb-1">Diastolic BP</label>
                  <input type="number" placeholder="80" value={vitals.diastolic_bp}
                    disabled={readOnly}
                    onChange={e => setVitals(v => ({ ...v, diastolic_bp: e.target.value }))}
                    className={inputCls} />
                </div>
              </div>
            </section>}

            {/* Chief Complaint */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && <section>
              <div className="flex items-center gap-2 mb-1">
                <span className={sectionHeader} style={{ marginBottom: 0 }}>Chief Complaint</span>
                {!readOnly && (
                  <DictationMic
                    label="Dictate chief complaint"
                    onTranscript={t => setChiefComplaint(prev => appendDictation(prev, t))} />
                )}
              </div>
              <input type="text" placeholder="e.g. Fever for 2 days" value={chiefComplaint}
                disabled={readOnly}
                onChange={e => setChiefComplaint(e.target.value)}
                className={inputCls} />
            </section>}

            {/* IV Fluids Telemedicine Screening Form */}
            {noteType === 'IV fluids telemedicine screening' && !readOnly && (() => {
              const pillCls = (active: boolean) =>
                `px-3 py-1 rounded-lg text-[12px] font-medium border transition-colors ${active ? 'bg-[#085041] text-white border-[#085041]' : 'bg-white text-[#555] border-[#E8E8E4] hover:border-[#085041]'}`
              const SINGLE = ({ field, opts }: { field: keyof IvScreeningHx; opts: string[] }) => (
                <div className="flex gap-1.5 flex-wrap mt-1.5">
                  {opts.map(opt => (
                    <button key={opt} type="button"
                      onClick={() => updateIvScreeningHx({ [field]: ivScreeningHx[field] === opt ? '' : opt })}
                      className={pillCls(ivScreeningHx[field] === opt)}>
                      {opt}
                    </button>
                  ))}
                </div>
              )
              const MULTI = ({ opts }: { opts: string[] }) => (
                <div className="flex gap-1.5 flex-wrap mt-1.5">
                  {opts.map(opt => {
                    const active = ivScreeningHx.redFlags.includes(opt)
                    return (
                      <button key={opt} type="button"
                        onClick={() => updateIvScreeningHx({ redFlags: active ? ivScreeningHx.redFlags.filter(v => v !== opt) : [...ivScreeningHx.redFlags, opt] })}
                        className={pillCls(active)}>
                        {opt}
                      </button>
                    )
                  })}
                </div>
              )
              const Q = ({ label, children }: { label: string; children: ReactNode }) => (
                <div>
                  <p className="text-[13px] text-[#1A1A2E] leading-snug">{label}</p>
                  {children}
                </div>
              )
              const subHead = 'text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-2 mt-1'
              return (
                <section>
                  <div className={sectionHeader}>IV Fluids Screening History</div>
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-4 space-y-4">
                    <div className={subHead}>History of Present Illness</div>
                    <Q label="When did symptoms begin?">
                      <SINGLE field="onset" opts={['Today', 'Yesterday', '2-3 days ago', 'More than 3 days ago']} />
                    </Q>
                    <Q label="What symptoms is the child having?">
                      <textarea rows={2} value={ivScreeningHx.symptoms}
                        onChange={e => updateIvScreeningHx({ symptoms: e.target.value })}
                        placeholder="Describe symptoms…"
                        className="mt-1.5 w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#085041] font-sans resize-none" />
                    </Q>
                    <Q label="Has the child been able to drink fluids today?">
                      <SINGLE field="fluidIntake" opts={['Yes normally', 'Some but much less than usual', 'Very little', 'Not at all — all oral fluids coming back up']} />
                    </Q>
                    <Q label="Have you tried oral rehydration solution (Pedialyte or electrolyte drink in small frequent sips)?">
                      <SINGLE field="orsTrialed" opts={['Yes and it helped', 'Yes but child vomits it up', 'Yes but child refuses', 'No']} />
                    </Q>
                    <Q label="When did the child last urinate?">
                      <SINGLE field="lastUrination" opts={['Within the last 4 hours', '4-8 hours ago', '8-12 hours ago', 'More than 12 hours ago', 'Not sure']} />
                    </Q>
                    <Q label="Has the child had diarrhea?">
                      <SINGLE field="diarrhea" opts={['No', 'Yes (mild 1-3x/day)', 'Yes (frequent 4+x/day)']} />
                    </Q>
                    <Q label="Has the child been vomiting?">
                      <SINGLE field="vomiting" opts={['No', 'Yes (1-2 times)', 'Yes (3-5 times)', 'Yes (more than 5 times)']} />
                    </Q>

                    <div className={subHead}>Assessment</div>
                    <Q label="How is the child acting right now?">
                      <SINGLE field="behavior" opts={['Normal', 'A little tired', 'Very tired/weak', 'Hard to wake up/unusually sleepy']} />
                    </Q>
                    <Q label="Are the lips or mouth dry?">
                      <SINGLE field="lipsDryness" opts={['No', 'A little', 'Very dry/cracked', 'Not sure']} />
                    </Q>
                    <Q label="Does the child make tears when crying?">
                      <SINGLE field="tearsCrying" opts={['Yes', 'No', 'Not sure']} />
                    </Q>
                    <Q label="Has the child had a fever? If so, what is the highest temp?">
                      <input type="text" value={ivScreeningHx.highestFever}
                        onChange={e => updateIvScreeningHx({ highestFever: e.target.value })}
                        placeholder="e.g. 102.4°F"
                        className="mt-1.5 w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#085041] font-sans" />
                    </Q>

                    <div className={subHead}>Red Flags (check all that apply)</div>
                    <MULTI opts={['Severe belly pain', 'Stiff neck', 'Trouble breathing', 'Confusion', 'Severe relentless headache', 'Bloody vomit/stool', 'Blue lips/skin', 'Seizures', 'Diabetes', 'Known kidney disease', 'None of the above']} />

                    <div className={subHead}>Medical History</div>
                    <Q label="Any chronic medical conditions?">
                      <input type="text" value={ivScreeningHx.chronicConditions}
                        onChange={e => updateIvScreeningHx({ chronicConditions: e.target.value })}
                        placeholder="None, or describe…"
                        className="mt-1.5 w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#085041] font-sans" />
                    </Q>
                    <Q label="Any medication allergies?">
                      <input type="text" value={ivScreeningHx.medicationAllergies}
                        onChange={e => updateIvScreeningHx({ medicationAllergies: e.target.value })}
                        placeholder="NKDA, or list allergies…"
                        className="mt-1.5 w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#085041] font-sans" />
                    </Q>
                    <Q label="Has the child recently received IV fluids?">
                      <SINGLE field="priorIvFluids" opts={['Yes', 'No']} />
                    </Q>
                  </div>
                  <p className="text-[11px] text-[#1A1A2E] mt-1.5">Responses auto-populate the Subjective field below.</p>
                </section>
              )
            })()}

            {/* Sports Physical Pre-Participation History */}
            {noteType === 'Sports physical' && !readOnly && (() => {
              const pillCls = (active: boolean) =>
                `px-3 py-1 rounded-lg text-[12px] font-medium border transition-colors ${active ? 'bg-[#7F77DD] text-white border-[#7F77DD]' : 'bg-white text-[#555] border-[#E8E8E4] hover:border-[#7F77DD]'}`
              const toggleMulti = (field: keyof SportsPxHx, opt: string) => {
                const arr = sportsHx[field] as string[]
                updateSportsHx({ [field]: arr.includes(opt) ? arr.filter(v => v !== opt) : [...arr, opt] })
              }
              const YNO = ({ field, otherField }: { field: keyof SportsPxHx; otherField: keyof SportsPxHx }) => (
                <div>
                  <div className="flex gap-2 mt-1.5">
                    {(['yes', 'no', 'other'] as const).map(opt => (
                      <button key={opt} type="button"
                        onClick={() => updateSportsHx({ [field]: sportsHx[field] === opt ? '' : opt })}
                        className={pillCls(sportsHx[field] === opt)}>
                        {opt === 'yes' ? 'Yes' : opt === 'no' ? 'No' : 'Other'}
                      </button>
                    ))}
                  </div>
                  {sportsHx[field] === 'other' && (
                    <input type="text" placeholder="Describe…" value={sportsHx[otherField] as string}
                      onChange={e => updateSportsHx({ [otherField]: e.target.value })}
                      className={`mt-1.5 ${inputCls}`} />
                  )}
                </div>
              )
              const MULTI = ({ field, otherField, opts }: { field: keyof SportsPxHx; otherField: keyof SportsPxHx; opts: string[] }) => (
                <div>
                  <div className="flex gap-1.5 flex-wrap mt-1.5">
                    {opts.map(opt => (
                      <button key={opt} type="button"
                        onClick={() => toggleMulti(field, opt)}
                        className={pillCls((sportsHx[field] as string[]).includes(opt))}>
                        {opt}
                      </button>
                    ))}
                  </div>
                  {(sportsHx[field] as string[]).includes('Other') && (
                    <input type="text" placeholder="Describe…" value={sportsHx[otherField] as string}
                      onChange={e => updateSportsHx({ [otherField]: e.target.value })}
                      className={`mt-1.5 ${inputCls}`} />
                  )}
                </div>
              )
              const Q = ({ label, children }: { label: string; children: ReactNode }) => (
                <div>
                  <p className="text-[13px] text-[#1A1A2E] leading-snug">{label}</p>
                  {children}
                </div>
              )
              const subHead = 'text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-2 mt-1'
              return (
                <section>
                  <div className={sectionHeader}>Pre-Participation History</div>
                  <div className="bg-white border border-[#E8E8E4] rounded-xl p-4 space-y-4">
                    <div className={subHead}>Personal Health</div>
                    <Q label="Do you get more tired or short of breath more quickly than your friends during exercise?">
                      <YNO field="shortOfBreath" otherField="shortOfBreathOther" />
                    </Q>
                    <Q label="Has a doctor ever restricted or denied your participation in sports for any reason?">
                      <YNO field="doctorRestricted" otherField="doctorRestrictedOther" />
                    </Q>
                    <Q label="Do you have any ongoing medical conditions?">
                      <MULTI field="medConditions" otherField="medConditionsOther"
                        opts={['Asthma', 'Anemia', 'Diabetes', 'Infections', 'Other', 'None of the above']} />
                    </Q>
                    <Q label="Have you ever had a head injury or concussion?">
                      <YNO field="headInjury" otherField="headInjuryOther" />
                    </Q>

                    <div className={subHead}>Family History</div>
                    <Q label="Has any family member or relative died of heart problems or had an unexpected or unexplained sudden death before age 50 (including drowning, unexplained car accident, or sudden infant death syndrome)?">
                      <MULTI field="familySuddenDeath" otherField="familySuddenDeathOther"
                        opts={['Maternal', 'Paternal', 'Sibling - brother', 'Sibling - sister', 'None of the above', 'Other']} />
                    </Q>
                    <Q label="Does anyone in your family have a heart problem, pacemaker or implanted defibrillator?">
                      <MULTI field="familyHeartProblem" otherField="familyHeartProblemOther"
                        opts={['Maternal', 'Paternal', 'Sibling - brother', 'Sibling - sister', 'None of the above', 'Other']} />
                    </Q>
                    <Q label="Has anyone in your family had unexplained fainting, unexplained seizures, or near drowning?">
                      <MULTI field="familyFainting" otherField="familyFaintingOther"
                        opts={['Maternal', 'Paternal', 'Sibling - brother', 'Sibling - sister', 'None of the above', 'Other']} />
                    </Q>

                    <div className={subHead}>Social History</div>
                    <Q label="Do you take any performance enhancing supplements?">
                      <YNO field="supplements" otherField="supplementsOther" />
                    </Q>
                    <Q label="Do you worry about your weight?">
                      <YNO field="weightConcern" otherField="weightConcernOther" />
                    </Q>
                  </div>
                  <p className="text-[11px] text-[#1A1A2E] mt-1.5">Responses auto-populate the Subjective field below.</p>
                </section>
              )
            })()}

            {/* AI Draft */}
            {!readOnly && (
              <section>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleAiDraft}
                    disabled={aiDrafting || (!chiefComplaint.trim() && !subjective.trim())}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-[#7F77DD] text-white text-[13px] font-medium rounded-lg hover:bg-[#6C64C8] transition-colors disabled:opacity-40"
                  >
                    <span>{aiDrafting ? '✦ Drafting…' : '✦ Draft with AI'}</span>
                  </button>
                  <span className="text-[11px] text-[#1A1A2E]">Fills Subjective, Objective, Assessment & Plan from chief complaint + vitals</span>
                </div>
                {aiError && <div className="mt-2 text-[12px] text-[#991B1B] bg-[#FDEDED] px-3 py-2 rounded-lg">{aiError}</div>}
              </section>
            )}

            {/* Vaccine Administration */}
            {noteType === 'In-home vaccine administration' && (
              <section>
                <div className={sectionHeader}>Vaccine Administration</div>
                <div className="space-y-4">
                  {vaccineEntries.map((entry, idx) => {
                    function updateEntry(patch: Partial<VaccineEntry>) {
                      setVaccineEntries(prev => prev.map(e => e.id === entry.id ? { ...e, ...patch } : e))
                    }
                    const fieldCls = `w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white disabled:bg-[#F8F8F6]`
                    const lbl = (text: string) => <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">{text}</label>
                    return (
                      <div key={entry.id} className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
                        {vaccineEntries.length > 1 && (
                          <div className="flex justify-between items-center mb-3">
                            <span className="text-[12px] font-semibold text-[#555]">Vaccine {idx + 1}</span>
                            {!readOnly && (
                              <button onClick={() => setVaccineEntries(prev => prev.filter(e => e.id !== entry.id))}
                                className="text-[#1A1A2E] hover:text-[#791F1F] transition-colors"><X size={14} /></button>
                            )}
                          </div>
                        )}
                        <div className="grid grid-cols-2 gap-3">
                          <div className="col-span-2">
                            {lbl('Vaccine name')}
                            <select value={entry.vaccine_name} disabled={readOnly} onChange={e => updateEntry({ vaccine_name: e.target.value })} className={fieldCls}>
                              <option value="">— select —</option>
                              {VACCINE_NAMES.map(n => <option key={n} value={n}>{n}</option>)}
                            </select>
                          </div>
                          <div>
                            {lbl('Lot number')}
                            <input value={entry.lot_number} disabled={readOnly} onChange={e => updateEntry({ lot_number: e.target.value })} className={fieldCls} placeholder="e.g. 123456A" />
                          </div>
                          <div>
                            {lbl('Expiration date')}
                            <input type="date" value={entry.expiration_date} disabled={readOnly} onChange={e => updateEntry({ expiration_date: e.target.value })} className={fieldCls} />
                          </div>
                          <div>
                            {lbl('Dose')}
                            <div className="flex items-center gap-2">
                              <input type="number" step="0.1" min="0" value={entry.dose_ml} disabled={readOnly} onChange={e => updateEntry({ dose_ml: e.target.value })} className={fieldCls} placeholder="0.5" />
                              <span className="text-[13px] text-[#555] flex-shrink-0">mL</span>
                            </div>
                          </div>
                          <div>
                            {lbl('Administration route')}
                            <select value={entry.route} disabled={readOnly} onChange={e => updateEntry({ route: e.target.value })} className={fieldCls}>
                              <option value="">— select —</option>
                              <option value="IM">IM</option>
                              <option value="SQ">SQ</option>
                            </select>
                          </div>
                          <div>
                            {lbl('Site')}
                            <select value={entry.site} disabled={readOnly} onChange={e => updateEntry({ site: e.target.value })} className={fieldCls}>
                              <option value="">— select —</option>
                              <option value="Right deltoid">Right deltoid</option>
                              <option value="Left deltoid">Left deltoid</option>
                              <option value="Right vastus lateralis">Right vastus lateralis</option>
                              <option value="Left vastus lateralis">Left vastus lateralis</option>
                            </select>
                          </div>
                          <div>
                            {lbl('Administration date')}
                            <input type="date" value={entry.admin_date} disabled={readOnly} onChange={e => updateEntry({ admin_date: e.target.value })} className={fieldCls} />
                          </div>
                          <div>
                            {lbl('Administration time')}
                            <input type="time" value={entry.admin_time} disabled={readOnly} onChange={e => updateEntry({ admin_time: e.target.value })} className={fieldCls} />
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
                {!readOnly && (
                  <button onClick={() => setVaccineEntries(prev => [...prev, emptyVaccine()])}
                    className="mt-3 text-[12px] text-[#7F77DD] font-medium hover:underline">
                    + Add another vaccine
                  </button>
                )}
              </section>
            )}

            {/* RN IV Fluids structured form */}
            {noteType === 'RN IV fluids' && (() => {
              const fieldCls = `w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white disabled:bg-[#F8F8F6]`
              const lbl = (text: string, required?: boolean) => (
                <label className="block text-[11px] font-medium text-[#555] uppercase tracking-wide mb-1">
                  {text}{required && <span className="text-[#E05252] ml-0.5">*</span>}
                </label>
              )
              const subHead = (text: string) => (
                <div className="text-[10px] font-semibold text-[#7F77DD] uppercase tracking-wider mb-2">{text}</div>
              )
              function CheckGroup({ label, options, selected, onChange, otherValue, onOtherChange }: {
                label: string
                options: string[]
                selected: string[]
                onChange: (v: string[]) => void
                otherValue: string
                onOtherChange: (v: string) => void
              }) {
                const hasOther = selected.includes('Other')
                return (
                  <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
                    <div className="text-[12px] font-semibold text-[#1A1A2E] mb-2">{label} <span className="text-[#E05252]">*</span></div>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {options.map(opt => (
                        <label key={opt} className="flex items-center gap-1.5 cursor-pointer">
                          <input type="checkbox" checked={selected.includes(opt)} disabled={readOnly}
                            onChange={() => onChange(selected.includes(opt) ? selected.filter(v => v !== opt) : [...selected, opt])}
                            className="w-3.5 h-3.5 accent-[#7F77DD]" />
                          <span className="text-[13px] text-[#1A1A2E]">{opt}</span>
                        </label>
                      ))}
                    </div>
                    {hasOther && (
                      <input value={otherValue} disabled={readOnly}
                        onChange={e => onOtherChange(e.target.value)}
                        placeholder="Describe other…"
                        className="mt-2 w-full px-3 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] font-sans outline-none focus:border-[#7F77DD] bg-white disabled:bg-[#F8F8F6]" />
                    )}
                  </div>
                )
              }
              return (
                <>
                  {/* Subjective */}
                  <section>
                    <div className={sectionHeader}>Subjective</div>
                    <div className="space-y-3">
                      <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
                        <p className="text-[13px] text-[#555] mb-2">Provider evaluation has been completed by</p>
                        <input value={ivFluidsRN.orderingProvider} disabled={readOnly}
                          onChange={e => setIVFluidsRN(f => ({ ...f, orderingProvider: e.target.value }))}
                          placeholder="Provider name"
                          className={fieldCls} />
                        <p className="text-[13px] text-[#1A1A2E] mt-2">Order received for IV fluids. Informed consent obtained.</p>
                      </div>
                      <CheckGroup
                        label="Patient's current symptoms (check all that apply)"
                        options={['Dehydration', 'Vomiting', 'Diarrhea', 'Poor oral intake', 'Febrile illness', 'Viral illness', 'Other']}
                        selected={ivFluidsRN.symptoms}
                        onChange={symptoms => setIVFluidsRN(f => ({ ...f, symptoms }))}
                        otherValue={ivFluidsRN.symptomsOther}
                        onOtherChange={symptomsOther => setIVFluidsRN(f => ({ ...f, symptomsOther }))}
                      />
                    </div>
                  </section>

                  {/* Objective */}
                  <section>
                    <div className={sectionHeader}>Objective</div>
                    <div className="space-y-3">
                      <CheckGroup
                        label="General appearance (check all that apply)"
                        options={['Well appearing', 'Tired', 'Irritable', 'Lethargic', 'Ill appearing', 'Other']}
                        selected={ivFluidsRN.generalAppearance}
                        onChange={generalAppearance => setIVFluidsRN(f => ({ ...f, generalAppearance }))}
                        otherValue={ivFluidsRN.generalAppearanceOther}
                        onOtherChange={generalAppearanceOther => setIVFluidsRN(f => ({ ...f, generalAppearanceOther }))}
                      />
                      <CheckGroup
                        label="Hydration status (check all that apply)"
                        options={['Moist mucous membranes', 'Dry mucous membranes', 'Normal tears', 'Decreased tears', 'Cap refill < 2 seconds', 'Cap refill > 2 seconds', 'Skin turgor normal', 'Poor skin turgor', 'Other']}
                        selected={ivFluidsRN.hydrationStatus}
                        onChange={hydrationStatus => setIVFluidsRN(f => ({ ...f, hydrationStatus }))}
                        otherValue={ivFluidsRN.hydrationStatusOther}
                        onOtherChange={hydrationStatusOther => setIVFluidsRN(f => ({ ...f, hydrationStatusOther }))}
                      />

                      {/* IV Access */}
                      <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
                        {subHead('IV Access')}
                        <div className="grid grid-cols-3 gap-3">
                          <div>{lbl('Site')}<input value={ivFluidsRN.ivSite} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, ivSite: e.target.value }))} placeholder="e.g. Right AC" className={fieldCls} /></div>
                          <div>{lbl('Gauge')}<input value={ivFluidsRN.ivGauge} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, ivGauge: e.target.value }))} placeholder="e.g. 22g" className={fieldCls} /></div>
                          <div>{lbl('Attempts')}<input type="number" min="1" value={ivFluidsRN.ivAttempts} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, ivAttempts: e.target.value }))} placeholder="1" className={fieldCls} /></div>
                        </div>
                      </div>

                      {/* IV Fluid Administration */}
                      <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8]">
                        {subHead('IV Fluid Administration')}
                        <div className="grid grid-cols-2 gap-3">
                          <div>{lbl('Fluid Type')}<input value={ivFluidsRN.fluidType} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, fluidType: e.target.value }))} placeholder="e.g. Normal saline" className={fieldCls} /></div>
                          <div>{lbl('Total Volume')}<input value={ivFluidsRN.totalVolume} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, totalVolume: e.target.value }))} placeholder="e.g. 500 mL" className={fieldCls} /></div>
                          <div>{lbl('Start Time')}<input type="time" value={ivFluidsRN.startTime} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, startTime: e.target.value }))} className={fieldCls} /></div>
                          <div>{lbl('End Time')}<input type="time" value={ivFluidsRN.endTime} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, endTime: e.target.value }))} className={fieldCls} /></div>
                        </div>
                      </div>

                      {/* Monitoring During Infusion */}
                      <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8] space-y-4">
                        {subHead('Monitoring During Infusion')}

                        <div>
                          <div className="text-[11px] font-medium text-[#555] mb-2">Vital Signs Mid-Way Through Infusion</div>
                          <div className="grid grid-cols-3 gap-3">
                            <div>{lbl('Temp (°F)')}<input type="number" step="0.1" value={ivFluidsRN.midTemp} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, midTemp: e.target.value }))} placeholder="98.6" className={fieldCls} /></div>
                            <div>{lbl('HR (bpm)')}<input type="number" value={ivFluidsRN.midHR} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, midHR: e.target.value }))} placeholder="80" className={fieldCls} /></div>
                            <div>{lbl('RR (br/min)')}<input type="number" value={ivFluidsRN.midRR} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, midRR: e.target.value }))} placeholder="16" className={fieldCls} /></div>
                            <div>{lbl('BP Systolic')}<input type="number" value={ivFluidsRN.midSystolic} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, midSystolic: e.target.value }))} placeholder="120" className={fieldCls} /></div>
                            <div>{lbl('BP Diastolic')}<input type="number" value={ivFluidsRN.midDiastolic} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, midDiastolic: e.target.value }))} placeholder="80" className={fieldCls} /></div>
                            <div>{lbl('SpO2 (%)')}<input type="number" value={ivFluidsRN.midSpO2} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, midSpO2: e.target.value }))} placeholder="99" className={fieldCls} /></div>
                          </div>
                        </div>

                        <CheckGroup
                          label="Patient response (check all that apply)"
                          options={['Tolerated well', 'Mild discomfort', 'Nausea', 'Infiltration', 'Other']}
                          selected={ivFluidsRN.patientResponse}
                          onChange={patientResponse => setIVFluidsRN(f => ({ ...f, patientResponse }))}
                          otherValue={ivFluidsRN.patientResponseOther}
                          onOtherChange={patientResponseOther => setIVFluidsRN(f => ({ ...f, patientResponseOther }))}
                        />

                        <CheckGroup
                          label="Post-infusion assessment (check all that apply)"
                          options={['Improved alertness', 'Improved color', 'Improved oral intake', 'Improved activity', 'No change', 'Worsening symptoms', 'Other']}
                          selected={ivFluidsRN.postAssessment}
                          onChange={postAssessment => setIVFluidsRN(f => ({ ...f, postAssessment }))}
                          otherValue={ivFluidsRN.postAssessmentOther}
                          onOtherChange={postAssessmentOther => setIVFluidsRN(f => ({ ...f, postAssessmentOther }))}
                        />

                        <div>
                          <div className="text-[11px] font-medium text-[#555] mb-2">Vital Signs Post-Infusion</div>
                          <div className="grid grid-cols-3 gap-3">
                            <div>{lbl('Temp (°F)')}<input type="number" step="0.1" value={ivFluidsRN.postTemp} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, postTemp: e.target.value }))} placeholder="98.6" className={fieldCls} /></div>
                            <div>{lbl('HR (bpm)')}<input type="number" value={ivFluidsRN.postHR} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, postHR: e.target.value }))} placeholder="80" className={fieldCls} /></div>
                            <div>{lbl('RR (br/min)')}<input type="number" value={ivFluidsRN.postRR} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, postRR: e.target.value }))} placeholder="16" className={fieldCls} /></div>
                            <div>{lbl('BP Systolic')}<input type="number" value={ivFluidsRN.postSystolic} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, postSystolic: e.target.value }))} placeholder="120" className={fieldCls} /></div>
                            <div>{lbl('BP Diastolic')}<input type="number" value={ivFluidsRN.postDiastolic} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, postDiastolic: e.target.value }))} placeholder="80" className={fieldCls} /></div>
                            <div>{lbl('SpO2 (%)')}<input type="number" value={ivFluidsRN.postSpO2} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, postSpO2: e.target.value }))} placeholder="99" className={fieldCls} /></div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Assessment & Plan */}
                  <section>
                    <div className={sectionHeader}>Assessment &amp; Plan</div>
                    <div className="border border-[#E8E8E4] rounded-xl p-4 bg-[#FAFAF8] space-y-3">
                      <p className="text-[13px] text-[#555] italic">IV removed. Site is without redness, swelling, or severe bleeding. Dressing applied.</p>
                      <div>{lbl('Disposition')}<input value={ivFluidsRN.disposition} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, disposition: e.target.value }))} className={fieldCls} /></div>
                      <div>{lbl('RN Name')}<input value={ivFluidsRN.rnName} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, rnName: e.target.value }))} placeholder="Registered nurse name" className={fieldCls} /></div>
                      <div>{lbl('Date / Time')}<input type="datetime-local" value={ivFluidsRN.noteDateTime} disabled={readOnly} onChange={e => setIVFluidsRN(f => ({ ...f, noteDateTime: e.target.value }))} className={fieldCls} /></div>
                    </div>
                  </section>
                </>
              )
            })()}

            {/* Medical History — freeze-at-sign. Auto-populates from
                the child's chart record. Provider can edit; on sign
                the value is stored on this note (immutable) AND
                synced back to the chart (living record). */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && (
            <section>
              <div className={sectionHeader}>Medical History</div>
              <p className="text-[11px] text-[#1A1A2E] mb-1.5">
                {readOnly
                  ? 'Frozen as of when this note was signed.'
                  : 'Auto-populated from the chart. Edits here save back to the chart on sign.'}
              </p>
              <textarea rows={3} placeholder="Past medical history…" value={medicalHistory}
                disabled={readOnly}
                onChange={e => setMedicalHistory(e.target.value)}
                className={textareaCls} />
            </section>
            )}

            {/* Subjective */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && (
            <section>
              <div className="flex items-center gap-2 mb-1">
                <span className={sectionHeader} style={{ marginBottom: 0 }}>Subjective</span>
                {!readOnly && (
                  <DictationMic
                    label="Dictate subjective"
                    onTranscript={t => setSubjective(prev => appendDictation(prev, t))} />
                )}
              </div>
              <p className="text-[11px] text-[#1A1A2E] mb-1.5">
                {(noteType === 'Sports physical' || noteType === 'IV fluids telemedicine screening') && !readOnly
                  ? 'Auto-filled from history above — edit freely'
                  : 'History of present illness, symptoms reported by parent'}
              </p>
              <textarea rows={(noteType === 'Sports physical' || noteType === 'IV fluids telemedicine screening') && !readOnly ? 8 : 4} placeholder="Parent reports…" value={subjective}
                disabled={readOnly}
                onChange={e => setSubjective(e.target.value)}
                className={textareaCls} />
            </section>
            )}

            {/* Objective */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && (
            <section>
              <div className="flex items-center gap-2 mb-1">
                <span className={sectionHeader} style={{ marginBottom: 0 }}>Objective</span>
                {!readOnly && (
                  <DictationMic
                    label="Dictate objective"
                    onTranscript={t => setObjective(prev => appendDictation(prev, t))} />
                )}
              </div>
              <p className="text-[11px] text-[#1A1A2E] mb-1.5">Physical exam findings, clinical observations</p>
              {noteType === 'Sports physical' && !readOnly && (
                <div className="mb-3 bg-white border border-[#E8E8E4] rounded-xl overflow-hidden">
                  <div className="px-3 py-2 border-b border-[#F1EFE8] bg-[#FAFAF8]">
                    <span className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider">Physical Exam — click to document, updates text below</span>
                  </div>
                  <div className="divide-y divide-[#F1EFE8]">
                    {EXAM_SYSTEMS.map(sys => {
                      const f = examFindings[sys.key]
                      const pillCls = (active: boolean) =>
                        `px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${active ? 'bg-[#7F77DD] text-white border-[#7F77DD]' : 'bg-white text-[#555] border-[#E8E8E4] hover:border-[#7F77DD]'}`
                      return (
                        <div key={sys.key} className="px-3 py-2.5">
                          <div className="flex items-center gap-3 flex-wrap">
                            <span className="text-[13px] text-[#1A1A2E] w-44 flex-shrink-0">{sys.label}</span>
                            <div className="flex gap-1.5 flex-wrap">
                              {(['normal', 'abnormal', 'other'] as const).map(opt => (
                                <button key={opt} type="button"
                                  onClick={() => updateExamFinding(sys.key, { val: f.val === opt ? '' : opt, notes: '' })}
                                  className={pillCls(f.val === opt)}>
                                  {opt === 'normal' ? 'Normal' : opt === 'abnormal' ? 'Abnormal' : 'Other'}
                                </button>
                              ))}
                              {sys.hasCorrectLenses && f.val === 'normal' && (
                                <button type="button"
                                  onClick={() => updateExamFinding(sys.key, { correctedLenses: !f.correctedLenses })}
                                  className={pillCls(f.correctedLenses)}>
                                  Corrected lenses
                                </button>
                              )}
                            </div>
                          </div>
                          {(f.val === 'abnormal' || f.val === 'other') && (
                            <div className="mt-1.5 pl-[11.5rem]">
                              <input type="text" placeholder="Describe findings…" value={f.notes}
                                onChange={e => updateExamFinding(sys.key, { notes: e.target.value })}
                                className={inputCls} />
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              <textarea rows={noteType === 'Sports physical' && !readOnly ? 8 : 4} placeholder="General: Alert and in no acute distress…" value={objective}
                disabled={readOnly}
                onChange={e => setObjective(e.target.value)}
                className={textareaCls} />

              {/* Photo upload */}
              <div className="mt-3">
                <div className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider mb-2">Visit Photos</div>
                {photos.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 mb-3">
                    {photos.map((photo, i) => (
                      <div key={i} className="border border-[#E8E8E4] rounded-xl overflow-hidden bg-white">
                        <img src={photo.url} alt={photo.caption || `Photo ${i + 1}`}
                          className="w-full h-36 object-cover cursor-pointer"
                          onClick={() => window.open(photo.url, '_blank')} />
                        <div className="p-2 flex items-center gap-2">
                          <input
                            type="text"
                            placeholder="Caption (optional)…"
                            value={photo.caption}
                            disabled={readOnly}
                            onChange={e => setPhotos(prev => prev.map((p, j) => j === i ? { ...p, caption: e.target.value } : p))}
                            className="flex-1 text-[12px] border border-[#E8E8E4] rounded-lg px-2 py-1 outline-none focus:border-[#7F77DD] font-sans disabled:bg-[#F8F8F6] disabled:text-[#1A1A2E]" />
                          {!readOnly && (
                            <button onClick={() => setPhotos(prev => prev.filter((_, j) => j !== i))}
                              className="text-[#1A1A2E] hover:text-[#cc2200] transition-colors flex-shrink-0">
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {!readOnly && (
                  <>
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={e => { const f = e.target.files?.[0]; if (f) handlePhotoFile(f); e.target.value = '' }} />
                    <button
                      type="button"
                      disabled={photoUploading}
                      onClick={() => photoInputRef.current?.click()}
                      className="flex items-center gap-1.5 text-[13px] text-[#7F77DD] font-medium hover:text-[#534AB7] transition-colors disabled:opacity-50">
                      <Camera size={14} />
                      {photoUploading ? 'Uploading…' : 'Add photo'}
                    </button>
                  </>
                )}
              </div>

              {/* File attachments — anything that isn't an image (PDFs,
                  Word docs, lab result exports, outside EHR notes).
                  Mirrors the photo flow but no caption field. Sara 2026-10-07. */}
              <div className="mt-3 pt-3 border-t border-[#E8E8E4]">
                {files.length > 0 && (
                  <ul className="space-y-1 mb-2">
                    {files.map((f, i) => (
                      <li key={i} className="flex items-center justify-between gap-2 text-[13px] bg-[#FAFAF8] border border-[#E8E8E4] rounded-md px-2.5 py-1.5">
                        <a href={f.url} target="_blank" rel="noopener noreferrer"
                          className="text-[#7F77DD] hover:underline font-medium inline-flex items-center gap-1 min-w-0 flex-1 truncate">
                          <FileText size={12} /> {f.name}
                        </a>
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => setFiles(prev => prev.filter((_, j) => j !== i))}
                            className="text-[11px] text-[#DC2626] hover:underline flex-shrink-0">
                            Remove
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {!readOnly && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.doc,.docx,.txt,.rtf,.odt,.xls,.xlsx,.csv,.mp3,.m4a,.wav,.aac,.ogg,.mp4,.mov,.m4v,.3gp,.webm,.avi,image/*,audio/*,video/*"
                      className="hidden"
                      onChange={e => { const f = e.target.files?.[0]; if (f) handleFileAttach(f); e.target.value = '' }} />
                    <button
                      type="button"
                      disabled={fileUploading}
                      onClick={() => fileInputRef.current?.click()}
                      className="flex items-center gap-1.5 text-[13px] text-[#7F77DD] font-medium hover:text-[#534AB7] transition-colors disabled:opacity-50">
                      <FileText size={14} />
                      {fileUploading ? 'Uploading…' : 'Attach file'}
                    </button>
                  </>
                )}
              </div>
            </section>
            )}

            {/* Labs — point-of-care tests. Provider checks the tests they
                ran; result fields appear below each checked test. Hidden
                on vaccine + RN IV fluids notes (same rule as SOAP).
                Also hidden for non-pediatric practices — the test menu
                is all pediatric infection screens (strep, flu, RSV)
                that don't apply to derm. Sara 2026-11-16. */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && showPocLabs && (
            <section>
              <div className={sectionHeader}>Labs</div>
              <p className="text-[11px] text-[#1A1A2E] mb-2">Point-of-care tests. Check any that were run and enter the result.</p>
              <div className="bg-white border border-[#E8E8E4] rounded-xl divide-y divide-[#F1EFE8]">
                {/* Rapid Strep */}
                <div className="px-3 py-2.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={labs.rapid_strep.checked} disabled={readOnly}
                      onChange={e => setLabs(l => ({ ...l, rapid_strep: { ...l.rapid_strep, checked: e.target.checked, result: e.target.checked ? l.rapid_strep.result : '' } }))} />
                    <span className="text-[13px] font-medium text-[#1A1A2E]">Rapid Strep</span>
                  </label>
                  {labs.rapid_strep.checked && (
                    <div className="mt-1.5 pl-6">
                      <select className={inputCls} disabled={readOnly}
                        value={labs.rapid_strep.result}
                        onChange={e => setLabs(l => ({ ...l, rapid_strep: { ...l.rapid_strep, result: e.target.value } }))}>
                        <option value="">Select result</option>
                        <option value="Positive">Positive</option>
                        <option value="Negative">Negative</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Rapid Flu / COVID */}
                <div className="px-3 py-2.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={labs.rapid_flu_covid.checked} disabled={readOnly}
                      onChange={e => setLabs(l => ({ ...l, rapid_flu_covid: { ...l.rapid_flu_covid, checked: e.target.checked, result: e.target.checked ? l.rapid_flu_covid.result : '' } }))} />
                    <span className="text-[13px] font-medium text-[#1A1A2E]">Rapid Flu / COVID</span>
                  </label>
                  {labs.rapid_flu_covid.checked && (
                    <div className="mt-1.5 pl-6">
                      <select className={inputCls} disabled={readOnly}
                        value={labs.rapid_flu_covid.result}
                        onChange={e => setLabs(l => ({ ...l, rapid_flu_covid: { ...l.rapid_flu_covid, result: e.target.value } }))}>
                        <option value="">Select result</option>
                        <option value="Negative">Negative</option>
                        <option value="Positive Flu A">Positive Flu A</option>
                        <option value="Positive Flu B">Positive Flu B</option>
                        <option value="Positive COVID">Positive COVID</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Rapid Flu / RSV / COVID */}
                <div className="px-3 py-2.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={labs.rapid_flu_rsv_covid.checked} disabled={readOnly}
                      onChange={e => setLabs(l => ({ ...l, rapid_flu_rsv_covid: { ...l.rapid_flu_rsv_covid, checked: e.target.checked, result: e.target.checked ? l.rapid_flu_rsv_covid.result : '' } }))} />
                    <span className="text-[13px] font-medium text-[#1A1A2E]">Rapid Flu / RSV / COVID</span>
                  </label>
                  {labs.rapid_flu_rsv_covid.checked && (
                    <div className="mt-1.5 pl-6">
                      <select className={inputCls} disabled={readOnly}
                        value={labs.rapid_flu_rsv_covid.result}
                        onChange={e => setLabs(l => ({ ...l, rapid_flu_rsv_covid: { ...l.rapid_flu_rsv_covid, result: e.target.value } }))}>
                        <option value="">Select result</option>
                        <option value="Negative">Negative</option>
                        <option value="Positive Flu A">Positive Flu A</option>
                        <option value="Positive Flu B">Positive Flu B</option>
                        <option value="Positive RSV">Positive RSV</option>
                        <option value="Positive COVID">Positive COVID</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Urine dipstick — 7 parameters, provider types each */}
                <div className="px-3 py-2.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={labs.urine_dipstick.checked} disabled={readOnly}
                      onChange={e => setLabs(l => ({ ...l, urine_dipstick: { ...l.urine_dipstick, checked: e.target.checked } }))} />
                    <span className="text-[13px] font-medium text-[#1A1A2E]">Urine dipstick</span>
                  </label>
                  {labs.urine_dipstick.checked && (
                    <div className="mt-2 pl-6 grid grid-cols-2 gap-2">
                      {([
                        ['pH', 'ph'],
                        ['Leukocyte esterase', 'leukocyte_esterase'],
                        ['Nitrite', 'nitrite'],
                        ['Ketones', 'ketones'],
                        ['Specific gravity', 'specific_gravity'],
                        ['Blood', 'blood'],
                        ['Glucose', 'glucose'],
                      ] as [string, keyof LabsState['urine_dipstick']][]).map(([label, key]) => (
                        <div key={key} className="flex items-center gap-2">
                          <span className="text-[12px] text-[#555] w-32 flex-shrink-0">{label}</span>
                          <input type="text" className={inputCls} disabled={readOnly}
                            value={String(labs.urine_dipstick[key] ?? '')}
                            onChange={e => setLabs(l => ({ ...l, urine_dipstick: { ...l.urine_dipstick, [key]: e.target.value } }))} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Fingerstick glucose — single value with mg/dL */}
                <div className="px-3 py-2.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={labs.fingerstick_glucose.checked} disabled={readOnly}
                      onChange={e => setLabs(l => ({ ...l, fingerstick_glucose: { ...l.fingerstick_glucose, checked: e.target.checked, value: e.target.checked ? l.fingerstick_glucose.value : '' } }))} />
                    <span className="text-[13px] font-medium text-[#1A1A2E]">Fingerstick glucose</span>
                  </label>
                  {labs.fingerstick_glucose.checked && (
                    <div className="mt-1.5 pl-6 flex items-center gap-2">
                      <input type="text" inputMode="numeric"
                        className={inputCls + ' max-w-[8rem]'} disabled={readOnly}
                        value={labs.fingerstick_glucose.value}
                        onChange={e => setLabs(l => ({ ...l, fingerstick_glucose: { ...l.fingerstick_glucose, value: e.target.value } }))} />
                      <span className="text-[12px] text-[#555]">mg/dL</span>
                    </div>
                  )}
                </div>
              </div>
            </section>
            )}

            {/* Lab send-outs — tag any supplies consumed on this visit so
                the supply-orders predictor can decrement them. Section
                auto-hides when the practice catalog has no tagged
                supplies. Hidden on vaccine + RN IV visits for the same
                reason the Labs POC section is hidden. Sara 2026-11-19. */}
            {sendoutTagOptions.length > 0 && noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && (
              <section>
                <div className={sectionHeader}>Lab send-outs</div>
                <p className="text-[11px] text-[#1A1A2E] mb-2">Check anything you shipped out today so we can track consumables (FedEx bags, labels, swab bundles).</p>
                <div className="bg-white border border-[#E8E8E4] rounded-xl divide-y divide-[#F1EFE8]">
                  {sendoutTagOptions.map(tag => (
                    <label key={tag} className="flex items-center gap-2 px-3 py-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={labSendouts.includes(tag)}
                        disabled={readOnly}
                        onChange={e => {
                          setLabSendouts(prev => e.target.checked
                            ? Array.from(new Set([...prev, tag]))
                            : prev.filter(t => t !== tag))
                        }}
                      />
                      <span className="text-[13px] text-[#1A1A2E]">{tag.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}</span>
                    </label>
                  ))}
                </div>
              </section>
            )}

            {/* Assessment / Diagnoses */}
            <section>
              <div className="flex items-center justify-between mb-3">
                <div className={sectionHeader} style={{marginBottom:0}}>{(noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') ? 'ICD Code(s)' : 'Assessment / Diagnoses'}</div>
                {readOnly && noteId && !editingDx && (
                  <button onClick={() => setEditingDx(true)}
                    className="flex items-center gap-1 text-[11px] text-[#7F77DD] hover:underline">
                    <Pencil size={10} /> Edit
                  </button>
                )}
                {editingDx && (
                  <div className="flex items-center gap-2">
                    <button onClick={() => saveDiagnosesEdit(diagnoses)} disabled={savingDx}
                      className="text-[11px] text-white bg-[#7F77DD] px-2.5 py-1 rounded-lg hover:bg-[#6B64C8] disabled:opacity-50">
                      {savingDx ? 'Saving…' : 'Save'}
                    </button>
                    <button onClick={() => { setEditingDx(false); setIcdQuery(''); setIcdResults([]) }}
                      className="text-[11px] text-[#1A1A2E] hover:text-[#555]">Cancel</button>
                  </div>
                )}
              </div>

              {(!readOnly || editingDx) && (
                <div className="relative mb-3">
                  <div className="relative">
                    <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#1A1A2E]" />
                    <input type="text" placeholder="Search ICD-10 code or diagnosis name…" value={icdQuery}
                      onChange={e => onIcdQueryChange(e.target.value)}
                      className="w-full pl-8 pr-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] font-sans" />
                  </div>
                  {(icdSearching || icdResults.length > 0) && (
                    <div className="absolute z-10 w-full mt-1 border border-[#E8E8E4] rounded-xl bg-white shadow-lg overflow-hidden">
                      {icdSearching && (
                        <div className="px-3 py-2 text-[12px] text-[#1A1A2E]">Searching…</div>
                      )}
                      {!icdSearching && icdResults.map(dx => (
                        <button key={dx.code} onClick={() => addDiagnosis(dx)}
                          className="w-full text-left px-3 py-2 hover:bg-[#FAFAF8] border-b border-[#F1EFE8] last:border-0 transition-colors">
                          <span className="text-[12px] font-semibold text-[#7F77DD]">{dx.code}</span>
                          <span className="text-[12px] text-[#1A1A2E] ml-2">{dx.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Chronic problem list — one-click carry-over from prior visits.
                  Chips are codes NOT already in this note's diagnoses, so the
                  provider can add asthma / eczema / etc. with a single click
                  instead of searching + re-selecting every time. Sara 2026-10-01. */}
              {!readOnly && chronicProblems.length > 0 && (() => {
                const unaddedChronic = chronicProblems.filter(p => p.icd10_code && !diagnoses.find(d => d.code === p.icd10_code))
                if (!unaddedChronic.length) return null
                return (
                  <div className="mb-3 p-2.5 rounded-lg bg-[#FEF7E6] border border-[#F5D98F]">
                    <div className="text-[10px] font-semibold text-[#78350F] uppercase tracking-wider mb-1.5">Chronic — add to this note?</div>
                    <div className="flex flex-wrap gap-1.5">
                      {unaddedChronic.map(p => (
                        <button key={p.id} type="button" onClick={() => addDxFromChronic(p)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-[#F5D98F] rounded-full text-[11px] text-[#78350F] font-medium hover:bg-[#FEF3C7] transition-colors">
                          <Plus size={10} /> {p.icd10_code} {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })()}

              {diagnoses.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-3">
                  {diagnoses.map(dx => {
                    const isChronic = chronicByCode.has(dx.code)
                    return (
                      <span key={dx.code} className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#EEEDFE] text-[#3C3489] rounded-full text-[12px] font-medium">
                        {dx.code} – {dx.name}
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => toggleDxChronic(dx)}
                            disabled={togglingChronic === dx.code}
                            title={isChronic ? 'Chronic — click to remove from problem list' : 'Mark as chronic (carry over to future visits)'}
                            className="transition-colors disabled:opacity-50"
                          >
                            <Star size={11} fill={isChronic ? '#EAB308' : 'none'} stroke={isChronic ? '#EAB308' : '#3C3489'} />
                          </button>
                        )}
                        {(!readOnly || editingDx) && (
                          <button onClick={() => removeDiagnosis(dx.code)}
                            className="hover:text-[#791F1F] transition-colors ml-0.5">
                            <X size={11} />
                          </button>
                        )}
                      </span>
                    )
                  })}
                </div>
              )}

              {(noteType === 'Telemedicine video visit' || noteType === 'IV fluids telemedicine screening') && !readOnly && (
                <div className="mb-3">
                  <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">Duration of visit</div>
                  <div className="flex gap-2 flex-wrap">
                    {TELE_DURATION_OPTIONS.map(opt => (
                      <button key={opt.cpt} type="button"
                        onClick={() => setTeleDurationAndAssessment(opt.cpt)}
                        className={`px-3 py-1.5 rounded-full text-[12px] font-medium border transition-colors ${
                          teleDuration === opt.cpt
                            ? 'bg-[#7F77DD] text-white border-[#7F77DD]'
                            : 'bg-white text-[#555] border-[#E8E8E4] hover:border-[#7F77DD]'
                        }`}>
                        {opt.label} <span className={teleDuration === opt.cpt ? 'opacity-80' : 'opacity-50'}>({opt.cpt})</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && (
                <>
                  {!readOnly && (
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider">Assessment notes</span>
                      <DictationMic
                        label="Dictate assessment"
                        onTranscript={t => setAssessment(prev => appendDictation(prev, t))} />
                    </div>
                  )}
                  <textarea rows={noteType === 'Telemedicine video visit' || noteType === 'IV fluids telemedicine screening' ? 8 : 3}
                    placeholder="Clinical reasoning and assessment notes…" value={assessment}
                    disabled={readOnly}
                    onChange={e => setAssessment(e.target.value)}
                    className={textareaCls} />
                </>
              )}
            </section>

            {/* CPT Codes / Procedures */}
            <section>
              <div className={sectionHeader}>Procedures &amp; Fees</div>

              {/* Selected codes */}
              {cptCodes.length > 0 && (
                <div className="space-y-1.5 mb-3">
                  {cptCodes.map(c => (
                    <div key={c.code} className="px-3 py-2 bg-white border border-[#E8E8E4] rounded-lg">
                      <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded flex-shrink-0 ${c.category === 'Procedure' ? 'bg-[#EEEDFE] text-[#3C3489]' : 'bg-[#FEF3E8] text-[#633806]'}`}>
                          {c.code}
                        </span>
                        <span className="text-[13px] text-[#1A1A2E] truncate">{c.description}</span>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {!readOnly ? (
                          <div className="flex items-center gap-1">
                            <label className="text-[10px] text-[#1A1A2E] whitespace-nowrap">Modifier:</label>
                            <input
                              value={c.modifier ?? ''}
                              maxLength={3}
                              onChange={e => setCptCodes(prev => prev.map(x => x.code === c.code ? { ...x, modifier: e.target.value.toUpperCase() } : x))}
                              placeholder="25"
                              className="w-12 border border-[#E8E8E4] rounded px-1.5 py-0.5 text-[12px] font-mono uppercase outline-none focus:border-[#7F77DD]"
                            />
                          </div>
                        ) : c.modifier ? (
                          <span className="text-[11px] text-[#F5943A] font-medium">mod {c.modifier}</span>
                        ) : null}
                        {c.code === 'J7613' && !readOnly && (
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={1}
                              value={c.units ?? 1}
                              onChange={e => {
                                const n = Math.max(1, parseInt(e.target.value, 10) || 1)
                                setCptCodes(prev => prev.map(x => x.code === c.code ? { ...x, units: n } : x))
                              }}
                              className="w-14 border border-[#E8E8E4] rounded px-1.5 py-0.5 text-[12px] outline-none focus:border-[#7F77DD]"
                            />
                            <label className="text-[10px] text-[#1A1A2E] whitespace-nowrap">units</label>
                          </div>
                        )}
                        {c.code === 'J7613' && readOnly && (c.units ?? 1) > 1 && (
                          <span className="text-[11px] text-[#555]">× {c.units} units</span>
                        )}
                        <span className="text-[13px] font-medium text-[#1A1A2E]">${(c.charge_amount * (c.units ?? 1)).toFixed(2)}</span>
                        {!readOnly && (
                          <button onClick={() => setCptCodes(prev => prev.filter(x => x.code !== c.code))}
                            className="text-[#1A1A2E] hover:text-[#791F1F] transition-colors">
                            <X size={13} />
                          </button>
                        )}
                      </div>
                      </div>
                      {c.ndc_code && (
                        <div className="text-[11px] text-[#555] mt-1 pl-1">
                          <span className="text-[#1A1A2E]">NDC:</span> <span className="font-mono">{c.ndc_code}</span>
                        </div>
                      )}
                    </div>
                  ))}
                  {/* Total */}
                  <div className="flex justify-end px-3 pt-1">
                    <span className="text-[12px] font-semibold text-[#1A1A2E]">
                      Total: ${cptCodes.reduce((sum, c) => sum + c.charge_amount * (c.units ?? 1), 0).toFixed(2)}
                    </span>
                  </div>
                </div>
              )}

              {/* Add codes picker */}
              {!readOnly && (
                <div>
                  <button
                    onClick={() => setCptOpen(o => !o)}
                    className="flex items-center gap-1.5 text-[13px] text-[#7F77DD] font-medium hover:text-[#534AB7] transition-colors mb-2">
                    <span className="text-lg leading-none">+</span> Add procedure or fee
                  </button>

                  {cptOpen && (
                    <div className="border border-[#E8E8E4] rounded-xl overflow-hidden bg-white">
                      {/* Search */}
                      <div className="p-2 border-b border-[#F1EFE8]">
                        <input
                          type="text"
                          placeholder="Search by code or description…"
                          value={cptSearch}
                          onChange={e => setCptSearch(e.target.value)}
                          className="w-full px-3 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#7F77DD] font-sans"
                          autoFocus
                        />
                      </div>
                      {/* Tabs */}
                      <div className="flex border-b border-[#F1EFE8]">
                        {(['Procedure', 'Non-Covered Services'] as const).map(tab => (
                          <button key={tab}
                            onClick={() => setCptTab(tab)}
                            className={`flex-1 py-2 text-[12px] font-medium transition-colors ${cptTab === tab ? 'text-[#7F77DD] border-b-2 border-[#7F77DD]' : 'text-[#1A1A2E]'}`}>
                            {tab === 'Procedure' ? 'Insurance Procedures' : 'Convenience & Self-Pay'}
                          </button>
                        ))}
                      </div>
                      {/* Code list */}
                      <div className="max-h-48 overflow-y-auto">
                        {feeSchedule
                          .filter(c => c.category === cptTab)
                          .filter(c => !cptSearch || c.code.toLowerCase().includes(cptSearch.toLowerCase()) || c.description.toLowerCase().includes(cptSearch.toLowerCase()))
                          .filter(c => !cptCodes.find(x => x.code === c.code))
                          .map(c => (
                            <button key={c.code}
                              onClick={() => { setCptCodes(prev => [...prev, applyAutoModifier(c, appointment.visit_type)]); }}
                              className="w-full text-left px-3 py-2 hover:bg-[#FAFAF8] border-b border-[#F8F8F6] last:border-0 flex items-center justify-between gap-2 transition-colors">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-[11px] font-semibold text-[#7F77DD] flex-shrink-0">{c.code}</span>
                                <span className="text-[12px] text-[#1A1A2E] truncate">{c.description}</span>
                              </div>
                              <span className="text-[12px] font-medium text-[#555] flex-shrink-0">${c.charge_amount.toFixed(2)}</span>
                            </button>
                          ))
                        }
                        {feeSchedule.filter(c => c.category === cptTab).filter(c => !cptSearch || c.code.toLowerCase().includes(cptSearch.toLowerCase()) || c.description.toLowerCase().includes(cptSearch.toLowerCase())).filter(c => !cptCodes.find(x => x.code === c.code)).length === 0 && (
                          <div className="px-3 py-3 text-[12px] text-[#1A1A2E]">No codes match your search.</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Supervising Physician */}
            {(noteType === 'In-home vaccine administration' || noteType === 'RN IV fluids') && (
              <section>
                <div className={sectionHeader}>Supervising Physician</div>
                <div className="flex items-center gap-3 px-4 py-3 bg-[#FAFAF8] border border-[#E8E8E4] rounded-xl">
                  <div>
                    <div className="text-[14px] font-medium text-[#1A1A2E]">Sara DuMond, MD</div>
                    <div className="text-[12px] text-[#1A1A2E] mt-0.5">NPI: 1376653576</div>
                  </div>
                </div>
              </section>
            )}

            {/* Plan */}
            {noteType !== 'In-home vaccine administration' && noteType !== 'RN IV fluids' && (
            <section>
              <div className={sectionHeader}>Plan</div>
              {noteType === 'IV fluids telemedicine screening' && !readOnly && (
                <div className="mb-3">
                  <p className="text-[11px] text-[#1A1A2E] mb-2">Select disposition — auto-fills plan below</p>
                  <div className="flex gap-2 flex-wrap">
                    {([
                      { key: 'approved', label: '✓ Approved for IV fluids', color: '#085041' },
                      { key: 'ed', label: '→ Refer to ED', color: '#DC2626' },
                      { key: 'oral', label: '↻ Continue oral rehydration', color: '#1D9E75' },
                    ] as const).map(({ key, label, color }) => (
                      <button key={key} type="button"
                        onClick={() => setIvDispositionAndPlan(key)}
                        className="px-3 py-1.5 rounded-lg text-[12px] font-medium border transition-colors"
                        style={ivDisposition === key
                          ? { background: color, color: '#fff', borderColor: color }
                          : { background: '#fff', color: '#555', borderColor: '#E8E8E4' }}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {!readOnly && (
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[10px] font-semibold text-[#1A1A2E] uppercase tracking-wider">Dictate</span>
                  <DictationMic
                    label="Dictate plan"
                    onTranscript={t => setPlan(prev => appendDictation(prev, t))} />
                </div>
              )}
              <p className="text-[11px] text-[#1A1A2E] mb-1.5">Treatment, medications, follow-up instructions</p>
              <textarea rows={4} placeholder="1. Rest and increased fluids…" value={plan}
                disabled={readOnly}
                onChange={e => setPlan(e.target.value)}
                className={textareaCls} />
            </section>
            )}

          </div>
        )}

        {/* Footer */}
        {!loading && !readOnly && (
          <div className="flex items-center justify-between gap-2 px-6 py-4 border-t border-[#E8E8E4] bg-white flex-shrink-0">
            <div className="flex-1 flex items-center gap-4">
              {/* Live billing-readiness indicators — provider-focused subset
                  of the pre-submit scrubber (src/lib/claimScrubber.ts).
                  Shows only what the provider can fix: at-least-one diagnosis,
                  at-least-one CPT code, no $0 charge lines. Icons only per
                  Sara 2026-10-05 (providers won't understand "will skip
                  review" / "will go to Pam" labels — they just see ✓ / ⚠). */}
              {(() => {
                const hasDx = diagnoses.length > 0
                const hasCpt = cptCodes.length > 0
                const noZeroLines = cptCodes.every(c => {
                  const charge = parseFloat(String(c.charge_amount ?? 0)) || 0
                  const units = parseInt(String((c as any).units ?? 1), 10) || 1
                  return charge * units > 0
                })
                const Row = ({ ok, label, hint }: { ok: boolean; label: string; hint: string }) => (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] ${ok ? 'text-[#1D9E75]' : 'text-[#B45309]'}`}
                    title={ok ? `${label} — looks good` : hint}
                  >
                    {ok
                      ? <CheckCircle2 size={13} />
                      : <AlertTriangle size={13} />}
                    {label}
                  </span>
                )
                return (
                  <div className="flex items-center gap-3">
                    <Row ok={hasDx}       label="Diagnoses" hint="Add at least one ICD-10 diagnosis before signing" />
                    <Row ok={hasCpt}      label="CPT codes" hint="Add at least one CPT code before signing" />
                    <Row ok={noZeroLines} label="Charges"   hint="One or more CPT lines has a $0 charge — set a valid amount" />
                  </div>
                )
              })()}
              {signError && <div className="text-[12px] text-[#DC2626] whitespace-pre-line leading-relaxed">{signError}</div>}
              {saveError && <div className="text-[12px] text-[#DC2626]">{saveError}</div>}
              {saveSuccess && <div className="text-[12px] text-[#1D9E75]">{saveSuccess}</div>}
              {!canSignVaccineNote && (
                <div className="text-[12px] text-[#B45309]">
                  Vaccine encounter notes can only be signed by Dr. Sara DuMond. Save as draft when finished.
                </div>
              )}
              {isCmaSigner && (
                <div className="text-[12px] text-[#B45309]">
                  CMAs can save notes as a draft but can't sign them. The MD/NP on the paired telemedicine visit signs for billing.
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={saveDraft} loading={saving} disabled={signing}>
                Save draft
              </Button>
              <Button
                variant="teal"
                onClick={() => signNote()}
                loading={signing}
                disabled={saving || !canSign}
                title={isCmaSigner ? "CMAs can't sign encounter notes — save as draft and the MD/NP will sign the paired tele visit" : (!canSignVaccineNote ? 'Vaccine encounter notes can only be signed by Dr. Sara DuMond' : undefined)}
              >
                Sign &amp; lock note
              </Button>
            </div>
          </div>
        )}
      </div>
      {rnIvOpen && rnIvCtx && currentProvider && (
        <RnIvOrderModal
          ctx={rnIvCtx}
          providerId={currentProvider.id}
          providerRole={currentProvider.role}
          providerName={currentProvider.name}
          onClose={() => setRnIvOpen(false)}
          onSent={() => {
            setRnIvOpen(false)
            setSaveSuccess('IV fluids broadcast sent to on-call RNs')
            setTimeout(() => setSaveSuccess(null), 4000)
          }}
        />
      )}
      {cmaOpen && cmaCtx && currentProvider && (
        <CmaOrderModal
          ctx={cmaCtx}
          providerId={currentProvider.id}
          providerRole={currentProvider.role}
          providerName={currentProvider.name}
          onClose={() => setCmaOpen(false)}
          onSent={() => {
            setCmaOpen(false)
            setSaveSuccess('CMA visit broadcast sent to on-call CMAs')
            setTimeout(() => setSaveSuccess(null), 4000)
          }}
        />
      )}
      {/* Provider-initiated school note modal. Reuses the family-side
          PDF template; emails the parent on file (or override) + BCCs
          Pam. Audit row written with source='provider'. Sara 2026-10-06. */}
      {schoolNoteOpen && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={() => !schoolNoteSubmitting && closeSchoolNoteModal()}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
            {schoolNoteSentTo ? (
              <>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 size={18} className="text-[#1D9E75]" />
                    <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">School note sent</h2>
                  </div>
                  <button onClick={closeSchoolNoteModal} className="text-[#1A1A2E]/60 hover:text-[#1A1A2E]"><X size={16} /></button>
                </div>
                <p className="text-[13px] text-[#1A1A2E] leading-relaxed">
                  Sent to <strong>{schoolNoteSentTo}</strong> (BCC Pam). The parent gets it as a PDF attachment.
                </p>
                <div className="flex justify-end mt-5">
                  <Button variant="teal" size="sm" onClick={closeSchoolNoteModal}>Done</Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <FileText size={18} className="text-[#7F77DD]" />
                    <h2 className="font-display text-[16px] font-medium text-[#1A1A2E]">Generate school note</h2>
                  </div>
                  <button onClick={closeSchoolNoteModal} disabled={schoolNoteSubmitting} className="text-[#1A1A2E]/60 hover:text-[#1A1A2E]"><X size={16} /></button>
                </div>
                <p className="text-[12px] text-[#555] mb-3 leading-relaxed">
                  Emails the parent on file a PDF school absence note signed by the rendering provider. BCCs Pam. Logged on the admin School Notes page.
                </p>
                <div className="space-y-3">
                  <div>
                    <label className="text-[11px] text-[#555] block mb-1">Dates to be excused <span className="text-[#DC2626]">*</span></label>
                    <input
                      type="text"
                      className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#7F77DD] bg-white"
                      value={schoolNoteDates}
                      onChange={e => setSchoolNoteDates(e.target.value)}
                      disabled={schoolNoteSubmitting}
                      placeholder="e.g. Monday, Oct 6 and Tuesday, Oct 7" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#555] block mb-1">Additional notes <span className="text-[#777]">(optional)</span></label>
                    <textarea
                      className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#7F77DD] bg-white min-h-[60px]"
                      value={schoolNoteNotes}
                      onChange={e => setSchoolNoteNotes(e.target.value)}
                      disabled={schoolNoteSubmitting}
                      placeholder="Any extra info to show on the note (appears in a boxed 'Additional information' section)" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#555] block mb-1">Send to a different email <span className="text-[#777]">(optional)</span></label>
                    <input
                      type="email"
                      className="w-full px-2.5 py-1.5 border border-[#E8E8E4] rounded-lg text-[13px] outline-none focus:border-[#7F77DD] bg-white"
                      value={schoolNoteEmailOverride}
                      onChange={e => setSchoolNoteEmailOverride(e.target.value)}
                      disabled={schoolNoteSubmitting}
                      placeholder="Leave blank to use the parent's email on file" />
                  </div>
                  {schoolNoteError && (
                    <div className="text-[12px] text-[#991B1B] bg-[#FCEBEB] border border-[#F5C6C6] px-2.5 py-1.5 rounded-lg">{schoolNoteError}</div>
                  )}
                </div>
                <div className="flex justify-end gap-2 mt-5">
                  <Button variant="secondary" size="sm" onClick={closeSchoolNoteModal} disabled={schoolNoteSubmitting}>Cancel</Button>
                  <Button variant="teal" size="sm" loading={schoolNoteSubmitting} onClick={submitSchoolNote}>
                    Generate &amp; send
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {/* Self-pay warning — fires once per note on first open. Dismissed
          via the self_pay_warning_acknowledged_at column. Sara 2026-12-01. */}
      {showSelfPayWarning && (
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg border-l-8 border-[#DC6803] overflow-hidden">
            <div className="px-6 py-5 border-b border-[#E8E8E4] bg-[#FEF3C7] flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-[#DC6803] text-white flex items-center justify-center flex-shrink-0 text-[20px] font-bold">!</div>
              <div>
                <div className="font-display text-[17px] font-bold text-[#78350F] uppercase tracking-wide">Self-pay patient</div>
                <div className="text-[13px] text-[#78350F] mt-1">
                  {linkedChildName ?? 'This patient'} is a <strong>self-pay patient</strong>. Please use self-pay CPT codes — NOT insurance codes.
                </div>
              </div>
            </div>
            <div className="px-6 py-5 text-[13px] text-[#1A1A2E] space-y-4">
              <div>
                Insurance codes (99349, 87880, 87812, etc.) bill at the gross charge, which can be
                <strong> 2–3× higher</strong> than the self-pay cash rate.
              </div>
              <div>
                <div className="text-[11px] font-bold text-[#1A1A2E] uppercase tracking-wider mb-2">Self-pay codes for this practice</div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
                  <div><strong>Selfpay</strong> — House call visit <span className="text-[#555]">($155)</span></div>
                  <div><strong>SLFPAYVV</strong> — Virtual visit <span className="text-[#555]">($59)</span></div>
                  <div><strong>SlfpayIV</strong> — IV fluids visit <span className="text-[#555]">($250)</span></div>
                  <div><strong>EarPierce</strong> — Ear piercing <span className="text-[#555]">($100)</span></div>
                  <div><strong>SelfStre</strong> — Rapid strep <span className="text-[#555]">($10)</span></div>
                  <div><strong>SelfFluC</strong> — Flu / COVID combo <span className="text-[#555]">($35)</span></div>
                  <div><strong>SLFUrine</strong> — Urine dipstick <span className="text-[#555]">($10)</span></div>
                  <div><strong>SelfFluS</strong> — Flu shot <span className="text-[#555]">($39)</span></div>
                  <div><strong>SelfNeb</strong> — Nebulizer <span className="text-[#555]">($25)</span></div>
                  <div><strong>Selforal</strong> — Oral med admin <span className="text-[#555]">($10)</span></div>
                </div>
              </div>
            </div>
            <div className="px-6 py-4 border-t border-[#E8E8E4] bg-[#FAFAF8] flex justify-end">
              <Button variant="teal" onClick={acknowledgeSelfPayWarning} loading={selfPayAckSaving}>
                I understand
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Soft CV-fee reminder — fires on the first Sign click when no
          CV* code is on the note. Non-blocking: provider can close with
          X or "Let me add it" (both return to the note), or click "Sign
          anyway" to proceed. Only shown for visit types where a CV fee
          would normally apply. Sara 2026-12-07. */}
      {showCvReminder && (
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md border-l-8 border-[#EF9F27] overflow-hidden">
            <div className="px-6 py-5 border-b border-[#E8E8E4] bg-[#FFF8E6] flex items-start justify-between gap-3">
              <div>
                <div className="font-display text-[17px] font-bold text-[#92400E]">Did you forget to add the convenience fee?</div>
                <div className="text-[13px] text-[#78350F] mt-1">
                  This note doesn't have a CV code on it yet.
                </div>
              </div>
              <button
                onClick={() => setShowCvReminder(false)}
                className="p-1.5 rounded-lg hover:bg-white/60 text-[#92400E] text-[18px] leading-none flex-shrink-0"
                aria-label="Close"
              >×</button>
            </div>
            <div className="px-6 py-4 text-[13px] text-[#1A1A2E] leading-relaxed">
              Add the matching CV code (e.g. CV1, CV3, CV11, CVTech) to the Procedures &amp; Fees list,
              or sign the note without it if a convenience fee doesn't apply this time.
            </div>
            <div className="px-6 py-4 border-t border-[#E8E8E4] bg-[#FAFAF8] flex justify-end gap-2 flex-wrap">
              <Button variant="secondary" size="sm" onClick={() => setShowCvReminder(false)}>
                Let me add it
              </Button>
              <Button variant="primary" size="sm" onClick={() => { setShowCvReminder(false); signNote({ skipCvReminder: true }) }}>
                Sign anyway
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Soft POC-test reminder — fires when one or more POC-test
          checkboxes are checked but their matching CPT codes aren't on
          the note. Non-blocking: provider can close with X or "Let me
          add them" (both return to the note), or click "Sign anyway"
          to proceed. Sara 2026-12-07. */}
      {showPocReminder && (
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md border-l-8 border-[#EF9F27] overflow-hidden">
            <div className="px-6 py-5 border-b border-[#E8E8E4] bg-[#FFF8E6] flex items-start justify-between gap-3">
              <div>
                <div className="font-display text-[17px] font-bold text-[#92400E]">Did you forget to add a test CPT code?</div>
                <div className="text-[13px] text-[#78350F] mt-1">
                  You checked a point-of-care test but the matching CPT isn't on the note yet.
                </div>
              </div>
              <button
                onClick={() => setShowPocReminder(false)}
                className="p-1.5 rounded-lg hover:bg-white/60 text-[#92400E] text-[18px] leading-none flex-shrink-0"
                aria-label="Close"
              >×</button>
            </div>
            <div className="px-6 py-4 text-[13px] text-[#1A1A2E] space-y-2 leading-relaxed">
              <ul className="list-disc pl-5 space-y-1">
                {pocMissingList.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            </div>
            <div className="px-6 py-4 border-t border-[#E8E8E4] bg-[#FAFAF8] flex justify-end gap-2 flex-wrap">
              <Button variant="secondary" size="sm" onClick={() => setShowPocReminder(false)}>
                Let me add them
              </Button>
              <Button variant="primary" size="sm" onClick={() => { setShowPocReminder(false); signNote({ skipCvReminder: true, skipPocReminder: true }) }}>
                Sign anyway
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Sign-time hard block — refuses to sign a self-pay note that
          still carries insurance-category CPTs. No "Sign anyway" button.
          Sara 2026-12-01 — hard block requested. */}
      {showSignBlockModal && (
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg border-l-8 border-[#991B1B] overflow-hidden">
            <div className="px-6 py-5 border-b border-[#E8E8E4] bg-[#FCEBEB] flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-[#991B1B] text-white flex items-center justify-center flex-shrink-0 text-[20px] font-bold">✕</div>
              <div>
                <div className="font-display text-[17px] font-bold text-[#7F1D1D] uppercase tracking-wide">Can't sign — insurance codes on self-pay note</div>
                <div className="text-[13px] text-[#7F1D1D] mt-1">
                  {linkedChildName ?? 'This patient'} is self-pay. You have insurance-side CPT codes on the note.
                </div>
              </div>
            </div>
            <div className="px-6 py-5 text-[13px] text-[#1A1A2E] space-y-4">
              <div>
                These codes bill at the insurance gross charge, not the self-pay cash rate. Signing
                as-is would send the family a bill at 2–3× the correct self-pay price.
              </div>
              <div>
                <div className="text-[11px] font-bold text-[#1A1A2E] uppercase tracking-wider mb-2">Codes to swap</div>
                <ul className="list-disc pl-5 space-y-1 text-[12.5px]">
                  {signBlockRows.map(r => (
                    <li key={r.code}>
                      <strong>{r.code}</strong> — {r.desc}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="text-[12px] text-[#555] italic">
                Remove each code from Procedures &amp; Fees and replace with its self-pay equivalent
                (Selfpay for the visit, SelfStre / SelfFluC / SLFUrine for tests, etc.).
              </div>
            </div>
            <div className="px-6 py-4 border-t border-[#E8E8E4] bg-[#FAFAF8] flex justify-end">
              <Button variant="secondary" onClick={() => setShowSignBlockModal(false)}>
                Cancel — let me fix the codes
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* AI agent sidebar — the primary provider surface during a visit
          is this modal, not the chart (Sara 2026-11-10). Context includes
          both the appointment and the linked child so the agent can
          answer about either. */}
      <AgentChat context={{
        child_id: linkedChildId ?? undefined,
        appointment_id: appointment.id,
      }} />
    </div>
  )
}
