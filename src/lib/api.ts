import '../lib/amplify'
import { fetchAuthSession } from 'aws-amplify/auth'
import { getFamilyAccessToken, refreshFamilyAccessToken } from '../contexts/FamilyAuthContext'

async function authHeaders(): Promise<Record<string, string>> {
  const session = await fetchAuthSession()
  const token = session.tokens?.accessToken?.toString() ?? ''
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
}

async function familyAuthHeaders(): Promise<Record<string, string>> {
  const token = await getFamilyAccessToken()
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
}

async function publicFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? res.statusText)
  }
  return res.json()
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = await authHeaders()
  const res = await fetch(path, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error || res.statusText || `HTTP ${res.status}`)
  }
  // 204 No Content responses have empty bodies — res.json() would throw
  // SyntaxError. This bit every DELETE endpoint: the DB row was deleted
  // successfully but the caller saw an exception and never updated the UI.
  if (res.status === 204) return undefined as T
  return res.json()
}

async function familyApiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = await familyAuthHeaders()
  let res = await fetch(path, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } })

  // On 401, try to refresh the access token once and retry the request.
  // Parents in the middle of a signup / booking / upload should not lose
  // their work to a silent session expiry. If refresh also fails, fall
  // through to the friendlier error below. Sara 2026-09-25.
  if (res.status === 401) {
    const fresh = await refreshFamilyAccessToken()
    if (fresh) {
      const retryHeaders = { ...headers, Authorization: `Bearer ${fresh}`, ...(init?.headers ?? {}) }
      res = await fetch(path, { ...init, headers: retryHeaders })
    }
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    // Translate a small set of technical errors into plain-English text
    // the parent can act on. Anything we don't recognize falls through
    // to the original message.
    const raw = err.error ?? res.statusText ?? ''
    if (res.status === 401) {
      throw new Error("Your session expired while you were working. Please refresh the page — you'll need to log in again. If you keep hitting this, text us at 704-560-4169.")
    }
    if (res.status === 413) {
      throw new Error('That file is too large. If you\'re uploading a photo, try again — the app will auto-resize on the next attempt.')
    }
    if (res.status >= 500) {
      throw new Error(`Something on our end went wrong (${res.status}). Please try once more. If it still fails, text us at 704-560-4169 and we'll get you through it.`)
    }
    throw new Error(raw || `HTTP ${res.status}`)
  }
  if (res.status === 204) return undefined as T
  return res.json()
}

// ── Appointments ──────────────────────────────────────────────
export const getAppointments = (params: Record<string, string>) =>
  apiFetch<any[]>(`/api/appointments?${new URLSearchParams(params)}`)

// createAppointment preserves the server's error `code` on the thrown
// error (e.g., 'overlap'), so callers can trigger a confirmation
// dialog and retry with allow_overlap when the provider genuinely
// wants to double-book.
export async function createAppointment(body: Record<string, unknown>): Promise<any> {
  const headers = await authHeaders()
  const res = await fetch('/api/appointments', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }))
    const err: any = new Error(errBody.error || res.statusText || `HTTP ${res.status}`)
    err.code = errBody.code
    err.status = res.status
    throw err
  }
  return res.status === 204 ? undefined : res.json()
}

// Shared overlap-retry helper. Provider surfaces (Today, AdminSchedule,
// Waitlist accept) all use this instead of createAppointment directly.
// On an overlap-code 409, calls the confirm callback; on confirm,
// retries with allow_overlap=true. Any other error rethrows.
export async function createAppointmentWithOverlapRetry(
  body: Record<string, unknown>,
  confirmOverlap: (message: string) => boolean | Promise<boolean>,
): Promise<any> {
  try {
    return await createAppointment(body)
  } catch (e: any) {
    if (e?.code === 'overlap') {
      const ok = await confirmOverlap(e.message || 'That time overlaps another appointment on this provider\'s schedule. Book anyway?')
      if (ok) return createAppointment({ ...body, allow_overlap: true })
    }
    throw e
  }
}

export const updateAppointment = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/appointments/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

// ── Schedule blocks ───────────────────────────────────────────
export const getScheduleBlocks = (params: Record<string, string>) =>
  apiFetch<any[]>(`/api/schedule-blocks?${new URLSearchParams(params)}`)

export const createScheduleBlock = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/schedule-blocks', { method: 'POST', body: JSON.stringify(body) })

export const deleteScheduleBlock = (id: string) =>
  apiFetch<void>(`/api/schedule-blocks/${id}`, { method: 'DELETE' })

// ── Providers ─────────────────────────────────────────────────
export const getProviders = (params?: Record<string, string>) =>
  apiFetch<any[]>(`/api/providers${params ? '?' + new URLSearchParams(params) : ''}`)

export const getMyProvider = () => apiFetch<any>('/api/providers/me')

export const updateProvider = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/providers/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

// ── Availability ──────────────────────────────────────────────
export const getAvailability = (providerId: string) =>
  apiFetch<any>(`/api/availability/${providerId}`)

export const saveAvailabilityDays = (providerId: string, days: any[]) =>
  apiFetch<any[]>(`/api/availability/${providerId}`, { method: 'PUT', body: JSON.stringify(days) })

