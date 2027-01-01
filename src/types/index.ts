export type Role = 'MD' | 'PNP' | 'CMA' | 'RN' | 'admin'

export interface Provider {
  id: string
  name: string
  role: Role
  initials: string
  zones: string[]
  states: string[]
  avatar_color: string
  avatar_text_color: string
  is_active: boolean
  is_admin: boolean
  is_super_admin?: boolean
  is_outreach?: boolean
  photo_url?: string | null
  greeting_name?: string | null
  practice_name?: string | null
  practice_states?: string[] | null
  practice_provider_count?: number | null
  created_at: string
}

export interface Appointment {
  id: string
  provider_id: string
  visit_type: VisitType
  zone: string
  scheduled_time: string
  scheduled_date: string
  status: 'upcoming' | 'in-progress' | 'done' | 'cancelled'
  charm_appointment_id: string | null
  charm_patient_id: string | null
  notes: string | null
  after_visit_instructions: string | null
  duration_minutes: number | null
  child_id: string | null
  // Extra kids on a sibling-group booking — ids of children seen at
  // the same visit alongside the primary child_id. UI reads
  // sibling_children (hydrated server-side) to render each sibling's
  // Patient block on the schedule card.
  sibling_child_ids?: string[] | null
  sibling_children?: Array<{
    id: string
    first_name: string | null
    last_name: string | null
    display_label: string | null
    date_of_birth: string | null
    gender: string | null
    chart_number: string | null
    allergies: string | null
    current_medications: string | null
    medical_history: string | null
    preferred_pharmacy: string | null
    pcp: string | null
    vaccination_status: string | null
    insurance_provider: string | null
    insurance_member_id: string | null
    insurance_group_number: string | null
    previously_seen_by_phc: boolean | null
  }>
  created_at: string
}

export type VisitType = string

export interface Availability {
  id: string
  provider_id: string
  day_of_week: number
  is_active: boolean
  start_time: string
  end_time: string
}

export interface ZoneRestriction {
  id: string
  provider_id: string
  zone: string
  start_time: string
  end_time: string
}

export interface TimeBlock {
  id: string
  provider_id: string
  label: string
  days: string | null
  time_range: string | null
  days_of_week: number[] | null
  date: string | null
  start_time: string | null
  end_time: string | null
}

export interface Broadcast {
  id: string
  patient_first_name: string
  patient_last_name: string
  patient_dob: string | null
  patient_address: string | null
  family_phone: string | null
  family_email: string | null
  zone: string | null
  state: string | null
  visit_type: string | null
  request_type: string
  complaint: string | null
  is_urgent: boolean
  is_open: boolean
  created_by: string | null
  created_by_name: string | null
  created_at: string
  related_appointment_id: string | null
  pairing_initiator_id: string | null
  pairing_initiator_name: string | null
  pairing_role_needed: string | null
  scheduled_date: string | null
  scheduled_time: string | null
}
