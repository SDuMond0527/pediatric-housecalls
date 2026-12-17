import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'

// Scheduling lookup for the client-side slot picker. Returns:
//   bookedSlots: [{ time, duration }, ...]
// where "booked" means "this provider cannot see a new patient in this
// window." That includes existing appointments AND any blocks the
// provider put on their schedule (schedule_blocks + time_blocks).
// Blocks are folded into bookedSlots so BookVisit's existing overlap
// filter automatically hides those times from the parent — no extra
// client-side code required. Mirrors the server-side gate at
// /api/appointments POST (Sara 2026-12-14).
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const sql = neon(process.env.DATABASE_URL!)
  const { providerId } = req.query as { providerId: string }
  const { date, visit_type, zone } = req.query as Record<string, string>

  if (!date) return res.status(400).json({ error: 'date is required' })

  const providerRows = await sql`SELECT practice_id FROM providers WHERE id = ${providerId}::uuid LIMIT 1`
  if (!providerRows.length) return res.status(404).json({ error: 'Provider not found' })
  const practiceId = providerRows[0].practice_id as string

  const hmsToMin = (s: string | null | undefined): number => {
    if (!s) return 0
    const [h, m] = String(s).split(':').map(Number)
    return h * 60 + (m || 0)
  }
  const minToHms = (n: number): string => {
    const h = Math.floor(n / 60)
    const m = n % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }

  const [overrideRows, visitTypeRows, bookedRows, scheduleBlockRows, timeBlockRows, zoneRestrictionRows] = await Promise.all([
    sql`SELECT is_available, start_time, end_time FROM availability_overrides WHERE provider_id = ${providerId}::uuid AND date = ${date}::date LIMIT 1`,
    visit_type
      ? sql`SELECT is_active, start_time, end_time FROM visit_type_availability WHERE provider_id = ${providerId}::uuid AND visit_type = ${visit_type} LIMIT 1`
      : Promise.resolve([]),
    sql`SELECT scheduled_time, COALESCE(duration_minutes, 60) AS duration_minutes
        FROM appointments
        WHERE provider_id = ${providerId}::uuid
          AND practice_id = ${practiceId}::uuid
          AND scheduled_date = ${date}::date
          AND status != 'cancelled'`,
    sql`SELECT all_day, start_time::text AS start_time, end_time::text AS end_time, reason
        FROM schedule_blocks
        WHERE provider_id = ${providerId}::uuid
          AND (practice_id = ${practiceId}::uuid OR practice_id IS NULL)
          AND (
            date = ${date}::date
            OR (start_date IS NOT NULL AND end_date IS NOT NULL
                AND start_date <= ${date}::date
                AND end_date   >= ${date}::date)
          )`,
    // Two kinds of time_blocks to honor:
    //   1) Date-specific: date column matches the booking date.
    //   2) Structured recurring: days_of_week array contains the booking
    //      date's day-of-week (0=Sun..6=Sat). The EXTRACT(DOW ...) call
    //      operates on the date column and returns the same 0..6 range.
    //      Old free-text recurring rows (days / time_range text, no
    //      days_of_week) are skipped by design — they were never parseable
    //      and the Availability UI now flags them as "not enforced".
    sql`SELECT start_time::text AS start_time, end_time::text AS end_time
        FROM time_blocks
        WHERE provider_id = ${providerId}::uuid
          AND start_time IS NOT NULL AND end_time IS NOT NULL
          AND (
            date = ${date}::date
            OR (days_of_week IS NOT NULL
                AND EXTRACT(DOW FROM ${date}::date)::int = ANY(days_of_week))
          )`,
    // zone_restrictions: provider-level "In zone X I only see patients
    // between H1 and H2." Only consulted when the parent has told us
    // what zone this booking is for (in-home visits). Tele visits don't
    // pass a zone so this read returns empty and has no effect.
    zone
      ? sql`SELECT start_time::text AS start_time, end_time::text AS end_time
            FROM zone_restrictions
            WHERE provider_id = ${providerId}::uuid AND zone = ${zone}`
      : Promise.resolve([]),
  ])

  // Existing appointments — already-booked windows.
  const bookedSlots: Array<{ time: string; duration: number }> = (bookedRows as Array<{ scheduled_time: string; duration_minutes: number }>)
    .map(r => ({ time: String(r.scheduled_time), duration: Number(r.duration_minutes) }))

  // schedule_blocks → booked windows. Skip auto-generated blocks
  // whose reason starts with "appt:" — those are already covered by
  // the appointments query above and would just produce duplicates.
  for (const b of scheduleBlockRows as Array<{ all_day: boolean; start_time: string | null; end_time: string | null; reason: string | null }>) {
    if (b.reason && b.reason.startsWith('appt:')) continue
    if (b.all_day) {
      // Whole day off — treat as a 24-hour booked window starting at 00:00.
      bookedSlots.push({ time: '00:00', duration: 24 * 60 })
      continue
    }
    if (!b.start_time || !b.end_time) continue
    const start = hmsToMin(b.start_time)
    const end = hmsToMin(b.end_time)
    if (end > start) {
      bookedSlots.push({ time: minToHms(start), duration: end - start })
    }
  }

  // time_blocks (date-specific) → booked windows. Recurring rows use
  // unstructured text in days/time_range and are not expanded here —
  // that's a follow-up. Covers Becca's "school event" / "appt" style
  // one-off blocks today (Sara 2026-12-14).
  for (const tb of timeBlockRows as Array<{ start_time: string; end_time: string }>) {
    const start = hmsToMin(tb.start_time)
    const end = hmsToMin(tb.end_time)
    if (end > start) {
      bookedSlots.push({ time: minToHms(start), duration: end - start })
    }
  }

  // zone_restrictions → inverse windows get folded into bookedSlots.
  // If a provider says "In Fort Mill I only work 8:00–12:00," every
  // hour OUTSIDE that window on a Fort Mill booking must appear as
  // booked. We emit two booked windows: midnight → start, and end →
  // midnight-the-next-day. Multiple rows for the same zone narrow
  // further (every restriction row must be inside, so we add the
  // outside-of-each-row window for each). Sara 2026-12-16.
  for (const zr of zoneRestrictionRows as Array<{ start_time: string | null; end_time: string | null }>) {
    if (!zr.start_time || !zr.end_time) continue
    const rStart = hmsToMin(zr.start_time)
    const rEnd = hmsToMin(zr.end_time)
    if (rEnd <= rStart) continue
    if (rStart > 0) bookedSlots.push({ time: '00:00', duration: rStart })
    if (rEnd < 24 * 60) bookedSlots.push({ time: minToHms(rEnd), duration: 24 * 60 - rEnd })
  }

  res.json({
    availability: null,
    override: overrideRows[0] ?? null,
    visitTypeAvail: visitTypeRows[0] ?? null,
    bookedSlots,
  })
}
