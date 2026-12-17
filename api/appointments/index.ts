import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

// Inlined from api/lib/createAppointmentCore.ts. The _lib folder is treated
// as private by Vercel and excluded from serverless function bundling, so any
// import from it fails at runtime with a 500. Keeping this local to the file
// avoids the outage.
interface CreateAppointmentInput {
  provider_id: string
  visit_type: string
  zone?: string | null
  scheduled_time: string
  scheduled_date: string
  status?: string
  notes?: string | null
  duration_minutes?: number | null
  child_id?: string | null
  // Additional kids on a sibling-group booking. The primary child_id
  // stays the first child (keeps billing/chart linkage simple), these
  // are the extra kids the parent selected on the same booking. Sara
  // 2026-11-23: both siblings must appear on the schedule card.
  sibling_child_ids?: string[] | null
  state?: string | null
  second_provider_id?: string | null
  // Provider/admin double-book override. When true, skips the
  // "overlaps another appointment" check. Endpoint gates this on
  // auth.type === 'provider' so family callers can never bypass.
  allow_overlap?: boolean
}
interface CreateAppointmentResult {
  primary: any
  secondary: any
  error?: string
  errorCode?: 'overlap'
}
async function createAppointmentCore(
  sql: ReturnType<typeof neon>,
  practiceId: string,
  input: CreateAppointmentInput,
): Promise<CreateAppointmentResult> {
  const { provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes, duration_minutes, child_id, sibling_child_ids, state: bodyState, second_provider_id, allow_overlap } = input
  // Normalize sibling_child_ids to a clean, dedup'd array that excludes
  // the primary child_id (defensive — the caller should already have
  // done this, but keeps bad payloads from writing a kid into both
  // slots). Null/empty becomes null so the Postgres NULL semantics
  // apply and the column stays sparse.
  const sibIds: string[] | null = (() => {
    const raw = Array.isArray(sibling_child_ids) ? sibling_child_ids : []
    const cleaned = Array.from(new Set(raw.filter((x): x is string => typeof x === 'string' && !!x && x !== child_id)))
    return cleaned.length ? cleaned : null
  })()
  const endTime = blockEndTime(scheduled_time, visit_type, duration_minutes)

  // Rapid-click dedup: if the exact same booking landed in the last 60
  // seconds (same provider + child + date + time + visit_type), treat
  // this request as idempotent and return the existing row instead of
  // creating a duplicate. Prevents the Smits-case where Karen's double-
  // clicks produced 10 identical appointments.
  if (child_id) {
    const [recent] = await sql`
      SELECT * FROM appointments
      WHERE practice_id = ${practiceId}::uuid
        AND provider_id = ${provider_id}::uuid
        AND child_id    = ${child_id}::uuid
        AND scheduled_date = ${scheduled_date}::date
        AND scheduled_time = ${scheduled_time}
        AND visit_type = ${visit_type}
        AND status != 'cancelled'
        AND created_at > NOW() - INTERVAL '60 seconds'
      LIMIT 1`
    if (recent) {
      return { primary: recent, secondary: null }
    }
  }

  // Provider-offers-this-visit-type gate. Reject if the chosen
  // provider has a visit_type_availability row for this visit type
  // with is_active=false — that's the provider saying "I don't do
  // this visit type right now." Unoverridable by allow_overlap
  // because that override is for schedule conflicts, not visit-type
  // eligibility. Sara 2026-12-16: Sara Schaefer had Video telemedicine
  // toggled off but two patients still booked tele visits because
  // getProvidersByState showed her AND the booking POST had no gate.
  if (visit_type) {
    const [vta] = await sql`
      SELECT is_active FROM visit_type_availability
      WHERE provider_id = ${provider_id}::uuid AND visit_type = ${visit_type}
      LIMIT 1`
    if (vta && (vta as any).is_active === false) {
      return {
        primary: null,
        secondary: null,
        error: `This provider doesn't offer ${visit_type} right now. Please choose a different provider or visit type.`,
        errorCode: 'visit_type_not_offered',
      }
    }
  }

  // Overlap + block checks. Split into two sections so the admin
  // override (allow_overlap=true) can still intentionally double-book
  // a time slot — BUT can never override a block the provider set.
  // A block means "I cannot be seeing patients at this time, period"
  // and must apply to every path and every role (Sara 2026-12-14).
  const [nh, nm] = String(scheduled_time).split(':').map(Number)
  const newStart = nh * 60 + nm
  const newDur = duration_minutes ?? VISIT_DURATIONS[visit_type] ?? 60
  const newEnd = newStart + newDur
  const hmsToMin = (s: string): number => {
    const [h, m] = String(s).split(':').map(Number)
    return h * 60 + (m || 0)
  }

  // 1) Existing appointments on this provider for this date.
  //    Bypassable by admins / providers with allow_overlap=true after
  //    a confirm-first "this double-books" dialog.
  if (!allow_overlap) {
    const existing = await sql`
      SELECT scheduled_time, COALESCE(duration_minutes, 60) AS duration_minutes
      FROM appointments
      WHERE provider_id = ${provider_id}::uuid AND practice_id = ${practiceId}::uuid
        AND scheduled_date = ${scheduled_date}::date AND status != 'cancelled'`
    for (const row of existing as Array<{ scheduled_time: string; duration_minutes: number }>) {
      const exStart = hmsToMin(String(row.scheduled_time))
      const exEnd = exStart + (row.duration_minutes ?? 60)
      if (newStart < exEnd && newEnd > exStart) {
        return { primary: null, secondary: null, error: 'That time overlaps another appointment on this provider\'s schedule. Please choose a different time.', errorCode: 'overlap' }
      }
    }
  }

  // 2) schedule_blocks + 3) time_blocks. ALWAYS run — admins cannot
  //    bypass with allow_overlap. Provider must delete the block first
  //    if they want to accept bookings during that window. Sara 2026-12-14.
  //
  //    schedule_blocks covers this date iff date = scheduled_date
  //    OR start_date <= scheduled_date <= end_date. all_day=true →
  //    reject outright. Otherwise reject only on time intersection.
  //    Blocks auto-generated from existing appointments (reason starts
  //    with 'appt:') are skipped here — the appointment-overlap loop
  //    above already covers them and we don't want to show a confusing
  //    "blocked" message for what is actually a double-book.
  const blocks = await sql`
    SELECT all_day, start_time::text AS start_time, end_time::text AS end_time, label, reason
    FROM schedule_blocks
    WHERE provider_id = ${provider_id}::uuid
      AND (practice_id = ${practiceId}::uuid OR practice_id IS NULL)
      AND (
        date = ${scheduled_date}::date
        OR (start_date IS NOT NULL AND end_date IS NOT NULL
            AND start_date <= ${scheduled_date}::date
            AND end_date   >= ${scheduled_date}::date)
      )`
  for (const b of blocks as Array<{ all_day: boolean; start_time: string | null; end_time: string | null; label: string | null; reason: string | null }>) {
    if (b.reason && b.reason.startsWith('appt:')) continue
    if (b.all_day) {
      return { primary: null, secondary: null, error: 'This provider has blocked this entire day. Delete the block first or choose a different provider or date.', errorCode: 'blocked' }
    }
    if (!b.start_time || !b.end_time) continue
    const bStart = hmsToMin(b.start_time)
    const bEnd = hmsToMin(b.end_time)
    if (newStart < bEnd && newEnd > bStart) {
      const labelStr = b.label ? ` (${b.label})` : ''
      return { primary: null, secondary: null, error: `This time falls inside a block on this provider's schedule${labelStr}. Delete the block first or choose a different time.`, errorCode: 'blocked' }
    }
  }

  // time_blocks covers two row shapes:
  //   1) Date-specific: date column matches the booking date.
  //   2) Structured recurring: days_of_week array contains the booking
  //      date's day-of-week (0=Sun..6=Sat). Rows that only carry the
  //      legacy free-text days / time_range columns (no days_of_week)
  //      are intentionally skipped — the Availability UI flags those
  //      as "Not enforced — re-add" so the provider reauthors them in
  //      the structured picker. Sara 2026-12-16.
  const timeBlocks = await sql`
    SELECT label, start_time::text AS start_time, end_time::text AS end_time
    FROM time_blocks
    WHERE provider_id = ${provider_id}::uuid
      AND start_time IS NOT NULL AND end_time IS NOT NULL
      AND (
        date = ${scheduled_date}::date
        OR (days_of_week IS NOT NULL
            AND EXTRACT(DOW FROM ${scheduled_date}::date)::int = ANY(days_of_week))
      )`
  for (const tb of timeBlocks as Array<{ label: string | null; start_time: string; end_time: string }>) {
    const tbStart = hmsToMin(tb.start_time)
    const tbEnd = hmsToMin(tb.end_time)
    if (newStart < tbEnd && newEnd > tbStart) {
      const labelStr = tb.label ? ` (${tb.label})` : ''
      return { primary: null, secondary: null, error: `This time falls inside a block on this provider's schedule${labelStr}. Delete the block first or choose a different time.`, errorCode: 'blocked' }
    }
  }

  // 4) zone_restrictions. "In zone X this provider only sees patients
  //    between H1 and H2." Same unoverridable class as blocks — it's a
  //    provider-authored working-hours declaration for a specific zone.
  //    Only enforced when the booking carries a zone (in-home visits).
  //    Tele visits send no zone so this check is a no-op for them.
  //    Sara 2026-12-16: the Availability page has written to this table
  //    for months but no booking path ever read it, so providers who
  //    set "Charlotte: 8a–noon" were still being booked at 3p.
  if (zone) {
    const zoneRestrictions = await sql`
      SELECT start_time::text AS start_time, end_time::text AS end_time
      FROM zone_restrictions
      WHERE provider_id = ${provider_id}::uuid AND zone = ${zone}`
    for (const zr of zoneRestrictions as Array<{ start_time: string | null; end_time: string | null }>) {
      if (!zr.start_time || !zr.end_time) continue
      const zrStart = hmsToMin(zr.start_time)
      const zrEnd = hmsToMin(zr.end_time)
      if (zrEnd <= zrStart) continue
      if (newStart < zrStart || newEnd > zrEnd) {
        return {
          primary: null,
          secondary: null,
          error: `This provider only sees patients in ${zone} between ${zr.start_time} and ${zr.end_time}. Please pick a time inside that window or choose a different provider.`,
          errorCode: 'zone_restricted',
        }
      }
    }
  }
  if (DUAL_VISIT_TYPES.includes(visit_type)) {
    let state = bodyState
    if (!state && zone) {
      const [zoneRow] = await sql`SELECT state FROM practice_zones WHERE zone_name = ${zone} AND practice_id = ${practiceId}::uuid LIMIT 1`
      state = (zoneRow as any)?.state ?? null
    }
    const [primaryProvRow] = await sql`SELECT role, name FROM providers WHERE id = ${provider_id}::uuid LIMIT 1`
    const primaryRole = ((primaryProvRow as any)?.role ?? '') as string
    const primaryName = ((primaryProvRow as any)?.name ?? '') as string
    const primaryIsInHome = primaryRole === 'CMA' || primaryRole === 'RN'
    // Defensive: a paired visit type (CMA+tele, IV fluids) with an MD/NP
    // primary would skip the pairing block below and silently create a
    // solo MD/NP appointment with the paired visit type — exactly what
    // happened with Evelyn Elmore on 2026-10-06. Reject here before any
    // row is inserted. Client-side fix in BookVisit.tsx covers the
    // happy path; this is the last-ditch guard against stale caches /
    // direct-API callers / anyone bypassing the form.
    if (!primaryIsInHome) {
      return {
        primary: null,
        secondary: null,
        error: `${visit_type} requires a CMA or RN as the primary provider — got ${primaryRole || 'unknown role'} (${primaryName || 'unknown'}). Pick an in-home provider or choose a non-paired visit type.`,
        errorCode: 'paired_visit_needs_in_home_primary',
      }
    }
    const [primaryRow] = await sql`
      INSERT INTO appointments (practice_id, provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes, duration_minutes, child_id, sibling_child_ids)
      VALUES (${practiceId}::uuid, ${provider_id}::uuid, ${visit_type}, ${zone ?? null}, ${scheduled_time}, ${scheduled_date}::date, ${status ?? 'upcoming'}, ${notes ?? null}, ${duration_minutes ?? null}, ${child_id ?? null}::uuid, ${sibIds}::uuid[])
      RETURNING *`
    await sql`
      INSERT INTO schedule_blocks (practice_id, provider_id, start_date, end_date, all_day, start_time, end_time, reason)
      VALUES (${practiceId}::uuid, ${provider_id}::uuid, ${scheduled_date}::date, ${scheduled_date}::date, false, ${scheduled_time}, ${endTime}, ${'appt:' + (primaryRow as any).id})`.catch(() => {})
    let secondaryRow: any = null
    let mdProviderId: string | null = null
    let mdName = ''
    if (primaryIsInHome) {
      if (second_provider_id) {
        const [md] = await sql`SELECT id, name FROM providers WHERE id = ${second_provider_id}::uuid LIMIT 1`
        if (md) { mdProviderId = (md as any).id as string; mdName = ((md as any).name ?? '') as string }
      } else if (state) {
        // on_call_schedule.start_time/end_time are TEXT in prod. Casting
        // only the right side (${scheduled_time}::time) throws
        // "operator does not exist: text <= time without time zone".
        // Cast BOTH sides to time. Sentry 8d1a19c0 2026-10-01 21:37 UTC.
        const onCallRows = await sql`
          SELECT oc.provider_id, p.name AS provider_name FROM on_call_schedule oc
          JOIN providers p ON p.id = oc.provider_id
          WHERE oc.practice_id = ${practiceId}::uuid AND oc.date = ${scheduled_date}::date AND oc.state = ${state}
            AND (oc.start_time IS NULL OR oc.start_time::time <= ${scheduled_time}::time)
            AND (oc.end_time   IS NULL OR oc.end_time::time   >  ${scheduled_time}::time)
          LIMIT 1`
        if (onCallRows.length) {
          mdProviderId = (onCallRows[0] as any).provider_id as string
          mdName = ((onCallRows[0] as any).provider_name ?? '') as string
        }
      }
      if (!mdProviderId && state) {
        // Email admins AND roll back the primary insert — otherwise the
        // in-home provider ends up with an orphan appointment and nobody
        // on the MD/NP side. Surface a loud error so the caller tells the
        // user to pick an MD/NP explicitly instead of relying on on-call
        // lookup. Sara 2026-10-01 (Smits case: Karen got 10 appts, Sara 0).
        alertNoOnCallMD(sql, practiceId, visit_type, scheduled_date, scheduled_time, state).catch(() => {})
        await sql`DELETE FROM appointments WHERE id = ${(primaryRow as any).id}::uuid`
        return {
          primary: null,
          secondary: null,
          error: `No MD/NP on call for ${state} on ${scheduled_date} at ${scheduled_time} to pair with this ${visit_type}. The in-home half was NOT created. Ask an MD/NP to accept via the pairing broadcast on their /broadcasts page, or add an on-call MD for that date/state and retry.`,
        }
      }
    }
    if (mdProviderId) {
      // Secondary (MD/NP) side may have its OWN visit_type — different
      // duration, different price, different CPT — when configured in the
      // PAIRED_SECONDARY_VISIT_TYPE map. For CMA+tele the secondary
      // visit_type falls back to the same as primary.
      const secondaryVisitType = secondaryVisitTypeFor(visit_type)
      const secondaryDur = VISIT_DURATIONS[secondaryVisitType] ?? VISIT_DURATIONS[visit_type] ?? 60
      const secondaryEndTime = blockEndTime(scheduled_time, secondaryVisitType, null)
      const [nh2, nm2] = String(scheduled_time).split(':').map(Number)
      const newStart2 = nh2 * 60 + nm2
      const newEnd2 = newStart2 + secondaryDur
      const mdExisting = await sql`
        SELECT scheduled_time, COALESCE(duration_minutes, 60) AS duration_minutes
        FROM appointments
        WHERE provider_id = ${mdProviderId}::uuid AND practice_id = ${practiceId}::uuid
          AND scheduled_date = ${scheduled_date}::date AND status != 'cancelled'
          AND id != ${(primaryRow as any).id}::uuid`
      for (const row of mdExisting as Array<{ scheduled_time: string; duration_minutes: number }>) {
        const [eh, em] = String(row.scheduled_time).split(':').map(Number)
        const exStart = eh * 60 + em
        const exEnd = exStart + (row.duration_minutes ?? 60)
        if (newStart2 < exEnd && newEnd2 > exStart) {
          // Primary row was INSERTed before we discovered the pair couldn't
          // complete. DELETE instead of cancel — the parent never saw this
          // as a real appointment and we don't want cancelled-visit noise
          // piling up on provider schedules / admin views. Each failed
          // retry used to leave a cancelled row behind (Mackenzie Twigg
          // got 9 cancelled rows on 2026-10-06 before finding a time that
          // worked). Sara 2026-10-06.
          await sql`DELETE FROM appointments WHERE id = ${(primaryRow as any).id}::uuid`.catch(() => {})
          await sql`DELETE FROM schedule_blocks WHERE reason = ${'appt:' + (primaryRow as any).id} AND practice_id = ${practiceId}::uuid`.catch(() => {})
          return {
            primary: null,
            secondary: null,
            error: `${mdName || 'The provider on call'} already has another appointment at ${scheduled_time}. Please pick a different time.`,
          }
        }
      }
      const partnerRoleLabel = isCmaTelePair(visit_type) ? 'MD/NP — telemedicine' : 'MD/NP — telemedicine screening'
      const secondaryNotes = (notes ?? '') + `|PARTNER:${primaryName} (${primaryRole})`
      const primaryUpdNotes = ((primaryRow as any).notes ?? '') + `|PARTNER:${mdName} (${partnerRoleLabel})`
      ;[secondaryRow] = await sql`
        INSERT INTO appointments (practice_id, provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes, duration_minutes, child_id, sibling_child_ids)
        VALUES (${practiceId}::uuid, ${mdProviderId}::uuid, ${secondaryVisitType}, ${zone ?? null}, ${scheduled_time}, ${scheduled_date}::date, 'upcoming', ${secondaryNotes}, ${secondaryDur}, ${child_id ?? null}::uuid, ${sibIds}::uuid[])
        RETURNING *`
      await sql`UPDATE appointments SET notes = ${primaryUpdNotes} WHERE id = ${(primaryRow as any).id}::uuid`
      await sql`
        INSERT INTO schedule_blocks (practice_id, provider_id, start_date, end_date, all_day, start_time, end_time, reason)
        VALUES (${practiceId}::uuid, ${mdProviderId}::uuid, ${scheduled_date}::date, ${scheduled_date}::date, false, ${scheduled_time}, ${secondaryEndTime}, ${'appt:' + (secondaryRow as any).id})`.catch(() => {})
    }
    return { primary: primaryRow, secondary: secondaryRow }
  }
  const [row] = await sql`
    INSERT INTO appointments (practice_id, provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes, duration_minutes, child_id, sibling_child_ids)
    VALUES (${practiceId}::uuid, ${provider_id}::uuid, ${visit_type}, ${zone ?? null}, ${scheduled_time}, ${scheduled_date}::date, ${status ?? 'upcoming'}, ${notes ?? null}, ${duration_minutes ?? null}, ${child_id ?? null}::uuid, ${sibIds}::uuid[])
    RETURNING *`
  await sql`
    INSERT INTO schedule_blocks (practice_id, provider_id, start_date, end_date, all_day, start_time, end_time, reason)
    VALUES (${practiceId}::uuid, ${provider_id}::uuid, ${scheduled_date}::date, ${scheduled_date}::date, false, ${scheduled_time}, ${endTime}, ${'appt:' + (row as any).id})`.catch(e => console.error('[appointments] schedule block error:', e))
  return { primary: row, secondary: null }
}

