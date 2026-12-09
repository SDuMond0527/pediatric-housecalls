// Link a completed FamilySetup child to the AI inquiry that invited them.
// POST /api/public/ai-inquiry-link
//   body: { token: string, child_id: string }
//
// No auth — the signup token is the credential. Called by FamilySetup
// right after the parent's child record saves. Validates the token
// belongs to the same practice as the child, updates the inquiry to
// matched status, stamps signup_completed_at, and invalidates the token
// so it can't be reused. Returns { ok: true, inquiry_id } on success.

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const { token, child_id } = (req.body ?? {}) as { token?: string; child_id?: string }
  const t = String(token ?? '').trim()
  const cid = String(child_id ?? '').trim()
  if (!t || t.length < 16) return res.status(400).json({ error: 'token required' })
  if (!cid) return res.status(400).json({ error: 'child_id required' })

  const sql = neon(process.env.DATABASE_URL!)
  const [inquiry] = await sql`
    SELECT id, practice_id, signup_token_expires_at, signup_completed_at
    FROM ai_inquiries
    WHERE signup_token = ${t}
    LIMIT 1`
  if (!inquiry) return res.status(404).json({ error: 'not found' })
  if (inquiry.signup_completed_at) return res.status(409).json({ error: 'already linked' })
  if (inquiry.signup_token_expires_at && new Date(inquiry.signup_token_expires_at as string).getTime() < Date.now()) {
    return res.status(410).json({ error: 'expired' })
  }

  // Child must belong to the same practice as the inquiry — defensive
  // check against someone replaying a token against a child from a
  // different practice.
  const [child] = await sql`
    SELECT id FROM children
    WHERE id = ${cid}::uuid AND practice_id = ${inquiry.practice_id}::uuid
    LIMIT 1`
  if (!child) return res.status(422).json({ error: 'child not in this practice' })

  await sql`
    UPDATE ai_inquiries
    SET child_id = ${cid}::uuid,
        match_status = 'matched',
        signup_completed_at = NOW(),
        signup_token = NULL,
        updated_at = NOW()
    WHERE id = ${inquiry.id}::uuid`

  return res.status(200).json({ ok: true, inquiry_id: inquiry.id })
}