export const upsertAvailabilityOverride = (providerId: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/availability/overrides`, { method: 'POST', body: JSON.stringify({ ...body, provider_id: providerId }) })

export const deleteAvailabilityOverride = (id: string) =>
  apiFetch<void>(`/api/availability/overrides/${id}`, { method: 'DELETE' })

export const createZoneRestriction = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/zone-restrictions', { method: 'POST', body: JSON.stringify(body) })

export const deleteZoneRestriction = (id: string) =>
  apiFetch<void>(`/api/zone-restrictions/${id}`, { method: 'DELETE' })

export const createTimeBlock = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/time-blocks', { method: 'POST', body: JSON.stringify(body) })

export const deleteTimeBlock = (id: string) =>
  apiFetch<void>(`/api/time-blocks/${id}`, { method: 'DELETE' })

export const upsertVisitTypeAvailability = (providerId: string, rows: any[]) =>
  apiFetch<any[]>(`/api/visit-type-availability/${providerId}`, { method: 'PUT', body: JSON.stringify(rows) })

// ── Broadcasts ────────────────────────────────────────────────
export const getBroadcasts = (params?: Record<string, string>) =>
  apiFetch<any[]>(`/api/broadcasts${params ? '?' + new URLSearchParams(params) : ''}`)

export const createBroadcast = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/broadcasts', { method: 'POST', body: JSON.stringify(body) })

export const updateBroadcast = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/broadcasts/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const deleteBroadcast = (id: string) =>
  apiFetch<void>(`/api/broadcasts/${id}`, { method: 'DELETE' })

// ── Booking requests ──────────────────────────────────────────
export const getBookingRequests = (params?: Record<string, string>) =>
  apiFetch<any[]>(`/api/booking-requests${params ? '?' + new URLSearchParams(params) : ''}`)

export const createBookingRequest = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/booking-requests', { method: 'POST', body: JSON.stringify(body) })

export const updateBookingRequest = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/booking-requests/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

// ── Waitlist entries ──────────────────────────────────────────
export const getWaitlistEntries = (params?: Record<string, string>) =>
  apiFetch<any[]>(`/api/waitlist-entries${params ? '?' + new URLSearchParams(params) : ''}`)

export const createWaitlistEntry = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/waitlist-entries', { method: 'POST', body: JSON.stringify(body) })

export const updateWaitlistEntry = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/waitlist-entries/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

// ── Slot offers ───────────────────────────────────────────────
export const getSlotOffers = (params: Record<string, string>) =>
  apiFetch<any[]>(`/api/slot-offers?${new URLSearchParams(params)}`)

export const updateSlotOffer = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/slot-offers/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

// ── Families ──────────────────────────────────────────────────
export const getMyFamily = () => familyApiFetch<any>('/api/families/me')

export const updateMyFamily = (body: Record<string, unknown>) =>
  familyApiFetch<any>('/api/families/me', { method: 'PATCH', body: JSON.stringify(body) })

export const getFamilyById = (id: string) => apiFetch<any>(`/api/families/${id}`)

export const getFamiliesByIds = (ids: string[]) =>
  apiFetch<any[]>(`/api/families?ids=${ids.join(',')}`)

// Admin-side family PATCH — used by Waitlist "edit patient info"
// (and any other provider-facing surface) to update a family's
// contact fields. Writes to family_profiles AND propagates to
// children.parent_* so cron reminders and card displays both pick
// up the new value.
export const updateFamilyAsAdmin = (id: string, body: Record<string, unknown>) =>
  apiFetch<{ ok: boolean }>('/api/families', { method: 'PATCH', body: JSON.stringify({ id, ...body }) })

// ── Children ──────────────────────────────────────────────────
export const lookupChild = (first: string, last: string, dob: string) =>
  familyApiFetch<{ id: string; first_name: string; last_name: string; date_of_birth: string; parent_phone: string | null; parent_email: string | null; parent_address: string | null } | null>(
    `/api/children?lookup_first=${encodeURIComponent(first)}&lookup_last=${encodeURIComponent(last)}&lookup_dob=${encodeURIComponent(dob)}`
  )

export const createChild = (body: Record<string, unknown>) =>
  familyApiFetch<any>('/api/children', { method: 'POST', body: JSON.stringify(body) })

export const updateChild = (id: string, body: Record<string, unknown>) =>
  familyApiFetch<any>(`/api/children/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const providerCreateChild = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/children', { method: 'POST', body: JSON.stringify(body) })

export const providerUpdateChild = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/children/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

/**
 * Compute which keys should be cleared (set to NULL) based on a before/after
 * diff. A key is "cleared" if it was non-empty on `before` and empty on
 * `after`. Feed the result into the `_clear` array of a PATCH payload so
 * the server actually nulls the column (COALESCE would otherwise preserve
 * the old value).
 *
 * See feedback_extract_shared_code_first_try.md — used by every edit form
 * that needs to support wiping stale data.
 */
export function computeClears(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  keys: readonly string[],
): string[] {
  const isEmpty = (v: unknown) => v == null || (typeof v === 'string' && v.trim() === '')
  const out: string[] = []
  for (const k of keys) {
    if (!isEmpty(before?.[k]) && isEmpty(after?.[k])) out.push(k)
  }
  return out
}

// Shared image prep for insurance card uploads. Handles two real
// iPhone-parent failure modes the old raw-FileReader path had:
//
//   1. HEIC/HEIF files — iPhone's default camera format. The old code
//      base64-encoded raw HEIC bytes and slapped a .jpg extension on
//      them. Blob storage stored garbage; every non-Safari browser
//      rendered a broken image, which looked to the parent like
//      "upload failed."
//   2. Big photos — a 4MB iPhone photo becomes 5.4MB base64. Vercel's
//      serverless request body limit is 4.5MB. Silent 413.
//
// Fix: draw the image to a <canvas> (Safari on iOS decodes HEIC
// natively for HTMLImageElement, other browsers decode via
// createImageBitmap where they can). Downscale so the long edge is
// at most 1600px, encode as JPEG at 0.85 quality. Insurance cards
// stay readable and payloads land well under 500KB.
async function prepareCardImageForUpload(file: File): Promise<{ dataUrl: string; ext: string }> {
  // Try createImageBitmap first (Chrome / Firefox / newer Safari,
  // handles HEIC in recent Chrome; ImageBitmap is a stable API).
  let bitmap: ImageBitmap | null = null
  try { bitmap = await createImageBitmap(file) } catch { /* fall through */ }

  // Fallback: HTMLImageElement + object URL. iOS Safari decodes HEIC
  // this way (Apple's WebKit ships a native HEIC decoder).
  let src: HTMLImageElement | null = null
  if (!bitmap) {
    const objUrl = URL.createObjectURL(file)
    try {
      src = await new Promise<HTMLImageElement>((res, rej) => {
        const img = new Image()
        img.onload = () => res(img)
        img.onerror = () => rej(new Error(`Your browser could not decode this image. If this is a HEIC photo from an iPhone, please take a new photo — most iPhones now capture as JPEG by default in Camera > Formats > Most Compatible.`))
        img.src = objUrl
      })
    } finally {
      // Revoke after the image is decoded (or after failure).
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000)
    }
  }

  const srcW = bitmap?.width ?? src?.naturalWidth ?? 0
  const srcH = bitmap?.height ?? src?.naturalHeight ?? 0
  if (!srcW || !srcH) throw new Error('Could not read image dimensions from this file.')

  const MAX_DIM = 1600
  const scale = Math.min(1, MAX_DIM / Math.max(srcW, srcH))
  const w = Math.max(1, Math.round(srcW * scale))
  const h = Math.max(1, Math.round(srcH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not create canvas 2D context.')
  ctx.drawImage((bitmap ?? src) as CanvasImageSource, 0, 0, w, h)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85)
  return { dataUrl, ext: 'jpg' }
}

// Family-auth insurance card upload. Used during initial signup / intake
// before any child_id exists — filename is keyed on family sub + side.
export async function familyUploadInsuranceCard(familySub: string, file: File, side: 'front' | 'back'): Promise<string> {
  const { dataUrl, ext } = await prepareCardImageForUpload(file)
  const filename = `insurance-cards/family/${familySub}/${side}-${Date.now()}.${ext}`
  const json = await familyApiFetch<{ url: string }>('/api/upload-insurance-card', {
    method: 'POST',
    body: JSON.stringify({ data: dataUrl, filename }),
  })
  return json.url
}

// Provider-auth insurance card upload used BEFORE a child_id exists
// (during provider "Add patient" or "Add sibling" intake flows).
// Keyed by timestamp under a pre-child prefix in blob storage.
export async function providerUploadInsuranceCardPreChild(file: File, side: 'front' | 'back'): Promise<string> {
  const { dataUrl, ext } = await prepareCardImageForUpload(file)
  const filename = `insurance-cards/pre-child/${Date.now()}-${side}.${ext}`
  const json = await apiFetch<{ url: string }>('/api/upload-insurance-card', {
    method: 'POST',
    body: JSON.stringify({ data: dataUrl, filename }),
  })
  return json.url
}

export async function providerUploadInsuranceCard(childId: string, file: File, side: 'front' | 'back'): Promise<string> {
  const { dataUrl, ext } = await prepareCardImageForUpload(file)
  const filename = `insurance-cards/${childId}/${side}-${Date.now()}.${ext}`
  const json = await apiFetch<{ url: string }>('/api/upload-insurance-card', {
    method: 'POST',
    body: JSON.stringify({ data: dataUrl, filename }),
  })
  return json.url
}

export const archiveChildInsurance = (id: string) =>
  apiFetch<any>(`/api/children/${id}`, { method: 'PATCH', body: JSON.stringify({ _action: 'archive_insurance' }) })

export const familyArchiveChildInsurance = (id: string) =>
  familyApiFetch<any>(`/api/children/${id}`, { method: 'PATCH', body: JSON.stringify({ _action: 'archive_insurance' }) })

export const deleteChild = (id: string) =>
  apiFetch<void>(`/api/children/${id}`, { method: 'DELETE' })

export const archivePatient = (id: string) =>
  apiFetch<any>(`/api/children/${id}`, { method: 'PATCH', body: JSON.stringify({ _action: 'archive' }) })

export const unarchivePatient = (id: string) =>
  apiFetch<any>(`/api/children/${id}`, { method: 'PATCH', body: JSON.stringify({ _action: 'unarchive' }) })

export const getChildrenByIds = (ids: string[]) =>
  apiFetch<any[]>(`/api/children?ids=${ids.join(',')}`)

export const getChildrenByFamilyIds = (familyIds: string[]) =>
  apiFetch<any[]>(`/api/children?family_ids=${familyIds.join(',')}`)

export const searchChildren = (q: string, includeArchived = false) => {
  const base = q.trim() ? `/api/children?search=${encodeURIComponent(q)}` : '/api/children'
  return apiFetch<any[]>(includeArchived ? `${base}${q.trim() ? '&' : '?'}include_archived=1` : base)
}

// ── Analytics ─────────────────────────────────────────────────
export const getAnalytics = () => apiFetch<any>('/api/analytics')

export const getReports = (params: Record<string, string>) =>
  apiFetch<any>(`/api/reports?${new URLSearchParams(params)}`)

export const getAvailabilityOverview = () =>
  apiFetch<any>('/api/admin/availability-overview')

// ── Convenience fee charges (Pam's /admin/convenience-fees page) ───
export type ConvenienceFeeCharge = {
  id: string
  practice_id: string
  appointment_id: string | null
  claim_id: string | null
  patient_name: string | null
  provider_name: string | null
  service_date: string
  cv_code: string
  amount_cents: number
  status: 'pending' | 'auto_charged' | 'link_sent' | 'paid_via_link' | 'failed' | 'manually_charged' | 'reversed'
  square_payment_id: string | null
  square_payment_link_id: string | null
  square_payment_link_url: string | null
  created_at: string
  charged_at: string | null
  link_sent_at: string | null
  paid_at: string | null
  failed_at: string | null
  reversed_at: string | null
  failure_reason: string | null
  reversed_by: string | null
  reversal_reason: string | null
  pam_notes: string | null
  pam_notes_updated_at: string | null
  pam_notes_updated_by: string | null
  updated_at: string
}
export const getConvenienceFeeCharges = (filters?: { status?: string; from?: string; to?: string }) => {
  const qs = new URLSearchParams()
  if (filters?.status) qs.set('status', filters.status)
  if (filters?.from) qs.set('from', filters.from)
  if (filters?.to) qs.set('to', filters.to)
  const q = qs.toString()
  return apiFetch<ConvenienceFeeCharge[]>(`/api/admin/convenience-fees${q ? `?${q}` : ''}`)
}
export const triggerCvAutoCharge = (id: string) =>
  apiFetch<{ ok: boolean; square_payment_id?: string; amount_cents?: number; error?: string }>(
    `/api/admin/convenience-fees?id=${encodeURIComponent(id)}&action=auto-charge`,
    { method: 'POST', body: '{}' }
  )

export const updateConvenienceFeeCharge = (id: string, body: Partial<Pick<ConvenienceFeeCharge, 'status' | 'pam_notes' | 'reversal_reason'>>) =>
  apiFetch<ConvenienceFeeCharge>(`/api/admin/convenience-fees?id=${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(body),
  })

// ── Scheduling (slot calculation) ────────────────────────────
export const getSchedulingData = (providerId: string, params: Record<string, string>) =>
  publicFetch<{ availability: any; override: any; visitTypeAvail: any; bookedSlots: { time: string; duration: number }[] }>(
    `/api/scheduling/${providerId}?${new URLSearchParams(params)}`
  )

// Family-side lookup for the on-call MD/NP that would be auto-paired to a
// CMA+tele or IV fluids booking at a given date + state, plus that NP's
// booked time blocks. Used by the slot grid in BookVisit.tsx to intersect
// the primary (CMA/RN) booked times with the paired NP's booked times so
// parents don't see slots that would always fail at submit. Sara 2026-10-06.
export const familyGetPairedMdAvailability = (date: string, state: string) =>
  familyApiFetch<{ provider_name: string | null; bookedSlots: { time: string; duration: number }[] }>(
    `/api/family/paired-md-availability?date=${encodeURIComponent(date)}&state=${encodeURIComponent(state)}`
  )

export const getProviderByName = (name: string) =>
  publicFetch<any | null>(`/api/providers?name=${encodeURIComponent(name)}`)

// 14-day day-by-day availability for the CPR class booking grid.
// Public endpoint — family portal usage — scoped to VITE_PRACTICE_ID
// on the server so it can't leak other practices' scheduling data.
export const getCprAvailability = (providerId: string, startDate?: string) =>
  publicFetch<{
    days: {
      date: string
      day_of_week: number
      working: boolean
      hasConflict: boolean
      start_time: string | null
      end_time: string | null
    }[]
    start_date: string
  }>(
    `/api/providers/${providerId}/cpr-availability${startDate ? `?start=${encodeURIComponent(startDate)}` : ''}`,
  )

export const getProvidersByRole = (params: Record<string, string>) =>
  publicFetch<any[]>(`/api/providers?${new URLSearchParams(params)}`)

export const getProvidersByNamesWithSecureText = (names: string[]) =>
  publicFetch<any[]>(`/api/providers?names=${names.map(encodeURIComponent).join(',')}&has_secure_text=true`)

// ── Family-facing versions (use family JWT) ───────────────────
export const familyGetBookingRequests = (params?: Record<string, string>) =>
  familyApiFetch<any[]>(`/api/booking-requests${params ? '?' + new URLSearchParams(params) : ''}`)

export const familyCreateBookingRequest = (body: Record<string, unknown>) =>
  familyApiFetch<any>('/api/booking-requests', { method: 'POST', body: JSON.stringify(body) })

export const familyUpdateBookingRequest = (id: string, body: Record<string, unknown>) =>
  familyApiFetch<any>(`/api/booking-requests/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const familyGetWaitlistEntries = (params?: Record<string, string>) =>
  familyApiFetch<any[]>(`/api/waitlist-entries${params ? '?' + new URLSearchParams(params) : ''}`)

export const familyCreateWaitlistEntry = (body: Record<string, unknown>) =>
  familyApiFetch<any>('/api/waitlist-entries', { method: 'POST', body: JSON.stringify(body) })

export const familyGetSlotOffers = (params: Record<string, string>) =>
  familyApiFetch<any[]>(`/api/slot-offers?${new URLSearchParams(params)}`)

export const familyUpdateSlotOffer = (id: string, body: Record<string, unknown>) =>
  familyApiFetch<any>(`/api/slot-offers/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const familyInvokeNotifications = (body: Record<string, unknown>) =>
  familyApiFetch<void>('/api/notifications', { method: 'POST', body: JSON.stringify(body) })

export const familyCreateAppointment = (body: Record<string, unknown>) =>
  familyApiFetch<any>('/api/appointments', { method: 'POST', body: JSON.stringify(body) })

// ── EHR proxy ────────────────────────────────────────────────
export const invokeCharmAppointment = (body: Record<string, unknown>) =>
  familyApiFetch<void>('/api/charm/appointment', { method: 'POST', body: JSON.stringify(body) })

export const invokeCharmDetails = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/charm/details', { method: 'POST', body: JSON.stringify(body) })

export const familyChangePassword = (currentPassword: string, newPassword: string) =>
  familyApiFetch<void>('/api/families/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) })

export const familyGetEncounterNotes = () =>
  familyApiFetch<any[]>('/api/family/encounter-notes')

export const familyGetVisitsForSchoolNote = () =>
  familyApiFetch<Array<{
    appointment_id: string
    scheduled_date: string
    visit_type: string | null
    child_id: string
    status: string
    child_first_name: string | null
    child_last_name: string | null
    provider_name: string | null
  }>>('/api/family/visits-for-school-note')

export const familyGetSchoolNotes = () =>
  familyApiFetch<Array<{
    id: string
    child_id: string
    child_name: string
    excuse_dates_text: string
    provider_name: string | null
    blob_url: string
    filename: string
    sent_at: string | null
    status: string
    created_at: string
    visit_date: string | null
    visit_type: string | null
  }>>('/api/family/school-notes')

// Fetches the appointment + child + provider for a single appointment id
// owned by this family. Primary data source for FamilySchoolExcuseRequest
// so the UI can render even if the provider hasn't signed the encounter
// note yet (2026-10-06 fix).
export const familyGetAppointmentForSchoolNote = (id: string) =>
  familyApiFetch<{
    appointment_id: string
    scheduled_date: string
    visit_type: string | null
    appointment_status: string | null
    child_id: string
    child_first_name: string | null
    child_last_name: string | null
    child_dob: string | null
    provider_id: string | null
    provider_name: string | null
    provider_role: string | null
    siblings: Array<{ id: string; first_name: string | null; last_name: string | null; date_of_birth: string | null }>
  }>(`/api/family/appointment-lookup?id=${encodeURIComponent(id)}`)

export const familySubmitSchoolExcuseRequest = (body: {
  appointment_id: string
  excuse_dates: string
  additional_notes?: string
  /** Which children on this appointment need a note. Must be a subset of
   *  the appointment's primary child + sibling_child_ids. Server rejects
   *  anyone outside that set. Omit to default to the primary child only
   *  (legacy single-kid behavior). */
  child_ids?: string[]
}) =>
  familyApiFetch<{ ok: true; sent_to?: string; results?: Array<{ child_id: string; child_name: string; blob_url: string; sent: boolean }> }>(
    '/api/family/school-excuse-request',
    { method: 'POST', body: JSON.stringify(body) }
  )

// Provider-initiated school note. Posts to the provider endpoint which
// duplicates the PDF + email pipeline (no cross-file imports in api/ per
// Vercel bundling constraints). Admin can also use this.
export const providerGenerateSchoolNote = (body: {
  appointment_id: string
  excuse_dates: string
  additional_notes?: string
  parent_email_override?: string
}) =>
  apiFetch<{ ok: true; sent_to: string | null; blob_url: string }>(
    '/api/providers/school-note', { method: 'POST', body: JSON.stringify(body) }
  )

// Fetches a signed encounter note as HTML (scoped to the family's own
// children — server enforces child ownership) and opens it in a new tab
// so the parent can print/save-as-PDF from the browser.
export async function familyDownloadEncounterNoteHtml(id: string) {
  const headers = await familyAuthHeaders()
  const res = await fetch(`/api/family/encounter-notes?id=${encodeURIComponent(id)}&format=html`, { headers })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error || res.statusText || `HTTP ${res.status}`)
  }
  const html = await res.text()
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener,noreferrer')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export const familyGetPatientStatements = () =>
  familyApiFetch<any[]>('/api/family/patient-statements')

export const familyUpdateWaitlistEntry = (id: string, body: Record<string, unknown>) =>
  familyApiFetch<any>(`/api/waitlist-entries/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

// ── Handbook ("All things PHC") ───────────────────────────────
export interface HandbookSection { id: string; title: string; sort_order: number }
export interface HandbookEntry { id: string; section_id: string; title: string; body: string; sort_order: number; updated_at: string }
export interface HandbookFile { id: string; section_id: string; title: string; blob_url: string; filename: string; mime_type: string | null; size_bytes: number | null; sort_order: number; updated_at: string }

export const getHandbook = () =>
  apiFetch<{ sections: HandbookSection[]; entries: HandbookEntry[]; files: HandbookFile[] }>('/api/handbook')

export const createHandbookSection = (title: string, sort_order = 0) =>
  apiFetch<HandbookSection>('/api/handbook', { method: 'POST', body: JSON.stringify({ kind: 'section', title, sort_order }) })

export const updateHandbookSection = (id: string, patch: { title?: string; sort_order?: number }) =>
  apiFetch<HandbookSection>('/api/handbook', { method: 'PATCH', body: JSON.stringify({ kind: 'section', id, ...patch }) })

export const deleteHandbookSection = (id: string) =>
  apiFetch<{ ok: true }>(`/api/handbook?kind=section&id=${encodeURIComponent(id)}`, { method: 'DELETE' })

export const createHandbookEntry = (section_id: string, title: string, body = '', sort_order = 0) =>
  apiFetch<HandbookEntry>('/api/handbook', { method: 'POST', body: JSON.stringify({ kind: 'entry', section_id, title, body, sort_order }) })

export const updateHandbookEntry = (id: string, patch: { title?: string; body?: string; sort_order?: number }) =>
  apiFetch<HandbookEntry>('/api/handbook', { method: 'PATCH', body: JSON.stringify({ kind: 'entry', id, ...patch }) })

export const deleteHandbookEntry = (id: string) =>
  apiFetch<{ ok: true }>(`/api/handbook?kind=entry&id=${encodeURIComponent(id)}`, { method: 'DELETE' })

/**
 * Upload a file to Vercel Blob for the handbook. Uses client-direct
 * upload — browser streams the file straight to Blob using a signed
 * token from /api/handbook-upload-token. Bypasses the 4.5 MB Vercel
 * function body limit (Blob supports up to 5 TB per file).
 *
 * Auth: the `upload()` helper doesn't let us attach a custom
 * Authorization header to its internal fetch, so we pass the Cognito
 * access token via `clientPayload`. The server's
 * onBeforeGenerateToken hook parses it and verifies admin status.
 *
 * Two-step usage:
 *   (1) uploadHandbookFile(file) → { url, filename, mime_type, size_bytes }
 *   (2) createHandbookFile(section_id, title, upload) → HandbookFile row
 */
export async function uploadHandbookFile(file: File): Promise<{ url: string; filename: string; mime_type: string; size_bytes: number }> {
  const [{ upload }, session] = await Promise.all([
    import('@vercel/blob/client'),
    fetchAuthSession(),
  ])
  const accessToken = session.tokens?.accessToken?.toString()
  if (!accessToken) throw new Error('Not signed in')
  const blob = await upload(`handbook/${file.name}`, file, {
    access: 'public',
    handleUploadUrl: '/api/handbook-upload-token',
    clientPayload: JSON.stringify({ accessToken }),
  })
  return {
    url: blob.url,
    filename: file.name,
    mime_type: file.type || 'application/octet-stream',
    size_bytes: file.size,
  }
}

export const createHandbookFile = (
  section_id: string,
  title: string,
  upload: { url: string; filename: string; mime_type: string; size_bytes: number },
  sort_order = 0,
) =>
  apiFetch<HandbookFile>('/api/handbook', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'file',
      section_id,
      title,
      blob_url: upload.url,
      filename: upload.filename,
      mime_type: upload.mime_type,
      size_bytes: upload.size_bytes,
      sort_order,
    }),
  })

