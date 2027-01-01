// GET   /api/outreach/accounts/:id    get one account
// PATCH /api/outreach/accounts/:id    update an account
//
// Access:
//   admin    → any account for the practice
//   outreach → only accounts they own; cannot change owner_id

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import {
  verifyProviderToken,
  getCaller,
  ACCOUNT_TYPES,
  ACCOUNT_STATUSES,
  MARKETS,
} from '../_helpers'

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

  const id = req.query.id as string

  // Fetch account and check ownership before doing anything.
  const [account] = await sql`
    SELECT * FROM outreach_accounts
    WHERE id = ${id}::uuid AND practice_id = ${caller.practice_id}::uuid
    LIMIT 1
  `
  if (!account) return res.status(404).json({ error: 'Not found' })
  if (!caller.is_admin && account.owner_id !== caller.id) {
    return res.status(403).json({ error: 'Forbidden' })
  }

  // ── GET ──────────────────────────────────────────────────────────────────
  if (req.method === 'GET') {
    // Return account + activities + visit count.
    // Outreach users: visit count only, no patient names.
    const activities = await sql`
      SELECT
        oa.id,
        oa.activity_date,
        oa.type,
        oa.contact_person,
        oa.note,
        oa.next_step_date,
        oa.created_at,
        p.name AS logged_by_name
      FROM outreach_activities oa
      LEFT JOIN providers p ON p.id = oa.logged_by
      WHERE oa.account_id = ${id}::uuid
      ORDER BY oa.activity_date DESC, oa.created_at DESC
    `

    const [{ count }] = await sql`
      SELECT COUNT(*)::int AS count
      FROM appointments
      WHERE referral_account_id = ${id}::uuid AND status = 'done'
    `

    return res.json({ ...account, activities, referred_visit_count: count })
  }

  // ── PATCH ─────────────────────────────────────────────────────────────────
  if (req.method === 'PATCH') {
    const {
      name,
      type,
      address,
      city,
      state,
      phone,
      contact_name,
      contact_role,
      status,
      market,
      owner_id,
      notes,
    } = req.body ?? {}

    if (type !== undefined && !ACCOUNT_TYPES.includes(type))
      return res.status(400).json({ error: 'invalid type' })
    if (status !== undefined && !ACCOUNT_STATUSES.includes(status))
      return res.status(400).json({ error: 'invalid status' })
    if (market !== undefined && market !== null && !MARKETS.includes(market))
      return res.status(400).json({ error: 'invalid market' })

    // Outreach users cannot reassign account ownership.
    if (!caller.is_admin && owner_id !== undefined) {
      return res.status(403).json({ error: 'Only admins can change account ownership' })
    }

    const [updated] = await sql`
      UPDATE outreach_accounts SET
        name           = COALESCE(${name ?? null},         name),
        type           = COALESCE(${type ?? null},         type),
        address        = COALESCE(${address ?? null},      address),
        city           = COALESCE(${city ?? null},         city),
        state          = COALESCE(${state ?? null},        state),
        phone          = COALESCE(${phone ?? null},        phone),
        contact_name   = COALESCE(${contact_name ?? null}, contact_name),
        contact_role   = COALESCE(${contact_role ?? null}, contact_role),
        status         = COALESCE(${status ?? null},       status),
        market         = COALESCE(${market ?? null},       market),
        owner_id       = COALESCE(${(caller.is_admin && owner_id) ? owner_id : null}::uuid, owner_id),
        notes          = COALESCE(${notes ?? null},        notes),
        updated_at     = NOW()
      WHERE id = ${id}::uuid AND practice_id = ${caller.practice_id}::uuid
      RETURNING *
    `
    return res.json(updated)
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
