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

// ── Inline send helpers (duplicated from api/notifications.ts because
// Vercel disallows api/lib shared imports). Keep in sync if the
// notifications.ts versions change signature.
const RESEND_API_KEY    = process.env.RESEND_API_KEY || ''
const FROM_EMAIL        = process.env.FROM_EMAIL || 'billing@phcbooking.com'
const TWILIO_SID        = process.env.TWILIO_ACCOUNT_SID || ''
const TWILIO_API_KEY    = process.env.TWILIO_API_KEY_SID || ''
const TWILIO_API_SECRET = process.env.TWILIO_API_KEY_SECRET || ''
const TWILIO_FROM       = process.env.TWILIO_FROM_NUMBER || ''
const PORTAL_URL        = process.env.PORTAL_URL || 'https://phc-team.com'

async function sendEmail(to: string, subject: string, html: string, fromName = 'Pediatric Housecalls') {
  if (!RESEND_API_KEY || RESEND_API_KEY === 'PLACEHOLDER' || !to) return
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: `${fromName} <${FROM_EMAIL}>`, to, subject, html }),
  })
  if (!res.ok) throw new Error(`email failed: ${await res.text()}`)
}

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
  // Opt-in flag for admin-role staff who want to receive the AI inquiry
  // fanout even though they don't carry a clinical caseload. Sara + Pam
  // flip this to true; other admins (e.g. billers) stay false by default.
  // MDs / PNPs get the fanout unconditionally and ignore this column.
  // Sara 2026-12-09.
  try { await sql`ALTER TABLE providers ADD COLUMN IF NOT EXISTS ai_inbox_always_notify boolean NOT NULL DEFAULT false` } catch {}
  // Signup-link columns — added 2026-12-09 so providers can text a new
  // parent a magic link to FamilySetup instead of hand-building a chart.
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_token text` } catch {}
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_token_expires_at timestamptz` } catch {}
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_link_sent_at timestamptz` } catch {}
  try { await sql`ALTER TABLE ai_inquiries ADD COLUMN IF NOT EXISTS signup_completed_at timestamptz` } catch {}
  try { await sql`CREATE UNIQUE INDEX IF NOT EXISTS ai_inquiries_signup_token_idx ON ai_inquiries(signup_token) WHERE signup_token IS NOT NULL` } catch {}
}

function normalizePhone(raw: string): string {
  return String(raw ?? '').replace(/\D/g, '')
}

// Returns the current time as 'HH:MM:SS' in the practice's local time
// zone. Visit-type start/end times are stored as TIME columns which
// Postgres compares in its own TZ; we normalize here to keep the check
// correct regardless of the Vercel region. Defaulting to America/New_York
// matches every PHC-hosted practice today — if GoRoam goes multi-TZ we
// surface the practice TZ on the row and read it here instead.
function nowHHMMSSLocal(tz = 'America/New_York'): string {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now)
  const h = parts.find(p => p.type === 'hour')?.value ?? '00'
  const m = parts.find(p => p.type === 'minute')?.value ?? '00'
  const s = parts.find(p => p.type === 'second')?.value ?? '00'
  const hh = h === '24' ? '00' : h
  return `${hh}:${m}:${s}`
}

// Pretty-print a 'HH:MM:SS' TIME string to '8:30 AM' for the parent-
// facing count display.
function formatTimeDisplay(hhmmss: string | null): string {
  if (!hhmmss) return ''
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmmss)
  if (!m) return hhmmss
  let h = parseInt(m[1], 10)
  const min = m[2]
  const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12
  if (h === 0) h = 12
  return `${h}:${min} ${ampm}`
}

const AI_INBOX_VISIT_TYPE = 'AI inbox duty'

// Resolve who's on duty for AI inbox right now — used ONLY for the
// parent-facing "N providers on duty now / next available at X" copy.
// Notification fanout no longer gates on this; see queryNotifyRecipients.
async function queryOnDutyProviders(sql: any, practiceId: string) {
  const nowStr = nowHHMMSSLocal()
  const onDuty = await sql`
    SELECT p.id, p.name, p.email, p.phone
    FROM providers p
    JOIN visit_type_availability vta ON vta.provider_id = p.id
    WHERE p.practice_id = ${practiceId}::uuid
      AND p.is_active = true
      AND p.role IN ('MD','PNP')
      AND vta.visit_type = ${AI_INBOX_VISIT_TYPE}
      AND vta.is_active = true
      AND ${nowStr}::time BETWEEN vta.start_time AND vta.end_time
  `
  return onDuty
}

// Resolve who gets the new-inquiry fanout. Every active MD / PNP gets it
// unconditionally (Sara 2026-12-09 — "I'd like all providers to get the
// notification regardless of whether or not they are showing as on
// duty"). Admin-role staff opt in per-row via ai_inbox_always_notify —
// Pam flipped on, Andrea (biller) stays off by default.
async function queryNotifyRecipients(sql: any, practiceId: string) {
  return sql`
    SELECT id, name, email, phone, role
    FROM providers
    WHERE practice_id = ${practiceId}::uuid
      AND is_active = true
      AND (
        role IN ('MD','PNP')
        OR (role = 'admin' AND ai_inbox_always_notify = true)
      )
  `
}

async function queryNextAvailableStart(sql: any, practiceId: string): Promise<string | null> {
  const nowStr = nowHHMMSSLocal()
  // Earliest future-today start among providers eligible for AI inbox.
  // If none remain today, return the earliest start overall (tomorrow).
  const laterToday = await sql`
    SELECT MIN(vta.start_time)::text AS t
    FROM providers p
    JOIN visit_type_availability vta ON vta.provider_id = p.id
    WHERE p.practice_id = ${practiceId}::uuid
      AND p.is_active = true
      AND p.role IN ('MD','PNP')
      AND vta.visit_type = ${AI_INBOX_VISIT_TYPE}
      AND vta.is_active = true
      AND vta.start_time > ${nowStr}::time
  `
  if (laterToday[0]?.t) return laterToday[0].t as string
  const anyStart = await sql`
    SELECT MIN(vta.start_time)::text AS t
    FROM providers p
    JOIN visit_type_availability vta ON vta.provider_id = p.id
    WHERE p.practice_id = ${practiceId}::uuid
      AND p.is_active = true
      AND p.role IN ('MD','PNP')
      AND vta.visit_type = ${AI_INBOX_VISIT_TYPE}
      AND vta.is_active = true
  `
  return (anyStart[0]?.t as string | null) ?? null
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

    // Notification fanout — every active MD / PNP + opted-in admins
    // (ai_inbox_always_notify = true). SMS stays PHI-safe (generic nudge
    // + inbox link, no identifiers) per the standing rule; email can
    // include the parent's name + the matched child chart details since
    // Resend has a BAA. Fire and forget — the parent's response
    // shouldn't block on the mail/SMS vendors.
    ;(async () => {
      try {
        const recipients = await queryNotifyRecipients(sql, practiceId)
        if (recipients.length === 0) return
        const [practice] = await sql`SELECT name FROM practices WHERE id = ${practiceId}::uuid LIMIT 1`
        const practiceName = (practice?.name as string) ?? 'Pediatric Housecalls'
        const inboxUrl = `${PORTAL_URL}/admin/ai-inbox`
        const childLine = matchedChildId
          ? `${fn} ${ln} (DOB ${dob})`
          : `${fn} ${ln} (DOB ${dob}) — chart not matched automatically`
        const previewText = txt.length > 400 ? `${txt.slice(0, 400).trim()}…` : txt
        const smsBody = `${practiceName}: New AI chat inquiry waiting in the inbox. Open: ${inboxUrl}`
        const emailSubject = `New AI chat inquiry from ${pn}`
        const buildHtml = (toName: string) => `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:560px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:24px 28px;">
  <div style="font-size:12px;color:rgba(255,255,255,0.5);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px;">New AI chat inquiry</div>
  <div style="font-size:18px;font-weight:600;color:#fff;">A parent needs a reply</div>