export const updateHandbookFile = (id: string, patch: { title?: string; sort_order?: number }) =>
  apiFetch<HandbookFile>('/api/handbook', { method: 'PATCH', body: JSON.stringify({ kind: 'file', id, ...patch }) })

export const deleteHandbookFile = (id: string) =>
  apiFetch<{ ok: true }>(`/api/handbook?kind=file&id=${encodeURIComponent(id)}`, { method: 'DELETE' })

// ── Specialists + referrals ───────────────────────────────────
export interface Specialist {
  id: string; name: string; specialty: string | null; phone: string | null;
  fax_number: string | null; address: string | null; notes: string | null;
  is_active: boolean; created_at: string; updated_at: string
}
export interface Referral {
  id: string; child_id: string; specialist_id: string | null;
  specialist_name_snapshot: string; specialist_fax_snapshot: string | null;
  specialist_specialty?: string | null;
  sent_by_provider_name: string | null;
  reason: string; clinical_summary: string | null; urgency: 'routine' | 'urgent' | 'stat';
  faxed_at: string | null; fax_id: string | null; fax_status: 'pending' | 'sent' | 'failed'; fax_error: string | null;
  // Delivery visibility (Sara 2026-10-16). Sinch v3's actual delivery
  // state — DELIVERED means the fax reached the specialist's machine;
  // anything else means it's still in flight or failed. Populated by
  // the on-demand "Check delivery status" button via Sinch's GET
  // /faxes/{id} endpoint.
  delivery_status?: string | null
  delivered_at?: string | null
  delivery_checked_at?: string | null
  // Snapshot of the HTML cover sheet that was faxed. Null for referrals
  // sent before 2026-10-16 — those weren't captured.
  fax_html?: string | null
  created_at: string
}

export const getSpecialists = (opts?: { includeInactive?: boolean }) =>
  apiFetch<Specialist[]>(`/api/specialists${opts?.includeInactive ? '?all=true' : ''}`)

export const createSpecialist = (body: Partial<Specialist>) =>
  apiFetch<Specialist>('/api/specialists', { method: 'POST', body: JSON.stringify(body) })

export const updateSpecialist = (id: string, body: Partial<Specialist>) =>
  apiFetch<Specialist>(`/api/specialists?id=${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })

export const archiveSpecialist = (id: string) =>
  apiFetch<{ ok: true }>(`/api/specialists?id=${encodeURIComponent(id)}`, { method: 'DELETE' })

export const getReferralsForChild = (childId: string) =>
  apiFetch<Referral[]>(`/api/referrals?child_id=${encodeURIComponent(childId)}`)

export const sendReferral = (body: {
  child_id: string
  specialist_id: string
  reason: string
  clinical_summary?: string
  urgency?: 'routine' | 'urgent' | 'stat'
  attachments?: {
    include_demographics?: boolean
    include_insurance?: boolean
    encounter_note_ids?: string[]
  }
}) =>
  apiFetch<Referral>('/api/referrals', { method: 'POST', body: JSON.stringify(body) })

// Render the referral cover sheet with the current form values and open
// it in a new tab — no DB write, no fax. Lets the biller eyeball what
// will be faxed before clicking Send. Sara 2026-10-16.
export async function previewReferral(body: Parameters<typeof sendReferral>[0]) {
  const headers = await authHeaders()
  const res = await fetch('/api/referrals?action=preview', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error || `HTTP ${res.status}`)
  }
  const html = await res.text()
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener,noreferrer')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

// Fetch the stored HTML of a previously-sent referral and open it in a
// new tab. Returns the error message when the referral has no snapshot
// (sent before 2026-10-16 when we started capturing).
export async function viewSentReferralHtml(id: string) {
  const headers = await authHeaders()
  const res = await fetch(`/api/referrals?id=${encodeURIComponent(id)}&format=html`, { headers })
  const html = await res.text()
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener,noreferrer')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

// Ask Sinch for the current delivery status of a sent referral.
// Updates the row's delivery_status + delivered_at + flips fax_status
// to 'sent'/'failed' when Sinch reports a terminal state. Returns the
// updated row. Sara 2026-10-16 — distinguishes "Sinch accepted the fax"
// (what we currently call 'sent') from "specialist's machine received it".
export const checkReferralDelivery = (id: string) =>
  apiFetch<Referral>(`/api/referrals?action=check_delivery&id=${encodeURIComponent(id)}`, { method: 'POST' })

// ── Edge function proxy ───────────────────────────────────────
export const invokeNotifications = (body: Record<string, unknown>) =>
  apiFetch<void>('/api/notifications', { method: 'POST', body: JSON.stringify(body) })

// ── Payments ──────────────────────────────────────────────────
export const chargeCard = (appointmentId: string, amountCents: number) =>
  apiFetch<{ ok: boolean; paymentId: string; amountCents: number; cardBrand?: string; last4?: string }>(
    '/api/charge-card', { method: 'POST', body: JSON.stringify({ appointmentId, amountCents }) }
  )

// ── EMR ──────────────────────────────────────────────────────
export const getEncounterNote = (params: Record<string, string>) =>
  apiFetch<any>(`/api/encounter-notes?${new URLSearchParams(params)}`)

export const getEncounterNotes = (params: Record<string, string>) =>
  apiFetch<any[]>(`/api/encounter-notes?${new URLSearchParams(params)}`)

export const createEncounterNote = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/encounter-notes', { method: 'POST', body: JSON.stringify(body) })

export const updateEncounterNote = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/encounter-notes/${id}`, { method: 'PUT', body: JSON.stringify(body) })

// Supervising physician (role='MD') endorses an NP-signed note.
// Optional — not required on every NP note; Sara opts in per-note.
export const coSignEncounterNote = (id: string) =>
  apiFetch<any>(`/api/encounter-notes/${id}/co-sign`, { method: 'POST' })

export const undoCoSignEncounterNote = (id: string) =>
  apiFetch<any>(`/api/encounter-notes/${id}/co-sign`, { method: 'DELETE' })

// Admin-only. Permanently delete an encounter note + cascade its
// derived claim + patient statements. Server refuses with a 409 if the
// claim has already been submitted/accepted/paid — void the claim path
// first in that case. Sara 2026-10-20 (clearing CMA-signed notes).
export const deleteEncounterNote = (id: string) =>
  apiFetch<void>(`/api/encounter-notes/${id}`, { method: 'DELETE' })

// Download an encounter note as HTML in a new browser tab. The biller
// then hits Cmd+P → Save as PDF for payer-portal uploads. Requires a
// Bearer token so we can't use a plain <a href> — we fetch the HTML
// with auth headers, then open it as a blob URL in a new window.
export async function downloadEncounterNoteHtml(id: string) {
  const headers = await authHeaders()
  const res = await fetch(`/api/encounter-notes/${id}?format=html`, { headers })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error || res.statusText || `HTTP ${res.status}`)
  }
  const html = await res.text()
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank', 'noopener,noreferrer')
  // Revoke after a short delay so the new window has time to load.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export const logSiblingPrompt = (body: {
  visit_type: string | null
  zone: string | null
  accepted: boolean
  sibling_added: boolean
  child_count_before: number
  child_count_after: number
  appointment_id?: string | null
}) => familyApiFetch<{ ok: true; id: string }>('/api/sibling-prompt-log', { method: 'POST', body: JSON.stringify(body) })

export const getSiblingPromptSummary = (params?: { start?: string; end?: string }) =>
  apiFetch<{ offered: number; accepted: number; sibling_added: number }>(
    `/api/sibling-prompt-log${params ? '?' + new URLSearchParams(params as Record<string, string>) : ''}`
  )

export const draftAviFromNote = (noteId: string) =>
  apiFetch<{ text: string }>(`/api/encounter-notes/${noteId}/draft-avi`, { method: 'POST' })

export const patchEncounterNote = (id: string, body: { diagnoses?: unknown; cpt_codes?: unknown }) =>
  apiFetch<any>(`/api/encounter-notes/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const getVitals = (params: Record<string, string>) =>
  apiFetch<any>(`/api/vitals?${new URLSearchParams(params)}`)

export const getVitalsList = (params: Record<string, string>) =>
  apiFetch<any[]>(`/api/vitals?${new URLSearchParams(params)}`)

export const saveVitals = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/vitals', { method: 'POST', body: JSON.stringify(body) })

// ── Fee schedule ──────────────────────────────────────────────
export interface FeeScheduleRow {
  code: string
  description: string
  category: string
  charge_amount: number
  place_of_service: string | null
  ndc_code?: string | null
  ndc_unit_count?: number | null
  is_active?: boolean
}
export const getFeeSchedule = (opts: { include_archived?: boolean } = {}) =>
  apiFetch<FeeScheduleRow[]>(`/api/fee-schedule${opts.include_archived ? '?include_archived=1' : ''}`)
export const createFeeScheduleRow = (body: { code: string; description: string; category?: string; charge_amount: number; place_of_service?: string }) =>
  apiFetch<{ ok: true; code: string }>('/api/fee-schedule', { method: 'POST', body: JSON.stringify(body) })
export const updateFeeScheduleRow = (code: string, body: Partial<Pick<FeeScheduleRow, 'description' | 'category' | 'charge_amount' | 'place_of_service' | 'is_active'>>) =>
  apiFetch<FeeScheduleRow>(`/api/fee-schedule/${encodeURIComponent(code)}`, { method: 'PATCH', body: JSON.stringify(body) })
export const archiveFeeScheduleRow = (code: string) =>
  apiFetch<{ ok: true; code: string }>('/api/fee-schedule', { method: 'POST', body: JSON.stringify({ action: 'archive', code }) })

// ── Natural-language ad-hoc reports (Claude-generated SQL) ───
export interface ReportResult {
  sql: string
  columns: string[]
  rows: Array<Record<string, unknown>>
  row_count: number
}
export const runReportQuery = (question: string) =>
  apiFetch<ReportResult>('/api/admin/report-query', {
    method: 'POST', body: JSON.stringify({ question }),
  })

// Sidebar badge counts for the Results module + supply-requests queue.
// One call drives: Pathology inbox, Labs inbox, Patient callbacks,
// Supply orders (admin-only). Sara 2026-11-17 + 2026-11-19.
export interface ResultsCounts {
  pathology_pending: number
  pathology_signed: number
  labs_pending: number
  labs_signed: number
  supply_requests_pending: number
  ai_inbox_open: number
}
export const getResultsCounts = () =>
  apiFetch<ResultsCounts>('/api/results/counts')

// ── AI inquiry inbox ──────────────────────────────────────────────────
// Parents submit via the public /ai-inquiry page; providers see + claim
// them from /admin/ai-inbox. Phase 1A — Sara 2026-12-06.

export interface AiInquiry {
  id: string
  parent_name: string
  parent_phone: string
  inquiry_text: string
  child_first_name_input: string
  child_last_name_input: string
  child_dob_input: string
  child_id: string | null
  match_status: 'matched' | 'unmatched' | 'ambiguous'
  claimed_at: string | null
  claimed_by_provider_id: string | null
  claimed_by_name: string | null
  resolved_at: string | null
  resolved_by_name: string | null
  resolution_note: string | null
  created_at: string
  matched_first_name: string | null
  matched_last_name: string | null
  matched_chart_number: string | null
  signup_link_sent_at: string | null
  signup_completed_at: string | null
}

export interface AiOnDutyStatus {
  on_duty_count: number
  next_available_time: string | null
}

export const getAiOnDutyStatus = () =>
  publicFetch<AiOnDutyStatus>('/api/ai-inquiries?on_duty_count=1')

export const submitAiInquiry = (body: {
  parent_name: string
  parent_phone: string
  child_first_name: string
  child_last_name: string
  child_dob: string
  inquiry_text: string
}) => publicFetch<{ ok: true; id: string; matched: boolean }>('/api/ai-inquiries', {
  method: 'POST',
  body: JSON.stringify(body),
})

export const getAiInquiries = (status: 'open' | 'claimed' | 'resolved' | 'all' = 'open') =>
  apiFetch<AiInquiry[]>(`/api/ai-inquiries?status=${status}`)

export const claimAiInquiry = (id: string) =>
  apiFetch<AiInquiry>(`/api/ai-inquiries/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'claim' }) })

export const unclaimAiInquiry = (id: string) =>
  apiFetch<AiInquiry>(`/api/ai-inquiries/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'unclaim' }) })

export const resolveAiInquiry = (id: string, resolution_note?: string) =>
  apiFetch<AiInquiry>(`/api/ai-inquiries/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'resolve', resolution_note }) })

// Service-area availability lookup for a matched inquiry — returns
// open slots grouped by provider × day across today + 2 days out.
export interface AiInquirySlotsResponse {
  empty: boolean
  zip: string | null
  zone: string | null
  patient_name: string
  visit_type: string
  duration_minutes: number
  providers: Array<{
    provider_id: string
    provider_name: string
    days: Array<{ date: string; label: string; slots: string[] }>
  }>
}
export const getAiInquirySlots = (id: string) =>
  apiFetch<AiInquirySlotsResponse>(`/api/ai-inquiries/${id}/available-slots`)

// Texts the parent a magic link to /family/signup?inq=TOKEN so a brand-new
// family can complete FamilySetup themselves — no skeleton chart from the
// provider side. Returns the updated inquiry with signup_link_sent_at set.
export const sendAiInquirySignupLink = (id: string) =>
  apiFetch<AiInquiry>(`/api/ai-inquiries/${id}`, { method: 'PATCH', body: JSON.stringify({ action: 'send_signup_link' }) })

// Public (no-auth) helpers used by the family-signup magic-link flow.
// The token itself is the credential — both calls resolve to a single
// ai_inquiries row keyed on signup_token.
export interface AiInquirySignupPrefill {
  parent_name: string
  parent_phone: string
  child_first_name: string
  child_last_name: string
  child_dob: string
  practice_name: string
}
export async function getAiInquirySignupPrefill(token: string): Promise<AiInquirySignupPrefill | null> {
  try {
    const r = await fetch(`/api/public/ai-inquiry-prefill?token=${encodeURIComponent(token)}`)
    if (!r.ok) return null
    return (await r.json()) as AiInquirySignupPrefill
  } catch { return null }
}
export async function linkAiInquiryToChild(token: string, childId: string): Promise<void> {
  try {
    await fetch('/api/public/ai-inquiry-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, child_id: childId }),
    })
  } catch { /* non-fatal — provider can still see the inquiry in Open */ }
}