function toMin(t: string): number {
  const s = t.trim()
  if (/[AaPp][Mm]$/.test(s)) {
    const [timePart, ampm] = s.split(' ')
    let [h, m] = timePart.split(':').map(Number)
    if (ampm.toUpperCase() === 'PM' && h !== 12) h += 12
    if (ampm.toUpperCase() === 'AM' && h === 12) h = 0
    return h * 60 + m
  }
  const [h, m] = s.split(':').map(Number)
  return h * 60 + m
}

async function validateProviderSlot(
  sql: ReturnType<typeof neon>,
  providerId: string,
  visitType: string,
  date: string,
  time: string,
): Promise<string | null> {
  const dayOfWeek = new Date(date + 'T12:00:00').getDay()
  const [availRows, overrideRows, vtRows] = await Promise.all([
    sql`SELECT is_active, start_time, end_time FROM availability WHERE provider_id = ${providerId}::uuid AND day_of_week = ${dayOfWeek} LIMIT 1`,
    sql`SELECT is_available, start_time, end_time FROM availability_overrides WHERE provider_id = ${providerId}::uuid AND date = ${date}::date LIMIT 1`,
    sql`SELECT is_active, start_time, end_time FROM visit_type_availability WHERE provider_id = ${providerId}::uuid AND visit_type = ${visitType} LIMIT 1`,
  ])
  const avail = availRows[0] as any
  const override = overrideRows[0] as any
  const vtAvail = vtRows[0] as any
  let winStart: number
  let winEnd: number
  if (override) {
    if (!override.is_available) return 'Provider is not available on this date'
    winStart = toMin(override.start_time)
    winEnd = toMin(override.end_time)
  } else if (avail) {
    if (!avail.is_active) return 'Provider is not available on this day of the week'
    winStart = toMin(avail.start_time)
    winEnd = toMin(avail.end_time)
  } else {
    return 'Provider has no availability configured for this date'
  }
  if (vtAvail?.is_active && vtAvail.start_time && vtAvail.end_time) {
    winStart = Math.max(winStart, toMin(vtAvail.start_time))
    winEnd = Math.min(winEnd, toMin(vtAvail.end_time))
  }
  if (winEnd <= winStart) return 'Provider has no availability for this visit type on this date'
  const reqMin = toMin(time)
  if (reqMin < winStart || reqMin >= winEnd) {
    const fmt = (m: number) => `${Math.floor(m / 60).toString().padStart(2, '0')}:${(m % 60).toString().padStart(2, '0')}`
    return `Requested time ${time} is outside this provider's available hours (${fmt(winStart)}–${fmt(winEnd)})`
  }
  return null
}