</td></tr>
<tr><td style="padding:24px 28px;font-size:14px;line-height:1.55;">
  <p style="margin:0 0 16px 0;">Hi ${toName || 'provider'},</p>
  <p style="margin:0 0 16px 0;">${pn} just sent in a chat they had with an AI about ${childLine}.</p>
  <table width="100%" style="background:#FAFAF8;border:1px solid #E8E8E4;border-radius:10px;margin-bottom:16px;">
    <tr><td style="padding:12px 14px;font-size:12px;color:#555;text-transform:uppercase;letter-spacing:0.04em;">Parent's chat (preview)</td></tr>
    <tr><td style="padding:0 14px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#1A1A2E;white-space:pre-wrap;">${previewText.replace(/</g, '&lt;')}</td></tr>
  </table>
  <p style="margin:0 0 16px 0;">
    <a href="${inboxUrl}" style="display:inline-block;background:#7F77DD;color:#fff;text-decoration:none;padding:10px 20px;border-radius:10px;font-size:14px;font-weight:500;">Open the inbox and claim</a>
  </p>
  <p style="margin:0;font-size:12px;color:#555;">You're receiving this because your role covers the AI inbox at Pediatric Housecalls.</p>
</td></tr>
</table></td></tr></table></body></html>`

        await Promise.all(recipients.map(async (p: any) => {
          const sends: Promise<unknown>[] = []
          if (p.email) sends.push(sendEmail(p.email, emailSubject, buildHtml(p.name)).catch(e => console.error('[ai-inquiries] provider email failed:', p.email, e?.message)))
          if (p.phone) sends.push(sendSMS(p.phone, smsBody).catch(e => console.error('[ai-inquiries] provider SMS failed:', p.phone, e?.message)))
          await Promise.allSettled(sends)
        }))
      } catch (fanoutErr: any) {
        console.error('[ai-inquiries] notification fanout failed (non-fatal):', fanoutErr?.message)
      }
    })()

    return res.status(201).json({ ok: true, id: row.id, matched: matchStatus === 'matched' })
  }

  if (req.method === 'GET') {
    // Public on-duty count — no auth required, practice from env. Drives the
    // "N providers on duty now / next available at X" copy on the parent
    // submit page so families know whether they'll get a prompt reply.
    if (String(req.query.on_duty_count ?? '') === '1') {
      const practiceId = process.env.VITE_PRACTICE_ID
      if (!practiceId) return res.status(500).json({ error: 'Practice not configured' })
      try {
        const onDuty = await queryOnDutyProviders(sql, practiceId)
        const nextStart = await queryNextAvailableStart(sql, practiceId)
        return res.status(200).json({
          on_duty_count: onDuty.length,
          next_available_time: nextStart ? formatTimeDisplay(nextStart) : null,
        })
      } catch (e: any) {
        console.error('[ai-inquiries on_duty_count] failed:', e?.message)
        return res.status(200).json({ on_duty_count: 0, next_available_time: null })
      }
    }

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
             ai.signup_link_sent_at, ai.signup_completed_at,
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
