// GET /api/ai-inquiries/[id]/available-slots
//
// For a MATCHED AI inquiry, return the open in-home sick visit slots in
// the patient's service area for today + the next 2 days, grouped by
// provider. Only clinicians (MD/PNP) whose `zones` array covers the
// patient's zip are considered. Matches the computation BookVisit does
// client-side, but server-side + batched so the inbox panel renders
// without N×3 round-trips.
//
// Response:
//   {
//     empty: boolean,          // true when 0 providers OR 0 total slots
//     zip: string | null,      // patient's service-area zip (for display)
//     zone: string | null,     // matching zone name (for display)
//     visit_type: string,      // "In-home sick visit"
//     duration_minutes: number,
//     providers: [
//       { provider_id, provider_name,
//         days: [ { date, label, slots: ["9:00 AM", ...] } ] }
//     ]
//   }
//
// Visibility rule mirrors the inquiry list endpoint: MD / PNP / admin only.
// Sara 2026-12-10.

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const VISIT_TYPE = 'In-home sick visit'
const SLOT_STEP_MIN = 15
const DEFAULT_DURATION_MIN = 30
const DAYS_AHEAD = 3  // today + next 2

async function verifyToken(authHeader: string | undefined): Promise<string> {
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token')
  const token = authHeader.slice(7)
  const region = process.env.VITE_AWS_REGION || 'us-east-2'
  const poolId = process.env.VITE_AWS_USER_POOL_ID || ''
  const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${poolId}/.well-known/jwks.json`))
  const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${poolId}` })
  if (!payload.sub) throw new Error('No sub')
  return payload.sub as string
}

// Local-date 'YYYY-MM-DD' in America/New_York so "today" matches the
// practice's wall-clock day, not the Vercel region's.
function localDateStr(offsetDays: number, tz = 'America/New_York'): string {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const y = Number(parts.find(p => p.type === 'year')!.value)
  const m = Number(parts.find(p => p.type === 'month')!.value)
  const d = Number(parts.find(p => p.type === 'day')!.value)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + offsetDays)
  return dt.toISOString().slice(0, 10)
}