// ── HL7 dry-run (for LabCorp integration go-live validation) ───
export interface Hl7DryRunResponse {
  parsed: any
  match: any
  proposed_results: Array<{
    type: 'lab'
    specimen_date: string | null
    test_code: string | null
    test_name: string | null
    source_lab: string | null
    source_provider: string | null
    observations: Array<{
      name: string
      value: string | null
      units: string | null
      reference_range: string | null
      abnormal_flag: string | null
      notes: string[]
    }>
  }>
}
export const hl7DryRun = (message: string) =>
  apiFetch<Hl7DryRunResponse>('/api/admin/hl7-dry-run', {
    method: 'POST', body: JSON.stringify({ message }),
  })

// ── Marketing campaign image upload ───────────────────────────
// Returns a public blob URL that can be embedded as <img src="…"> in
// a marketing email body. Resend fetches the URL when delivering so
// no attachment / inline-cid wiring is needed.
export async function uploadMarketingImage(file: File): Promise<string> {
  const { fetchAuthSession } = await import('aws-amplify/auth')
  const session = await fetchAuthSession()
  const token = session.tokens?.accessToken?.toString() ?? ''
  const response = await fetch(`/api/upload-marketing-image?filename=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type },
    body: file,
  })
  if (!response.ok) throw new Error('Image upload failed')
  const data = await response.json()
  return data.url as string
}

// ── Note photo upload ─────────────────────────────────────────
export async function uploadNotePhoto(file: File): Promise<string> {
  const { fetchAuthSession } = await import('aws-amplify/auth')
  const session = await fetchAuthSession()
  const token = session.tokens?.accessToken?.toString() ?? ''
  const response = await fetch(`/api/upload-note-photo?filename=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type },
    body: file,
  })
  if (!response.ok) throw new Error('Photo upload failed')
  const data = await response.json()
  return data.url
}

export type StudOption = {
  id: string
  name: string
  photo_url: string
  price: number | string
  is_active?: boolean
  sort_order?: number
}
export const getStudOptions = () =>
  apiFetch<StudOption[]>('/api/stud-options')
export const getStudOptionsPublic = () =>
  publicFetch<StudOption[]>('/api/stud-options?public=1')
export const createStudOption = (body: Partial<StudOption>) =>
  apiFetch<StudOption>('/api/stud-options', { method: 'POST', body: JSON.stringify(body) })
