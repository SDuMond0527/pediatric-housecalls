// GET /api/waitlist/leave?id=<waitlist_entry_uuid>
// One-click removal link included in the waitlist confirmation email.
// The entry UUID acts as an unguessable token — no auth required.

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'

const TWILIO_SID   = process.env.TWILIO_ACCOUNT_SID || ''
const TWILIO_KEY   = process.env.TWILIO_API_KEY_SID || ''
const TWILIO_SEC   = process.env.TWILIO_API_KEY_SECRET || ''
const TWILIO_FROM  = process.env.TWILIO_FROM_NUMBER || ''
const RESEND_KEY   = process.env.RESEND_API_KEY || ''
const FROM_EMAIL   = process.env.FROM_EMAIL || 'appointments@phcbooking.com'
const PORTAL_URL   = process.env.PORTAL_URL || 'https://phc-team.com'
const PRACTICE_NAME = process.env.PRACTICE_NAME || 'Pediatric Housecalls'

async function sendSMS(to: string, body: string) {
  if (!TWILIO_SID || !TWILIO_KEY) return
  const form = new URLSearchParams({ From: TWILIO_FROM, To: to, Body: body })
  await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${TWILIO_KEY}:${TWILIO_SEC}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  }).catch(() => {})
}

async function sendEmail(to: string, subject: string, html: string) {
  if (!RESEND_KEY) return
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: `${PRACTICE_NAME} <${FROM_EMAIL}>`, to, subject, html }),
  }).catch(() => {})
}

function page(title: string, body: string) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title></head>
<body style="margin:0;padding:40px 16px;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;text-align:center;">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:16px;border:1px solid #E8E8E4;padding:40px 32px;">
    <div style="font-size:22px;font-weight:600;margin-bottom:12px;">${title}</div>
    <p style="font-size:15px;color:#555;line-height:1.6;margin:0;">${body}</p>
  </div>
</body></html>`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')

  const id = (req.query.id as string || '').trim()
  if (!id) return res.status(400).send(page('Invalid link', 'This link is missing information. Please log in to your dashboard to manage your waitlist entry.'))

  const sql = neon(process.env.DATABASE_URL!)

  const [entry] = await sql`
    SELECT we.id, we.status, we.state, we.zip, we.notes, we.family_id,
           fp.display_name AS family_name
    FROM waitlist_entries we
    LEFT JOIN family_profiles fp ON fp.id = we.family_id
    WHERE we.id = ${id}::uuid
    LIMIT 1
  `
  if (!entry) return res.status(404).send(page('Link not found', 'This link is no longer valid. Please log in to your dashboard to manage your waitlist entry.'))

  if (entry.status === 'removed') {
    return res.status(200).send(page('Already removed', 'You have already been removed from the waitlist. No further action is needed.'))
  }

  await sql`
    UPDATE waitlist_entries
    SET parent_response = 'remove',
        parent_response_at = NOW(),
        status = 'removed'
    WHERE id = ${id}::uuid
  `

  // Notify staff
  try {
    const recipients = await sql`SELECT name, phone, email, states, role, is_admin FROM providers WHERE is_active = true OR is_admin = true`
    const patientLabel = ((entry.notes || '') as string).match(/Patient:\s*([^|]+)/)?.[1]?.trim() || String(entry.family_name || 'A family')
    const stateLbl = entry.state === 'NC' ? 'North Carolina' : entry.state === 'SC' ? 'South Carolina' : entry.state === 'VA' ? 'Virginia' : (entry.state as string) || ''
    const smsBody = `${PRACTICE_NAME}: ${patientLabel} removed themselves from the waitlist${entry.zip ? ` (zip ${entry.zip})` : ''}. View: ${PORTAL_URL}/admin/waitlist`
    const emailSubject = `[Waitlist] Removed by parent — ${patientLabel}`
    const emailHtml = `<!DOCTYPE html><html><body style="font-family:sans-serif;color:#1A1A2E;">
<h2>${PRACTICE_NAME} — Waitlist Entry Removed by Parent</h2>
<p><strong>${patientLabel}</strong> clicked "Remove me from the waitlist" in their confirmation email.</p>
<ul>
  ${entry.zip ? `<li><strong>Zip:</strong> ${entry.zip}</li>` : ''}
  ${stateLbl ? `<li><strong>State:</strong> ${stateLbl}</li>` : ''}
</ul>
<p><a href="${PORTAL_URL}/admin/waitlist" style="background:#EF9F27;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;">View waitlist</a></p>
</body></html>`
    for (const prov of recipients) {
      const provStates: string[] = (prov.states ?? []) as string[]
      const stateFiltered = !prov.is_admin && ['MD', 'PNP'].includes(prov.role)
      if (stateFiltered && entry.state && provStates.length > 0 && !provStates.includes(entry.state as string)) continue
      if (prov.email) sendEmail(prov.email, emailSubject, emailHtml).catch(() => {})
      if (prov.phone) sendSMS(prov.phone, smsBody).catch(() => {})
    }
  } catch (e) {
    console.error('[waitlist leave] staff notify err:', e)
  }

  return res.status(200).send(page(
    "You've been removed",
    "You've been removed from the waitlist. We're sorry we couldn't connect you with a provider today — we hope you're able to get the care you need."
  ))
}
