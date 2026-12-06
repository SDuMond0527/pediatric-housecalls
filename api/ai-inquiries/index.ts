// AI inquiry inbox — Phase 1A. Sara 2026-12-06.
//
// Parents submit via the public /ai-inquiry page (open link). Providers
// in the admin inbox at /admin/ai-inbox see the list, claim entries,
// and (Phase 1B) get SMS/email alerts.
//
// POST /api/ai-inquiries  (public — no auth, practice from env)
//   body: { parent_name, parent_phone, child_first_name, child_last_name,
//           child_dob, inquiry_text }
//   → { ok: true, id, matched: true|false }
//
// GET /api/ai-inquiries   (admin auth)
//   query: ?status=open|claimed|resolved (optional)
//   → array of inquiry rows + matched child info

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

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

async function bootstrap(sql: any) {
  // Bootstrap table + column on every read/write — per the "bootstrap on
  // every read path" rule. Idempotent after first run.
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS ai_inquiries (
        id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        practice_id              uuid NOT NULL,
        parent_name              text NOT NULL,
        parent_phone             text NOT NULL,
        parent_phone_digits      text NOT NULL,
        child_first_name_input   text NOT NULL,
        child_last_name_input    text NOT NULL,
        child_dob_input          date NOT NULL,
        inquiry_text             text NOT NULL,
        child_id                 uuid,
        match_status             text NOT NULL DEFAULT 'unmatched',
        claimed_at               timestamptz,
        claimed_by_provider_id   uuid,
        claimed_by_name          text,
        resolved_at              timestamptz,
        resolved_by_provider_id  uuid,
        resolved_by_name         text,
        resolution_note          text,
        created_at               timestamptz NOT NULL DEFAULT NOW(),
        updated_at               timestamptz NOT NULL DEFAULT NOW()
      )
    `
  } catch {}
  try { await sql`CREATE INDEX IF NOT EXISTS ai_inquiries_practice_idx ON ai_inquiries(practice_id)` } catch {}
  try { await sql`CREATE INDEX IF NOT EXISTS ai_inquiries_created_idx ON ai_inquiries(created_at DESC)` } catch {}
  try { await sql`CREATE INDEX IF NOT EXISTS ai_inquiries_child_idx ON ai_inquiries(child_id)` } catch {}
  try { await sql`ALTER TABLE providers ADD COLUMN IF NOT EXISTS ai_inbox_on_duty boolean NOT NULL DEFAULT false` } catch {}
}

function normalizePhone(raw: string): string {
  return String(raw ?? '').replace(/\D/g, '')
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const sql = neon(process.env.DATABASE_URL!)
  await bootstrap(sql)

  if (req.method === 'POST') {
    // Public submit — practice from env.
    const practiceId = process.env.VITE_PRACTICE_ID
    if (!practiceId) return res.status(500).json({ error: 'Practice not configured' })

    const { parent_name, parent_phone, child_first_name, child_last_name, child_dob, inquiry_text } = req.body ?? {}

    const fn = String(child_first_name ?? '').trim()
    const ln = String(child_last_name ?? '').trim()
    const pn = String(parent_name ?? '').trim()
    const pp = String(parent_phone ?? '').trim()
    const dob = String(child_dob ?? '').trim()
    const txt = String(inquiry_text ?? '').trim()

    if (!pn)  return res.status(400).json({ error: 'Your name is required.' })
    if (!pp)  return res.status(400).json({ error: 'Your phone number is required.' })
    if (!fn)  return res.status(400).json({ error: "Child's first name is required." })
    if (!ln)  return res.status(400).json({ error: "Child's last name is required." })
    if (!dob) return res.status(400).json({ error: "Child's date of birth is required." })
    if (!txt) return res.status(400).json({ error: 'Please paste the AI chat content.' })

    const phoneDigits = normalizePhone(pp)
    if (phoneDigits.length !== 10) return res.status(400).json({ error: 'Please enter a valid 10-digit phone number.' })

    // Chart match: first_name + last_name + dob + parent phone. Matches
    // when all four line up. If more than one child matches (shared DOB,
    // shared phone — rare but twins are a thing), leave child_id null
    // and flag match_status='ambiguous' so a provider disambiguates.
    let matchedChildId: string | null = null
    let matchStatus = 'unmatched'
    try {
      const matches = await sql`
        SELECT c.id
        FROM children c
        LEFT JOIN family_profiles fp ON fp.id = c.family_id
        WHERE c.practice_id = ${practiceId}::uuid
          AND LOWER(TRIM(c.first_name)) = LOWER(${fn})
          AND LOWER(TRIM(c.last_name))  = LOWER(${ln})
          AND c.date_of_birth = ${dob}::date
          AND (
            regexp_replace(COALESCE(c.parent_phone, ''), '\\D', '', 'g') = ${phoneDigits}
            OR regexp_replace(COALESCE(fp.phone, ''), '\\D', '', 'g') = ${phoneDigits}
          )
          AND (c.is_archived IS NULL OR c.is_archived = false)
        LIMIT 5
      `
      if (matches.length === 1) {
        matchedChildId = matches[0].id as string
        matchStatus = 'matched'
      } else if (matches.length > 1) {
        matchStatus = 'ambiguous'
      }
    } catch (matchErr: any) {
      console.error('[ai-inquiries POST] chart match failed (non-fatal):', matchErr?.message)
    }

    const [row] = await sql`
      INSERT INTO ai_inquiries (
        practice_id, parent_name, parent_phone, parent_phone_digits,
        child_first_name_input, child_last_name_input, child_dob_input,
        inquiry_text, child_id, match_status
      ) VALUES (
        ${practiceId}::uuid, ${pn}, ${pp}, ${phoneDigits},
        ${fn}, ${ln}, ${dob}::date,
        ${txt}, ${matchedChildId}, ${matchStatus}
      )
      RETURNING id
    `
    return res.status(201).json({ ok: true, id: row.id, matched: matchStatus === 'matched' })
  }

  if (req.method === 'GET') {
    // Admin list — auth required.
    let sub: string
    try { sub = await verifyToken(req.headers.authorization) }
    catch { return res.status(401).json({ error: 'Unauthorized' }) }

    const [provider] = await sql`SELECT practice_id, role FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
    if (!provider) return res.status(403).json({ error: 'Provider not found' })
    const practiceId = provider.practice_id as string

    // Visibility: MDs, PNPs, and admins. RNs/CMAs blocked.
    const role = String(provider.role ?? '')
    if (!['MD', 'PNP', 'admin'].includes(role)) {
      return res.status(403).json({ error: 'Not permitted' })
    }

    const status = String(req.query.status ?? 'open')
    const statusFilterSql =
      status === 'open'     ? sql`AND ai.resolved_at IS NULL AND ai.claimed_at IS NULL` :
      status === 'claimed'  ? sql`AND ai.claimed_at IS NOT NULL AND ai.resolved_at IS NULL` :
      status === 'resolved' ? sql`AND ai.resolved_at IS NOT NULL` :
      status === 'all'      ? sql`` :
      sql`AND ai.resolved_at IS NULL AND ai.claimed_at IS NULL`

    // Count-only mode — used by the sidebar badge driver.
    if (String(req.query.count ?? '') === '1') {
      const [row] = await sql`
        SELECT COUNT(*)::int AS n
        FROM ai_inquiries ai
        WHERE ai.practice_id = ${practiceId}::uuid
          AND ai.resolved_at IS NULL
          AND ai.claimed_at IS NULL
      `
      return res.status(200).json({ count: row?.n ?? 0 })
    }

    const rows = await sql`
      SELECT ai.id, ai.parent_name, ai.parent_phone, ai.inquiry_text,
             ai.child_first_name_input, ai.child_last_name_input, ai.child_dob_input,
             ai.child_id, ai.match_status,
             ai.claimed_at, ai.claimed_by_provider_id, ai.claimed_by_name,
             ai.resolved_at, ai.resolved_by_name, ai.resolution_note,
             ai.created_at,
             c.first_name AS matched_first_name, c.last_name AS matched_last_name,
             c.chart_number AS matched_chart_number
      FROM ai_inquiries ai
      LEFT JOIN children c ON c.id = ai.child_id
      WHERE ai.practice_id = ${practiceId}::uuid
      ${statusFilterSql}
      ORDER BY ai.created_at DESC
      LIMIT 200
    `
    return res.status(200).json(rows)
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