export const updateStudOption = (id: string, body: Partial<StudOption>) =>
  apiFetch<StudOption>(`/api/stud-options/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const deactivateStudOption = (id: string) =>
  apiFetch<void>(`/api/stud-options/${id}`, { method: 'DELETE' })

export async function uploadStudOptionPhoto(file: File): Promise<string> {
  const { fetchAuthSession } = await import('aws-amplify/auth')
  const { upload } = await import('@vercel/blob/client')
  const session = await fetchAuthSession()
  const accessToken = session.tokens?.accessToken?.toString() ?? ''
  const safeName = file.name.replace(/[^\w.\-]+/g, '_')
  const blob = await upload(`stud-options/${Date.now()}-${safeName}`, file, {
    access: 'public',
    handleUploadUrl: '/api/stud-options-upload-token',
    clientPayload: JSON.stringify({ accessToken }),
  })
  return blob.url
}

export async function uploadReferralCardImage(file: File): Promise<string> {
  // Public, no-auth upload used by the UC-facing referral form. Lands
  // under referrals/ prefix in Vercel Blob. See api/referrals/upload-token.ts.
  const { upload } = await import('@vercel/blob/client')
  const safeName = file.name.replace(/[^\w.\-]+/g, '_')
  const blob = await upload(`referrals/${Date.now()}-${safeName}`, file, {
    access: 'public',
    handleUploadUrl: '/api/referrals/upload-token',
  })
  return blob.url
}

export async function uploadNoteFile(file: File): Promise<{ url: string; name: string; content_type: string }> {
  // Direct-to-blob upload so audio/video recordings (50-200 MB) don't
  // hit Vercel's serverless function body-size limit. Browser gets a
  // signed URL from /api/upload-note-file-token and streams the file
  // straight to Blob storage. Sara 2026-10-07.
  const { fetchAuthSession } = await import('aws-amplify/auth')
  const { upload } = await import('@vercel/blob/client')
  const session = await fetchAuthSession()
  const accessToken = session.tokens?.accessToken?.toString() ?? ''
  const contentType = file.type || 'application/octet-stream'
  const safeName = file.name.replace(/[^\w.\-]+/g, '_')
  const blob = await upload(`note-files/${Date.now()}-${safeName}`, file, {
    access: 'public',
    handleUploadUrl: '/api/upload-note-file-token',
    clientPayload: JSON.stringify({ accessToken }),
  })
  return { url: blob.url, name: file.name, content_type: contentType }
}

// ── Eligibility ───────────────────────────────────────────────
export const checkEligibility = (id: string, byChild = false) =>
  apiFetch<any>('/api/eligibility', { method: 'POST', body: JSON.stringify(byChild ? { child_id: id } : { appointment_id: id }) })

// ── Claims ────────────────────────────────────────────────────
export const getUnbilledNotes = () =>
  apiFetch<any[]>('/api/claims?unbilled=true')

export const getClaims = (status?: string) =>
  apiFetch<any[]>(status ? `/api/claims?status=${status}` : '/api/claims')

export const getEraCount = () =>
  apiFetch<{ count: number }>('/api/claims?era_count=1')

export const submitProviderReply = (claimId: string, body: string) =>
  apiFetch<{ ok: true }>(`/api/claims/${claimId}/provider-reply`, { method: 'POST', body: JSON.stringify({ body }) })

export type MarketingFilters = {
  states?: string[]
  age_min?: number | null
  age_max?: number | null
  last_visit_within_days?: number | null
  last_visit_older_than_days?: number | null
  never_visited?: boolean
}
export type MarketingAudience = {
  count: number
  sample: Array<{ email: string; display_name: string | null; state: string | null; last_visit: string | null }>
}
export type MarketingCampaign = {
  id: string
  subject: string
  filters: MarketingFilters
  audience_count: number
  sent_count: number
  failed_count: number
  sent_by_name: string
  created_at: string
  completed_at: string | null
}
export const previewMarketingAudience = (filters: MarketingFilters) =>
  apiFetch<MarketingAudience>('/api/marketing/audience', { method: 'POST', body: JSON.stringify(filters) })
export const sendMarketingCampaign = (payload: { subject: string; html: string; filters: MarketingFilters; expected_count: number }) =>
  apiFetch<{ campaign_id: string; sent: number; failed: number; audience: number }>('/api/marketing/send', { method: 'POST', body: JSON.stringify(payload) })
export const sendMarketingTest = (payload: { subject: string; html: string }) =>
  apiFetch<{ ok: true; to: string; skipped?: boolean }>('/api/marketing/send-test', { method: 'POST', body: JSON.stringify(payload) })
export const getMarketingCampaigns = () =>
  apiFetch<MarketingCampaign[]>('/api/marketing/campaigns')

export type Agency = {
  id: string
  practice_id: string
  slug: string
  name: string
  contact_name: string | null
  phone: string | null
  email: string | null
  fax: string | null
  address: string | null
  is_active: boolean
  notes: string | null
  created_at: string
  updated_at: string
}
export const getAgencies = () =>
  apiFetch<Agency[]>('/api/agencies')
export const createAgency = (body: Partial<Agency>) =>
  apiFetch<Agency>('/api/agencies', { method: 'POST', body: JSON.stringify(body) })
export const updateAgency = (id: string, body: Partial<Agency>) =>
  apiFetch<Agency>(`/api/agencies/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const deactivateAgency = (id: string) =>
  apiFetch<void>(`/api/agencies/${id}`, { method: 'DELETE' })
export const getAgencyBySlug = (slug: string) =>
  publicFetch<{ id: string; name: string; slug: string }>(`/api/agencies/by-slug?slug=${encodeURIComponent(slug)}`)
export const submitAgencyReferral = (payload: Record<string, unknown>) =>
  publicFetch<{ ok: true; id: string }>('/api/referrals/agency', { method: 'POST', body: JSON.stringify(payload) })

export type ReferralIn = {
  id: string
  created_at: string
  updated_at: string
  referral_type: string
  referring_uc_name: string
  referring_provider_name: string
  patient_first_name: string
  patient_last_name: string
  patient_dob: string
  patient_gender: string | null
  patient_weight: string | null
  parent_name: string
  parent_phone: string
  parent_email: string
  parent_address: string
  insurance_provider: string | null
  insurance_member_id: string | null
  subscriber_name: string | null
  subscriber_dob: string | null
  subscriber_gender: string | null
  insurance_card_front_url: string | null
  insurance_card_back_url: string | null
  iv_intake: Record<string, any> | null
  agency_id: string | null
  referral_source_kind: 'agency' | null
  status: 'new' | 'contacted' | 'scheduled' | 'declined' | 'closed'
  status_updated_at: string | null
  status_updated_by: string | null
  appointment_id: string | null
  activity_log: Array<{ at: string; by: string; status: string | null; note: string | null }>
}
export const submitIvFluidsReferral = (payload: Record<string, unknown>) =>
  publicFetch<{ ok: true; id: string }>('/api/referrals/iv-fluids', { method: 'POST', body: JSON.stringify(payload) })
export const getReferrals = () =>
  apiFetch<ReferralIn[]>('/api/referrals/inbox')
export const getReferral = (id: string) =>
  apiFetch<ReferralIn>(`/api/referrals/${id}`)
export const updateReferral = (id: string, payload: { status?: string; note?: string; appointment_id?: string | null }) =>
  apiFetch<ReferralIn>(`/api/referrals/${id}`, { method: 'PATCH', body: JSON.stringify(payload) })
export type RnAvailability = {
  today: string
  tomorrow: string
  rns: Array<{
    id: string; name: string; initials: string | null
    avatar_color: string | null; avatar_text_color: string | null
    zones: string[]; states: string[]
    today: { on: boolean; start: string | null; end: string | null; note?: string | null; booked: Array<{ time: string; duration_minutes: number; visit_type: string }> }
    tomorrow: { on: boolean; start: string | null; end: string | null; note?: string | null; booked: Array<{ time: string; duration_minutes: number; visit_type: string }> }
  }>
}
export const getRnAvailability = () =>
  apiFetch<RnAvailability>('/api/referrals/rn-availability')

export type ProviderReplyBadgeItem = {
  id: string
  claim_id: string
  created_at: string
  provider_name: string
  body: string
  patient_first_name: string | null
  patient_last_name: string | null
}
export const getProviderReplyBadge = () =>
  apiFetch<{ count: number; items: ProviderReplyBadgeItem[] }>('/api/provider-reply-badge')
export const markProviderRepliesSeen = () =>
  apiFetch<{ ok: true }>('/api/provider-reply-badge', { method: 'POST' })

// ── Claims pipeline (financials tab) ────────────────────────────
export type ClaimsPipelineRange = 'this_month' | 'last_90' | 'last_6mo'
export interface ClaimsPipelineRow {
  id: string
  service_date: string
  patient_name: string
  payer_name: string | null
  rendering_provider: string
  billed: number
  insurance_paid: number
  patient_responsibility: number
  family_paid: number
  family_owes: number
  statement_status: string | null
  submitted_at: string | null
  era_received_at: string | null
  status: 'not_yet_sent' | 'rejected' | 'sent_waiting' | 'paid' | 'denied'
  reason_code: string | null
  reason_label: string | null
  days_waiting: number
  days_since_dos: number
}
export interface ClaimsPipelineData {
  range: ClaimsPipelineRange
  follow_the_money: {
    billed: number
    insurance_collected: number
    family_collected: number
    total_collected: number
    family_balance: number
    waiting_on_insurance: number
  }
  by_status: Array<{ status: string; dollar_total: number; claim_count: number; oldest_age_days: number }>
  aging_buckets: Record<string, { total: number; count: number }>
  action_items: ClaimsPipelineRow[]
}
export const getClaimsPipeline = (range: ClaimsPipelineRange) =>
  apiFetch<ClaimsPipelineData>(`/api/admin/claims-pipeline?range=${range}`)

// ── Collections by visit month ──────────────────────────────────
export type DayStatus = 'not_yet' | 'filling_in' | 'complete'
export interface CollectionsMonthRow {
  month: string
  label: string
  visits: number
  billed: number
  allowed_known: number
  allowed_pending_count: number
  collected_total: number
  collected_30: number
  collected_60: number
  collected_90: number
  status_30: DayStatus
  status_60: DayStatus
  status_90: DayStatus
}
export interface CollectionsByMonth {
  months: CollectionsMonthRow[]
  headline: {
    reference_month: string | null
    net_collection_rate_90: number | null
    allowed_per_visit: number | null
    collected_per_visit_90: number | null
    avg_days_to_final_payment: number | null
  }
  filters_applied: { payer: string | null; provider_id: string | null }
  options: {
    payers: string[]
    providers: Array<{ id: string; name: string }>
  }
}
export const getCollectionsByMonth = (opts: { payer?: string; providerId?: string } = {}) => {
  const params = new URLSearchParams()
  if (opts.payer) params.set('payer', opts.payer)
  if (opts.providerId) params.set('provider_id', opts.providerId)
  return apiFetch<CollectionsByMonth>(`/api/admin/collections-by-month${params.toString() ? '?' + params.toString() : ''}`)
}

// ── Chronic problems (per-child problem list) ─────────────────
export interface ChronicProblem {
  id: string
  child_id: string
  label: string
  icd10_code: string | null
  source_kind: 'provider_dx' | 'parent_history' | 'manual'
  source_encounter_note_id: string | null
  added_by_name: string | null
  added_at: string
  resolved_at: string | null
  resolved_by_name: string | null
  resolved_reason: string | null
}
export type PatientCommunication = {
  id: string
  child_id: string
  provider_id: string | null
  provider_name: string | null
  communication_type: 'phone' | 'text'
  occurred_at: string
  notes: string
  created_at: string
}
export const getPatientCommunications = (childId: string) =>
  apiFetch<PatientCommunication[]>(`/api/communications?child_id=${encodeURIComponent(childId)}`)
export const addPatientCommunication = (body: {
  child_id: string
  communication_type: 'phone' | 'text'
  occurred_at: string
  notes: string
}) => apiFetch<PatientCommunication>('/api/communications', { method: 'POST', body: JSON.stringify(body) })
export const updatePatientCommunication = (id: string, body: { occurred_at?: string; notes?: string }) =>
  apiFetch<PatientCommunication>(`/api/communications/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const deletePatientCommunication = (id: string) =>
  apiFetch<void>(`/api/communications/${id}`, { method: 'DELETE' })

export const getChronicProblems = (childId: string, includeResolved = false) =>
  apiFetch<{ problems: ChronicProblem[] }>(
    `/api/chronic-problems?child_id=${encodeURIComponent(childId)}${includeResolved ? '&include_resolved=1' : ''}`,
  )
export const addChronicProblem = (body: {
  child_id: string
  label: string
  icd10_code?: string | null
  source_kind?: 'provider_dx' | 'parent_history' | 'manual'
  source_encounter_note_id?: string | null
}) =>
  apiFetch<ChronicProblem>('/api/chronic-problems', { method: 'POST', body: JSON.stringify(body) })
export const resolveChronicProblem = (id: string, resolved_reason?: string) =>
  apiFetch<ChronicProblem>(`/api/chronic-problems/${id}`, { method: 'PATCH', body: JSON.stringify({ resolved_reason }) })
export const deleteChronicProblem = (id: string) =>
  apiFetch<{ ok: true }>(`/api/chronic-problems/${id}`, { method: 'DELETE' })

export const generateClaim = (encounter_note_id: string) =>
  apiFetch<any>('/api/claims', { method: 'POST', body: JSON.stringify({ encounter_note_id }) })

export const getClaim = (id: string) =>
  apiFetch<any>(`/api/claims/${id}`)

export const updateClaim = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify(body) })

export async function submitClaim(id: string, opts: { forceSubmit?: boolean; overrideEligibility?: boolean; overrideEligibilityReason?: string } = {}) {
  const headers = await authHeaders()
  const res = await fetch(`/api/claims/${id}`, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'submit',
      force_submit: !!opts.forceSubmit,
      override_eligibility: !!opts.overrideEligibility,
      ...(opts.overrideEligibilityReason ? { override_eligibility_reason: opts.overrideEligibilityReason } : {}),
    }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    const err: any = new Error(body.error || res.statusText || `HTTP ${res.status}`)
    err.details = body.details
    err.sentDependent = body.sentDependent
    // NCCI PTP scrubber violation fields — present when the server
    // blocks the submit because of a bundling conflict. Client can
    // read err.ncci_violations to render a specific modal and set
    // forceSubmit=true on retry if force_submit_allowed is true.
    // Sara 2026-11-11.
    err.ncci_violations = body.ncci_violations
    err.force_submit_allowed = body.force_submit_allowed
    // Eligibility-block override. When body.eligibility_blocked is true,
    // the client routes to a dedicated modal with "Submit anyway" +
    // reason textarea. Sara 2026-12-01.
    err.eligibility = body.eligibility
    err.eligibility_blocked = body.eligibility_blocked
    err.override_allowed = body.override_allowed
    throw err
  }
  return res.status === 204 ? undefined : res.json()
}

export const testClaim = (id: string) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'test' }) })

export const markClaimReadyForBiller = (id: string) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'mark_ready' }) })

export const unmarkClaimReadyForBiller = (id: string) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'unmark_ready' }) })

export const deleteClaim = (id: string) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'DELETE' })

// ── Practices (super admin) ───────────────────────────────────
export const getPractices = () =>
  apiFetch<any[]>('/api/practices')

export const createPractice = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/practices', { method: 'POST', body: JSON.stringify(body) })

export const createProviderForPractice = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/practices/providers', { method: 'POST', body: JSON.stringify(body) })

// Super-admin only — load one practice's settings + audit history
export const getAdminPracticeSettings = (practiceId: string) =>
  apiFetch<{
    practice_id: string
    practice_name: string
    settings: Record<string, unknown>
    audit: Array<{
      field_path: string
      old_value: unknown
      new_value: unknown
      changed_by_name: string | null
      changed_at: string
    }>
  }>(`/api/admin/practice-settings?practice_id=${practiceId}`)

// Super-admin only — save a settings patch + audit each change
export const patchAdminPracticeSettings = (practiceId: string, patch: Record<string, unknown>) =>
  apiFetch<{ ok: true; changed: number; settings: Record<string, unknown> }>(
    '/api/admin/practice-settings',
    { method: 'PATCH', body: JSON.stringify({ practice_id: practiceId, patch }) },
  )

export const getPracticeZones = (practiceId?: string) =>
  fetch(`/api/practice-zones${practiceId ? `?practice_id=${practiceId}` : ''}`).then(r => r.json()) as Promise<any[]>

export const upsertPracticeZone = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/practice-zones', { method: 'POST', body: JSON.stringify(body) })

export const updatePracticeZone = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/practice-zones?id=${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const deletePracticeZone = (id: string) =>
  apiFetch<void>(`/api/practice-zones?id=${id}`, { method: 'DELETE' })

export const getPracticeVisitTypes = (practiceId: string) =>
  apiFetch<any[]>(`/api/admin/practice-visit-types?practice_id=${practiceId}`)

export const upsertPracticeVisitType = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/admin/practice-visit-types', { method: 'POST', body: JSON.stringify(body) })

export const deletePracticeVisitType = (id: string) =>
  apiFetch<void>(`/api/admin/practice-visit-types?id=${id}`, { method: 'DELETE' })

export const patchPracticeVisitType = (id: string, fields: Record<string, unknown>) =>
  apiFetch<any>('/api/admin/practice-visit-types', { method: 'PATCH', body: JSON.stringify({ id, ...fields }) })

export const getProvidersByZone = (zone: string, visit_type?: string) =>
  publicFetch<any[]>(
    `/api/providers?zone=${encodeURIComponent(zone)}` +
    (visit_type ? `&visit_type=${encodeURIComponent(visit_type)}` : '')
  )

export const getOnCallSchedule = (params?: { start?: string; end?: string }) =>
  apiFetch<any[]>(`/api/on-call-schedule${params ? '?' + new URLSearchParams(params as Record<string, string>) : ''}`)

export const setOnCallProvider = (date: string, state: string, provider_id: string | null) =>
  apiFetch<any>('/api/on-call-schedule', { method: 'PUT', body: JSON.stringify({ date, state, provider_id }) })

export const getCmaSchedule = (params?: { start?: string; end?: string }) =>
  apiFetch<Record<string, any[]>>(`/api/cma-schedule${params ? '?' + new URLSearchParams(params as Record<string, string>) : ''}`)

export const claimShift = (date: string, state: string, startTime?: string, endTime?: string) =>
  apiFetch<any>('/api/on-call-schedule', { method: 'POST', body: JSON.stringify({ date, state, start_time: startTime ?? null, end_time: endTime ?? null }) })

export const updateShiftTimes = (id: string, startTime: string, endTime: string) =>
  apiFetch<any>('/api/on-call-schedule', { method: 'PATCH', body: JSON.stringify({ id, start_time: startTime, end_time: endTime }) })

export const getProvidersByState = (state: string, visit_type?: string) =>
  publicFetch<any[]>(
    `/api/providers?state=${encodeURIComponent(state)}` +
    (visit_type ? `&visit_type=${encodeURIComponent(visit_type)}` : '')
  )

export const getNoteTemplates = () =>
  apiFetch<any[]>('/api/note-templates')
export const createNoteTemplate = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/note-templates', { method: 'POST', body: JSON.stringify(body) })
export const updateNoteTemplate = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/note-templates/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const deleteNoteTemplate = (id: string) =>
  apiFetch<void>(`/api/note-templates/${id}`, { method: 'DELETE' })

// ── Patient Statements ────────────────────────────────────────
export const getPatientStatement = (claimId: string, statementId?: string) =>
  apiFetch<any>(statementId
    ? `/api/patient-statements?id=${encodeURIComponent(statementId)}`
    : `/api/patient-statements?claim_id=${encodeURIComponent(claimId)}`)

export const getAllPatientStatements = (status?: string) =>
  apiFetch<any[]>(`/api/patient-statements/all${status ? `?status=${encodeURIComponent(status)}` : ''}`)

// Per-row detail for the Statement write-offs card on Financial Reports.
// Default excludes billing_error voids (matches the top-line total).
export const getWriteoffDetail = (start: string, end: string, includeBillingError = false) =>
  apiFetch<{ rows: Array<{
    id: string
    patient_first_name: string | null
    patient_last_name: string | null
    date_of_service: string | null
    total_amount_due: string | number | null
    void_reason: string | null
    void_note: string | null
    voided_at: string | null
    voided_by_name: string | null
  }> }>(`/api/admin/writeoff-detail?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}${includeBillingError ? '&include=billing_error' : ''}`)

// Scan prod for every claim with multiple active patient_statements.
// Returns the list if duplicates exist; installs the DB-level dedup
// lock automatically if clean. Sara 2026-11-27 — Eliza Starrs case.
export const statementDedupCheck = () =>
  apiFetch<{
    ok: boolean
    lock_installed: boolean
    duplicates_found: number
    duplicates?: Array<{
      claim_id: string
      statement_count: number
      statement_ids: string[]
      statuses: string[]
      service_dates: string[]
      amounts: string[]
      patient_name: string | null
    }>
    message: string
    lock_created_this_call?: boolean
    already_installed?: boolean
  }>('/api/admin/statement-dedup-check')

export const getPatientStatementsForChild = (childId: string) =>
  apiFetch<any[]>(`/api/patient-statements/for-child?child_id=${encodeURIComponent(childId)}`)

// Staff-side per-patient billing "log book" — one row per claim with
// linked statement + ERA breakdown. Used by the Billing tab on the
// patient chart. Not for parents.
export const getPatientBillingLog = (childId: string) =>
  apiFetch<any[]>(`/api/patient-billing-log?child_id=${encodeURIComponent(childId)}`)

// DoseSpot pharmacy autocomplete — used at intake so we store a
// concrete DoseSpot pharmacy_id instead of relying on a fuzzy-match
// at SSO launch time. Family auth version + provider auth version
// point at the same endpoint (which accepts either token).
export type PharmacyMatch = {
  id: number
  name: string
  address: string
  city: string
  state: string
  zip: string
  phone: string
}
export const searchPharmacies = (q: string, zip: string, state: string) =>
  apiFetch<{ items: PharmacyMatch[] }>(
    `/api/dosespot/pharmacy-search?q=${encodeURIComponent(q)}&zip=${encodeURIComponent(zip)}&state=${encodeURIComponent(state)}`
  )
export const familySearchPharmacies = (q: string, zip: string, state: string) =>
  familyApiFetch<{ items: PharmacyMatch[] }>(
    `/api/dosespot/pharmacy-search?q=${encodeURIComponent(q)}&zip=${encodeURIComponent(zip)}&state=${encodeURIComponent(state)}`
  )

// Admin "View as parent" — returns everything the family portal renders
// (dashboard, visits, vaccines, profile, billing) for a given family, in
// one round-trip. Admin-only on the server.
export const getFamilyPortalView = (familyId: string) =>
  apiFetch<{
    family: any
    children: any[]
    bookings: any[]
    waitlist: any[]
    offers: any[]
    encounter_notes: any[]
    statements: any[]
  }>(`/api/admin/family-portal-view?family_id=${encodeURIComponent(familyId)}`)

export const getFinancialReports = (start: string, end: string) =>
  apiFetch<{
    window: { start: string; end: string }
    ar_insurance: any[]
    ar_patient: any[]
    cash_by_day: any[]
    cash_totals: { insurance_total: number; patient_total: number }
    charges_vs_collections: { charges: number; insurance_collected: number; patient_collected: number }
    adjustments: { contractual_adjustments: number; write_offs: number; write_off_count: number }
    adjustments_by_payer: any[]
    write_offs_statement_by_reason: any[]
    write_offs_claim_by_reason: any[]
    refunds: any[]
    payer_mix: any[]
    reimbursement_by_payer: any[]
    denials_by_payer: any[]
  }>(`/api/admin/financial-reports?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`)

export type ArBucket = '0_30' | '31_60' | '61_90' | '91_120' | '120_plus' | 'all'

export const getArDrill = (params: {
  type: 'insurance' | 'patient'
  group: string
  bucket: ArBucket
}) =>
  apiFetch<{ rows: any[] }>(
    `/api/admin/ar-drill?type=${encodeURIComponent(params.type)}&group=${encodeURIComponent(params.group)}&bucket=${encodeURIComponent(params.bucket)}`,
  )

export const createPatientStatement = (data: any) =>
  apiFetch<any>('/api/patient-statements', { method: 'POST', body: JSON.stringify(data) })

export const updatePatientStatement = (id: string, data: any) =>
  apiFetch<any>(`/api/patient-statements/${id}`, { method: 'PATCH', body: JSON.stringify(data) })

export const sendPatientStatement = (id: string) =>
  apiFetch<any>(`/api/patient-statements/${id}/send`, { method: 'POST' })

// Pam's manual "record a payment" flow — used when the biller runs the
// card in Square outside the portal and needs to reflect that on the
// statement. Flips status to 'paid' and stores amount + date + note.
export const markPatientStatementPaid = (id: string, body: {
  amount_paid: number | string
  paid_at?: string
  payment_method?: string
  payment_note?: string
}) =>
  apiFetch<any>(`/api/patient-statements/${id}/mark-paid`, { method: 'POST', body: JSON.stringify(body) })

// Write-off (with reason) — the categorized replacement for "void" so
// financial reports can distinguish bad debt / small balance / hardship /
// billing error / timely filing / other.
export type WriteOffReason = 'bad_debt' | 'small_balance' | 'hardship' | 'billing_error' | 'timely_filing' | 'other'
export const writeOffPatientStatement = (id: string, body: { reason: WriteOffReason; note?: string }) =>
  apiFetch<{ action: 'committed' | 'pending'; statement: any }>(`/api/patient-statements/${id}/write-off`, { method: 'POST', body: JSON.stringify(body) })
export const writeOffClaim = (id: string, body: { reason: WriteOffReason; note?: string }) =>
  apiFetch<{ action: 'committed' | 'pending'; claim: any }>(`/api/claims/${id}/write-off`, { method: 'POST', body: JSON.stringify(body) })

// Biller acknowledges an ERA rejection + records what she did about it.
// Server stamps denial_handled_at + denial_handled_by_name, saves notes,
// and the UI swaps the flashing banner for a compact "handled" strip.
export const markClaimDenialHandled = (id: string, notes: string) =>
  apiFetch<any>(`/api/claims/${id}/mark-denial-handled`, { method: 'POST', body: JSON.stringify({ notes }) })

export const uploadProviderPhoto = (body: { provider_id: string; data: string; filename: string }) =>
  apiFetch<{ url: string; provider: { id: string; photo_url: string } }>(
    '/api/upload-provider-photo',
    { method: 'POST', body: JSON.stringify(body) },
  )

// Fetches a Stedi-generated PDF. Server now returns
//   { pdf_base64, filename, size }
// rather than streaming binary — decoded in the browser so nothing in
// the Vercel serverless response pipeline can corrupt Buffer bytes.
// After decode: trigger a real file download (always works) AND open
// the blob in a new tab (nice inline preview if the popup blocker
// allows it).
async function openClaimPdf(url: string, fallbackFilename: string) {
  const headers = await authHeaders()
  const res = await fetch(url, { headers })
  const text = (await res.text()).trim()
  const contentType = (res.headers.get('content-type') || '').toLowerCase()

  // Plain-text "ERR: ..." messages on failure — surface as-is.
  if (!res.ok) {
    throw new Error(text.slice(0, 400) || `HTTP ${res.status}`)
  }
  if (text.startsWith('ERR:')) {
    throw new Error(text.slice(0, 400))
  }

  const filename = res.headers.get('x-pdf-filename') || fallbackFilename

  // Server returns EITHER a PDF (as plain-text base64) OR an HTML view
  // (rendered on our side when the PDF endpoint isn't available). Detect
  // by Content-Type and handle both.
  const isHtml = contentType.includes('text/html') || text.startsWith('<')
  const blob = isHtml
    ? new Blob([text], { type: 'text/html;charset=utf-8' })
    : (() => {
        const bin = atob(text)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        return new Blob([bytes], { type: 'application/pdf' })
      })()
  const objectUrl = URL.createObjectURL(blob)

  // HTML → open in tab (biller prints to PDF from there).
  // PDF → download the file AND try to open a preview tab.
  if (isHtml) {
    window.open(objectUrl, '_blank')
  } else {
    const a = document.createElement('a')
    a.href = objectUrl
    a.download = filename
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.open(objectUrl, '_blank')
  }

  setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000)
}
export const downloadClaim1500Pdf = (id: string) =>
  openClaimPdf(`/api/claims/${id}/1500-pdf`, `1500-claim-${id.slice(0, 8)}.pdf`)
export const downloadClaimEraPdf = (id: string) =>
  openClaimPdf(`/api/claims/${id}/era-pdf`, `ERA-claim-${id.slice(0, 8)}.pdf`)
// Superbill — itemized PDF receipt for one visit. Works from both
// staff auth (provider token) and parent portal (family token); the
// endpoint resolves which one and authorizes accordingly. Sara 2026-11-18.
export const downloadSuperbillPdf = (id: string) =>
  openClaimPdf(`/api/claims/${id}/superbill-pdf`, `superbill-${id.slice(0, 8)}.pdf`)

// One-shot activator: creates (or re-syncs) the full ear-piercing
// setup in the caller's practice and returns a per-step report.
// Super-admin only. Sara 2026-11-22.
export const activateEarPiercing = () =>
  apiFetch<any>('/api/admin/activate-ear-piercing', { method: 'POST', body: '{}' })

// Provider onboarding — super-admin invites a new provider via a
// Cognito account + Resend email + provider_invites row. Phase 1 of
// automated onboarding. Sara 2026-11-19.
export type InviteProviderBody = {
  email: string
  first_name: string
  last_name: string
  role: 'MD' | 'NP' | 'PNP' | 'PA' | 'CMA' | 'RN' | 'MA'
  supervising_md_id?: string | null
  zones?: string[]
  visit_types?: string[]
  welcome_note?: string | null
}
export const inviteProvider = (body: InviteProviderBody) =>
  apiFetch<{ ok: true; invite_id: string; onboarding_url: string; email_sent: boolean; email_error: string | null }>(
    '/api/admin/invite-provider',
    { method: 'POST', body: JSON.stringify(body) },
  )

// Onboarding wizard endpoints — token-scoped, no provider JWT required.
export type InviteResolveResponse =
  | { state: 'valid'; invite: any; practice: { tax_id: string | null; group_npi: string | null; states: string[] } }
  | { state: 'consumed' | 'expired' | 'missing'; error: string }
export const resolveInvite = (token: string) =>
  fetch(`/api/onboarding/provider?token=${encodeURIComponent(token)}`)
    .then(async r => {
      const body = await r.json().catch(() => ({ state: 'missing', error: `HTTP ${r.status}` }))
      if (!r.ok) return body as InviteResolveResponse
      return body as InviteResolveResponse
    })
export const npiLookup = (npi: string) =>
  fetch(`/api/onboarding/npi-lookup?npi=${encodeURIComponent(npi)}`)
    .then(async r => {
      const body = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`)
      return body
    })
