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

  try {
    const sub = await verifyToken(req.headers.authorization)
    const sql = neon(process.env.DATABASE_URL!)

    const [provider] = await sql`SELECT id, is_admin, practice_id FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
    if (!provider) return res.status(403).json({ error: 'Provider not found' })
    if (!provider.is_admin) return res.status(403).json({ error: 'Admin access required' })

    const { status } = req.query as { status?: string }

    // Idempotent bootstrap — this endpoint's SELECT references six
    // claims columns that other endpoints (ERA webhook, ERA cron,
    // mark-denial-handled) create on first use. If none of those have
    // fired yet on this environment, the SELECT 500s with "column X
    // does not exist". Bootstrap every referenced column here so this
    // endpoint stands on its own. Sara 2026-09-17.
    try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS denial_handled_at timestamptz` } catch {}
    try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS denial_handled_by_name text` } catch {}
    try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS denial_handling_notes text` } catch {}
    try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS denial_codes jsonb` } catch {}
    try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS remark_codes jsonb` } catch {}

    const rows = await sql`
      SELECT
        ps.id,
        ps.status,
        ps.patient_email,
        ps.patient_phone,
        ps.family_email,
        ps.family_phone,
        ps.cpt_codes,
        ps.visit_type,
        ps.provider_name,
        COALESCE(NULLIF(ps.total_amount_due_text, ''), ps.total_amount_due::text) AS total_amount_due,
        ps.amount_billed,
        ps.insurance_payment,
        ps.square_payment_link_url AS square_payment_url,
        ps.sent_at,
        ps.paid_at,
        ps.paid_amount_cents,
        ps.created_at,
        ps.claim_id,
        c.stedi_claim_id,
        c.payer_name,
        c.child_id,
        c.denial_codes,
        c.remark_codes,
        c.denial_handled_at,
        c.denial_handled_by_name,
        c.denial_handling_notes,
        c.era_received_at,
        (c.stedi_response IS NOT NULL AND c.stedi_response->'claimReference'->>'correlationId' IS NOT NULL) AS has_1500_pdf,
        ch.chart_number,
        COALESCE(ps.patient_first_name, c.patient_first_name, ch.first_name) AS patient_first_name,
        COALESCE(ps.patient_last_name,  c.patient_last_name,  ch.last_name)  AS patient_last_name,
        COALESCE(ps.patient_dob::text,  c.patient_dob::text)                 AS patient_dob,
        COALESCE(ps.date_of_service::text, c.service_date::text)             AS service_date,
        NULLIF(TRIM(
          COALESCE(ps.patient_first_name, c.patient_first_name, ch.first_name, '') || ' ' ||
          COALESCE(ps.patient_last_name,  c.patient_last_name,  ch.last_name,  '')
        ), '') AS patient_name
      FROM patient_statements ps
      LEFT JOIN claims c ON c.id = ps.claim_id
      LEFT JOIN children ch ON ch.id = COALESCE(c.child_id, (SELECT child_id FROM appointments WHERE id = c.appointment_id LIMIT 1))
      WHERE ps.practice_id = ${provider.practice_id}::uuid
        AND (${status ?? null}::text IS NULL OR ps.status = ${status ?? null})
        -- Hide every voided statement from the All / Draft / Sent / Paid /
        -- Unpaid tabs — a voided row would double-count totals and clutter
        -- the view. Sara 2026-10-07 (Mackenzie Twigg case). Previously
        -- this filtered only on status='written_off', which missed voids
        -- that keep status='draft' (rework stale drafts, race-dup losers,
        -- etc.) — Kelly Doyle Clm171 2026-12-02 stayed visible as "draft"
        -- after being voided. Written-off tab explicitly bypasses so Pam
        -- can still see her written-off history.
        AND (${status ?? null}::text = 'written_off' OR ps.voided_at IS NULL)
      -- Order by most recent activity: sent_at if present, else paid_at
      -- (autopaid rows never had a sent event), else created_at (drafts).
      -- Every row gets a non-null sort key, so the All tab stays
      -- consistently ordered across mixed statuses. The Sent/Unpaid tab
      -- inherits newest-sent-at-top for free. Sara 2026-10-06.
      ORDER BY COALESCE(ps.sent_at, ps.paid_at, ps.created_at) DESC
      LIMIT 500
    `

    return res.status(200).json(rows)
  } catch (e: any) {
    console.error('patient-statements/all error:', e)
    return res.status(500).json({ error: e.message ?? 'Internal server error' })
  }
}
