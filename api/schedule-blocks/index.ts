import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

async function verifyToken(authHeader: string | undefined): Promise<string> {
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token')
  const token = authHeader.slice(7)
  const region = process.env.VITE_AWS_REGION || 'us-east-2'
  const userPoolId = process.env.VITE_AWS_USER_POOL_ID || ''
  const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${userPoolId}/.well-known/jwks.json`))
  const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}` })
  if (!payload.sub) throw new Error('No sub in token')
  return payload.sub
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  let sub: string
  try {
    sub = await verifyToken(req.headers.authorization)
  } catch {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const sql = neon(process.env.DATABASE_URL!)

  // Schema self-heal — this endpoint has silently 500'd for every
  // schedule-block save for ~5.5 months (2026-06 → 2026-12-07) because
  // the code writes to `all_day` / `reason` columns that were never
  // added to the schedule_blocks table, and the legacy `label` /
  // `date` columns were NOT NULL with no default. Becca Jones tried to
  // block 11a-12:30p on 2026-12-07 and got a patient booked into the
  // 11a slot because her block never persisted. Sara 2026-12-07: never
  // let this pattern happen again — bootstrap the needed columns +
  // loosen the legacy NOT NULLs on every request. Fast enough to be a
  // no-op after first run (ADD COLUMN IF NOT EXISTS + ALTER DROP
  // NOT NULL are both idempotent).
  try {
    await sql`ALTER TABLE schedule_blocks ADD COLUMN IF NOT EXISTS all_day boolean NOT NULL DEFAULT false`
    await sql`ALTER TABLE schedule_blocks ADD COLUMN IF NOT EXISTS reason text`
    await sql`ALTER TABLE schedule_blocks ALTER COLUMN label DROP NOT NULL`
    await sql`ALTER TABLE schedule_blocks ALTER COLUMN date  DROP NOT NULL`
    await sql`ALTER TABLE schedule_blocks ALTER COLUMN start_time DROP NOT NULL`
    await sql`ALTER TABLE schedule_blocks ALTER COLUMN end_time   DROP NOT NULL`
  } catch (bootErr: any) {
    console.error('[schedule-blocks] schema bootstrap failed (non-fatal):', bootErr?.message)
  }

  const providerRows = await sql`SELECT practice_id FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
  if (!providerRows.length) return res.status(403).json({ error: 'Provider not found' })
  const practiceId = providerRows[0].practice_id as string

  if (req.method === 'GET') {
    // Hide appointment-mirror rows (reason='appt:<uuid>') from every read
    // path that feeds a UI. Those are internal bookkeeping written by the
    // appointment-create paths so the overlap check has one unified place
    // to look (c613e11, 2026-12-14). They are NOT user-authored blocks;
    // surfacing them paints a duplicate orange "Schedule blocked" banner
    // over every real appointment on Today.tsx / AdminSchedule.tsx.
    // The booking-check reader is unaffected — it queries the table
    // directly and already skips 'appt:%' rows.
    const { provider_id, date, date_gte, date_lte } = req.query as Record<string, string>
    let rows: unknown[]
    if (provider_id && date_gte && date_lte) {
      rows = await sql`
        SELECT * FROM schedule_blocks
        WHERE provider_id = ${provider_id}::uuid
          AND practice_id = ${practiceId}::uuid
          AND (reason IS NULL OR reason NOT LIKE 'appt:%')
          AND start_date <= ${date_lte}::date
          AND end_date   >= ${date_gte}::date
        ORDER BY start_date, start_time`
    } else if (date_gte && date_lte) {
      // Week view: admin surface fetches every provider's blocks in range.
      rows = await sql`
        SELECT * FROM schedule_blocks
        WHERE practice_id = ${practiceId}::uuid
          AND (reason IS NULL OR reason NOT LIKE 'appt:%')
          AND start_date <= ${date_lte}::date
          AND end_date   >= ${date_gte}::date
        ORDER BY start_date, start_time`
    } else if (provider_id && date) {
      rows = await sql`
        SELECT * FROM schedule_blocks
        WHERE provider_id = ${provider_id}::uuid
          AND practice_id = ${practiceId}::uuid
          AND (reason IS NULL OR reason NOT LIKE 'appt:%')
          AND start_date <= ${date}::date
          AND end_date   >= ${date}::date
        ORDER BY start_time`
    } else {
      rows = []
    }
    return res.json(rows)
  }

  if (req.method === 'POST') {
    const { provider_id, start_date, end_date, all_day, start_time, end_time, reason } = req.body
    const [row] = await sql`
      INSERT INTO schedule_blocks (practice_id, provider_id, start_date, end_date, all_day, start_time, end_time, reason)
      VALUES (${practiceId}::uuid, ${provider_id}::uuid, ${start_date}::date, ${end_date}::date, ${all_day ?? false}, ${start_time ?? null}, ${end_time ?? null}, ${reason ?? null})
      RETURNING *`
    return res.json(row)
  }

  res.status(405).json({ error: 'Method not allowed' })
}