export const finalizeOnboarding = (body: any) =>
  fetch('/api/onboarding/provider', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async r => {
    const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`)
    return data as { ok: true; provider_id: string; next: string }
  })

// Supplies — catalog + request/queue. Sara 2026-11-19.
export type Supply = {
  id: string
  practice_id: string
  name: string
  unit_label: string | null
  description: string | null
  default_quantity: number
  associated_cpt_code: string | null
  // Legacy scalar — superseded by associated_sendout_tags (plural).
  // Kept in the type for backward compat during the migration window.
  associated_sendout_tag: string | null
  associated_sendout_tags: string[] | null
  // Day-of-week restriction (used for e.g. Luxor white vs blue labels
  // that Pam buys by weekday). Null = applies every day. Phase 2
  // predictor matches the encounter's DOS day-of-week against this
  // field. Sara 2026-11-19.
  applicable_days_of_week: string[] | null
  units_per_box: number | null
  sort_order: number
  is_active: boolean
  created_at: string
  updated_at: string
}
export type SupplyRequestItem = {
  id: string
  request_id: string
  supply_id: string
  supply_name: string
  unit_label: string | null
  quantity: number
  notes: string | null
}
export type SupplyRequest = {
  id: string
  practice_id: string
  provider_id: string
  provider_name: string
  shipping_address: string | null
  notes: string | null
  status: 'requested' | 'ordered' | 'shipped' | 'received' | 'cancelled'
  requested_at: string
  ordered_at: string | null
  ordered_by_name: string | null
  shipped_at: string | null
  shipped_by_name: string | null
  received_at: string | null
  cancelled_at: string | null
  cancelled_by_name: string | null
  cancelled_reason: string | null
  items: SupplyRequestItem[]
}
export const getSupplies = (includeArchived = false) =>
  apiFetch<Supply[]>(`/api/supplies${includeArchived ? '?include_archived=true' : ''}`)
export const createSupply = (body: Partial<Supply>) =>
  apiFetch<Supply>('/api/supplies', { method: 'POST', body: JSON.stringify(body) })
export const updateSupply = (id: string, body: Partial<Supply>) =>
  apiFetch<Supply>(`/api/supplies/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const archiveSupply = (id: string) =>
  apiFetch<{ ok: true }>(`/api/supplies/${id}`, { method: 'DELETE' })
export const getSupplyRequests = (params?: { scope?: 'mine' | 'all'; status?: string }) => {
  const q = new URLSearchParams()
  if (params?.scope)  q.set('scope',  params.scope)
  if (params?.status) q.set('status', params.status)
  const qs = q.toString()
  return apiFetch<SupplyRequest[]>(`/api/supply-requests${qs ? `?${qs}` : ''}`)
}
export const createSupplyRequest = (body: { items: Array<{ supply_id: string; quantity: number; notes?: string }>; shipping_address?: string; notes?: string }) =>
  apiFetch<SupplyRequest>('/api/supply-requests', { method: 'POST', body: JSON.stringify(body) })
export const supplyRequestAction = (id: string, body: { action: 'mark_ordered' | 'mark_shipped' | 'mark_received' | 'cancel'; reason?: string }) =>
  apiFetch<SupplyRequest>('/api/supply-requests', { method: 'POST', body: JSON.stringify({ id, ...body }) })

// One-shot seed for the 23 Google-Form items into the current user's
// practice catalog. Super-admin only. Idempotent (updates existing rows
// matched by name). Sara 2026-11-19.
export const seedSuppliesCatalog = () =>
  apiFetch<{ ok: true; inserted: number; updated: number; total: number }>('/api/admin/seed-supplies-catalog', { method: 'POST', body: '{}' })

// 277 X12 is text (not a PDF) so we use a lighter path than openClaimPdf.
// Fetch as text, blob it, trigger the download AND open in a new tab so
// the biller can eyeball it inline if she wants.
export async function download277X12(id: string) {
  const headers = await authHeaders()
  const res = await fetch(`/api/claims/${id}/277-x12`, { headers })
  const text = await res.text()
  if (!res.ok) {
    try { throw new Error(JSON.parse(text)?.error ?? text.slice(0, 400)) }
    catch { throw new Error(text.slice(0, 400) || `HTTP ${res.status}`) }
  }
  const cd = res.headers.get('content-disposition') || ''
  const nameMatch = /filename="([^"]+)"/.exec(cd)
  const filename = nameMatch?.[1] || `277-${id.slice(0, 8)}.txt`
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename; a.rel = 'noopener'
  document.body.appendChild(a); a.click(); document.body.removeChild(a)
  window.open(url, '_blank')
  setTimeout(() => URL.revokeObjectURL(url), 120_000)
}

// Approval workflow — owner (super_admin) reviews pending requests.
export const getPendingWriteOffs = () =>
  apiFetch<{ statements: any[]; claims: any[]; total: number }>('/api/admin/pending-write-offs')
export const getPendingWriteOffCount = () =>
  apiFetch<{ count: number }>('/api/admin/pending-write-offs?count=1')
export const reviewPatientStatementWriteOff = (id: string, body: { approved: boolean; review_note?: string }) =>
  apiFetch<any>(`/api/patient-statements/${id}/review-write-off`, { method: 'POST', body: JSON.stringify(body) })
export const reviewClaimWriteOff = (id: string, body: { approved: boolean; review_note?: string }) =>
  apiFetch<any>(`/api/claims/${id}/review-write-off`, { method: 'POST', body: JSON.stringify(body) })

// Reopen a submitted claim for correction + resubmission. Both fields
// required — the server enforces reason ∈ REOPEN_REASONS and a min
// note length so accidental reopens (which used to silently mutate
// status via a single click) can't happen anymore.
export const reopenClaim = (id: string, body: { reason: string; note: string }) =>
  apiFetch<any>(`/api/claims/${id}/reopen`, { method: 'POST', body: JSON.stringify(body) })

// Reports schedule (checklist of monthly + quarterly reports)
export const getReportsSchedule = () =>
  apiFetch<{ reviews: { report_key: string; reviewed_at: string; reviewed_by_name: string | null }[] }>('/api/admin/reports-schedule')
export const markReportReviewed = (report_key: string) =>
  apiFetch<{ id: string; reviewed_at: string }>('/api/admin/reports-schedule', { method: 'POST', body: JSON.stringify({ report_key }) })

export const pullStediEra = (claimId: string) =>
  apiFetch<any>(`/api/stedi/era?claim_id=${encodeURIComponent(claimId)}`)

// Admin-only: run the same ERA polling logic as the scheduled cron
// on-demand. Returns a diagnostic JSON so we can verify the whole
// Stedi → claim → patient_statement pipeline end-to-end.
export const testStediEraSync = () =>
  apiFetch<{
    ok: boolean
    diagnosis: string
    fetched: number
    matched: number
    statementsCreated: number
    statementsUpdated: number
    unmatched: number
    errors: string[]
    sampleUnmatchedStediIds: string[]
    sampleTimelineResponse?: string
    timelineStatusCodes?: string[]
  }>('/api/admin/test-stedi-era-sync', { method: 'POST' })

// Biller opens a claim → asks a provider a question (email + SMS).
export const sendBillerQuestion = (body: { claimId: string; providerId: string; question: string; billerName?: string }) =>
  apiFetch<{ ok: boolean; emailSent: boolean; smsSent: boolean; providerName?: string }>(
    '/api/notifications',
    { method: 'POST', body: JSON.stringify({ type: 'biller_question_to_provider', ...body }) })

// Admin-only: backfill CAS breakdown from historical 835s.
// Diagnostic — pulls the raw 835 for every unmatched ERA (rows in
// stedi_transactions_processed with matched_claim_count = 0) and
// returns just enough parsed metadata to identify which claim each
// one belongs to. Use when a biller reports "the ERA came back at
// Stedi but not in the platform" — output tells us the payer's PCN
// so we can compare to our expected PCN and see the mismatch.
export const inspectUnmatchedEras = (days = 60) =>
  apiFetch<{
    ok: boolean
    days: number
    unmatched_count: number
    results: Array<any>
  }>(`/api/admin/inspect-unmatched-eras?days=${days}`)

// Attach a 277 Claim Acknowledgment (rejection) to a specific claim
// by pasting the raw X12 text. Used to retroactively bring in denials
// that arrived before the webhook was set up to process 277s. Future
// 277s attach automatically via the webhook.
export const attach277X12 = (body: { claim_id: string; x12_text: string }) =>
  apiFetch<{ ok: boolean; parsed?: any; error?: string }>(
    '/api/admin/attach-277-x12', { method: 'POST', body: JSON.stringify(body) }
  )

// Mark a 277 rejection as handled — biller has read + acted on it.
// DEPRECATED 2026-09-23 — the whole "handled" concept was replaced by
// the Rework tab + activity log. Helper stays for a beat in case any
// stale bookmarks or scripts hit it; UI no longer calls it.
export const markRejectionHandled = (id: string, body: { notes: string }) =>
  apiFetch<any>(`/api/claims/${id}/mark-rejection-handled`, { method: 'POST', body: JSON.stringify(body) })

// Claim activity log — running thread of biller/provider notes on a
// specific claim. Replaces the previous "Mark handled" flows.
export type ClaimActivityEntry = {
  id: string
  created_at: string
  created_by: string | null
  created_by_name: string | null
  kind: string   // 'note' | 'legacy_denial_handled' | 'legacy_rejection_handled'
  body: string
}
export const getClaimActivity = (id: string) =>
  apiFetch<{ entries: ClaimActivityEntry[] }>(`/api/claims/${id}/activity`)
export const addClaimActivity = (id: string, body: string) =>
  apiFetch<{ entry: ClaimActivityEntry }>(`/api/claims/${id}/activity`, { method: 'POST', body: JSON.stringify({ body }) })

// Biller says "I'm done with this rework claim" — moves it out of the
// Rework tab into Completed. If a new denial/rejection lands later,
// the filter re-enters it into Rework automatically.
export const resolveRework = (id: string, body: { note?: string } = {}) =>
  apiFetch<any>(`/api/claims/${id}/resolve-rework`, { method: 'POST', body: JSON.stringify(body) })

// Same as resolveRework but ALSO generates a patient_statements row
// (if none exists yet) AND auto-sends it. Used when the biller worked
// the rework outside GoRoam AND needs the family billed for a
// remaining balance. Previously created only a draft; auto-send added
// 2026-10-06 after Pam signed off on auto-send across statement surfaces.
export const resolveReworkWithStatement = (id: string) =>
  apiFetch<{ ok: boolean; claim_id: string; statement_id?: string; statement_created: boolean; statement_sent: boolean }>(
    `/api/claims/${id}/resolve-with-statement`, { method: 'POST', body: '{}' }
  )

