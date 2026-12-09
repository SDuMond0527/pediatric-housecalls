// AI inquiry actions — claim, resolve, and send signup link.
// PATCH /api/ai-inquiries/[id]
//   body: { action: 'claim' | 'unclaim' | 'resolve' | 'send_signup_link',
//           resolution_note? }
//
// Visibility rule mirrors the list endpoint: MD / PNP / admin only.
// send_signup_link texts the parent a magic URL to /family/signup?inq=TOKEN
// so a brand-new parent can complete the full intake themselves instead of
// the provider typing a skeleton chart. Parent clicks link → signs up →
// FamilySetup prefills from the token → on save the server links the
// completed child record back to this inquiry.

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { randomBytes } from 'crypto'

const TWILIO_SID        = process.env.TWILIO_ACCOUNT_SID || ''
const TWILIO_API_KEY    = process.env.TWILIO_API_KEY_SID || ''
const TWILIO_API_SECRET = process.env.TWILIO_API_KEY_SECRET || ''
const TWILIO_FROM       = process.env.TWILIO_FROM_NUMBER || ''

async function sendSMS(to: string, body: string) {
  if (!TWILIO_SID || !TWILIO_API_KEY || !to) return
  const formData = new URLSearchParams({ From: TWILIO_FROM, To: to, Body: body })
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${TWILIO_API_KEY}:${TWILIO_API_SECRET}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formData,
  })
  if (!res.ok) throw new Error(`sms failed: ${await res.text()}`)
}

// Keep SMS body generic — no PHI per feedback_no_phi_in_sms.md. The URL
// itself only carries an opaque token; patient info only materializes
// after the parent lands on the authenticated signup flow.
function buildSignupSmsBody(practiceName: string, url: string): string {
  return `${practiceName}: a provider just sent you a secure link to finish signing up. Open: ${url}\n\nLink expires in 7 days.`
}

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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'PATCH') return res.status(405).json({ error: 'Method not allowed' })

  let sub: string
  try { sub = await verifyToken(req.headers.authorization) }
  catch { return res.status(401).json({ error: 'Unauthorized' }) }

  const sql = neon(process.env.DATABASE_URL!)
  // Schema self-heal — add signup-link columns if they don't exist yet so
  // this endpoint can run before any explicit migration is applied.
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_token text` } catch {}
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_token_expires_at timestamptz` } catch {}
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_link_sent_at timestamptz` } catch {}
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_completed_at timestamptz` } catch {}
  try { await sql`CREATE UNIQUE INDEX IF NOT EXISTS ai_inquiries_signup_token_idx ON ai_inquiries(signup_token) WHERE signup_token IS NOT NULL` } catch {}

  const [provider] = await sql`SELECT id, practice_id, role, name FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
  if (!provider) return res.status(403).json({ error: 'Provider not found' })

  const role = String(provider.role ?? '')
  if (!['MD', 'PNP', 'admin'].includes(role)) {
    return res.status(403).json({ error: 'Not permitted' })
  }

  const inquiryId = req.query.id as string
  if (!inquiryId) return res.status(400).json({ error: 'id required' })

  const { action, resolution_note } = req.body ?? {}

  const [existing] = await sql`
    SELECT id, claimed_by_provider_id, resolved_at FROM ai_inquiries
    WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid LIMIT 1
  `
  if (!existing) return res.status(404).json({ error: 'Inquiry not found' })

  if (action === 'claim') {
    // String-compare both sides to defend against any UUID type-widening
    // the driver might do on one side vs the other. The earlier strict
    // !== check was firing a false 409 on unclaimed rows — logging the
    // raw values in case it happens again so we can see exactly what
    // the driver returned.
    const existingClaimer = existing.claimed_by_provider_id == null ? null : String(existing.claimed_by_provider_id)
    const me = String(provider.id)
    if (existingClaimer && existingClaimer !== me) {
      console.error('[ai-inquiries claim] rejecting as already claimed', {
        inquiryId,
        existingClaimer,
        me,
        claimedByName: (existing as any).claimed_by_name,
      })
      return res.status(409).json({ error: 'Already claimed by another provider. Refresh to see the latest.' })
    }
    const [row] = await sql`
      UPDATE ai_inquiries
      SET claimed_at = NOW(),
          claimed_by_provider_id = ${provider.id}::uuid,
          claimed_by_name = ${provider.name},
          updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *
    `
    return res.status(200).json(row)
  }

  if (action === 'unclaim') {
    if (existing.claimed_by_provider_id !== provider.id) {
      return res.status(403).json({ error: 'Only the provider who claimed it can release it.' })
    }
    const [row] = await sql`
      UPDATE ai_inquiries
      SET claimed_at = NULL, claimed_by_provider_id = NULL, claimed_by_name = NULL, updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *
    `
    return res.status(200).json(row)
  }

  if (action === 'resolve') {
    const note = String(resolution_note ?? '').trim() || null
    const [row] = await sql`
      UPDATE ai_inquiries
      SET resolved_at = NOW(),
          resolved_by_provider_id = ${provider.id}::uuid,
          resolved_by_name = ${provider.name},
          resolution_note = ${note},
          -- Auto-claim on resolve so the trail shows who handled it even
          -- if they never explicitly clicked Claim first.
          claimed_at = COALESCE(claimed_at, NOW()),
          claimed_by_provider_id = COALESCE(claimed_by_provider_id, ${provider.id}::uuid),
          claimed_by_name = COALESCE(claimed_by_name, ${provider.name}),
          updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *
    `
    return res.status(200).json(row)
  }

  if (action === 'send_signup_link') {
    // Load the phone + practice name we need to text + build the SMS body.
    const [full] = await sql`
      SELECT ai.parent_phone, ai.signup_token, ai.signup_token_expires_at,
             p.name AS practice_name
      FROM ai_inquiries ai
      JOIN practices p ON p.id = ai.practice_id
      WHERE ai.id = ${inquiryId}::uuid AND ai.practice_id = ${provider.practice_id}::uuid
      LIMIT 1`
    if (!full) return res.status(404).json({ error: 'Inquiry not found' })
    const phone = String(full.parent_phone ?? '').trim()
    if (!phone) return res.status(422).json({ error: 'No parent phone on this inquiry — cannot text.' })

    // Reuse an existing non-expired token when present so a re-send doesn't
    // invalidate a link the parent might have open on another device.
    const now = Date.now()
    const existingExpiry = full.signup_token_expires_at ? new Date(full.signup_token_expires_at as string).getTime() : 0
    const existingToken = String(full.signup_token ?? '')
    const token = (existingToken && existingExpiry > now) ? existingToken : randomBytes(24).toString('hex')
    const expiresAt = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString()

    // Host comes from the request so this works in preview + prod without
    // a hardcoded domain. HTTPS is always safe here (Vercel terminates TLS).
    const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || 'phc-team.com'
    const url = `https://${host}/family/signup?inq=${token}`

    try {
      await sendSMS(phone, buildSignupSmsBody(String(full.practice_name ?? 'Your practice'), url))
    } catch (e: any) {
      return res.status(502).json({ error: `Could not send text: ${e?.message ?? 'unknown error'}` })
    }

    const [row] = await sql`
      UPDATE ai_inquiries
      SET signup_token = ${token},
          signup_token_expires_at = ${expiresAt}::timestamptz,
          signup_link_sent_at = NOW(),
          updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *`
    return res.status(200).json(row)
  }

  return res.status(400).json({ error: 'Unknown action' })
}