async function alertNoOnCallMD(sql: ReturnType<typeof neon>, practiceId: string, visitType: string, scheduledDate: string, scheduledTime: string, state: string) {
  try {
    const RESEND_API_KEY = process.env.RESEND_API_KEY
    if (!RESEND_API_KEY) return
    const admins = await sql`SELECT email FROM providers WHERE is_admin = true AND practice_id = ${practiceId}::uuid AND email IS NOT NULL`
    if (!admins.length) return
    const body = `<p>A <strong>${visitType}</strong> appointment was booked for <strong>${scheduledDate}</strong> at <strong>${scheduledTime}</strong> in state <strong>${state}</strong>, but <strong>no on-call MD/NP was found</strong> in the on-call schedule for that date, state, and time.</p><p>The MD/NP appointment was NOT created automatically. Please add it manually.</p><p><em>Debug info — practice_id queried: ${practiceId} | date: ${scheduledDate} | state: ${state} | time: ${scheduledTime}</em></p>`
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Roam Platform <noreply@phc-team.com>',
        to: admins.map((a: any) => a.email),
        subject: `⚠️ No on-call MD/NP found for ${visitType} booking on ${scheduledDate}`,
        html: body,
      }),
    })
  } catch {}
}


async function verifyAnyToken(authHeader: string | undefined): Promise<{ sub: string; type: 'family' | 'provider' }> {
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token')
  const token = authHeader.slice(7)
  const region = process.env.VITE_AWS_REGION || 'us-east-2'
  const familyPoolId = process.env.VITE_FAMILY_USER_POOL_ID || ''
  if (familyPoolId) {
    try {
      const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${familyPoolId}/.well-known/jwks.json`))
      const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${familyPoolId}` })
      if (payload.sub) return { sub: payload.sub, type: 'family' }
    } catch {}
  }
  const providerPoolId = process.env.VITE_AWS_USER_POOL_ID || ''
  const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${providerPoolId}/.well-known/jwks.json`))
  const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${providerPoolId}` })
  if (!payload.sub) throw new Error('No sub in token')
  return { sub: payload.sub, type: 'provider' }
}

