// GET  /api/outreach/accounts         list accounts the caller can see
// POST /api/outreach/accounts         create a new account
//
// Access:
//   admin    → sees all accounts for the practice
//   outreach → sees only accounts they own

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import {
  verifyProviderToken,
  getCaller,
  codeFromName,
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

  // ── GET ──────────────────────────────────────────────────────────────────
  if (req.method === 'GET') {
    // Outreach users see only their own accounts.
    // Admins see all accounts for the practice.
    // Each account row includes:
    //   - all account fields
    //   - owner_name (joined from providers)
    //   - last_activity_date (most recent activity)
    //   - next_step_date (most recent next_step_date from activities)
    //   - referred_visit_count (completed appointments linked to this account)
    //   NO patient names or contact details come through here.
    const rows = await sql`
      SELECT
        oa.id,
        oa.name,
        oa.type,
        oa.address,
        oa.city,
        oa.state,
        oa.phone,
        oa.contact_name,
        oa.contact_role,
        oa.status,
        oa.market,
        oa.owner_id,
        oa.referral_code,
        oa.notes,
        oa.created_at,
        oa.updated_at,
        p.name AS owner_name,
        (
          SELECT MAX(a.activity_date)
          FROM outreach_activities a
          WHERE a.account_id = oa.id
        ) AS last_activity_date,
        (
          SELECT a.next_step_date
          FROM outreach_activities a
          WHERE a.account_id = oa.id
            AND a.next_step_date IS NOT NULL
          ORDER BY a.created_at DESC
          LIMIT 1
        ) AS next_step_date,
        (
          SELECT COUNT(*)::int
          FROM appointments ap
          WHERE ap.referral_account_id = oa.id
            AND ap.status = 'done'
        ) AS referred_visit_count
      FROM outreach_accounts oa
      LEFT JOIN providers p ON p.id = oa.owner_id
      WHERE oa.practice_id = ${caller.practice_id}::uuid
        AND (
          ${caller.is_admin} = true
          OR oa.owner_id = ${caller.id}::uuid
        )
      ORDER BY oa.name
    `

    // Auto-upgrade to 'referring' for any account that has completed
    // referred visits but hasn't been marked referring yet.
    const toUpgrade = (rows as any[]).filter(
      (r) => r.referred_visit_count > 0 && r.status !== 'referring'
    )
    if (toUpgrade.length > 0) {
      const ids = toUpgrade.map((r) => r.id)
      await sql`
        UPDATE outreach_accounts
        SET status = 'referring', updated_at = NOW()
        WHERE id = ANY(${ids}::uuid[])
          AND practice_id = ${caller.practice_id}::uuid
      `
      for (const r of rows as any[]) {
        if (ids.includes(r.id)) r.status = 'referring'
      }
    }

    return res.json(rows)
  }

  // ── POST ─────────────────────────────────────────────────────────────────
  if (req.method === 'POST') {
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

    if (!name?.trim()) return res.status(400).json({ error: 'name is required' })
    if (!ACCOUNT_TYPES.includes(type)) return res.status(400).json({ error: 'invalid type' })
    if (status && !ACCOUNT_STATUSES.includes(status)) return res.status(400).json({ error: 'invalid status' })
    if (market && !MARKETS.includes(market)) return res.status(400).json({ error: 'invalid market' })

    // Outreach users can only create accounts assigned to themselves.
    const effectiveOwnerId: string = caller.is_admin && owner_id ? owner_id : caller.id

    // Generate a unique referral code from the name.
    const base = codeFromName(name.trim())
    let code = base
    let attempt = 2
    while (true) {
      const [existing] = await sql`SELECT id FROM outreach_accounts WHERE referral_code = ${code} LIMIT 1`
      if (!existing) break
      code = `${base}${attempt}`
      attempt++
    }

    const [row] = await sql`
      INSERT INTO outreach_accounts
        (practice_id, name, type, address, city, state, phone,
         contact_name, contact_role, status, market, owner_id, referral_code, notes)
      VALUES
        (${caller.practice_id}::uuid, ${name.trim()}, ${type},
         ${address ?? null}, ${city ?? null}, ${state ?? null}, ${phone ?? null},
         ${contact_name ?? null}, ${contact_role ?? null},
         ${status ?? 'not_contacted'}, ${market ?? null},
         ${effectiveOwnerId}::uuid, ${code}, ${notes ?? null})
      RETURNING *
    `
    return res.status(201).json(row)
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