// One-click "Fix + resubmit" from the Rework tab. Clears every rework
// trigger (denial_codes, claim_rejection_at, 277 x12, submission_error),
// resets status to pending_review, stamps reopened_at + reopen_reason,
// and sets ready_for_biller_at so the claim lands on the Ready tab for
// editing + resubmit. Appends an entry to claims.resubmission_log.
// Returns the updated claim row.
export const fixResubmitClaim = (id: string, body: { note?: string } = {}) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'fix_resubmit', ...body }) })

// Manual status override — bypass the tab-routing filters when the
// biller handles something outside GoRoam (e.g., resubmitted directly
// in Stedi portal). Flips the claim into whichever tab the biller
// says it belongs to. Sara 2026-10-07.
export const forceClaimStatus = (id: string, target: 'ready_for_biller' | 'submitted' | 'rework') =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'force_status', target_status: target }) })

// Run an X12 276 claim-status inquiry at Stedi for one claim and
// bucket the response (pending / era_pending / not_on_file /
// rejected_intake / unknown). Side effects on the server:
//   - not_on_file      → inserts a payer_never_received review-queue item
//   - rejected_intake  → sets claim_rejection_* (routes to Rework tab)
// Admin only. Sara 2026-11-17.
export type PayerStatusBucket = 'pending' | 'era_pending' | 'not_on_file' | 'rejected_intake' | 'unknown'
export type CheckClaimStatusResponse = {
  ok: true
  bucket: PayerStatusBucket
  category_code: string | null
  status_code: string | null
  message: string | null
  side_effect: 'none' | 'queued_payer_never_received' | 'moved_to_rework'
}
export const checkClaimStatus = (claimId: string) =>
  apiFetch<CheckClaimStatusResponse>('/api/stedi/claim-status', {
    method: 'POST',
    body: JSON.stringify({ claim_id: claimId }),
  })

// Re-pull every insurance field (payer, member_id, dep_code, group, subscriber
// name/DOB/gender) from the patient's chart and overwrite the claim snapshot.
// For when the family corrects their insurance after a claim was already
// generated with stale data. Server gates to editable states — not usable on
// already-submitted/paid claims. Sara 2026-10-14.
export const refreshClaimInsuranceFromChart = (id: string) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'refresh_insurance_from_chart' }) })

// ── Billing agent review queue ──────────────────────────────────────
// Stage 1 skeleton. Agent-logic jobs land queue items; biller approves,
// edits, or rejects. Per-work-category auto toggles live in
// billing_agent_settings and default to false. Sara 2026-11-09.
export type ReviewWorkCategory = 'claim_submission' | 'rejections' | 'denials'
export type ReviewItemType =
  | 'new_claim' | 'stale_claim' | 'underpayment'
  | 'rejection_fix' | 'denial_fix' | 'appeal_draft'

export interface ReviewQueueItem {
  id: string
  item_type: ReviewItemType
  work_category: ReviewWorkCategory
  claim_id: string | null
  patient_name: string | null
  payer_name: string | null
  service_date: string | null
  priority: number
  summary: string
  agent_reasoning: Record<string, unknown> | null
  proposed_change: Record<string, unknown> | null
  status: 'open' | 'approved' | 'edited' | 'rejected'
  created_at: string
}
export interface ReviewQueueStats {
  work_category: ReviewWorkCategory
  approved: number
  edited: number
  rejected: number
  total: number
}
export const getReviewQueue = () =>
  apiFetch<{ items: ReviewQueueItem[]; stats: ReviewQueueStats[] }>('/api/review-queue')

export const batchDecideReviewItems = (ids: string[], action: 'approve' | 'reject', note?: string) =>
  apiFetch<{ ok: true; count: number }>('/api/review-queue', {
    method: 'POST', body: JSON.stringify({ ids, action, note }),
  })

export const decideReviewItem = (
  id: string,
  action: 'approve' | 'edit' | 'reject',
  payload?: { note?: string; edited_payload?: unknown },
) =>
  apiFetch<{ ok: true }>(`/api/review-queue/${id}`, {
    method: 'POST', body: JSON.stringify({ action, ...payload }),
  })

export interface BillingAgentCategorySetting {
  work_category: ReviewWorkCategory
  auto_enabled: boolean
  updated_at: string | null
  updated_by_name: string | null
}
export const getBillingAgentSettings = () =>
  apiFetch<{ settings: BillingAgentCategorySetting[] }>('/api/billing-agent-settings')

export const setBillingAgentCategory = (work_category: ReviewWorkCategory, auto_enabled: boolean) =>
  apiFetch<{ ok: true }>('/api/billing-agent-settings', {
    method: 'PATCH', body: JSON.stringify({ work_category, auto_enabled }),
  })

// ── Pre-Visit Preview ──────────────────────────────────────────────
// Structured summary for an upcoming visit. Every bullet carries a
// source citation (source_type + source_id) — Sara's rule 2026-11-10.
export type PreviewBullet = {
  text: string
  source_type: string
  source_id: string | null
  source_label?: string | null
}
export type PreviewSection = { bullets: PreviewBullet[] }
export type PreVisitPreviewData = {
  version: 1
  appointment_id: string
  patient: {
    kind: 'child' | 'patient_profile'
    id: string
    name: string
    age_display: string | null
  }
  sections: Record<string, PreviewSection | null>
}

export const getPreVisitPreview = (appointmentId: string) =>
  apiFetch<{ data: PreVisitPreviewData; generated_at: string }>(`/api/pre-visit-preview/${appointmentId}`)

export const regeneratePreVisitPreview = (appointmentId: string) =>
  apiFetch<{ data: PreVisitPreviewData; generated_at: string }>(`/api/pre-visit-preview/${appointmentId}`, { method: 'POST' })

// Provider-only sticky notes — free-text area the clinical team types
// into. Server audits every edit and stamps the actor/time. Never
// surfaced to the family portal. Sara 2026-11-11.
export const updateStickyNotes = (childId: string, text: string | null) =>
  apiFetch<any>(`/api/children/${childId}`, {
    method: 'PATCH',
    body: JSON.stringify(text && text.trim()
      ? { provider_sticky_notes: text }
      : { provider_sticky_notes: null, _clear: ['provider_sticky_notes'] }),
  })

// ── Eligibility fails — standalone admin tab for Pam ─────────────────
// Backing data is review_queue_items filtered to item_type =
// 'eligibility_blocked'. Sara 2026-11-10.
export interface EligibilityFailItem {
  id: string
  item_type: 'eligibility_blocked'
  work_category: 'claim_submission'
  claim_id: string | null
  patient_name: string | null
  payer_name: string | null
  service_date: string | null
  priority: number
  summary: string
  agent_reasoning: Record<string, unknown> | null
  status: 'open'
  created_at: string
}
export const getEligibilityFails = () =>
  apiFetch<{ items: EligibilityFailItem[]; count: number }>('/api/eligibility-fails')
export const getEligibilityFailCount = () =>
  apiFetch<{ count: number }>('/api/eligibility-fails?count=1')
export const decideEligibilityFail = (id: string, action: 'approve' | 'reject', note?: string) =>
  apiFetch<{ ok: true }>('/api/eligibility-fails', {
    method: 'POST',
    body: JSON.stringify({ id, action, note }),
  })

// ── Provider AI Agent ──────────────────────────────────────────────
// Week 1 MVP: read-only tool access + conversational chat. Write tools
// (prescription / lab / follow-up / etc.) land in Week 2+. Every
// utterance is audit-logged. Sara 2026-11-10.
export interface AgentChatResponse {
  conversation_id: string
  reply: string
  tool_calls: Array<{ name: string; arguments: any; result: any }>
  proposals: Array<{ id: string; kind: string; payload: any }>
}
export const agentChat = (body: {
  message: string
  context?: { child_id?: string; appointment_id?: string }
  conversation_id?: string
}) =>
  apiFetch<AgentChatResponse>('/api/agent/chat', { method: 'POST', body: JSON.stringify(body) })

export interface AgentAuthorizeResponse {
  ok: true
  proposal: { id: string; kind: string; status: string; payload: any; decided_at: string }
  pending_execution?: boolean
  message: string
  /** When set, the client should open the named vendor UI for the prescriber
   *  to finish the workflow (sign + send for prescriptions, etc.). */
  next_action?: { kind: 'open_dosespot'; child_id: string }
}
export const agentAuthorizeProposal = (proposalId: string, action: 'authorize' | 'cancel') =>
  apiFetch<AgentAuthorizeResponse>(`/api/agent/authorize/${proposalId}`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  })

// Attach an orphaned Stedi 835 ERA (one that landed at Stedi but
// never joined to any of our claims — usually because the biller
// resubmitted outside GoRoam) onto a specific claim in our DB.
export const attachEraToClaim = (transaction_id: string, claim_id: string, claim_index?: number) =>
  apiFetch<{
    ok: true
    transaction_id: string
    claim_id: string
    era: {
      amount_billed: number
      insurance_payment: number
      patient_responsibility: number
      cas_codes: Array<{ group_code: string; reason_code: string; amount: number }>
    }
  }>('/api/admin/attach-era-to-claim', {
    method: 'POST',
    body: JSON.stringify({ transaction_id, claim_id, claim_index }),
  })

// Andrea posts an insurance payment that arrived outside the Stedi ERA
// pipeline (paper EOB, EFT without ERA, manually keyed check). Writes
// the same payment columns the ERA path writes, so downstream — Completed
// routing, patient-statement generation — behaves identically. Server
// 409s if a payment is already posted. Sara 2026-10-19.
// Edit a previously-posted MANUAL payment (not Stedi ERAs). Server
// gates to payment_source='manual' and updates the attached draft
// patient_statement in lockstep. Sara 2026-11-09.
export const editInsurancePayment = (id: string, body: {
  amount_billed?: string
  insurance_payment?: string
  contractual_adjustment?: string
  patient_copay?: string
  patient_deductible?: string
  patient_coinsurance?: string
  patient_non_covered?: string
  payment_reference?: string
  payment_date?: string
}) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'edit_insurance_payment', ...body }) })

export const postInsurancePayment = (id: string, body: {
  amount_billed?: number | string
  insurance_payment: number | string
  contractual_adjustment?: number | string
  patient_copay?: number | string
  patient_deductible?: number | string
  patient_coinsurance?: number | string
  patient_non_covered?: number | string
  payment_reference?: string
  payment_date?: string
}) =>
  apiFetch<any>(`/api/claims/${id}`, { method: 'PUT', body: JSON.stringify({ action: 'post_insurance_payment', ...body }) })

// Upload a documentation PDF/image to a claim. The file is stored in
// Vercel Blob and a claim_attachments row is written with the URL.
// Not sent through Stedi — purely for Andrea's records / payer-portal
// re-upload. Call sites: Rework-tab card attach-doc button.
export async function uploadClaimAttachment(
  claimId: string,
  file: File,
  note?: string,
): Promise<any> {
  const headers = await authHeaders()
  const url = `/api/claims/${claimId}/attachments?filename=${encodeURIComponent(file.name)}&contentType=${encodeURIComponent(file.type || 'application/octet-stream')}${note ? `&note=${encodeURIComponent(note)}` : ''}`
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: file,
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error || res.statusText || `HTTP ${res.status}`)
  }
  return res.json()
}

export const deleteClaimAttachment = (claimId: string, attachmentId: string) =>
  apiFetch<{ ok: boolean }>(`/api/claims/${claimId}/attachments?attachment_id=${encodeURIComponent(attachmentId)}`, { method: 'DELETE' })

export const getClaimAttachments = (claimId: string) =>
  apiFetch<Array<{
    id: string
    claim_id: string
    file_name: string
    file_url: string
    mime_type: string | null
    size_bytes: number | null
    note: string | null
    uploaded_at: string
    uploaded_by: string | null
    uploaded_by_name: string | null
  }>>(`/api/claims/${claimId}/attachments`)

// POST /api/admin/sweep-stuck-277s — walk every stedi_transactions_processed
// row with source IN ('277-webhook-no-x12', '277-webhook-fetch-failed',
// '277-webhook-fetch-threw'), re-fetch each via Stedi's 277CA report JSON
// endpoint, attach rejections to matching claims. One-shot backfill after
// the 2026-10-06 pipeline fix.
export const sweepStuck277s = (opts: { dry_run?: boolean; limit?: number } = {}) => {
  const q = new URLSearchParams()
  if (opts.dry_run) q.set('dry_run', '1')
  if (opts.limit) q.set('limit', String(opts.limit))
  return apiFetch<{
    ok: boolean
    dry_run: boolean
    swept: number
    outcomes: {
      rejections_attached: number
      ack_only: number
      unmatched_pcn: number
      fetch_errors: number
      still_failed: number
    }
    per_transaction: Array<{
      transaction_id: string
      outcome: string
      pcn?: string | null
      claim_id?: string
      patient?: string
      categories?: string[]
      reasons?: any[]
      status?: number
      error?: string
    }>
  }>(`/api/admin/sweep-stuck-277s${q.toString() ? '?' + q.toString() : ''}`, { method: 'POST', body: '{}' })
}

export const refetchKnownEras = () =>
  apiFetch<{
    list_http: number
    remittances_seen: number
    remittances_fetched: number
    claim_payments_seen: number
    claims_matched: number
    per_remittance: Array<{
      remittance_id: string
      detail_http: number
      claim_payments_seen: number
      matched: Array<{ claim_id: string; pcn: string; cas: any; denial_codes_count: number }>
    }>
    sample_detail_shape: string
    sample_top_level_keys: string[]
    payer_ids_queried: string[]
    x12_http?: number
    x12_sample?: string
    x12_error?: string
    errors: string[]
  }>('/api/admin/refetch-known-eras', { method: 'POST' })

export const backfillStediCasForce = (days = 60) =>
  apiFetch<{
    ok: boolean
    days: number
    startDateTime: string
    transactionsSeen: number
    transactionsProcessed: number
    skippedNotEra: number
    skippedAlreadyProcessed: number
    claimsUpdated: number
    pagesFetched: number
    errors: string[]
    sampleTimeline?: string
  }>(`/api/admin/backfill-stedi-cas?days=${days}&force=1`, { method: 'POST' })

export const backfillStediCas = (days = 60) =>
  apiFetch<{
    ok: boolean
    days: number
    startDateTime: string
    transactionsSeen: number
    transactionsProcessed: number
    skippedNotEra: number
    skippedAlreadyProcessed: number
    claimsUpdated: number
    pagesFetched: number
    errors: string[]
    sampleTimeline?: string
  }>(`/api/admin/backfill-stedi-cas?days=${days}`, { method: 'POST' })