// Paired-visit aliases. All three names for each pair map to the same
// duration so historical names, current DB names, and the explicit renamed
// versions all resolve correctly. Keep in sync with api/lib/dualVisitTypes.ts
// and src/lib/dualVisitTypes.ts.
const CMA_TELE_ALIASES = ['CMA + telemedicine', 'CMA + tele', 'CMA visit — paired with MD/NP telemedicine screening']
// IV fluids visit types that TRIGGER auto-pairing with a telemed
// screening. Deliberately excludes 'RN IV fluids (outside referral)' —
// outside-physician referrals come pre-screened, so no pair is created.
// The standalone type still gets 90-min duration via the explicit
// entry in VISIT_DURATIONS below. Sara 2026-11-05.
const IV_FLUIDS_ALIASES = ['In-home IV fluids', 'RN IV fluids', 'RN IV fluid visit — paired with MD/NP screening', 'RN in-home IV fluids administration', 'Video telemedicine screening for IV fluids']
const DUAL_VISIT_TYPES = [...CMA_TELE_ALIASES, ...IV_FLUIDS_ALIASES]
const isCmaTelePair  = (v?: string | null) => !!v && CMA_TELE_ALIASES.includes(v)
const isIvFluidsPair = (v?: string | null) => !!v && IV_FLUIDS_ALIASES.includes(v)

