// GET /api/outreach/scorecard?from=YYYY-MM-DD&to=YYYY-MM-DD&market=...&owner_id=...
//
// Returns aggregated outreach metrics. No patient names or details are returned —
// only counts and account-level metadata.
//
// Access:
//   admin    → sees all accounts for the practice
//   outreach → sees only accounts they own

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { verifyProviderToken, getCaller } from './_helpers'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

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

  const { from, to, market, owner_id } = req.query as Record<string, string>

  // Outreach users are always scoped to their own accounts.
  const effectiveOwnerId = caller.is_admin ? (owner_id ?? null) : caller.id

  // ── Accounts with at least one activity in the date range ─────────────────
  const [{ accounts_visited }] = await sql`
    SELECT COUNT(DISTINCT oa.id)::int AS accounts_visited
    FROM outreach_accounts oa
    JOIN outreach_activities act ON act.account_id = oa.id
    WHERE oa.practice_id = ${caller.practice_id}::uuid
      AND (${effectiveOwnerId}::uuid IS NULL OR oa.owner_id = ${effectiveOwnerId}::uuid)
      AND (${market ?? null} IS NULL OR oa.market = ${market ?? null})
      AND (${from ?? null}::date IS NULL OR act.activity_date >= ${from ?? null}::date)
      AND (${to ?? null}::date   IS NULL OR act.activity_date <= ${to ?? null}::date)
  `

  // ── Accounts with at least one completed referred visit in the date range ──
  const [{ accounts_referring }] = await sql`
    SELECT COUNT(DISTINCT oa.id)::int AS accounts_referring
    FROM outreach_accounts oa
    JOIN appointments ap ON ap.referral_account_id = oa.id
    WHERE oa.practice_id = ${caller.practice_id}::uuid
      AND ap.status = 'done'
      AND (${effectiveOwnerId}::uuid IS NULL OR oa.owner_id = ${effectiveOwnerId}::uuid)
      AND (${market ?? null} IS NULL OR oa.market = ${market ?? null})
      AND (${from ?? null}::date IS NULL OR ap.scheduled_date >= ${from ?? null}::date)
      AND (${to ?? null}::date   IS NULL OR ap.scheduled_date <= ${to ?? null}::date)
  `

  // ── Total completed visits from referrals in the date range ───────────────
  const [{ referred_visits }] = await sql`
    SELECT COUNT(*)::int AS referred_visits
    FROM appointments ap
    JOIN outreach_accounts oa ON oa.id = ap.referral_account_id
    WHERE oa.practice_id = ${caller.practice_id}::uuid
      AND ap.status = 'done'
      AND (${effectiveOwnerId}::uuid IS NULL OR oa.owner_id = ${effectiveOwnerId}::uuid)
      AND (${market ?? null} IS NULL OR oa.market = ${market ?? null})
      AND (${from ?? null}::date IS NULL OR ap.scheduled_date >= ${from ?? null}::date)
      AND (${to ?? null}::date   IS NULL OR ap.scheduled_date <= ${to ?? null}::date)
  `

  // ── Turned-away requests in the date range, broken down by reason ─────────
  const turned_away_rows = await sql`
    SELECT reason, COUNT(*)::int AS count
    FROM turned_away_requests
    WHERE practice_id = ${caller.practice_id}::uuid
      AND (${market ?? null} IS NULL OR market = ${market ?? null})
      AND (${from ?? null}::date IS NULL OR request_date >= ${from ?? null}::date)
      AND (${to ?? null}::date   IS NULL OR request_date <= ${to ?? null}::date)
    GROUP BY reason
  `
  const turned_away_total = (turned_away_rows as any[]).reduce((s, r) => s + r.count, 0)

  // ── Account table: status, last activity, next step, referred visits ───────
  // Accounts whose next_step_date has already passed come first.
  const accounts = await sql`
    SELECT
      oa.id,
      oa.name,
      oa.type,
      oa.status,
      oa.market,
      oa.referral_code,
      oa.owner_id,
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
          AND (${from ?? null}::date IS NULL OR ap.scheduled_date >= ${from ?? null}::date)
          AND (${to ?? null}::date   IS NULL OR ap.scheduled_date <= ${to ?? null}::date)
      ) AS referred_visit_count
    FROM outreach_accounts oa
    LEFT JOIN providers p ON p.id = oa.owner_id
    WHERE oa.practice_id = ${caller.practice_id}::uuid
      AND (${effectiveOwnerId}::uuid IS NULL OR oa.owner_id = ${effectiveOwnerId}::uuid)
      AND (${market ?? null} IS NULL OR oa.market = ${market ?? null})
    ORDER BY
      -- Overdue next-step dates float to the top
      CASE WHEN (
        SELECT a.next_step_date
        FROM outreach_activities a
        WHERE a.account_id = oa.id AND a.next_step_date IS NOT NULL
        ORDER BY a.created_at DESC LIMIT 1
      ) < CURRENT_DATE THEN 0 ELSE 1 END,
      oa.name
  `

  return res.json({
    accounts_visited,
    accounts_referring,
    referred_visits,
    turned_away_total,
    turned_away_by_reason: turned_away_rows,
    accounts,
  })
}
