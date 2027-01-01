// GET  /api/outreach/turned-away      list turned-away requests
// POST /api/outreach/turned-away      record a turned-away request
//
// Access:
//   admin    → sees all for the practice
//   outreach → sees all (turned-away requests are practice-wide; no patient data)

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { verifyProviderToken, getCaller, TURNED_AWAY_REASONS, MARKETS } from './_helpers'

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
    const { from, to, market } = req.query as Record<string, string>

    const rows = await sql`
      SELECT
        t.id,
        t.request_date,
        t.market,
        t.reason,
        t.notes,
        t.created_at,
        t.referral_account_id,
        oa.name AS referral_account_name,
        p.name  AS logged_by_name
      FROM turned_away_requests t
      LEFT JOIN outreach_accounts oa ON oa.id = t.referral_account_id
      LEFT JOIN providers p ON p.id = t.logged_by
      WHERE t.practice_id = ${caller.practice_id}::uuid
        AND (${from ?? null}::date IS NULL OR t.request_date >= ${from ?? null}::date)
        AND (${to ?? null}::date   IS NULL OR t.request_date <= ${to ?? null}::date)
        AND (${market ?? null}     IS NULL OR t.market = ${market ?? null})
      ORDER BY t.request_date DESC, t.created_at DESC
    `
    return res.json(rows)
  }

  // ── POST ─────────────────────────────────────────────────────────────────
  if (req.method === 'POST') {
    const { request_date, market, referral_account_id, reason, notes } = req.body ?? {}

    if (!TURNED_AWAY_REASONS.includes(reason)) return res.status(400).json({ error: 'invalid reason' })
    if (market && !MARKETS.includes(market)) return res.status(400).json({ error: 'invalid market' })

    // If a referral_account_id is given, verify it belongs to this practice.
    if (referral_account_id) {
      const [acct] = await sql`
        SELECT id FROM outreach_accounts
        WHERE id = ${referral_account_id}::uuid AND practice_id = ${caller.practice_id}::uuid
        LIMIT 1
      `
      if (!acct) return res.status(400).json({ error: 'Referral account not found' })
    }

    const [row] = await sql`
      INSERT INTO turned_away_requests
        (practice_id, request_date, market, referral_account_id, reason, notes, logged_by)
      VALUES
        (${caller.practice_id}::uuid,
         ${request_date ?? null}::date,
         ${market ?? null},
         ${referral_account_id ?? null}::uuid,
         ${reason},
         ${notes ?? null},
         ${caller.id}::uuid)
      RETURNING *
    `
    return res.status(201).json(row)
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