function labelForOffset(offset: number, dateStr: string): string {
  if (offset === 0) return 'Today'
  if (offset === 1) return 'Tomorrow'
  const d = new Date(dateStr + 'T12:00:00Z')
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

// 'HH:MM:SS' → minutes since midnight.
function hmsToMin(s: string): number {
  const [h, m] = s.split(':').map(Number)
  return h * 60 + (m || 0)
}
// minutes → "9:00 AM" style for the UI.
function minToDisplay(min: number): string {
  const h24 = Math.floor(min / 60)
  const m = min % 60
  const ampm = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`
}
// "9:00 AM" → 'HH:MM:SS' for persistence.
function displayTo24(disp: string): string {
  const [t, ampm] = disp.split(' ')
  let [h, m] = t.split(':').map(Number)
  if (ampm === 'PM' && h !== 12) h += 12
  if (ampm === 'AM' && h === 12) h = 0
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  let sub: string
  try { sub = await verifyToken(req.headers.authorization) }
  catch { return res.status(401).json({ error: 'Unauthorized' }) }

  const inquiryId = String(req.query.id ?? '').trim()
  if (!inquiryId) return res.status(400).json({ error: 'id required' })

  const sql = neon(process.env.DATABASE_URL!)
  const [provider] = await sql`SELECT id, practice_id, role FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
  if (!provider) return res.status(403).json({ error: 'Provider not found' })
  if (!['MD', 'PNP', 'admin'].includes(String(provider.role ?? ''))) {
    return res.status(403).json({ error: 'Not permitted' })
  }

  // Inquiry + matched child + patient zip (family zip wins; fall back to
  // child row if no family linked). COALESCE because Sara treats the two
  // zip sources as always-equal — no divergence logic needed.
  const [row] = await sql`
    SELECT ai.id, ai.child_id, ai.practice_id,
           c.first_name  AS child_first_name,
           c.last_name   AS child_last_name,
           COALESCE(NULLIF(fp.zip, ''), NULLIF(c.parent_zip, '')) AS zip
    FROM ai_inquiries ai
    LEFT JOIN children c         ON c.id = ai.child_id
    LEFT JOIN family_profiles fp ON fp.id = c.family_id
    WHERE ai.id = ${inquiryId}::uuid
      AND ai.practice_id = ${provider.practice_id}::uuid
    LIMIT 1`
  if (!row) return res.status(404).json({ error: 'Inquiry not found' })
  if (!row.child_id) return res.status(422).json({ error: 'This inquiry is not matched to a chart yet.' })

  const zip = String(row.zip ?? '').trim() || null
  const patientName = `${row.child_first_name ?? ''} ${row.child_last_name ?? ''}`.trim()

  if (!zip) {
    return res.status(200).json({
      empty: true, zip: null, zone: null, patient_name: patientName,
      visit_type: VISIT_TYPE, duration_minutes: DEFAULT_DURATION_MIN, providers: [],
    })
  }

  // zip → zone (via practice_zones.zips array)
  const [zoneRow] = await sql`
    SELECT zone_name FROM practice_zones
    WHERE practice_id = ${provider.practice_id}::uuid
      AND ${zip} = ANY(zips)
    LIMIT 1`
  const zone = (zoneRow?.zone_name as string | undefined) ?? null
  if (!zone) {
    return res.status(200).json({
      empty: true, zip, zone: null, patient_name: patientName,
      visit_type: VISIT_TYPE, duration_minutes: DEFAULT_DURATION_MIN, providers: [],
    })
  }

  // Visit type config — duration + allowed_roles + is_active.
  const [vt] = await sql`
    SELECT duration_minutes, allowed_roles, is_active
    FROM practice_visit_types
    WHERE practice_id = ${provider.practice_id}::uuid AND visit_type = ${VISIT_TYPE}
    LIMIT 1`
  const duration = Number((vt?.duration_minutes as number) ?? DEFAULT_DURATION_MIN)
  const allowedRoles = (vt?.allowed_roles as string[] | null) ?? ['MD', 'PNP']

  // Clinicians who cover this zone + are allowed for this visit type.
  const providers = await sql`
    SELECT id, name, role
    FROM providers
    WHERE practice_id = ${provider.practice_id}::uuid
      AND is_active = true
      AND role = ANY(${allowedRoles}::text[])
      AND ${zone} = ANY(zones)
    ORDER BY name`

  if (providers.length === 0) {
    return res.status(200).json({
      empty: true, zip, zone, patient_name: patientName,
      visit_type: VISIT_TYPE, duration_minutes: duration, providers: [],
    })
  }

  // Pre-compute the date list.
  const days = Array.from({ length: DAYS_AHEAD }, (_, i) => ({
    offset: i,
    date: localDateStr(i),
  }))
  const dateList = days.map(d => d.date)

  // Load everything we need in parallel across all providers. The
  // Availability calendar's semantics (Sara 2026-12-10):
  //   Working = availability_overrides row with is_available=true
  //   Off     = availability_overrides row with is_available=false
  //   Not set = no row → treated as OFF
  // The `availability` weekly table is only a template on the editor,
  // not an authoritative "this provider works Mon-Thu" source. We do
  // not fall back to it here.
  const providerIds = providers.map((p: any) => p.id)
  const [vtaRows, apptRows, blockRows, overrideRows] = await Promise.all([
    sql`SELECT provider_id, start_time::text AS start_time, end_time::text AS end_time, is_active
        FROM visit_type_availability
        WHERE provider_id = ANY(${providerIds}::uuid[])
          AND visit_type = ${VISIT_TYPE}`,
    sql`SELECT provider_id, scheduled_date::text AS scheduled_date,
               scheduled_time::text AS scheduled_time,
               COALESCE(duration_minutes, ${duration}) AS duration_minutes
        FROM appointments
        WHERE provider_id = ANY(${providerIds}::uuid[])
          AND practice_id = ${provider.practice_id}::uuid
          AND scheduled_date = ANY(${dateList}::date[])
          AND status != 'cancelled'`,
    sql`SELECT provider_id, date::text AS date,
               start_time::text AS start_time, end_time::text AS end_time,
               all_day
        FROM schedule_blocks
        WHERE provider_id = ANY(${providerIds}::uuid[])
          AND date = ANY(${dateList}::date[])`,
    sql`SELECT provider_id, date::text AS date, is_available,
               start_time::text AS start_time, end_time::text AS end_time
        FROM availability_overrides
        WHERE provider_id = ANY(${providerIds}::uuid[])
          AND date = ANY(${dateList}::date[])`,
  ])

  const vtaByProvider: Record<string, { start: number; end: number }> = {}
  for (const r of vtaRows as any[]) {
    if (!r.is_active) continue
    vtaByProvider[String(r.provider_id)] = { start: hmsToMin(r.start_time), end: hmsToMin(r.end_time) }
  }
  const apptByPD: Record<string, { start: number; dur: number }[]> = {}
  for (const r of apptRows as any[]) {
    const key = `${r.provider_id}|${r.scheduled_date}`
    ;(apptByPD[key] ||= []).push({ start: hmsToMin(String(r.scheduled_time)), dur: Number(r.duration_minutes) })
  }
  const blockByPD: Record<string, { all_day: boolean; start: number; end: number }[]> = {}
  for (const r of blockRows as any[]) {
    const key = `${r.provider_id}|${r.date}`
    ;(blockByPD[key] ||= []).push({
      all_day: !!r.all_day,
      start: r.start_time ? hmsToMin(String(r.start_time)) : 0,
      end:   r.end_time   ? hmsToMin(String(r.end_time))   : 24 * 60,
    })
  }
  const overrideByPD: Record<string, { is_available: boolean; start: number; end: number }> = {}
  for (const r of overrideRows as any[]) {
    const key = `${r.provider_id}|${r.date}`
    overrideByPD[key] = {
      is_available: !!r.is_available,
      start: r.start_time ? hmsToMin(String(r.start_time)) : 0,
      end:   r.end_time   ? hmsToMin(String(r.end_time))   : 24 * 60,
    }
  }

  // Build per-provider × per-day open slot lists. Precedence:
  //   1. availability_overrides is the authoritative on/off switch.
  //      No row → treated as OFF (no slots).
  //      is_available=false → OFF (no slots).
  //      is_available=true → use its start/end as the day's window.
  //   2. visit_type_availability narrows the window (intersection) —
  //      e.g., a sick-visit might only be offered 8-4 even if the
  //      provider is working 8-5.
  //   3. schedule_blocks (all_day → no slots; partial → subtract).
  //   4. appointments → subtract.
  const providerResults: any[] = []
  let totalSlots = 0
  for (const p of providers as any[]) {
    const pid = String(p.id)
    const vt = vtaByProvider[pid]
    const dayResults = days.map(d => {
      const emptyDay = { date: d.date, label: labelForOffset(d.offset, d.date), slots: [] as string[] }
      if (!vt) return emptyDay

      const ov = overrideByPD[`${pid}|${d.date}`]
      if (!ov || !ov.is_available) return emptyDay
      let winStart = ov.start
      let winEnd   = ov.end

      // Narrow by visit-type window (intersection).
      winStart = Math.max(winStart, vt.start)
      winEnd   = Math.min(winEnd,   vt.end)
      if (winStart >= winEnd) return emptyDay

      const blocks = blockByPD[`${pid}|${d.date}`] ?? []
      const appts  = apptByPD[`${pid}|${d.date}`]  ?? []
      if (blocks.some(b => b.all_day)) return emptyDay

      const slots: string[] = []
      for (let t = winStart; t + duration <= winEnd; t += SLOT_STEP_MIN) {
        const slotEnd = t + duration
        const hitsAppt  = appts.some(a => t < a.start + a.dur && slotEnd > a.start)
        const hitsBlock = blocks.some(b => t < b.end && slotEnd > b.start)
        if (!hitsAppt && !hitsBlock) slots.push(minToDisplay(t))
      }
      totalSlots += slots.length
      return { date: d.date, label: labelForOffset(d.offset, d.date), slots }
    })
    providerResults.push({ provider_id: pid, provider_name: p.name, days: dayResults })
  }

  return res.status(200).json({
    empty: totalSlots === 0,
    zip,
    zone,
    patient_name: patientName,
    visit_type: VISIT_TYPE,
    duration_minutes: duration,
    providers: providerResults,
  })
}

// Used by the booking confirm flow — converts a "9:00 AM" display string
// back to 'HH:MM:SS' for the appointments.scheduled_time column. Exported
// shape not strictly needed here since the client already has its own
// parseTime helper, but keeps symmetry with this file's utilities.
export const _displayTo24 = displayTo24