// Split-type pair map: some paired visits have DIFFERENT visit_type strings
// on each twin so each side can have its own duration, price, allowed_roles,
// and billable claim. When missing from this map, both twins share the same
// visit_type (existing CMA+tele behavior).
const PAIRED_SECONDARY_VISIT_TYPE: Record<string, string> = {
  // IV fluids pair — RN in-home + MD/NP telemedicine screening
  'RN in-home IV fluids administration':        'Video telemedicine screening for IV fluids',
  'Video telemedicine screening for IV fluids': 'RN in-home IV fluids administration',
  'In-home IV fluids':                          'Video telemedicine screening for IV fluids',
  'RN IV fluids':                               'Video telemedicine screening for IV fluids',
  'RN IV fluid visit — paired with MD/NP screening': 'Video telemedicine screening for IV fluids',
}
const secondaryVisitTypeFor = (primary: string): string =>
  PAIRED_SECONDARY_VISIT_TYPE[primary] || primary

const VISIT_DURATIONS: Record<string, number> = {
  'In-home sick visit': 60,
  'Sports physical': 60,
  ...Object.fromEntries(CMA_TELE_ALIASES.map(k => [k, 30])),
  'Video telemedicine': 30,
  'Text visit': 15,
  ...Object.fromEntries(IV_FLUIDS_ALIASES.map(k => [k, 90])),
  'RN IV fluids (outside referral)': 90,
  'In-home CPR class (Heartsaver)': 240,
  'In-home CPR class (BLS)': 240,
  'In-home CPR class (Heartsaver Child and Infant First Aid, CPR, AED, choking, injury/environmental emergencies, opioid-associated emergencies (including how to use Narcan) with optional modules in adult CPR/AED)': 240,
  'In-home CPR class (BLS - Adult CPR/AED use, first aid basics, medical/injury/environmental emergencies, choking, opioid-associated emergencies (including how to use Narcan), recognizing mental health crisis signs in the workplace, with optional modules for child & infant CPR/AED)': 240,
}

