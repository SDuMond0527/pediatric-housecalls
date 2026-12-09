// Public prefill lookup for the AI-inquiry → signup magic link.
// GET /api/public/ai-inquiry-prefill?token=<signup_token>
//
// No auth — the token itself is the credential. Returns ONLY the fields
// the parent already typed on the public /ai-inquiry page (plus the
// practice name for display). If the token is unknown, expired, or the
// signup has already been completed, returns 404 so the client falls
// back to a blank FamilySetup form instead of leaking "that token is
// stale" vs "that token never existed."

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const token = String(req.query.token ?? '').trim()
  if (!token || token.length < 16) return res.status(400).json({ error: 'token required' })

  const sql = neon(process.env.DATABASE_URL!)
  const [row] = await sql`
    SELECT ai.parent_name, ai.parent_phone,
           ai.child_first_name_input, ai.child_last_name_input, ai.child_dob_input,
           ai.signup_token_expires_at, ai.signup_completed_at,
           p.name AS practice_name
    FROM ai_inquiries ai
    JOIN practices p ON p.id = ai.practice_id
    WHERE ai.signup_token = ${token}
    LIMIT 1`
  if (!row) return res.status(404).json({ error: 'not found' })
  if (row.signup_completed_at) return res.status(404).json({ error: 'already completed' })
  if (row.signup_token_expires_at && new Date(row.signup_token_expires_at as string).getTime() < Date.now()) {
    return res.status(404).json({ error: 'expired' })
  }

  return res.status(200).json({
    parent_name:        row.parent_name,
    parent_phone:       row.parent_phone,
    child_first_name:   row.child_first_name_input,
    child_last_name:    row.child_last_name_input,
    child_dob:          row.child_dob_input,
    practice_name:      row.practice_name,
  })
}
