// GET  /api/outreach/activities?account_id=  list activities for an account
// POST /api/outreach/activities               log a new activity
//
// Access:
//   admin    → any account for the practice
//   outreach → only accounts they own

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { verifyProviderToken, getCaller, ACTIVITY_TYPES } from '../_helpers'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  let sub: string
  try {
    sub = await verifyProviderToken(req.headers.authorization)
  } catch {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const sql = neon(process.env.DATABASE_URL!)
  const caller = await getCaller(sql, sub)
  if (!caller) return res.status(403).json({ error: 'Provider not found' })
  if (!caller.is_admin && !caller.is_outreach) return res.status(403).json({ error: 'Forbidden' })

  // ── GET ──────────────────────────────────────────────────────────────────
  if (req.method === 'GET') {
    const accountId = req.query.account_id as string
    if (!accountId) return res.status(400).json({ error: 'account_id is required' })

    // Verify the caller can see this account.
    const [account] = await sql`
      SELECT id, owner_id FROM outreach_accounts
      WHERE id = ${accountId}::uuid AND practice_id = ${caller.practice_id}::uuid
      LIMIT 1
    `
    if (!account) return res.status(404).json({ error: 'Account not found' })
    if (!caller.is_admin && account.owner_id !== caller.id) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    const rows = await sql`
      SELECT
        a.id,
        a.activity_date,
        a.type,
        a.contact_person,
        a.note,
        a.next_step_date,
        a.created_at,
        p.name AS logged_by_name
      FROM outreach_activities a
      LEFT JOIN providers p ON p.id = a.logged_by
      WHERE a.account_id = ${accountId}::uuid
      ORDER BY a.activity_date DESC, a.created_at DESC
    `
    return res.json(rows)
  }

  // ── POST ─────────────────────────────────────────────────────────────────
  if (req.method === 'POST') {
    const { account_id, activity_date, type, contact_person, note, next_step_date } = req.body ?? {}

    if (!account_id) return res.status(400).json({ error: 'account_id is required' })
    if (!ACTIVITY_TYPES.includes(type)) return res.status(400).json({ error: 'invalid type' })

    // Verify the caller owns this account (outreach) or is admin.
    const [account] = await sql`
      SELECT id, owner_id FROM outreach_accounts
      WHERE id = ${account_id}::uuid AND practice_id = ${caller.practice_id}::uuid
      LIMIT 1
    `
    if (!account) return res.status(404).json({ error: 'Account not found' })
    if (!caller.is_admin && account.owner_id !== caller.id) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    const [row] = await sql`
      INSERT INTO outreach_activities
        (practice_id, account_id, activity_date, type, contact_person, note, next_step_date, logged_by)
      VALUES
        (${caller.practice_id}::uuid, ${account_id}::uuid,
         ${activity_date ?? null}::date,
         ${type},
         ${contact_person ?? null},
         ${note ?? null},
         ${next_step_date ?? null}::date,
         ${caller.id}::uuid)
      RETURNING *
    `

    // Bump updated_at on the account so list ordering reflects recent activity.
    await sql`
      UPDATE outreach_accounts SET updated_at = NOW()
      WHERE id = ${account_id}::uuid
    `

    return res.status(201).json(row)
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