// ── AI ───────────────────────────────────────────────────────
export const draftEncounterNote = (body: {
  chief_complaint?: string
  note_type?: string
  patient_age?: string
  vitals?: Record<string, string>
  existing_subjective?: string
  existing_objective?: string
}) => apiFetch<{ subjective: string; objective: string; assessment: string; plan: string }>(
  '/api/ai/draft-note', { method: 'POST', body: JSON.stringify(body) }
)

// ── DoseSpot e-Prescribing ────────────────────────────────────
export const getDoseSpotSSO = (childId: string) =>
  apiFetch<{ ssoUrl: string; syncError?: string; dsPatientId?: number; pharmacySyncNote?: string }>('/api/dosespot/sso', { method: 'POST', body: JSON.stringify({ child_id: childId }) })

export const getDoseSpotNotifications = () =>
  apiFetch<{ count: number; breakdown: { renewals: number; rxChanges: number; errors: number } }>('/api/dosespot/notifications')


// ── Results (Pathology + Labs unified table) ──────────────────
// Sara 2026-11-15. One table underneath, two UX surfaces on top
// (Pathology tab + Labs tab on the patient chart, and two
// corresponding top-nav inboxes).
export type ResultType = 'pathology' | 'lab' | 'document'
export type ResultStatus = 'pending_review' | 'signed' | 'acknowledged'
export interface ResultRow {
  id: string
  type: ResultType
  status: ResultStatus
  patient_profile_id: string | null
  child_id: string | null
  encounter_note_id: string | null
  received_at: string
  specimen_date: string | null
  specimen_type: string | null
  specimen_site: string | null
  source_lab: string | null
  source_provider: string | null
  report_text: string | null
  report_pdf_url: string | null
  margins_status: string | null
  breslow_depth_mm: number | null
  clark_level: number | null
  test_name: string | null
  result_value: string | null
  result_unit: string | null
  reference_range: string | null
  abnormal_flag: string | null
  icd10_codes: string[] | null
  signed_by_provider_id: string | null
  signed_at: string | null
  sign_note: string | null
  acknowledged_at: string | null
  ack_channel: string | null
  ack_note: string | null
  diagnosis_id: string | null
  diagnosis_label: string | null
  plan: string | null
  patient_name: string | null
  patient_phone: string | null
  signed_by_name: string | null
  created_at: string
  updated_at: string
}
export const getResults = (params: {
  type?: ResultType
  status?: ResultStatus
  child_id?: string
  patient_profile_id?: string
  limit?: number
}) => {
  const q = new URLSearchParams()
  if (params.type)               q.set('type', params.type)
  if (params.status)             q.set('status', params.status)
  if (params.child_id)           q.set('child_id', params.child_id)
  if (params.patient_profile_id) q.set('patient_profile_id', params.patient_profile_id)
  if (params.limit)              q.set('limit', String(params.limit))
  return apiFetch<ResultRow[]>(`/api/results?${q.toString()}`)
}
export const getResult = (id: string) =>
  apiFetch<ResultRow>(`/api/results/${id}`)
export const createResult = (body: Partial<ResultRow> & { type: ResultType }) =>
  apiFetch<{ id: string }>('/api/results', { method: 'POST', body: JSON.stringify(body) })
export const updateResult = (id: string, body: Partial<ResultRow>) =>
  apiFetch<ResultRow>(`/api/results/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
export const signResult = (id: string, body: { diagnosis_id: string; plan: string; sign_note?: string }) =>
  apiFetch<ResultRow>(`/api/results/${id}`, {
    method: 'PATCH', body: JSON.stringify({ action: 'sign', ...body }),
  })
export const acknowledgeResult = (id: string, body: { ack_channel?: string; ack_note?: string }) =>
  apiFetch<ResultRow>(`/api/results/${id}`, {
    method: 'PATCH', body: JSON.stringify({ action: 'acknowledge', ...body }),
  })

// ── Result diagnoses (per-practice library for Pathology + Labs
// dropdowns). Sara 2026-11-16 — Dr. Cash dermatology.
export type ResultResourceType = 'pathology' | 'lab'
export interface ResultDiagnosisRow {
  id: string
  resource_type: ResultResourceType
  label: string
  short_code: string | null
  sort_order: number
  is_active: boolean
  maps_to_chronic_problem?: boolean
  default_icd10_code?: string | null
  created_at: string
  updated_at: string
}
export const getResultDiagnoses = (opts: { resource_type?: ResultResourceType; include_archived?: boolean } = {}) => {
  const q = new URLSearchParams()
  if (opts.resource_type)   q.set('resource_type', opts.resource_type)
  if (opts.include_archived) q.set('include_archived', '1')
  return apiFetch<ResultDiagnosisRow[]>(`/api/result-diagnoses?${q.toString()}`)
}
export const createResultDiagnosis = (body: { resource_type: ResultResourceType; label: string; short_code?: string; sort_order?: number; maps_to_chronic_problem?: boolean; default_icd10_code?: string }) =>
  apiFetch<ResultDiagnosisRow>('/api/result-diagnoses', {
    method: 'POST', body: JSON.stringify(body),
  })
export const updateResultDiagnosis = (id: string, body: Partial<Pick<ResultDiagnosisRow, 'label' | 'short_code' | 'sort_order' | 'is_active' | 'maps_to_chronic_problem' | 'default_icd10_code'>>) =>
  apiFetch<ResultDiagnosisRow>(`/api/result-diagnoses/${id}`, {
    method: 'PATCH', body: JSON.stringify(body),
  })
export const archiveResultDiagnosis = (id: string) =>
  apiFetch<{ ok: true }>(`/api/result-diagnoses/${id}`, { method: 'DELETE' })

// ── Labs ──────────────────────────────────────────────────────
export const getLabOrders = (childId: string) =>
  apiFetch<any[]>(`/api/labs/results?child_id=${encodeURIComponent(childId)}`)

export const createLabOrder = (body: {
  child_id: string
  appointment_id?: string
  tests: { code: string; name: string }[]
  diagnoses: string[]
  priority: 'routine' | 'stat'
  notes?: string
}) => apiFetch<any>('/api/labs/order', { method: 'POST', body: JSON.stringify(body) })

export const emailLabOrder = (orderId: string) =>
  apiFetch<{ sent: boolean; to: string }>(`/api/labs/${orderId}/email`, { method: 'POST' })

// ── Radiology ─────────────────────────────────────────────────
export const getRadiologyOrders = (childId: string) =>
  apiFetch<any[]>(`/api/radiology/results?child_id=${encodeURIComponent(childId)}`)

export const createRadiologyOrder = (body: {
  child_id: string
  appointment_id?: string
  tests: { code: string; name: string }[]
  diagnoses: string[]
  priority: 'routine' | 'stat'
  notes?: string
}) => apiFetch<any>('/api/radiology/order', { method: 'POST', body: JSON.stringify(body) })

export const emailRadiologyOrder = (orderId: string) =>
  apiFetch<{ sent: boolean; to: string }>(`/api/radiology/${orderId}/email`, { method: 'POST' })

export const downloadRadiologyOrderPdf = (orderId: string) =>
  openClaimPdf(`/api/radiology/${orderId}/pdf`, `radiology-order-${orderId.slice(0, 8)}.pdf`)

// ── School notes (admin audit) ───────────────────────────────
export interface SchoolNoteRow {
  id: string
  excuse_dates_text: string
  parent_additional_notes: string | null
  rendering_provider_name: string | null
  rendering_provider_npi: string | null
  blob_url: string
  filename: string
  sent_to_email: string | null
  sent_at: string | null
  status: string
  created_at: string
  requested_by_name: string | null
  // 'family' = parent clicked the post-visit email link.
  // 'provider' = provider hit the School note button in the encounter note.
  source: 'family' | 'provider'
  requested_by_provider_name: string | null
  child_id: string
  child_first_name: string | null
  child_last_name: string | null
  child_dob: string | null
  chart_number: number | null
  visit_date: string | null
  visit_type: string | null
}

export const getAdminSchoolNotes = () =>
  apiFetch<SchoolNoteRow[]>('/api/admin/school-notes')

export type ClaimAuditEventType =
  | 'created' | 'submitted' | 'rejection' | 'era_received'
  | 'resubmit' | 'reopened' | 'rework_resolved' | 'written_off'
  | 'statement_created' | 'statement_sent' | 'statement_paid' | 'statement_written_off'
  | 'activity'

export interface ClaimAuditRow {
  claim_id: string
  patient_name: string
  chart_number: string | null
  pcn: string | null
  service_date: string | null
  payer_name: string | null
  payer_id: string | null
  total_charge: number | string | null
  status: string
  events: Array<{
    at: string
    type: ClaimAuditEventType
    label: string
    detail: string | null
    by?: string | null
  }>
}

export const getClaimAudit = (opts: { search?: string; limit?: number } = {}) => {
  const q = new URLSearchParams()
  if (opts.search) q.set('search', opts.search)
  if (opts.limit)  q.set('limit', String(opts.limit))
  return apiFetch<ClaimAuditRow[]>(`/api/admin/claim-audit${q.toString() ? '?' + q.toString() : ''}`)
}

// ── Patient Reports (lab + radiology report file uploads) ────
export interface PatientReport {
  id: string
  child_id: string
  kind: 'lab' | 'radiology'
  title: string
  blob_url: string
  filename: string
  mime_type: string | null
  size_bytes: number | null
  uploaded_by_type: 'provider' | 'family'
  uploaded_by_name: string
  uploaded_at: string
}

export const getPatientReports = (childId: string, kind: 'lab' | 'radiology') =>
  apiFetch<PatientReport[]>(`/api/patient-reports?child_id=${encodeURIComponent(childId)}&kind=${kind}`)

export const familyGetPatientReports = (childId: string, kind: 'lab' | 'radiology') =>
  familyApiFetch<PatientReport[]>(`/api/patient-reports?child_id=${encodeURIComponent(childId)}&kind=${kind}`)

export const createPatientReport = (body: {
  child_id: string
  kind: 'lab' | 'radiology'
  title: string
  blob_url: string
  filename: string
  mime_type?: string
  size_bytes?: number
}) => apiFetch<PatientReport>('/api/patient-reports', { method: 'POST', body: JSON.stringify(body) })

export const familyCreatePatientReport = (body: {
  child_id: string
  kind: 'lab' | 'radiology'
  title: string
  blob_url: string
  filename: string
  mime_type?: string
  size_bytes?: number
}) => familyApiFetch<PatientReport>('/api/patient-reports', { method: 'POST', body: JSON.stringify(body) })

export const deletePatientReport = (id: string) =>
  apiFetch<{ ok: true }>(`/api/patient-reports?id=${encodeURIComponent(id)}`, { method: 'DELETE' })

/**
 * Upload a lab/radiology report PDF (or image) directly to Vercel Blob.
 * Mirrors uploadHandbookFile — browser streams the file straight to Blob
 * using a signed token from /api/patient-reports/upload-token, which
 * accepts BOTH provider and family Cognito pools.
 *
 * Call with role='provider' from the chart; call with role='family' from
 * the family portal. The server verifies the matching pool and asserts
 * child ownership before issuing the signing token.
 */
export async function uploadPatientReportFile(
  file: File,
  opts: { child_id: string; kind: 'lab' | 'radiology'; role: 'provider' | 'family' },
): Promise<{ url: string; filename: string; mime_type: string; size_bytes: number }> {
  const { upload } = await import('@vercel/blob/client')
  let accessToken = ''
  if (opts.role === 'provider') {
    const session = await fetchAuthSession()
    accessToken = session.tokens?.accessToken?.toString() ?? ''
  } else {
    accessToken = await getFamilyAccessToken()
  }
  if (!accessToken) throw new Error('Not signed in')
  const blob = await upload(`patient-reports/${opts.child_id}/${opts.kind}/${file.name}`, file, {
    access: 'public',
    handleUploadUrl: '/api/patient-reports/upload-token',
    clientPayload: JSON.stringify({ accessToken, child_id: opts.child_id, kind: opts.kind }),
  })
  return {
    url: blob.url,
    filename: file.name,
    mime_type: file.type || 'application/octet-stream',
    size_bytes: file.size,
  }
}

// ── PHI Audit Log ─────────────────────────────────────────────
export function logAudit(action: string, resource_type: string, resource_id?: string) {
  apiFetch<void>('/api/audit', { method: 'POST', body: JSON.stringify({ action, resource_type, resource_id }) })
    .catch(() => {})  // fire-and-forget, never block the UI
}


// ── PCP Directory ─────────────────────────────────────────────
export const getPcps = (q?: string) =>
  apiFetch<any[]>(`/api/pcps${q ? `?q=${encodeURIComponent(q)}` : ''}`)

export const getFamilyPcps = () =>
  familyApiFetch<any[]>('/api/pcps')

export const getFamilyPharmacies = () =>
  familyApiFetch<string[]>('/api/pharmacies')

export const familyAddPcp = (name: string) =>
  familyApiFetch<any>('/api/pcps', { method: 'POST', body: JSON.stringify({ name }) })

export const addPcp = (body: { name: string; fax_number?: string; aliases?: string[]; state?: string }) =>
  apiFetch<any>('/api/pcps', { method: 'POST', body: JSON.stringify(body) })

export const updatePcp = (id: string, body: { name?: string; fax_number?: string; is_active?: boolean }) =>
  apiFetch<any>(`/api/pcps/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const getAllPcps = () =>
  apiFetch<any[]>('/api/pcps?all=true')

// ── Outreach tracker ─────────────────────────────────────────────────────────

export const getOutreachAccounts = () =>
  apiFetch<any[]>('/api/outreach/accounts')

export const createOutreachAccount = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/outreach/accounts', { method: 'POST', body: JSON.stringify(body) })

export const getOutreachAccount = (id: string) =>
  apiFetch<any>(`/api/outreach/accounts/${id}`)

export const updateOutreachAccount = (id: string, body: Record<string, unknown>) =>
  apiFetch<any>(`/api/outreach/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

export const getOutreachActivities = (accountId: string) =>
  apiFetch<any[]>(`/api/outreach/activities?account_id=${accountId}`)

export const createOutreachActivity = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/outreach/activities', { method: 'POST', body: JSON.stringify(body) })

export const getTurnedAwayRequests = (params?: Record<string, string>) => {
  const q = new URLSearchParams(params ?? {}).toString()
  return apiFetch<any[]>(`/api/outreach/turned-away${q ? `?${q}` : ''}`)
}

export const createTurnedAwayRequest = (body: Record<string, unknown>) =>
  apiFetch<any>('/api/outreach/turned-away', { method: 'POST', body: JSON.stringify(body) })

export const getOutreachScorecard = (params?: Record<string, string>) => {
  const q = new URLSearchParams(params ?? {}).toString()
  return apiFetch<any>(`/api/outreach/scorecard${q ? `?${q}` : ''}`)
}
