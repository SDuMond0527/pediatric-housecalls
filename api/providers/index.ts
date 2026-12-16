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
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const { exclude_admin, name, role, is_active, zone, state, names, has_secure_text } = req.query as Record<string, string>

  // Determine if this is a family-portal public query (no auth required)
  const isFamilyQuery =
    (zone && !role && !name && !names) ||
    (state && !role && !name && !names) ||
    (name && !role && !zone && !names) ||
    (role && is_active && zone) ||
    (names && has_secure_text === 'true')

  const sql = neon(process.env.DATABASE_URL!)
  // Bootstrap sees_adults so a fresh environment doesn't 500 on SELECT *.
  // Per feedback_bootstrap_columns_on_every_read_path.md. Sara 2026-12-03.
  try { await sql`ALTER TABLE providers ADD COLUMN IF NOT EXISTS sees_adults boolean NOT NULL DEFAULT false` } catch {}

  let practiceId: string

  if (req.headers.authorization) {
    // Authenticated path: verify token and look up practice_id from providers table
    let sub: string
    try {
      sub = await verifyToken(req.headers.authorization)
    } catch {
      return res.status(401).json({ error: 'Unauthorized' })
    }
    const providerRows = await sql`SELECT practice_id FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
    if (!providerRows.length) return res.status(403).json({ error: 'Provider not found' })
    practiceId = providerRows[0].practice_id as string
  } else if (isFamilyQuery) {
    // Unauthenticated family portal queries: use env-var practice ID
    const envPracticeId = process.env.VITE_PRACTICE_ID
    if (!envPracticeId) return res.status(500).json({ error: 'Practice not configured' })
    practiceId = envPracticeId
  } else {
    // List queries without auth are not allowed
    return res.status(401).json({ error: 'Unauthorized' })
  }

  if (name) {
    const [row] = await sql`SELECT * FROM providers WHERE name = ${name} AND practice_id = ${practiceId}::uuid LIMIT 1`
    if (!row) return res.json(null)
    // Attach weekly availability so family-portal callers (e.g. the
    // CPR booking flow) can render "Melissa typically teaches on
    // Sat / Sun" without needing a separate authenticated call to
    // /api/availability/[id]. Days are 0..6 (Sun..Sat).
    const availability_days = await sql`
      SELECT day_of_week, start_time, end_time
      FROM availability
      WHERE provider_id = ${row.id}::uuid AND is_active = true
      ORDER BY day_of_week
    `
    return res.json({ ...row, availability_days })
  }

  if (role && is_active && zone) {
    const rows = await sql`SELECT * FROM providers WHERE role = ${role} AND is_active = true AND ${zone} = ANY(zones) AND practice_id = ${practiceId}::uuid`
    return res.json(rows)
  }

  if (names && has_secure_text === 'true') {
    const nameList = names.split(',').filter(Boolean)
    const rows = await sql`SELECT name, role, secure_text_number FROM providers WHERE name = ANY(${nameList}::text[]) AND secure_text_number IS NOT NULL AND practice_id = ${practiceId}::uuid`
    return res.json(rows)
  }

  if (zone && !role && !name && !names) {
    // Optional visit_type filter — mirrors the state-branch fix in
    // c794fca. When the caller is loading the in-home provider picker
    // for a specific visit type, exclude anyone whose
    // visit_type_availability for that type is NOT active. Prevents the
    // same Schaefer-class UX trap on the in-home path: provider
    // toggles the visit type off, but their row still shows up in the
    // zone picker, parent picks them, booking POST rejects with the
    // c794fca visit-type gate. Downstream POST still catches it either
    // way — this just hides them from the list up front.
    const visitType = String((req.query.visit_type as string | undefined) ?? '').trim() || null
    const rows = await sql`
      SELECT p.* FROM providers p
      WHERE p.is_active = true
        AND p.role != 'admin'
        AND ${zone} = ANY(p.zones)
        AND p.practice_id = ${practiceId}::uuid
        AND (
          ${visitType}::text IS NULL
          OR EXISTS (
            SELECT 1 FROM visit_type_availability vta
            WHERE vta.provider_id = p.id
              AND vta.visit_type = ${visitType}
              AND vta.is_active = true
          )
        )
      ORDER BY p.name`
    return res.json(rows)
  }

  if (state && !role && !name && !names) {
    // Optional visit_type filter — when the caller is loading providers
    // for a specific visit type (e.g. "Video telemedicine"), exclude
    // anyone whose visit_type_availability row for that type is NOT
    // active. Fixes the 2026-12-16 Schaefer case: her Video telemedicine
    // was toggled off but she still appeared in the parent's provider
    // picker because this query only filtered on is_active + state +
    // role, ignoring the per-provider per-visit-type gate.
    const visitType = String((req.query.visit_type as string | undefined) ?? '').trim() || null
    const rows = await sql`
      SELECT * FROM providers
      WHERE is_active = true
        AND role IN ('MD', 'PNP')
        AND ${state} = ANY(states)
        AND practice_id = ${practiceId}::uuid
        AND (
          ${visitType}::text IS NULL
          OR EXISTS (
            SELECT 1 FROM visit_type_availability vta
            WHERE vta.provider_id = providers.id
              AND vta.visit_type = ${visitType}
              AND vta.is_active = true
          )
        )
      ORDER BY name`
    return res.json(rows)
  }

  let rows: unknown[]
  if (exclude_admin === 'true') {
    rows = await sql`SELECT * FROM providers WHERE role != 'admin' AND practice_id = ${practiceId}::uuid ORDER BY name`
  } else {
    rows = await sql`SELECT * FROM providers WHERE practice_id = ${practiceId}::uuid ORDER BY role, name`
  }
  res.json(rows)
}