function blockEndTime(startTime: string, visitType: string, explicitMinutes?: number | null): string {
  const minutes = explicitMinutes ?? VISIT_DURATIONS[visitType] ?? 60
  const [h, m] = startTime.split(':').map(Number)
  const total = h * 60 + m + minutes
  const eh = Math.floor(total / 60) % 24
  const em = total % 60
  return `${eh.toString().padStart(2, '0')}:${em.toString().padStart(2, '0')}`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  let auth: { sub: string; type: 'family' | 'provider' }
  try {
    auth = await verifyAnyToken(req.headers.authorization)
  } catch {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const sql = neon(process.env.DATABASE_URL!)

  let practiceId: string
  if (auth.type === 'provider') {
    const rows = await sql`SELECT practice_id FROM providers WHERE cognito_sub = ${auth.sub} LIMIT 1`
    if (!rows.length) return res.status(403).json({ error: 'Provider not found' })
    practiceId = rows[0].practice_id as string
  } else {
    const rows = await sql`SELECT practice_id FROM family_profiles WHERE cognito_sub = ${auth.sub} LIMIT 1`
    if (!rows.length) return res.status(403).json({ error: 'Family not found' })
    practiceId = rows[0].practice_id as string
  }

  if (req.method === 'GET') {
    // Ensure the previously_seen_by_phc column exists on children before
    // the LEFT JOIN below references it. Bootstrap idempotently here so
    // reads work even on a prod that hasn't POSTed to /api/children
    // since the column was added (Sentry 07f6c0904cf54b7a97e7df2227d34904,
    // Sara 2026-09-21 — Today.tsx was HTTP 500-ing all day for this).
    try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS previously_seen_by_phc boolean` } catch {}
    // Multi-child booking: extra kids share one appointment row. Column
    // is read by the sibling-enrichment pass below AND written by POST
    // right in this file. Bootstrap here (same pattern as previously_
    // seen_by_phc) so any read path works on a prod that hasn't POSTed
    // yet. Sara 2026-11-23.
    try { await sql`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS sibling_child_ids uuid[]` } catch {}
    // Same one-time backfill as /api/children POST — any existing child
    // with a signed encounter note is a returning patient. Runs against
    // NULL rows only, so idempotent (no-op after first run). Placing it
    // here too means Today loads = backfill runs = existing patients
    // start showing the "Established" badge without waiting for a new
    // child POST to trigger it.
    try {
      await sql`
        UPDATE children c SET previously_seen_by_phc = true
        WHERE previously_seen_by_phc IS NULL
          AND EXISTS (SELECT 1 FROM encounter_notes e WHERE e.child_id = c.id AND e.is_signed = true)
      `
    } catch {}
    const { provider_id, date: _date, scheduled_date, date_gte, date_lte, child_id } = req.query as Record<string, string>
    const date = _date || scheduled_date
    let rows: unknown[]
    // Include the child's previously_seen_by_phc via LEFT JOIN so provider
    // surfaces (Today, Week, AdminSchedule) can render a "New patient"
    // badge on the appointment card summary without a per-appointment
    // fetch. Sara 2026-09-21.
    if (child_id) {
      rows = await sql`SELECT a.*, p.name as provider_name, c.previously_seen_by_phc FROM appointments a LEFT JOIN providers p ON p.id = a.provider_id LEFT JOIN children c ON c.id = a.child_id WHERE a.child_id = ${child_id}::uuid AND a.practice_id = ${practiceId}::uuid ORDER BY a.scheduled_date DESC, a.scheduled_time DESC`
    } else if (provider_id && date) {
      rows = await sql`SELECT a.*, c.previously_seen_by_phc FROM appointments a LEFT JOIN children c ON c.id = a.child_id WHERE a.provider_id = ${provider_id}::uuid AND a.scheduled_date = ${date}::date AND a.practice_id = ${practiceId}::uuid ORDER BY a.scheduled_time`
    } else if (provider_id && date_gte && date_lte) {
      rows = await sql`SELECT a.*, c.previously_seen_by_phc FROM appointments a LEFT JOIN children c ON c.id = a.child_id WHERE a.provider_id = ${provider_id}::uuid AND a.scheduled_date >= ${date_gte}::date AND a.scheduled_date <= ${date_lte}::date AND a.practice_id = ${practiceId}::uuid`
    } else if (date_gte && date_lte) {
      // Week view: admin surface fetches every provider's appointments in
      // the range. Sara 2026-09-28.
      rows = await sql`SELECT a.*, p.name as provider_name, c.previously_seen_by_phc FROM appointments a LEFT JOIN providers p ON p.id = a.provider_id LEFT JOIN children c ON c.id = a.child_id WHERE a.scheduled_date >= ${date_gte}::date AND a.scheduled_date <= ${date_lte}::date AND a.practice_id = ${practiceId}::uuid`
    } else if (date) {
      rows = await sql`SELECT a.*, c.previously_seen_by_phc FROM appointments a LEFT JOIN children c ON c.id = a.child_id WHERE a.scheduled_date = ${date}::date AND a.practice_id = ${practiceId}::uuid ORDER BY a.scheduled_time`
    } else if (provider_id) {
      rows = await sql`SELECT a.*, c.previously_seen_by_phc FROM appointments a LEFT JOIN children c ON c.id = a.child_id WHERE a.provider_id = ${provider_id}::uuid AND a.practice_id = ${practiceId}::uuid ORDER BY a.scheduled_date, a.scheduled_time`
    } else {
      rows = await sql`SELECT a.id, a.status, a.visit_type, a.scheduled_date, a.provider_id, a.notes, c.previously_seen_by_phc FROM appointments a LEFT JOIN children c ON c.id = a.child_id WHERE a.practice_id = ${practiceId}::uuid`
    }
    // Sibling enrichment — for any row carrying sibling_child_ids, fetch
    // those children in a single batch and attach as `sibling_children`.
    // The UI iterates this on the schedule card so every selected sibling
    // shows their own chart pill, open-chart shortcut, and clinical/
    // intake quick-view (see Today.tsx + AdminSchedule.tsx Patient block).
    // Skipped for the default-practice-dump branch because that SELECT
    // intentionally drops most columns (including sibling_child_ids) for
    // size. Sara 2026-11-23.
    try {
      const allSibIds = Array.from(new Set(
        (rows as any[]).flatMap(r => Array.isArray(r?.sibling_child_ids) ? r.sibling_child_ids : [])
          .filter((x): x is string => typeof x === 'string' && !!x)
      ))
      if (allSibIds.length) {
        // Per-child fields only — phone/email/address live on
        // family_profiles and are the same for every sibling in the
        // family, so the primary card's Patient block already surfaces
        // them. Column names copied verbatim from api/children/index.ts
        // INSERT so we don't invent columns that don't exist:
        // current_medications (not medications), gender (not sex).
        const sibRows = await sql`
          SELECT id, first_name, last_name, display_label, date_of_birth, gender, chart_number,
                 allergies, current_medications, medical_history,
                 preferred_pharmacy, pcp, vaccination_status,
                 insurance_provider, insurance_member_id, insurance_group_number,
                 previously_seen_by_phc
          FROM children WHERE id = ANY(${allSibIds}::uuid[])`
        const byId = new Map<string, any>()
        for (const r of sibRows as any[]) byId.set(String(r.id), r)
        for (const r of rows as any[]) {
          if (Array.isArray(r?.sibling_child_ids) && r.sibling_child_ids.length) {
            r.sibling_children = r.sibling_child_ids
              .map((id: string) => byId.get(String(id)))
              .filter(Boolean)
          }
        }
      }
    } catch (e: any) {
      console.error('[appointments] sibling enrichment failed:', e?.message)
    }
    return res.json(rows)
  }

  if (req.method === 'POST') {
    // One-shot: drop the partial unique index that prevented any
    // duplicate (provider, date, time) rows. Providers/admins need
    // the ability to double- and triple-book themselves — the code-
    // level overlap check (with allow_overlap for override) becomes
    // the sole guard. Idempotent — no-op after the first run.
    try { await sql`DROP INDEX IF EXISTS unique_provider_date_time` } catch (e) { console.error('[appointments] drop index err:', e) }
    try { await sql`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS sibling_child_ids uuid[]` } catch {}

    const { provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes, duration_minutes, child_id, sibling_child_ids, state: bodyState, second_provider_id, allow_overlap } = req.body

    // Server-side availability guard for family-originated bookings.
    // Providers/admins may schedule outside normal hours intentionally.
    if (auth.type === 'family' && provider_id && scheduled_time && scheduled_date) {
      const slotError = await validateProviderSlot(
        sql, provider_id, visit_type, scheduled_date, scheduled_time
      )
      if (slotError) return res.status(409).json({ error: slotError })
    }

    // Only providers/admins can bypass overlap. Any allow_overlap
    // from a family caller is silently dropped — parents cannot
    // double-book even if they craft the request by hand.
    const provAllowOverlap = auth.type === 'provider' && Boolean(allow_overlap)

    const result = await createAppointmentCore(sql, practiceId, {
      provider_id, visit_type, zone, scheduled_time, scheduled_date,
      status, notes, duration_minutes, child_id, sibling_child_ids,
      state: bodyState, second_provider_id,
      allow_overlap: provAllowOverlap,
    })
    if (result.error) return res.status(409).json({ error: result.error, code: result.errorCode })

    if (DUAL_VISIT_TYPES.includes(visit_type)) {
      // Legacy response shape — some callers read .cma / .rn / .md; some read .primary / .secondary.
      const primaryKey = isCmaTelePair(visit_type) ? 'cma' : 'rn'
      return res.json({
        primary: result.primary,
        secondary: result.secondary,
        [primaryKey]: result.primary,
        md: result.secondary,
      })
    }
    return res.json(result.primary)
  }

  res.status(405).json({ error: 'Method not allowed' })
}
