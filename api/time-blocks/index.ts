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

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const sql = neon(process.env.DATABASE_URL!)

  // Self-heal: add structured recurring-block column. Legacy recurring
  // rows use free-text `days` ("Mon–Fri") and `time_range` ("3:15–4:00 PM")
  // which the booking path has never been able to parse. New rows save
  // day numbers in days_of_week (0=Sun..6=Sat per JS getDay) alongside
  // the existing start_time/end_time columns so the booking path can
  // enforce them. Old rows remain untouched and keep displaying their
  // original text. Sara 2026-12-16.
  try {
    await sql`ALTER TABLE time_blocks ADD COLUMN IF NOT EXISTS days_of_week int[]`
  } catch (bootErr: any) {
    console.error('[time-blocks] schema bootstrap failed (non-fatal):', bootErr?.message)
  }

  const providerRows = await sql`SELECT practice_id FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
  if (!providerRows.length) return res.status(403).json({ error: 'Provider not found' })

  const { provider_id, label, days, time_range, days_of_week, date, start_time, end_time } = req.body

  let row: Record<string, unknown>
  if (date) {
    // Date-specific block (unchanged).
    ;[row] = await sql`
      INSERT INTO time_blocks (provider_id, label, days, time_range, date, start_time, end_time)
      VALUES (${provider_id}::uuid, ${label}, ${days ?? null}, ${time_range ?? null},
              ${date}::date, ${start_time ?? null}, ${end_time ?? null})
      RETURNING *`
  } else if (Array.isArray(days_of_week) && days_of_week.length && start_time && end_time) {
    // New structured recurring block — this is the path all new recurring
    // blocks take once the Availability UI picker ships. The booking
    // path reads these three columns and enforces the window on any
    // matching day-of-week.
    ;[row] = await sql`
      INSERT INTO time_blocks (provider_id, label, days_of_week, start_time, end_time)
      VALUES (${provider_id}::uuid, ${label}, ${days_of_week}::int[], ${start_time}, ${end_time})
      RETURNING *`
  } else {
    // Legacy free-text recurring path — kept so older clients don't
    // break mid-rollout, but the booking path still ignores these.
    ;[row] = await sql`
      INSERT INTO time_blocks (provider_id, label, days, time_range)
      VALUES (${provider_id}::uuid, ${label}, ${days}, ${time_range})
      RETURNING *`
  }
  res.json(row)
}
