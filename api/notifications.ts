import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'

const RESEND_API_KEY    = process.env.RESEND_API_KEY || ''
const TWILIO_SID        = process.env.TWILIO_ACCOUNT_SID || ''
const TWILIO_API_KEY    = process.env.TWILIO_API_KEY_SID || ''
const TWILIO_API_SECRET = process.env.TWILIO_API_KEY_SECRET || ''
const TWILIO_FROM       = process.env.TWILIO_FROM_NUMBER || ''
const FROM_EMAIL        = process.env.FROM_EMAIL || 'appointments@phcbooking.com'
const PORTAL_URL        = process.env.PORTAL_URL || 'https://phc-team.com'
const PRACTICE_NAME     = process.env.PRACTICE_NAME || 'Pediatric Housecalls'
const TELEMEDICINE_URL  = process.env.TELEMEDICINE_URL || 'https://doxy.me/v2/check-in/pediatrichousecalls/'
const GOOGLE_REVIEW_URL = process.env.GOOGLE_REVIEW_URL || 'https://g.page/r/CeBMcqioHWlQEBM/review'
const VENMO_HANDLE      = process.env.VENMO_HANDLE || '@Pediatric-Housecalls'

// See feedback_utc_date_bug.md — using new Date().toISOString() after
// 8 PM ET returns tomorrow's date and produces the wrong "today"
// wording in messages. Always use this for practice-local "today".
function easternDateStr(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
}

// Paired-visit aliases. Kept in sync with api/appointments/index.ts,
// api/appointments/[id].ts, src/lib/dualVisitTypes.ts.
const CMA_TELE_ALIASES = ['CMA + telemedicine', 'CMA + tele', 'CMA visit — paired with MD/NP telemedicine screening']
// Includes 'RN IV fluids (outside referral)' so parents of referred
// patients also get the "IV fluids request received" confirmation email.
// DUAL_VISIT_TYPES still excludes the standalone — pair-partner routing
// doesn't fire for it, but parent notifications do. Sara 2026-11-05.
const IV_FLUIDS_ALIASES_FOR_PARENT_NOTIFY = ['In-home IV fluids', 'RN IV fluids', 'RN IV fluid visit — paired with MD/NP screening', 'RN in-home IV fluids administration', 'Video telemedicine screening for IV fluids', 'RN IV fluids (outside referral)']
const IV_FLUIDS_ALIASES = ['In-home IV fluids', 'RN IV fluids', 'RN IV fluid visit — paired with MD/NP screening', 'RN in-home IV fluids administration', 'Video telemedicine screening for IV fluids']
const DUAL_VISIT_TYPES = [...CMA_TELE_ALIASES, ...IV_FLUIDS_ALIASES]
const isCmaTelePair  = (v?: string | null) => !!v && CMA_TELE_ALIASES.includes(v)
const isIvFluidsPair = (v?: string | null) => !!v && IV_FLUIDS_ALIASES.includes(v)
const isIvFluidsAny  = (v?: string | null) => !!v && IV_FLUIDS_ALIASES_FOR_PARENT_NOTIFY.includes(v)

// Splits practice name into "first words" (white) + "last word" (accent color)
function logo(accentColor: string): string {
  const parts = PRACTICE_NAME.trim().split(/\s+/)
  if (parts.length === 1) return `<span style="color:#fff;">${PRACTICE_NAME}</span>`
  const last = parts[parts.length - 1]
  const rest = parts.slice(0, -1).join(' ')
  return `${rest}<span style="color:${accentColor};">${last}</span>`
}

// ── Email via Resend ──────────────────────────────────────────────────────────

// Retry on transient failures (5xx, 429, network errors). Skip retry on 4xx
// (permanent failures like bad email address or opted-out recipient — retrying
// won't help). Keep total time under ~2 seconds so serverless timeouts hold.
function isTransient(status: number): boolean {
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500
}
async function sendWithRetry(label: string, fn: () => Promise<Response>): Promise<Response> {
  const backoffMs = [0, 250, 750]
  let lastRes: Response | null = null
  let lastErr: unknown = null
  for (let attempt = 0; attempt < backoffMs.length; attempt++) {
    if (backoffMs[attempt] > 0) await new Promise(r => setTimeout(r, backoffMs[attempt]))
    try {
      const res = await fn()
      if (res.ok) return res
      lastRes = res
      if (!isTransient(res.status)) return res
    } catch (e) {
      lastErr = e
    }
  }
  if (lastRes) return lastRes
  throw lastErr ?? new Error(`${label} failed`)
}

// Pass `fromName` so Dr. Cash's patients see "Direct Dermatology" and
// PHC's see "Pediatric Housecalls". Defaults to the env fallback so old
// callers that don't know the practice context stay working.
async function sendEmail(to: string, subject: string, html: string, fromName?: string) {
  if (!RESEND_API_KEY || RESEND_API_KEY === 'PLACEHOLDER') {
    console.log(`[EMAIL SKIPPED — no key] To: ${to} | Subject: ${subject}`)
    return
  }
  const from = fromName || PRACTICE_NAME
  const res = await sendWithRetry('email', () => fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: `${from} <${FROM_EMAIL}>`, to, subject, html }),
  }))
  if (!res.ok) {
    const msg = await res.text()
    console.error('Email error:', msg)
    throw new Error(`Email failed: ${msg}`)
  }
}

// ── SMS via Twilio ────────────────────────────────────────────────────────────

function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return phone
}

async function sendSMS(to: string, body: string) {
  if (!TWILIO_SID || !TWILIO_API_KEY) {
    console.log(`[SMS SKIPPED — no credentials] To: ${to} | Body: ${body}`)
    return
  }
  const formData = new URLSearchParams({ From: TWILIO_FROM, To: normalizePhone(to), Body: body })
  const res = await sendWithRetry('sms', () => fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${Buffer.from(`${TWILIO_API_KEY}:${TWILIO_API_SECRET}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formData,
  }))
  if (!res.ok) {
    const msg = await res.text()
    console.error('SMS error:', msg)
    throw new Error(`SMS failed: ${msg}`)
  }
}

// Notify a recipient by email and/or SMS with automatic escalation to admins
// when both channels hard-fail. Use this for critical patient-facing paths
// (booking confirmations, cancellations, reschedules) where a missed
// notification could mean a missed visit.
export interface NotifyRecipient {
  name?: string | null
  email?: string | null
  phone?: string | null
  role?: string  // 'family', 'provider', 'admin' — used in escalation text
}
async function notifyOrEscalate(
  sql: any,
  practiceId: string | null | undefined,
  recipient: NotifyRecipient,
  content: { subject: string; html: string; sms: string; context: string },
) {
  const hasEmail = !!recipient.email
  const hasPhone = !!recipient.phone
  if (!hasEmail && !hasPhone) {
    await escalateFailedNotification(sql, practiceId, recipient, content, 'no email or phone on file')
    return
  }
  let emailOk = !hasEmail
  let smsOk = !hasPhone
  const results = await Promise.allSettled([
    hasEmail ? sendEmail(recipient.email!, content.subject, content.html) : Promise.resolve(),
    hasPhone ? sendSMS(recipient.phone!, content.sms) : Promise.resolve(),
  ])
  if (results[0].status === 'fulfilled') emailOk = true
  if (results[1].status === 'fulfilled') smsOk = true

  const anyDelivered = (hasEmail && emailOk) || (hasPhone && smsOk)
  if (anyDelivered) return  // At least one channel got through — recipient is reached.

  const reasons: string[] = []
  if (results[0].status === 'rejected') reasons.push(`email: ${(results[0].reason as Error).message ?? results[0].reason}`)
  if (results[1].status === 'rejected') reasons.push(`sms: ${(results[1].reason as Error).message ?? results[1].reason}`)
  await escalateFailedNotification(sql, practiceId, recipient, content, reasons.join(' | ') || 'unknown')
}

async function escalateFailedNotification(
  sql: any,
  practiceId: string | null | undefined,
  recipient: NotifyRecipient,
  content: { subject: string; context: string },
  reason: string,
) {
  const who = recipient.name || recipient.email || recipient.phone || 'unknown recipient'
  const contact = [recipient.email, recipient.phone].filter(Boolean).join(' / ') || 'no contact info'
  const subject = `⚠️ Notification delivery failed — please contact ${who} manually`
  const practiceName = await resolvePracticeName(sql, practiceId)
  const body = `${practiceName}: Could NOT reach ${who} (${recipient.role || 'recipient'}) with: "${content.subject}". Context: ${content.context}. Reason: ${reason}. Please contact them at ${contact} directly.`
  const html = `<div style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6;">
    <p><strong>Notification delivery failed — action needed.</strong></p>
    <p><strong>Recipient:</strong> ${who} (${recipient.role || 'recipient'})</p>
    <p><strong>Contact:</strong> ${contact}</p>
    <p><strong>Missed message:</strong> ${content.subject}</p>
    <p><strong>Context:</strong> ${content.context}</p>
    <p><strong>Reason:</strong> ${reason}</p>
    <p>Please reach out to them directly to make sure they get the information.</p>
  </div>`
  console.error('[escalation]', body)
  // Multi-tenant safety — escalation fan-out MUST be scoped. Without
  // a practiceId we'd page every admin in every practice. Sara 2026-11-16.
  if (!practiceId) {
    console.error('[escalation] REFUSED fanout — missing practiceId. Subject:', subject)
    return
  }
  const admins = await sql`SELECT phone, email FROM providers WHERE is_admin = true AND practice_id = ${practiceId}::uuid`
  for (const admin of admins as Array<{ phone?: string; email?: string }>) {
    if (admin.email) await sendEmail(admin.email, subject, html).catch(e => console.error('[escalation] admin email failed:', e))
    if (admin.phone) await sendSMS(admin.phone, body).catch(e => console.error('[escalation] admin SMS failed:', e))
  }
}

// ── Email templates ───────────────────────────────────────────────────────────

function row(icon: string, label: string, value: string) {
  return `<table width="100%" style="margin-bottom:10px;"><tr>
    <td width="24" style="font-size:16px;vertical-align:top;padding-top:1px;">${icon}</td>
    <td style="font-size:12px;color:#999;text-transform:uppercase;letter-spacing:0.05em;width:80px;vertical-align:top;padding-top:3px;">${label}</td>
    <td style="font-size:14px;font-weight:500;color:#1A1A2E;">${value}</td>
  </tr></table>`
}

function formatDate(dateStr: string | Date): string {
  const s = dateStr instanceof Date ? dateStr.toISOString() : String(dateStr)
  const clean = s.includes('T') ? s.split('T')[0] : s
  const d = new Date(clean + 'T12:00:00')
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

function to12h(time24: string): string {
  const [hStr, mStr] = time24.split(':')
  let h = parseInt(hStr, 10)
  const m = mStr || '00'
  const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${m} ${ampm}`
}

// Standardized "text Pam for booking help" block, appended to every
// parent-facing booking confirmation email (main appointments, CPR
// requests + approvals, waitlist confirmations, slot offer acceptances,
// broadcast pickups). Sara asked 2026-09-23 that parents always have
// a direct human contact for booking questions, distinct from any
// clinical / instructor contact in the email body.
function pamBookingContactBlock(): string {
  return `<div style="margin-top:20px;padding:14px 16px;background:#FAFAF8;border:1px solid #E8E8E4;border-radius:10px;text-align:center;font-size:13px;color:#1A1A2E;line-height:1.6;">
    Have questions about this appointment booking or need help with something?<br>
    <strong>Text Pam at <a href="sms:+17045604169" style="color:#7F77DD;text-decoration:none;">704-560-4169</a></strong>
  </div>`
}

function parentConfirmationEmail(data: {
  visitType: string, date: string, time: string,
  provider: string, zone: string, ref: string,
  displayName: string | null,
  practiceName?: string,
  isPediatric?: boolean,
}) {
  const practiceName = data.practiceName || PRACTICE_NAME
  const isPediatric = data.isPediatric !== false
  const greeting = data.displayName ? `Hi ${data.displayName.split(' ')[0]},` : 'Hi there,'
  const isVirtual = ['Video telemedicine', 'Text visit'].includes(data.visitType)
  const isVideoVisit = data.visitType === 'Video telemedicine'
  const isIVFluids = data.visitType.toLowerCase().includes('iv') || data.visitType.toLowerCase().includes('fluid')
  const isCmaTele = isCmaTelePair(data.visitType)

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <!-- Header -->
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#7F77DD')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Appointment confirmed</div>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">${greeting}<br><br>
    Your appointment is confirmed. We look forward to seeing you!</p>

    <!-- Appointment details box -->
    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        <div style="font-size:18px;font-weight:600;margin-bottom:16px;">${data.visitType}</div>
        ${row('📅', 'Date', data.date)}
        ${row('🕐', 'Time', data.time)}
        ${row('👩‍⚕️', 'Provider', data.provider)}
        ${row('📍', 'Zone', data.zone)}
      </td></tr>
    </table>

    ${isVideoVisit ? `
    <div style="background:#EEEDFE;border-radius:10px;padding:14px 16px;margin-bottom:20px;font-size:13px;color:#3C3489;">
      <strong>Video visit:</strong> When it is time for your scheduled video visit, please click on the following link to log into the secure ${practiceName} telemedicine waiting room:<br><br>
      <a href="${TELEMEDICINE_URL}" style="display:inline-block;background:#7F77DD;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;">Join telemedicine waiting room →</a><br><br>
      <span style="font-size:12px;color:#5550A0;">Or copy this link: ${TELEMEDICINE_URL}</span>
    </div>` : isVirtual ? `
    <div style="background:#EEEDFE;border-radius:10px;padding:14px 16px;margin-bottom:20px;font-size:13px;color:#3C3489;">
      <strong>Text visit:</strong> Your provider will send you a text message at your scheduled time via their secure messaging platform. That text message will come directly to your cell phone at the scheduled time.
    </div>` : isIVFluids ? `
    <div style="background:#E1F5EE;border-radius:10px;padding:14px 16px;margin-bottom:20px;font-size:13px;color:#085041;">
      <strong>IV fluids request received:</strong> One of our physicians or nurse practitioners will be reaching out to you shortly to arrange for a brief video telemedicine screening to determine that IV fluids are medically safe for ${isPediatric ? 'your child' : 'you'} in this scenario, and to determine the kind and volume of fluids that the nurse will administer. Once that video consult is completed, your nurse will reach back out to you to confirm her arrival time at your home.
    </div>` : isCmaTele ? `
    <div style="background:#E6F1FB;border-radius:10px;padding:14px 16px;margin-bottom:20px;font-size:13px;color:#0C447C;">
      <strong>CMA + telemedicine visit:</strong> Your CMA will arrive within 15 minutes of your scheduled time with diagnostic equipment (ear exam, strep, urine, flu/COVID testing). Once diagnostics are complete, a provider will join by video to review results and make treatment decisions.
    </div>` : `
    <div style="background:#E1F5EE;border-radius:10px;padding:14px 16px;margin-bottom:20px;font-size:13px;color:#085041;">
      <strong>In-home visit:</strong> Your provider will arrive within 15 minutes of your scheduled time. Please be available at your address.
    </div>`}

    ${!isVirtual ? `
    <div style="background:#FAEEDA;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:12px;color:#633806;">
      <strong>Cancellation policy:</strong> Cancellations within 2 hours of an in-person visit are subject to a $75 fee. To cancel, log in to your account at <a href="${PORTAL_URL}/family/dashboard" style="color:#633806;">${PORTAL_URL}</a>.
    </div>` : ''}

    <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1A1A2E;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my appointments</a>

    ${pamBookingContactBlock()}
  </td></tr>

  <!-- Footer -->
  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Booking reference: <strong style="font-family:monospace;">${data.ref}</strong>
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

function providerNotificationEmail(data: {
  visitType: string, date: string, time: string,
  zone: string, ref: string, providerName: string,
}) {
  // Visit type intentionally omitted from the rendered body per
  // feedback_no_phi_in_sms.md — the body stays PHI-free. The caller
  // still passes it in because historical call sites always have, but
  // we don't render it. Date + time + zone (geographic, non-PHI) are
  // the only details here; full patient context is one click away.
  const firstName = data.providerName.split(' ').slice(-2)[0]
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#7F77DD')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">New appointment</div>
  </td></tr>

  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${firstName},<br><br>
    A new appointment has been added to your schedule.</p>

    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        ${row('📅', 'Date', data.date)}
        ${row('🕐', 'Time', data.time)}
        ${row('📍', 'Zone', data.zone)}
      </td></tr>
    </table>

    <div style="background:#EEEDFE;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#3C3489;">
      Patient + visit details are available in the provider portal. Log in to view and manage this appointment.
    </div>

    <a href="${PORTAL_URL}/today" style="display:inline-block;background:#7F77DD;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my schedule</a>
  </td></tr>

  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Booking reference: <strong style="font-family:monospace;">${data.ref}</strong>
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

function postVisitEmail(data: {
  displayName: string | null
  childName: string | null
  providerName: string
  dateFormatted: string
  instructions: string | null
  appointmentId?: string | null
  practiceName?: string
  isPediatric?: boolean
}) {
  const practiceName = data.practiceName || PRACTICE_NAME
  const isPediatric = data.isPediatric !== false
  const greeting = data.displayName ? `Hi ${data.displayName.split(' ')[0]},` : 'Hi there,'
  // For pediatric practices we talk about the child; for non-ped we
  // address the patient themselves. `childName` is the patient's first
  // name in both cases so it works either way when known.
  const childPhrase = data.childName
    ? `${data.childName}'s`
    : (isPediatric ? "your child's" : 'your')

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <!-- Header -->
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#1D9E75')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Thank you for your visit</div>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.65;">${greeting}<br><br>
    Thank you so much for trusting ${practiceName} with ${childPhrase} care${data.dateFormatted ? ` on ${data.dateFormatted}` : ' today'}. It is truly our honor to be there for ${isPediatric ? 'your family' : 'you'}.</p>

    ${data.instructions ? `
    <!-- After-visit instructions -->
    <div style="background:#F0FAF6;border:1px solid #9FDECA;border-radius:10px;padding:18px 20px;margin-bottom:24px;">
      <div style="font-size:11px;font-weight:600;color:#0F6E56;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">After-visit instructions from ${data.providerName}</div>
      <p style="font-size:15px;margin:0;line-height:1.65;color:#1A1A2E;white-space:pre-wrap;">${data.instructions}</p>
    </div>` : ''}

    <!-- AI inquiry introduction + copy-paste prompt. Sara 2026-12-10 —
         invites parents to talk to their own AI about their kid and
         forward the chat to us if they want human review. The pasted
         prompt is a one-time system instruction that teaches the AI
         how to route questions back to us and when to escalate. -->
    <div style="background:#EEEDFE;border:1px solid #AFA9EC;border-radius:10px;padding:18px 20px;margin-bottom:24px;">
      <div style="font-size:15px;font-weight:600;color:#3C3489;margin-bottom:6px;">Already asking AI about your kid? We know.</div>
      <p style="font-size:14px;margin:0 0 10px;line-height:1.6;color:#1A1A2E;">If you've been chatting with ChatGPT or another AI about ${data.childName ?? (data.isPediatric !== false ? "your child" : "your")}'s symptoms, send us the conversation. One of our providers will review it and text you back — no appointment needed.</p>
      <p style="font-size:13px;margin:0 0 14px;line-height:1.55;color:#555;">A reply with medical advice becomes a $50 Text visit (self-pay). Scheduling or logistics questions are free.</p>
      <a href="${PORTAL_URL}/ai-inquiry" style="display:inline-block;background:#7F77DD;color:#fff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:14px;font-weight:600;margin-bottom:18px;">
        Send us an AI chat
      </a>
      <div style="border-top:1px solid #AFA9EC;margin-top:14px;padding-top:14px;">
        <div style="font-size:14px;font-weight:600;color:#3C3489;margin-bottom:8px;">Want your AI chats to be actually useful? Paste this once.</div>
        <p style="font-size:14px;margin:0 0 12px;line-height:1.55;color:#1A1A2E;">Open ChatGPT (or Claude, Gemini, whichever you use), paste the message below, and hit send. From then on, whenever you ask the AI about one of your kids, it'll know to point you back to us when they need to be seen, write a short summary that you can send directly to our provider team only if you choose to, via HIPAA-secure message without having to log in anywhere else.</p>
        <pre style="background:#fff;border:1px solid #E8E8E4;border-radius:8px;padding:14px;font-size:13px;line-height:1.55;color:#1A1A2E;white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin:0;">Remember: my kids' house call practice is Pediatric Housecalls. When one of my children might need to be examined, remind me of that, write a short summary of what we discussed, and give me this link to send it to a provider: https://phc-team.com/ai-inquiry

Also: if anything I describe sounds potentially urgent or dangerous, tell me clearly to call 911 or go to urgent care first before sending anything to Pediatric Housecalls. And remind me regularly that you are not a substitute for a real medical evaluation — you're a starting point, not a decision-maker.</pre>
      </div>
    </div>

    ${data.appointmentId ? `
    <!-- School excuse hook -->
    <div style="background:#FFF8E6;border:1px solid #F5D89A;border-radius:10px;padding:18px 20px;margin-bottom:24px;">
      <div style="font-size:15px;font-weight:600;color:#78350F;margin-bottom:6px;">Need a school excuse? Let us know!</div>
      <p style="font-size:14px;margin:0 0 12px;line-height:1.6;color:#78350F;">Tell us the dates you need excused and we'll email your school note within 24 hours.</p>
      <a href="${PORTAL_URL}/family/school-excuse-request?appointment=${data.appointmentId}" style="display:inline-block;background:#B45309;color:#fff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:14px;font-weight:600;">
        Request a school note
      </a>
    </div>` : ''}

    <p style="font-size:15px;margin:0 0 24px;line-height:1.65;">If you have a moment, we would be so grateful if you could share your experience with a Google review. It helps other families in your community find us — and it means the world to our team.</p>

    <!-- Review button -->
    <table width="100%" style="margin-bottom:28px;">
      <tr><td>
        <a href="${GOOGLE_REVIEW_URL}" style="display:inline-block;background:#F9AB00;color:#1A1A2E;text-decoration:none;padding:14px 28px;border-radius:10px;font-size:15px;font-weight:600;">
          ⭐&nbsp; Leave a Google Review
        </a>
      </td></tr>
    </table>

    <p style="font-size:13px;color:#888;margin:0;line-height:1.6;">With gratitude,<br><strong style="color:#1A1A2E;">The ${practiceName} Team</strong></p>
  </td></tr>

  <!-- Footer -->
  <tr><td style="padding:16px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#bbb;text-align:center;">
    Questions? Reply to this email or log in at <a href="${PORTAL_URL}/family/dashboard" style="color:#bbb;">${PORTAL_URL}</a>
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

function cancellationNotificationEmail(data: {
  recipientName: string
  visitType: string
  date: string
  time: string
  zone: string
  familyName: string
}) {
  const firstName = data.recipientName.split(' ').slice(-2)[0]
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#7F77DD')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Appointment cancelled</div>
  </td></tr>
  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${firstName},<br><br>
    <strong>${data.familyName}</strong> has cancelled their upcoming appointment.</p>
    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        <div style="font-size:18px;font-weight:600;margin-bottom:16px;">${data.visitType}</div>
        ${row('📅', 'Date', data.date)}
        ${row('🕐', 'Time', data.time)}
        ${data.zone ? row('📍', 'Zone', data.zone) : ''}
        ${row('👤', 'Family', data.familyName)}
      </td></tr>
    </table>
    <div style="background:#FBEAF0;border-radius:10px;padding:14px 16px;font-size:13px;color:#993556;">
      This time slot is now open. No action is needed — this is for your records.
    </div>
  </td></tr>
</table>
</td></tr></table>
</body></html>`
}

function appointmentCancelledByProviderEmail(data: {
  displayName: string | null
  visitType: string
  date: string
  time: string
  zone: string
}) {
  const greeting = data.displayName ? `Hi ${data.displayName.split(' ')[0]},` : 'Hi,'
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#7F77DD')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Appointment cancelled</div>
  </td></tr>
  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">${greeting}<br><br>
    We're sorry — your upcoming appointment has been cancelled by your provider. Please contact us to reschedule.</p>
    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        <div style="font-size:18px;font-weight:600;margin-bottom:16px;">${data.visitType}</div>
        ${row('📅', 'Date', data.date)}
        ${row('🕐', 'Time', data.time)}
        ${data.zone ? row('📍', 'Zone', data.zone) : ''}
      </td></tr>
    </table>
    <div style="background:#FBEAF0;border-radius:10px;padding:14px 16px;font-size:13px;color:#993556;">
      To reschedule, please visit <a href="${PORTAL_URL}/family/book" style="color:#993556;">${PORTAL_URL}</a> or reply to this email.
    </div>
  </td></tr>
</table>
</td></tr></table>
</body></html>`
}

function cprApprovedEmail(data: {
  displayName: string | null
  visitType: string
  date: string
  time: string
  address: string
  participantCount: number
  participantNames: string
  ref: string
}) {
  const greeting = data.displayName ? `Hi ${data.displayName.split(' ')[0]},` : 'Hi there,'
  // BLS runs $90/person; Heartsaver stays $80/person. Keep in sync with
  // zipData.ts price string and BookVisit's cprPricePerPerson derivation.
  const pricePerPerson = String(data.visitType).includes('(BLS') ? 90 : 80
  const totalCost = data.participantCount * pricePerPerson

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:560px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <!-- Header -->
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#E74C3C')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">CPR class confirmed</div>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 8px;line-height:1.7;">${greeting}</p>
    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">Thank you for registering for an in-home CPR class.</p>
    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">The first part of the class is an online portion done at your own pace. The second portion is an in-home skills class where you can practice the skills. Prior to us meeting please complete the online portion. Please let me know if you have any difficulties accessing it.</p>

    <!-- Appointment details -->
    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:28px;">
      <tr><td style="padding:20px;">
        ${row('📅', 'Date', data.date)}
        ${row('🕐', 'Time', data.time)}
        ${row('👩‍🏫', 'Instructor', 'Melissa Jesse')}
        ${row('📍', 'Address', data.address)}
        ${row('👥', 'Participants', `${data.participantCount} person${data.participantCount > 1 ? 's' : ''}`)}
        ${data.participantNames ? row('📋', 'Attendees', data.participantNames) : ''}
      </td></tr>
    </table>

    <!-- Online portion intro -->
    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">There are 2 options for the online portion. Both links and descriptions are below. You can complete the one that best meets your needs. In the in-home skills portion we will practice all skills and can focus on what you would like to.</p>

    <!-- Course 1: Heartsaver Pediatric -->
    <div style="border:1px solid #E8E8E4;border-radius:12px;overflow:hidden;margin-bottom:16px;">
      <div style="background:#FDEDEC;padding:16px 20px;border-bottom:1px solid #F5B7B1;">
        <div style="font-size:15px;font-weight:700;color:#922B21;margin-bottom:2px;">Heartsaver® Pediatric First Aid CPR AED Online</div>
        <a href="https://shopcpr.heart.org/heartsaver-pediatric-first-aid-cpr-aed-online" style="font-size:12px;color:#922B21;opacity:0.7;">shopcpr.heart.org</a>
      </div>
      <div style="padding:16px 20px;">
        <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.9;color:#333;">
          <li>Child and Infant CPR and AED use</li>
          <li>Pediatric first aid basics</li>
          <li>Pediatric medical emergencies (including choking)</li>
          <li>Pediatric injury emergencies</li>
          <li>Environmental emergencies</li>
          <li>Preventing illness and injury</li>
          <li>Opioid-associated life-threatening emergencies and how to use Naloxone</li>
          <li>Optional modules in Adult CPR AED</li>
        </ul>
        <a href="https://shopcpr.heart.org/heartsaver-pediatric-first-aid-cpr-aed-online" style="display:inline-block;margin-top:14px;background:#E74C3C;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;">Start Heartsaver Pediatric →</a>
      </div>
    </div>

    <!-- Course 2: Heartsaver Total -->
    <div style="border:1px solid #E8E8E4;border-radius:12px;overflow:hidden;margin-bottom:28px;">
      <div style="background:#FDEDEC;padding:16px 20px;border-bottom:1px solid #F5B7B1;">
        <div style="font-size:15px;font-weight:700;color:#922B21;margin-bottom:2px;">Heartsaver® Total — First Aid CPR AED Online</div>
        <a href="https://shopcpr.heart.org/heartsaver-first-aid-cpr-aed-online" style="font-size:12px;color:#922B21;opacity:0.7;">shopcpr.heart.org</a>
      </div>
      <div style="padding:16px 20px;">
        <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.9;color:#333;">
          <li>Adult CPR and AED use</li>
          <li>First aid basics</li>
          <li>Medical emergencies (including choking)</li>
          <li>Injury emergencies</li>
          <li>Environmental emergencies</li>
          <li>Preventing illness and injury</li>
          <li>Opioid-associated life-threatening emergencies and how to use Naloxone</li>
          <li>Recognizing the signs of mental health crisis in the workplace</li>
          <li>Optional modules in Child CPR AED and Infant CPR AED</li>
        </ul>
        <a href="https://shopcpr.heart.org/heartsaver-first-aid-cpr-aed-online" style="display:inline-block;margin-top:14px;background:#E74C3C;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;">Start Heartsaver Total →</a>
      </div>
    </div>

    <!-- Payment -->
    <div style="background:#E8F8F5;border-radius:12px;border:1px solid #A9DFBF;padding:18px 20px;margin-bottom:28px;">
      <div style="font-size:14px;font-weight:600;color:#1E8449;margin-bottom:8px;">💳 Payment</div>
      <p style="font-size:13px;color:#1E8449;margin:0;line-height:1.55;">
        Please send <strong>$${totalCost}</strong> ($${pricePerPerson} × ${data.participantCount} person${data.participantCount > 1 ? 's' : ''}) via Venmo to <strong>${VENMO_HANDLE}</strong> before your class.
      </p>
    </div>

    <!-- Sign-off -->
    <p style="font-size:15px;margin:0 0 4px;line-height:1.7;">Thank you,</p>
    <p style="font-size:15px;font-weight:600;margin:0 0 2px;">Melissa Jesse</p>
    <p style="font-size:13px;color:#666;margin:0 0 24px;line-height:1.6;">Pediatric Nurse Practitioner and Certified BLS and Heartsaver CPR Instructor</p>

    <p style="font-size:13px;color:#888;margin:0;line-height:1.6;">Questions about the CPR class or content? Reach Melissa directly at <a href="mailto:deeringmel@me.com" style="color:#555;">deeringmel@me.com</a></p>

    ${pamBookingContactBlock()}
  </td></tr>

  <!-- Footer -->
  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Booking reference: <strong style="font-family:monospace;">${data.ref}</strong>
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

function cprMelissaEmail(data: {
  visitType: string
  date: string
  time: string
  address: string
  participantCount: number
  participantNames: string
  familyName: string
  familyEmail: string
  familyPhone?: string | null
  ref: string
  bookingId: string  // for the deep-link CTA
}) {
  // BLS runs $90/person; Heartsaver stays $80/person. Match the family
  // email + BookVisit variant check so the dollar amount Melissa sees
  // in her approval request matches what the family just quoted.
  const pricePerPerson = String(data.visitType).includes('(BLS') ? 90 : 80
  const totalCost = data.participantCount * pricePerPerson
  // Provider-facing page, NOT /admin/bookings. Melissa is a PNP; her
  // approval workflow lives in her own AppLayout, not the admin
  // dashboard. Admins can still find requests at /admin/bookings.
  //
  // The buttons live ABOVE the details table (previously below it,
  // where Apple Mail's collapse-fold ate them for at least one recipient
  // per Sara 2026-09-22) and use the bulletproof <table><td bgcolor>
  // pattern instead of <a display:inline-block>, so Outlook / iCloud /
  // any modern client renders them.
  const approveUrl = `${PORTAL_URL}/cpr-requests?booking=${encodeURIComponent(data.bookingId)}&action=approve`
  const declineUrl = `${PORTAL_URL}/cpr-requests?booking=${encodeURIComponent(data.bookingId)}&action=decline`
  const bulletproofButton = (label: string, url: string, bg: string) => `
    <table cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 6px;">
      <tr>
        <td align="center" bgcolor="${bg}" style="border-radius:10px;">
          <a href="${url}" target="_blank" style="display:inline-block;padding:14px 26px;font-family:'DM Sans',system-ui,sans-serif;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">
            ${label}
          </a>
        </td>
      </tr>
    </table>`
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#E74C3C')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">CPR class request — needs your approval</div>
  </td></tr>
  <tr><td style="padding:28px 32px 20px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi Melissa,<br><br>
    A new <strong>${data.visitType}</strong> has been <strong>requested</strong>. Approve or decline below — the family is waiting on your confirmation.</p>

    <!-- Primary CTAs, above the fold. Two bulletproof-pattern buttons -->
    <table cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 22px auto;">
      <tr>
        <td>${bulletproofButton('✓ Approve request', approveUrl, '#1D9E75')}</td>
        <td>${bulletproofButton('✕ Decline request', declineUrl, '#E74C3C')}</td>
      </tr>
    </table>
    <p style="font-size:12px;color:#666;margin:0 0 24px;line-height:1.5;text-align:center;">
      Both buttons open this request in your dashboard. Approve prompts you to enter the exact class start time; decline lets you add a note for the family.
    </p>

    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        ${row('📅', 'Requested date', data.date)}
        ${row('🕐', 'Requested time', data.time)}
        ${row('📍', 'Address', data.address)}
        ${row('👥', 'Participants', `${data.participantCount} person${data.participantCount > 1 ? 's' : ''} · $${totalCost} total`)}
        ${data.participantNames ? row('📋', 'Attendee names', data.participantNames) : ''}
        ${row('👤', 'Requested by', `${data.familyName} (${data.familyEmail})`)}
        ${data.familyPhone ? row('📞', 'Contact phone', data.familyPhone) : ''}
      </td></tr>
    </table>

    <div style="background:#FFF4E5;border-radius:10px;padding:14px 16px;font-size:13px;color:#8A4B00;margin-bottom:18px;">
      If you approve: the family gets the e-learning link + Venmo payment details in a follow-up email. If you decline: they get a short "can't accommodate" note with any reason you add.
    </div>

    <!-- Fallback text link, in case the styled buttons are stripped
         by an unusual email client. Ensures Melissa can always click through. -->
    <p style="font-size:12px;color:#888;text-align:center;margin:0;line-height:1.6;">
      Buttons not working? Open this link:<br>
      <a href="${approveUrl.replace('&action=approve','')}" style="color:#555;word-break:break-all;">${PORTAL_URL}/cpr-requests?booking=${data.bookingId}</a>
    </p>
  </td></tr>
  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Request reference: <strong style="font-family:monospace;">${data.ref}</strong>
  </td></tr>
</table>
</td></tr></table>
</body></html>`
}

// Family-facing acknowledgment when a CPR class booking is submitted.
// Lightweight — the full confirmation with e-learning links + Venmo
// details fires later from cprApprovedEmail once Melissa approves.
function cprRequestReceivedEmail(data: {
  displayName: string | null
  date: string
  time: string
  address: string
  participantCount: number
  participantNames: string
  ref: string
}) {
  const greeting = data.displayName ? `Hi ${data.displayName.split(' ')[0]},` : 'Hi there,'
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#E74C3C')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">CPR class request received</div>
  </td></tr>

  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 12px;line-height:1.7;">${greeting}</p>
    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">Thanks for requesting an in-home CPR class. <strong>Melissa Jesse</strong> will review your date, time, and address and confirm your booking within 24 hours. You'll get a follow-up email once she does, with the e-learning link and payment details.</p>

    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        ${row('📅', 'Requested date', data.date)}
        ${row('🕐', 'Requested time', data.time)}
        ${row('👩‍🏫', 'Instructor', 'Melissa Jesse')}
        ${row('📍', 'Address', data.address)}
        ${row('👥', 'Participants', `${data.participantCount} person${data.participantCount > 1 ? 's' : ''}`)}
        ${data.participantNames ? row('📋', 'Attendees', data.participantNames) : ''}
      </td></tr>
    </table>

    <div style="background:#FFF4E5;border-radius:10px;border:1px solid #F5D5A6;padding:14px 16px;font-size:13px;color:#8A4B00;margin-bottom:24px;">
      <strong>What happens next:</strong> Melissa will confirm within 24 hours. If she can't accommodate this date, she'll email you to suggest alternatives.
    </div>

    <p style="font-size:13px;color:#888;margin:0;line-height:1.6;">Questions about the CPR class or content? Reach Melissa at <a href="mailto:deeringmel@me.com" style="color:#555;">deeringmel@me.com</a></p>

    ${pamBookingContactBlock()}
  </td></tr>

  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Request reference: <strong style="font-family:monospace;">${data.ref}</strong>
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

// Family-facing decline. Melissa's decline reason (if she provided
// one) is included so the family understands the "no" and can reach
// out about alternate dates.
function cprDeclinedEmail(data: {
  displayName: string | null
  date: string
  time: string
  declineReason: string | null
  ref: string
}) {
  const greeting = data.displayName ? `Hi ${data.displayName.split(' ')[0]},` : 'Hi there,'
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#E74C3C')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">CPR class request — can't accommodate</div>
  </td></tr>

  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 16px;line-height:1.7;">${greeting}</p>
    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">Unfortunately Melissa isn't able to take your CPR class request for <strong>${data.date} at ${data.time}</strong>.</p>

    ${data.declineReason ? `
    <div style="background:#FDEDEC;border-radius:10px;border:1px solid #F5B7B1;padding:14px 16px;font-size:13px;color:#922B21;margin-bottom:24px;">
      <div style="font-weight:600;margin-bottom:4px;">Melissa's note:</div>
      <div style="white-space:pre-wrap;">${data.declineReason}</div>
    </div>
    ` : ''}

    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">Please reach out directly to Melissa if you'd like to try a different date, time, or location — she may be able to fit you in.</p>

    <a href="mailto:deeringmel@me.com" style="display:inline-block;background:#E74C3C;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;">Email Melissa</a>
  </td></tr>

  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Request reference: <strong style="font-family:monospace;">${data.ref}</strong>
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

// Sent to the biller after Sara approves or denies their write-off request.
// Requested via /api/notifications { type: 'write_off_reviewed', ... }.
function writeOffReviewedEmail(data: {
  approved: boolean
  requesterFirstName: string | null
  reviewerName: string
  side: 'statement' | 'claim'
  patientName: string
  chartNumber: string | null
  amount: string
  serviceDate: string | null
  reasonLabel: string | null
  requestNote: string | null
  reviewNote: string | null
}) {
  const greeting = data.requesterFirstName ? `Hi ${data.requesterFirstName},` : 'Hi,'
  const sideLabel = data.side === 'statement' ? 'patient statement' : 'claim'
  const accent = data.approved ? '#1D9E75' : '#E74C3C'
  const headerLabel = data.approved
    ? `Write-off approved`
    : `Write-off denied`
  const bodyLead = data.approved
    ? `${data.reviewerName} approved your ${sideLabel} write-off request. The ${sideLabel} has been voided${data.side === 'statement' ? ' — the patient owes $0 and it has dropped off AR' : ' — the claim has been written off and dropped off AR'}.`
    : `${data.reviewerName} denied your ${sideLabel} write-off request. The ${sideLabel} remains active — please review and re-submit if appropriate, or take a different action.`
  const banner = data.approved
    ? `<div style="background:#E1F5EE;border-radius:10px;border:1px solid #A6E0CC;padding:14px 16px;font-size:13px;color:#085041;margin-bottom:24px;">Voided by ${data.reviewerName} — no further action needed.</div>`
    : `<div style="background:#FDEDEC;border-radius:10px;border:1px solid #F5B7B1;padding:14px 16px;font-size:13px;color:#922B21;margin-bottom:24px;">${data.reviewerName} left this ${sideLabel} active. Follow up as needed.</div>`
  const noteBlock = data.reviewNote
    ? `<div style="background:#FAFAF8;border-radius:10px;border:1px solid #E8E8E4;padding:14px 16px;font-size:13px;color:#1A1A2E;margin-bottom:24px;">
        <div style="font-weight:600;margin-bottom:4px;">${data.reviewerName}'s note:</div>
        <div style="white-space:pre-wrap;">${data.reviewNote}</div>
      </div>`
    : ''
  const requestNoteBlock = data.requestNote
    ? `<div style="font-size:12px;color:#666;margin-top:4px;font-style:italic;">Your original note: "${data.requestNote}"</div>`
    : ''
  const linkPath = data.side === 'statement' ? '/admin/statements' : '/admin/claims'
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">

  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo(accent)}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">${headerLabel}</div>
  </td></tr>

  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 16px;line-height:1.7;">${greeting}</p>
    <p style="font-size:15px;margin:0 0 20px;line-height:1.7;">${bodyLead}</p>

    ${banner}

    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        ${row('👤', 'Patient', `${data.patientName}${data.chartNumber ? ` (${data.chartNumber})` : ''}`)}
        ${row('💵', 'Amount', data.amount)}
        ${data.serviceDate ? row('📅', 'Service date', data.serviceDate) : ''}
        ${data.reasonLabel ? row('🏷️', 'Reason', data.reasonLabel) : ''}
      </td></tr>
    </table>

    ${noteBlock}
    ${requestNoteBlock}

    <a href="${PORTAL_URL}${linkPath}" style="display:inline-block;background:${accent};color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;margin-top:12px;">Open ${sideLabel}s</a>
  </td></tr>

  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    You're getting this because you submitted the write-off request.
  </td></tr>

</table>
</td></tr></table>
</body></html>`
}

function pickupNotificationEmail(data: { recipientName: string; acceptedBy: string; description: string }) {
  const firstName = data.recipientName.split(' ').slice(-2)[0]
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#1D9E75')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Patient picked up</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${firstName},<br><br>
  <strong>${data.acceptedBy}</strong> has picked up ${data.description}.</p>
  <div style="background:#E1F5EE;border-radius:10px;padding:14px 16px;font-size:13px;color:#085041;">
    This request is now covered — no action needed from you.
  </div>
</td></tr>
</table>
</td></tr></table>
</body></html>`
}

function ivFluidsEmailHtml(): string {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#1D9E75')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">IV fluids request received</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 16px;line-height:1.6;">Your request for in-home IV fluids has been received.</p>
  <p style="font-size:14px;margin:0 0 16px;line-height:1.7;color:#444;">One of our physicians or nurse practitioners will review the request and will schedule to consult with you via video telemedicine visit shortly. You will receive another email with the link to log into the ${PRACTICE_NAME} virtual visit room.</p>
  <p style="font-size:14px;margin:0 0 16px;line-height:1.7;color:#444;">Once you've had a chance to meet with the physician or nurse practitioner via video and they confirm and agree that IV fluids are medically appropriate and indicated, the IV fluids nurse will reach out to you to let you know what time she will be arriving at your home to administer the IV fluids.</p>
  ${pamBookingContactBlock()}
</td></tr>
</table></td></tr></table></body></html>`
}

function waitlistProviderEmail(data: {
  zip: string, state: string | null, visitType: string | null,
  preferredTime: string | null, providerName: string,
}) {
  const firstName = data.providerName.split(' ').slice(-2)[0]
  const stateLabel = data.state === 'NC' ? 'North Carolina' : data.state === 'SC' ? 'South Carolina' : data.state === 'VA' ? 'Virginia' : data.state || 'your state'
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
  <tr><td style="background:#1A1A2E;padding:28px 32px;">
    <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#EF9F27')}</div>
    <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">New waitlist entry — ${stateLabel}</div>
  </td></tr>
  <tr><td style="padding:32px;">
    <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${firstName},<br><br>
    A family in <strong>${stateLabel}</strong> has joined the waitlist. They're located in zip code <strong>${data.zip}</strong> — an area we don't currently serve.</p>
    <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;">
      <tr><td style="padding:20px;">
        ${data.visitType ? `<div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Visit type</span><br><span style="font-size:14px;font-weight:500;">${data.visitType}</span></div>` : ''}
        ${data.preferredTime ? `<div><span style="font-size:12px;color:#999;text-transform:uppercase;">Preferred time</span><br><span style="font-size:14px;font-weight:500;">${data.preferredTime}</span></div>` : ''}
      </td></tr>
    </table>
    <div style="background:#FAEEDA;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#633806;">
      If you're able to accommodate this family, view the waitlist in the admin portal to reach out.
    </div>
    <a href="${PORTAL_URL}/admin/waitlist" style="display:inline-block;background:#EF9F27;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View waitlist</a>
  </td></tr>
  <tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
    Zip code: ${data.zip} · ${stateLabel}
  </td></tr>
</table>
</td></tr></table>
</body></html>`
}

// ── Shared booking notification rule ─────────────────────────────────────────
// All booking types (family self-book, admin book, provider waitlist accept)
// call this one function. Change the rule here and it applies everywhere.

async function notifyBookingParties(
  sql: any,
  {
    familyEmail, familyPhone,
    provider,
    practiceId,
    familySubject, familyHtml, familySms,
    providerSubject, providerHtml, providerSms,
    adminSms,
    excludeAdminIds = [],
  }: {
    familyEmail?: string | null
    familyPhone?: string | null
    provider?: { id?: string; email?: string | null; phone?: string | null } | null
    practiceId?: string
    familySubject?: string; familyHtml?: string; familySms?: string
    providerSubject?: string; providerHtml?: string; providerSms?: string
    adminSms: string
    excludeAdminIds?: string[]
  }
) {
  // 1. Family confirmation — escalate to admins if we can't reach them.
  if ((familyEmail || familyPhone) && familySubject && familyHtml && familySms) {
    await notifyOrEscalate(sql, practiceId ?? null, {
      email: familyEmail ?? null, phone: familyPhone ?? null, role: 'family',
    }, {
      subject: familySubject, html: familyHtml, sms: familySms,
      context: 'booking confirmation',
    })
  }

  // 2. Assigned provider — escalate to admins if we can't reach them (they need
  // to know the appointment exists).
  if (provider && (provider.email || provider.phone) && providerSubject && providerHtml && providerSms) {
    await notifyOrEscalate(sql, practiceId ?? null, {
      email: provider.email ?? null, phone: provider.phone ?? null, role: 'provider',
    }, {
      subject: providerSubject, html: providerHtml, sms: providerSms,
      context: 'new appointment on your schedule',
    })
  }

  // 3. All admins — always notified. Previously deduped against the assigned
  // provider, but that hid missed notifications when the provider-path email/SMS
  // silently failed. Admin+provider users now get two messages on their own
  // bookings (one as provider, one as admin) — a small annoyance vs. missing a visit.
  // Same multi-tenant safety as notifyAdmins — refuse to broadcast
  // when the caller didn't scope. Pre-fix fell through to "all admins
  // across all practices," which is how Dr. Cash's test booking pinged
  // Sara + Pam. Sara 2026-11-16.
  if (!practiceId) {
    console.error('[notifyBookingParties] REFUSED admin fanout — missing practiceId. Admin SMS:', adminSms.slice(0, 120))
    return
  }
  const skipIds = new Set(excludeAdminIds)
  const practiceName = await resolvePracticeName(sql, practiceId)
  const admins = await sql`SELECT id, phone, email FROM providers WHERE is_admin = true AND practice_id = ${practiceId}::uuid`
  for (const admin of admins) {
    if (skipIds.has(admin.id)) continue
    if (admin.email) await sendEmail(admin.email, `[${practiceName} Admin] ${adminSms}`, `<p style="font-family:sans-serif;font-size:14px;color:#1A1A2E;">${adminSms}</p>`, practiceName).catch(e => console.error('Booking admin email failed:', e))
    if (admin.phone) await sendSMS(admin.phone, adminSms).catch(e => console.error('Booking admin SMS failed:', e))
  }
}

// ── Admin helpers ─────────────────────────────────────────────────────────────

// Resolve the human-readable practice name for notification bodies.
// Falls back to the env default if no row (shouldn't happen but keeps
// us from emailing a literal "null" to families). Sara 2026-11-16 —
// Dr. Cash booked a test appt that went out labeled "Pediatric
// Housecalls" because PRACTICE_NAME was build-time-hardcoded.
async function resolvePracticeName(sql: any, practiceId?: string | null): Promise<string> {
  if (!practiceId) return PRACTICE_NAME
  try {
    const [row] = await sql`SELECT name FROM practices WHERE id = ${practiceId}::uuid LIMIT 1`
    return (row?.name as string | undefined) || PRACTICE_NAME
  } catch { return PRACTICE_NAME }
}

// Resolve name + practice-model (pediatric vs adult/individual) so
// handlers can swap "your child" → "you", "the family" → "the patient"
// for non-pediatric practices. uses_pediatric_patients defaults true,
// so PHC + other peds practices keep their existing copy.
// Sara 2026-11-16 — Dr. Cash's emails must never say "parent" or
// child-centric phrasing.
async function resolvePracticeContext(sql: any, practiceId?: string | null): Promise<{ name: string; isPediatric: boolean }> {
  if (!practiceId) return { name: PRACTICE_NAME, isPediatric: true }
  try {
    const [row] = await sql`SELECT name, settings FROM practices WHERE id = ${practiceId}::uuid LIMIT 1`
    const name = (row?.name as string | undefined) || PRACTICE_NAME
    const s = (row?.settings ?? null) as Record<string, unknown> | null
    const isPediatric = s && typeof s === 'object' && 'uses_pediatric_patients' in s
      ? (s as any).uses_pediatric_patients !== false
      : true
    return { name, isPediatric }
  } catch { return { name: PRACTICE_NAME, isPediatric: true } }
}

async function notifyAdmins(sql: any, smsBody: string, practiceId?: string | null) {
  // Multi-tenant safety: refuse to fan out to every practice's admins
  // if the caller forgot to scope. Pre-2026-11-16 this silently fell
  // through to "all admins" which leaked Dr. Cash's test bookings to
  // Sara + Pam. Now a missing practiceId no-ops + logs.
  if (!practiceId) {
    console.error('[notifyAdmins] REFUSED — missing practiceId. SMS body:', smsBody.slice(0, 120))
    return
  }
  const admins = await sql`SELECT id, phone, email FROM providers WHERE is_admin = true AND practice_id = ${practiceId}::uuid`
  const practiceName = await resolvePracticeName(sql, practiceId)
  for (const admin of admins) {
    if (admin.email) await sendEmail(admin.email, `[${practiceName} Admin] ` + smsBody, `<p style="font-family:sans-serif;font-size:14px;color:#1A1A2E;">${smsBody}</p>`, practiceName).catch(e => console.error('Admin email failed:', e))
    if (admin.phone) await sendSMS(admin.phone, smsBody).catch(e => console.error('Admin SMS failed:', e))
  }
}

async function notifyAllProviders(
  sql: any,
  smsBody: string,
  emailSubject: string,
  makeHtml: (providerName: string) => string,
  excludeId?: string | null,
  practiceId?: string | null,
) {
  // Same multi-tenant safety as notifyAdmins. Pre-fix, a missing
  // practiceId blasted every active provider across every practice.
  if (!practiceId) {
    console.error('[notifyAllProviders] REFUSED — missing practiceId. SMS body:', smsBody.slice(0, 120))
    return
  }
  const providers = await sql`SELECT id, name, phone, email FROM providers WHERE (is_active = true OR role = 'admin') AND practice_id = ${practiceId}::uuid`
  for (const prov of providers) {
    if (excludeId && prov.id === excludeId) continue
    if (prov.email) await sendEmail(prov.email, emailSubject, makeHtml(prov.name)).catch(e => console.error('notifyAllProviders email failed:', e))
    if (prov.phone) await sendSMS(prov.phone, smsBody).catch(e => console.error('notifyAllProviders SMS failed:', e))
  }
}

// ── Main handler ──────────────────────────────────────────────────────────────

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const sql = neon(process.env.DATABASE_URL!)

  try {
    const body = req.body

    // ── Waitlist notification ──────────────────────────────────────────────────
    if (body.type === 'waitlist') {
      console.error('[notifications] waitlist triggered, entryId:', body.waitlistEntryId)
      const [entry] = await sql`SELECT * FROM waitlist_entries WHERE id = ${body.waitlistEntryId}::uuid`
      if (!entry) throw new Error('Waitlist entry not found')
      console.error('[notifications] entry found, state:', entry.state, 'zip:', entry.zip)

      const practiceId = (entry.practice_id as string | null) ?? null
      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, practiceId)
      const stateLabel = entry.state === 'NC' ? 'North Carolina' : entry.state === 'SC' ? 'South Carolina' : entry.state === 'VA' ? 'Virginia' : entry.state || 'your state'
      const providerSmsBody = `${practiceName}: New waitlist entry. View: ${PORTAL_URL}/waitlist`

      // Notify providers licensed in the patient's state — scope to the
      // waitlist entry's practice so Cash's entries don't ping PHC
      // providers (and vice versa).
      const stateProviders = practiceId
        ? await sql`SELECT id, name, role, phone, email, states FROM providers WHERE role != 'admin' AND is_active = true AND practice_id = ${practiceId}::uuid`
        : []
      console.error('[notifications] active providers found:', stateProviders.length)
      for (const prov of stateProviders) {
        const provStates: string[] = (prov.states ?? []) as string[]
        const stateFiltered = ['MD', 'PNP'].includes(prov.role)
        if (stateFiltered && entry.state && provStates.length > 0 && !provStates.includes(entry.state)) continue
        console.error('[notifications] notifying provider:', prov.name, 'email:', !!prov.email, 'phone:', !!prov.phone)
        if (prov.email) {
          await sendEmail(
            prov.email,
            `[Waitlist] New family in ${stateLabel} — zip ${entry.zip}`,
            waitlistProviderEmail({
              zip: entry.zip,
              state: entry.state,
              visitType: entry.visit_type,
              preferredTime: entry.preferred_time_window,
              providerName: prov.name,
            }),
            practiceName,
          ).catch(err => console.error('[notifications] email failed for', prov.name, err))
        }
        if (prov.phone) await sendSMS(prov.phone, providerSmsBody).catch(err => console.error('[notifications] SMS failed for', prov.name, err))
      }

      const admins = practiceId
        ? await sql`SELECT id, phone, email FROM providers WHERE is_admin = true AND practice_id = ${practiceId}::uuid`
        : []
      console.error('[notifications] admins found:', admins.length)
      for (const admin of admins) {
        console.error('[notifications] notifying admin email:', !!admin.email, 'phone:', !!admin.phone)
        if (admin.email) await sendEmail(admin.email, `[Admin Waitlist] New entry — zip ${entry.zip}, ${stateLabel}`, waitlistProviderEmail({ zip: entry.zip, state: entry.state, visitType: entry.visit_type, preferredTime: entry.preferred_time_window, providerName: 'Admin' }), practiceName).catch(err => console.error('[notifications] admin email failed', err))
        if (admin.phone) await sendSMS(admin.phone, `${practiceName}: New waitlist entry. View: ${PORTAL_URL}/admin/waitlist`).catch(err => console.error('[notifications] admin SMS failed', err))
      }

      // Confirm to the family that they've been added
      if (entry.family_id) {
        const [family] = await sql`SELECT email, phone, display_name FROM family_profiles WHERE id = ${entry.family_id}::uuid`
        const greeting = family?.display_name ? `Hi ${family.display_name.split(' ')[0]},` : 'Hi there,'
        const familyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#EF9F27')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">You're on the waitlist</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 16px;line-height:1.6;">${greeting}<br><br>
  You've been added to the ${practiceName} waitlist. We'll notify you as soon as a provider in ${stateLabel} is available to see ${isPediatric ? 'your child' : 'you'}.</p>
  <div style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;padding:16px 20px;margin-bottom:24px;">
    ${entry.visit_type ? `<div style="margin-bottom:8px;"><span style="font-size:11px;color:#999;text-transform:uppercase;">Visit type</span><br><span style="font-size:14px;font-weight:500;">${entry.visit_type}</span></div>` : ''}
    ${entry.preferred_time_window ? `<div><span style="font-size:11px;color:#999;text-transform:uppercase;">Preferred time</span><br><span style="font-size:14px;font-weight:500;">${entry.preferred_time_window}</span></div>` : ''}
  </div>
  <div style="background:#FAEEDA;border-radius:10px;padding:14px 16px;font-size:13px;color:#633806;">
    You'll receive a text and email the moment a provider picks up your request. No action is needed from you in the meantime.
  </div>
  <div style="margin-top:24px;text-align:center;">
    <a href="${PORTAL_URL}/api/waitlist/leave?id=${entry.id}" style="display:inline-block;background:#F1EFE8;color:#555;text-decoration:none;font-size:13px;font-weight:500;padding:10px 20px;border-radius:8px;border:1px solid #E8E8E4;">Remove me from the waitlist</a>
  </div>
  ${pamBookingContactBlock()}
</td></tr>
</table></td></tr></table></body></html>`
        if (family?.email) await sendEmail(family.email, `You're on the ${practiceName} waitlist`, familyHtml, practiceName).catch(e => console.error('Waitlist family confirmation email failed:', e))
        if (family?.phone) await sendSMS(family.phone, `${practiceName}: You've been added to the waitlist. We'll text you as soon as a provider is available. Questions? Log in at ${PORTAL_URL}/family/dashboard`).catch(e => console.error('Waitlist family confirmation SMS failed:', e))
      }

      return res.json({ ok: true })
    }

    // ── Waitlist accepted notification ────────────────────────────────────────
    if (body.type === 'waitlist_accepted') {
      const [entry] = await sql`SELECT * FROM waitlist_entries WHERE id = ${body.waitlistEntryId}::uuid`
      if (!entry) throw new Error('Entry not found')

      const waitlistAcceptedPracticeId = (entry.practice_id as string | null) ?? null
      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, waitlistAcceptedPracticeId)
      const [family] = await sql`SELECT email, display_name, phone FROM family_profiles WHERE id = ${entry.family_id}::uuid`

      const greeting = family?.display_name ? `Hi ${family.display_name.split(' ')[0]},` : 'Hi there,'
      const dateFormatted = new Date(body.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

      const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#1D9E75')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Good news — a provider has accepted your request</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">${greeting}<br><br>
  A ${practiceName} provider has accepted your waitlist request and scheduled an appointment for you!</p>
  <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;"><tr><td style="padding:20px;">
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Provider</span><br><span style="font-size:14px;font-weight:500;">${body.providerName}</span></div>
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Date</span><br><span style="font-size:14px;font-weight:500;">${dateFormatted}</span></div>
    <div><span style="font-size:12px;color:#999;text-transform:uppercase;">Time</span><br><span style="font-size:14px;font-weight:500;">${body.time}</span></div>
  </td></tr></table>
  <div style="background:#E1F5EE;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#085041;">
    Your provider will be in touch before the visit to confirm details and collect any additional information needed.
  </div>
  <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1D9E75;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my appointments</a>
</td></tr>
</table></td></tr></table></body></html>`

      // Accepting provider gets the same confirmation flow as the admin-
      // booked / family self-book paths. Previously nulled under the
      // reasoning "they initiated the acceptance themselves, no need to
      // notify them" — but Shaoleen Daly 2026-12-03 picked up Robert
      // Podlucky and expected the email+SMS receipt. Memory
      // feedback_notify_everyone_on_appt_events.md is the standing rule:
      // notify everyone on every appointment event, no piecemeal wiring.
      let acceptingProvider: { id: string; email: string | null; phone: string | null } | null = null
      if (body.providerId) {
        const [p] = await sql`SELECT id, email, phone FROM providers WHERE id = ${body.providerId}::uuid LIMIT 1`
        if (p) acceptingProvider = { id: p.id as string, email: p.email as string | null, phone: p.phone as string | null }
      }

      await notifyBookingParties(sql, {
        familyEmail: family?.email,
        familyPhone: family?.phone,
        provider: acceptingProvider,
        practiceId: waitlistAcceptedPracticeId ?? undefined,
        familySubject: `Your appointment is confirmed — ${dateFormatted} at ${body.time}`,
        familyHtml: html,
        familySms: `${practiceName}: ${body.providerName} has accepted your waitlist request and will see ${isPediatric ? 'your child' : 'you'} on ${dateFormatted} at ${body.time}. Log in for details: ${PORTAL_URL}/family/dashboard`,
        providerSubject: `Waitlist pickup confirmed — ${dateFormatted} at ${body.time}`,
        providerHtml: providerNotificationEmail({
          visitType: (entry.visit_type as string | null) ?? 'Waitlist visit',
          date: dateFormatted,
          time: body.time,
          zone: (entry.zip as string | null) ?? '',
          ref: entry.id as string,
          providerName: body.providerName,
        }),
        providerSms: `${practiceName}: Confirmed — your waitlist pickup on ${dateFormatted} at ${body.time}. View: ${PORTAL_URL}/today`,
        adminSms: `${practiceName}: Waitlist patient booked for ${dateFormatted} at ${body.time}. View: ${PORTAL_URL}/admin/waitlist`,
      })

      const pickupDesc = `a waitlist patient (zip ${entry.zip}${entry.state ? `, ${entry.state}` : ''})`
      const pickupSms = `${practiceName}: A waitlist patient has been picked up. View: ${PORTAL_URL}/broadcasts`
      await notifyAllProviders(
        sql,
        pickupSms,
        `[Pickup] ${body.providerName} accepted a waitlist patient — zip ${entry.zip}`,
        (name) => pickupNotificationEmail({ recipientName: name, acceptedBy: body.providerName, description: pickupDesc }),
        body.providerId ?? null,
        waitlistAcceptedPracticeId ?? undefined,
      )

      return res.json({ ok: true })
    }

    // ── Slot opened (appointment cancelled → notify waitlist families) ─────────
    if (body.type === 'slot_opened') {
      const { providerId, zone, visitType, date, time, matchingZips } = body
      let providerName: string = body.providerName || ''
      let slotPracticeId: string | null = null
      if (providerId) {
        const [prov] = await sql`SELECT name, practice_id FROM providers WHERE id = ${providerId}::uuid`
        if (!providerName) providerName = prov?.name || 'Your provider'
        slotPracticeId = prov?.practice_id ?? null
      }

      // If caller didn't supply matchingZips, look them up from the zone name
      let zipsToMatch: string[] = matchingZips ?? []
      if (!zipsToMatch.length && zone && slotPracticeId) {
        const [zoneRow] = await sql`SELECT zips FROM practice_zones WHERE zone_name = ${zone} AND practice_id = ${slotPracticeId}::uuid LIMIT 1`
        zipsToMatch = zoneRow?.zips ?? []
      }

      if (!zipsToMatch.length) {
        return res.json({ ok: true, notified: 0 })
      }

      const entries = slotPracticeId
        ? await sql`SELECT id, family_id, zip FROM waitlist_entries WHERE zip = ANY(${zipsToMatch}::text[]) AND status = 'waiting' AND practice_id = ${slotPracticeId}::uuid`
        : await sql`SELECT id, family_id, zip FROM waitlist_entries WHERE zip = ANY(${zipsToMatch}::text[]) AND status = 'waiting'`

      if (!entries?.length) {
        return res.json({ ok: true, notified: 0 })
      }

      const dateFormatted = formatDate(date)

      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

      for (const entry of entries) {
        if (slotPracticeId) {
          await sql`INSERT INTO slot_offers (practice_id, waitlist_entry_id, provider_id, provider_name, visit_type, offered_date, offered_time, zone, status, expires_at)
            VALUES (${slotPracticeId}::uuid, ${entry.id}::uuid, ${providerId}::uuid, ${providerName}, ${visitType}, ${date}, ${time}, ${zone}, 'pending', ${expiresAt}::timestamptz)`
        } else {
          await sql`INSERT INTO slot_offers (waitlist_entry_id, provider_id, provider_name, visit_type, offered_date, offered_time, zone, status, expires_at)
            VALUES (${entry.id}::uuid, ${providerId}::uuid, ${providerName}, ${visitType}, ${date}, ${time}, ${zone}, 'pending', ${expiresAt}::timestamptz)`
        }

        const [fam] = await sql`SELECT email, display_name FROM family_profiles WHERE id = ${entry.family_id}::uuid`
        if (!fam?.email) continue

        const greeting = fam.display_name ? `Hi ${fam.display_name.split(' ')[0]},` : 'Hi there,'

        const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#1D9E75')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">A slot has opened up for you</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">${greeting}<br><br>
  Good news — a provider in your area has an opening and you're at the top of the waitlist!</p>
  <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;"><tr><td style="padding:20px;">
    <div style="font-size:18px;font-weight:600;margin-bottom:16px;">${visitType || 'In-home visit'}</div>
    ${row('👩‍⚕️', 'Provider', providerName)}
    ${row('📅', 'Date', dateFormatted)}
    ${row('🕐', 'Time', time)}
    ${row('📍', 'Area', zone || '')}
  </td></tr></table>
  <div style="background:#FAEEDA;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#633806;">
    <strong>This offer expires in 24 hours.</strong> Log in to your portal to accept or decline. If you don't respond, the slot will be offered to the next family on the waitlist.
  </div>
  <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1D9E75;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">Claim this slot →</a>
  ${pamBookingContactBlock()}
</td></tr>
</table></td></tr></table></body></html>`

        await sendEmail(fam.email, `A slot opened up — ${dateFormatted} at ${time} with ${providerName}`, html).catch(e => console.error('Slot opened family email failed:', e))
      }

      return res.json({ ok: true, notified: entries.length })
    }

    // ── Slot offer accepted (family claims open slot) ─────────────────────────
    if (body.type === 'slot_offer_accepted') {
      const [offer] = await sql`SELECT * FROM slot_offers WHERE id = ${body.offerId}::uuid`

      if (!offer || offer.status !== 'pending') {
        return res.status(400).json({ ok: false, error: 'Offer not available' })
      }

      const [entry] = await sql`SELECT family_id, zip FROM waitlist_entries WHERE id = ${offer.waitlist_entry_id}::uuid`

      // Convert offered_time ("2:00 PM") to 24h
      const [t, ampm] = offer.offered_time.split(' ')
      let [h, m] = t.split(':').map(Number)
      if (ampm === 'PM' && h !== 12) h += 12
      if (ampm === 'AM' && h === 12) h = 0
      const time24 = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`

      const offerPracticeId: string | null = offer.practice_id ?? null
      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, offerPracticeId)
      const offerRef = `PUC-${offer.id.slice(0, 8).toUpperCase()}`
      const offerVisitType = offer.visit_type || 'In-home sick visit'
      const offerZone = offer.zone || ''
      // Notes must start with "Ref: <code>" so cancel/reschedule cascades and
      // notification lookups can find this appointment via the shared ref code.
      const offerNotes = `Ref: ${offerRef}|From waitlist slot offer|Zip: ${entry?.zip || ''}`

      // Block check for the slot-offer accept path. Same rule as
      // /api/appointments POST (Sara 2026-12-14): a block on the
      // provider's schedule means no booking during that time, period.
      // Previously this path inserted raw with no overlap or block
      // check, so a waitlist slot offer could land directly on top of
      // a block the provider had set. If a conflict exists we return
      // ok:false with a clear error and the slot_offer stays 'offered'
      // so the parent can pick a different time.
      const offerHmsToMin = (s: string) => {
        const [h, m] = String(s).split(':').map(Number)
        return h * 60 + (m || 0)
      }
      const offerDur = 60  // slot offers don't carry duration; default to 60min
      const offerStart = offerHmsToMin(time24)
      const offerEnd = offerStart + offerDur
      const appts = await sql`
        SELECT scheduled_time, COALESCE(duration_minutes, 60) AS duration_minutes
        FROM appointments
        WHERE provider_id = ${offer.provider_id}::uuid
          AND scheduled_date = ${offer.offered_date}::date
          AND status != 'cancelled'`
      for (const row of appts as Array<{ scheduled_time: string; duration_minutes: number }>) {
        const exStart = offerHmsToMin(String(row.scheduled_time))
        const exEnd = exStart + (row.duration_minutes ?? 60)
        if (offerStart < exEnd && offerEnd > exStart) {
          return res.json({ ok: false, error: 'This provider already has another appointment at that time.' })
        }
      }
      const blocksForOffer = await sql`
        SELECT all_day, start_time::text AS start_time, end_time::text AS end_time, label, reason
        FROM schedule_blocks
        WHERE provider_id = ${offer.provider_id}::uuid
          AND (
            date = ${offer.offered_date}::date
            OR (start_date IS NOT NULL AND end_date IS NOT NULL
                AND start_date <= ${offer.offered_date}::date
                AND end_date   >= ${offer.offered_date}::date)
          )`
      for (const b of blocksForOffer as Array<{ all_day: boolean; start_time: string | null; end_time: string | null; label: string | null; reason: string | null }>) {
        if (b.reason && b.reason.startsWith('appt:')) continue
        if (b.all_day) {
          return res.json({ ok: false, error: 'This provider has blocked this entire day. Please pick a different slot.' })
        }
        if (!b.start_time || !b.end_time) continue
        const bStart = offerHmsToMin(b.start_time)
        const bEnd = offerHmsToMin(b.end_time)
        if (offerStart < bEnd && offerEnd > bStart) {
          const lbl = b.label ? ` (${b.label})` : ''
          return res.json({ ok: false, error: `This time falls inside a block on the provider's schedule${lbl}.` })
        }
      }
      const tbs = await sql`
        SELECT label, start_time::text AS start_time, end_time::text AS end_time
        FROM time_blocks
        WHERE provider_id = ${offer.provider_id}::uuid
          AND date = ${offer.offered_date}::date
          AND start_time IS NOT NULL AND end_time IS NOT NULL`
      for (const tb of tbs as Array<{ label: string | null; start_time: string; end_time: string }>) {
        const tbStart = offerHmsToMin(tb.start_time)
        const tbEnd = offerHmsToMin(tb.end_time)
        if (offerStart < tbEnd && offerEnd > tbStart) {
          const lbl = tb.label ? ` (${tb.label})` : ''
          return res.json({ ok: false, error: `This time falls inside a block on the provider's schedule${lbl}.` })
        }
      }

      if (offerPracticeId) {
        // Raw INSERT — this path used to delegate to createAppointmentCore for
        // overlap + pairing logic, but that lived in api/lib/ which Vercel
        // excludes from bundling. Kept simple to avoid the 500. TODO: rewire
        // through the shared helper once it lives outside _lib.
        await sql`INSERT INTO appointments (practice_id, provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes)
          VALUES (${offerPracticeId}::uuid, ${offer.provider_id}::uuid, ${offerVisitType}, ${offerZone}, ${time24}, ${offer.offered_date}, 'upcoming', ${offerNotes})`
        await sql`INSERT INTO booking_requests (practice_id, family_id, child_ids, visit_type, zone, preferred_date, preferred_time, status, confirmed_provider_id, reference_code)
          VALUES (${offerPracticeId}::uuid, ${entry?.family_id}::uuid, '{}', ${offerVisitType}, ${offerZone}, ${offer.offered_date}, ${offer.offered_time}, 'confirmed', ${offer.provider_id}::uuid, ${offerRef})`
      } else {
        // Legacy pre-multitenant fallback — no practice_id available. Very old
        // offers only; kept for backwards compatibility.
        await sql`INSERT INTO appointments (provider_id, visit_type, zone, scheduled_time, scheduled_date, status, notes)
          VALUES (${offer.provider_id}::uuid, ${offerVisitType}, ${offerZone}, ${time24}, ${offer.offered_date}, 'upcoming', ${offerNotes})`
        await sql`INSERT INTO booking_requests (family_id, child_ids, visit_type, zone, preferred_date, preferred_time, status, confirmed_provider_id, reference_code)
          VALUES (${entry?.family_id}::uuid, '{}', ${offerVisitType}, ${offerZone}, ${offer.offered_date}, ${offer.offered_time}, 'confirmed', ${offer.provider_id}::uuid, ${offerRef})`
      }

      await sql`UPDATE slot_offers SET status = 'accepted' WHERE id = ${offer.id}::uuid`
      await sql`UPDATE waitlist_entries SET status = 'converted' WHERE id = ${offer.waitlist_entry_id}::uuid`

      const [fam] = await sql`SELECT email, display_name, phone FROM family_profiles WHERE id = ${entry?.family_id}::uuid`
      const dateFormatted = formatDate(offer.offered_date)

      if (fam?.email) {
        const greeting = fam.display_name ? `Hi ${fam.display_name.split(' ')[0]},` : 'Hi there,'
        const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#1D9E75')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Appointment confirmed</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">${greeting}<br><br>
  You're all set! Your appointment has been confirmed.</p>
  <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;"><tr><td style="padding:20px;">
    <div style="font-size:18px;font-weight:600;margin-bottom:16px;">${offer.visit_type || 'In-home visit'}</div>
    ${row('👩‍⚕️', 'Provider', offer.provider_name)}
    ${row('📅', 'Date', dateFormatted)}
    ${row('🕐', 'Time', offer.offered_time)}
    ${row('📍', 'Area', offer.zone || '')}
  </td></tr></table>
  <div style="background:#E1F5EE;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#085041;">
    Your provider will be in touch before the visit. Please make sure you're available at the visit address${isPediatric ? ' with your child ready' : ''}.
  </div>
  <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1A1A2E;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my appointments</a>
  ${pamBookingContactBlock()}
</td></tr>
<tr><td style="padding:20px 32px;border-top:1px solid #E8E8E4;font-size:11px;color:#999;text-align:center;">
  Booking reference: <strong style="font-family:monospace;">${offer.id.slice(0, 8).toUpperCase()}</strong>
</td></tr>
</table></td></tr></table></body></html>`

        await sendEmail(fam.email, `Confirmed: ${offer.visit_type || 'Appointment'} on ${dateFormatted}`, html).catch(e => console.error('Slot offer accepted family email failed:', e))
      }
      if (fam?.phone) {
        await sendSMS(fam.phone, `${practiceName}: Your appointment is confirmed — ${offer.visit_type || 'visit'} on ${dateFormatted} at ${offer.offered_time} with ${offer.provider_name}. View details: ${PORTAL_URL}/family/dashboard`).catch(e => console.error('Slot offer accepted family SMS failed:', e))
      }

      const [offerProv] = await sql`SELECT email, phone FROM providers WHERE id = ${offer.provider_id}::uuid`
      if (offerProv?.email) {
        await sendEmail(
          offerProv.email,
          `[Provider] Waitlist patient claimed your open slot — ${dateFormatted} at ${offer.offered_time}`,
          providerNotificationEmail({
            visitType: offer.visit_type || 'In-home visit',
            date: dateFormatted,
            time: offer.offered_time,
            zone: offer.zone || '',
            ref: offer.id.slice(0, 8).toUpperCase(),
            providerName: offer.provider_name,
          })
        ).catch(e => console.error('Slot offer accepted provider email failed:', e))
      }
      if (offerProv?.phone) {
        await sendSMS(offerProv.phone, `${practiceName}: A waitlist family has claimed your open slot on ${dateFormatted} at ${offer.offered_time}. View your schedule: ${PORTAL_URL}`).catch(e => console.error('Slot offer accepted provider SMS failed:', e))
      }

      await notifyAdmins(sql, `${practiceName}: Waitlist slot claimed — ${offer.visit_type || 'visit'} on ${dateFormatted} at ${offer.offered_time} with ${offer.provider_name}. View: ${PORTAL_URL}/admin/schedule`, offerPracticeId ?? undefined)

      const pickupDesc = `a waitlist slot (${offer.zone || 'unknown zone'}, ${dateFormatted} at ${offer.offered_time})`
      await notifyAllProviders(
        sql,
        `${practiceName}: A waitlist family claimed an open slot. View: ${PORTAL_URL}/admin/schedule`,
        `[Pickup] Waitlist family claimed ${offer.provider_name}'s open slot — ${dateFormatted}`,
        (name) => pickupNotificationEmail({ recipientName: name, acceptedBy: 'A waitlist family', description: pickupDesc }),
        offer.provider_id,
        offerPracticeId ?? undefined,
      )

      return res.json({ ok: true })
    }

    // ── Family or admin removed from waitlist — notify family + providers ────
    if (body.type === 'waitlist_removed') {
      const [entry] = await sql`SELECT family_id, zip, state, visit_type, practice_id FROM waitlist_entries WHERE id = ${body.waitlistEntryId}::uuid`
      if (!entry) return res.json({ ok: false, error: 'Entry not found' })

      const practiceName = await resolvePracticeName(sql, entry.practice_id)

      // Notify family
      if (entry.family_id) {
        const [fam] = await sql`SELECT email, display_name, phone FROM family_profiles WHERE id = ${entry.family_id}::uuid`
        if (fam) {
          const greeting = fam.display_name ? `Hi ${fam.display_name.split(' ')[0]},` : 'Hi there,'
          const famHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#EF9F27')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Waitlist update</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">${greeting}<br><br>
  We wanted to let you know that your spot on our waitlist has been removed. This may be because we were unable to reach you, or the request was no longer needed.</p>
  <p style="font-size:14px;line-height:1.6;color:#555;margin:0 0 24px;">If you'd still like to see a provider, you're welcome to rebook through your portal at any time.</p>
  <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1A1A2E;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">Go to my portal</a>
</td></tr>
</table></td></tr></table></body></html>`
          if (fam.email) await sendEmail(fam.email, `Waitlist update — ${practiceName}`, famHtml, practiceName).catch(e => console.error('Waitlist removed family email failed:', e))
          if (fam.phone) await sendSMS(fam.phone, `${practiceName}: Your waitlist spot has been removed. If you still need a visit, you can rebook at ${PORTAL_URL}/family/dashboard`).catch(e => console.error('Waitlist removed family SMS failed:', e))
        }
      }

      // Notify providers in the patient's state
      const stateLabel = entry.state === 'NC' ? 'North Carolina' : entry.state === 'SC' ? 'South Carolina' : entry.state === 'VA' ? 'Virginia' : entry.state || 'your state'
      const removedProviders = await sql`SELECT name, email, phone, states, role FROM providers WHERE role != 'admin' AND is_active = true AND practice_id = ${entry.practice_id}::uuid`
      for (const prov of removedProviders) {
        const provStates: string[] = (prov.states ?? []) as string[]
        if (['MD', 'PNP'].includes(prov.role) && entry.state && provStates.length > 0 && !provStates.includes(entry.state)) continue
        const provHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#EF9F27')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Waitlist update — ${stateLabel}</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${prov.name},<br><br>
  A family has removed themselves from the waitlist in <strong>${stateLabel}</strong>${entry.zip ? ` (zip ${entry.zip})` : ''}.</p>
  <a href="${PORTAL_URL}/admin/waitlist" style="display:inline-block;background:#1A1A2E;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View waitlist</a>
</td></tr>
</table></td></tr></table></body></html>`
        if (prov.email) await sendEmail(prov.email, `[Waitlist] Family removed — ${stateLabel}`, provHtml).catch(() => {})
        if (prov.phone) await sendSMS(prov.phone, `${practiceName}: A family has removed themselves from the waitlist in ${stateLabel}${entry.zip ? ` (zip ${entry.zip})` : ''}. View: ${PORTAL_URL}/admin/waitlist`).catch(() => {})
      }

      return res.json({ ok: true })
    }

    // ── Admin booked appointment from patient chart ───────────────────────────
    if (body.type === 'admin_booked' || body.type === 'chart_booked') {
      const [appt] = await sql`SELECT * FROM appointments WHERE id = ${body.appointmentId}::uuid LIMIT 1`
      if (!appt) return res.json({ ok: false, error: 'Appointment not found' })

      const bookedPracticeId = (appt.practice_id as string | null) ?? null
      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, bookedPracticeId)
      const [child] = appt.child_id
        ? await sql`SELECT first_name, last_name, family_id FROM children WHERE id = ${appt.child_id}::uuid LIMIT 1`
        : [null]
      const [family] = child?.family_id
        ? await sql`SELECT email, phone, display_name FROM family_profiles WHERE id = ${child.family_id}::uuid LIMIT 1`
        : [null]
      const [provider] = appt.provider_id
        ? await sql`SELECT name, email, phone FROM providers WHERE id = ${appt.provider_id}::uuid LIMIT 1`
        : [null]

      const childName = child ? `${child.first_name} ${child.last_name}`.trim() : (isPediatric ? 'your child' : 'you')
      const providerName = provider?.name ?? 'Your provider'
      const dateFormatted = formatDate(appt.scheduled_date)
      const timeStr = (() => {
        const t = appt.scheduled_time ?? ''
        if (!t) return ''
        const [h, m] = t.split(':').map(Number)
        const ampm = h >= 12 ? 'PM' : 'AM'
        const hr = h % 12 || 12
        return `${hr}:${String(m).padStart(2, '0')} ${ampm}`
      })()

      const familyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#7F77DD')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Appointment Confirmed</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${family?.display_name ?? 'there'},<br><br>
  An appointment has been scheduled for <strong>${childName}</strong>. Here are the details:</p>
  <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;"><tr><td style="padding:20px;">
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Visit Type</span><br><span style="font-size:14px;font-weight:500;">${appt.visit_type}</span></div>
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Provider</span><br><span style="font-size:14px;font-weight:500;">${providerName}</span></div>
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Date</span><br><span style="font-size:14px;font-weight:500;">${dateFormatted}</span></div>
    ${timeStr ? `<div><span style="font-size:12px;color:#999;text-transform:uppercase;">Time</span><br><span style="font-size:14px;font-weight:500;">${timeStr}</span></div>` : ''}
  </td></tr></table>
  <div style="background:#E1F5EE;border-radius:10px;padding:14px 16px;margin-bottom:24px;font-size:13px;color:#085041;">
    Your provider will arrive within 15 minutes of your scheduled time. Please be available at your address with ${childName} ready.
  </div>
  <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1D9E75;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my appointments</a>
</td></tr>
</table></td></tr></table></body></html>`

      await notifyBookingParties(sql, {
        familyEmail: family?.email,
        familyPhone: family?.phone,
        provider: provider ? { id: appt.provider_id, email: provider.email, phone: provider.phone } : null,
        practiceId: bookedPracticeId ?? undefined,
        familySubject: `Appointment confirmed — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} · ${practiceName}`,
        familyHtml,
        familySms: `${practiceName}: Appointment confirmed for ${childName} on ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} with ${providerName}. Log in for details: ${PORTAL_URL}/family/dashboard`,
        providerSubject: `New appointment — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}`,
        providerHtml: providerNotificationEmail({ visitType: appt.visit_type, date: dateFormatted, time: timeStr, zone: appt.zone ?? '', ref: appt.id, providerName }),
        providerSms: `${practiceName}: New appointment on your schedule — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}. View: ${PORTAL_URL}/today`,
        adminSms: `${practiceName}: New appointment booked for ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}. View: ${PORTAL_URL}/admin/schedule`,
      })
      return res.json({ ok: true })
    }

    // ── Appointment rescheduled ───────────────────────────────────────────────
    if (body.type === 'appointment_rescheduled') {
      const [appt] = await sql`SELECT * FROM appointments WHERE id = ${body.appointmentId}::uuid LIMIT 1`
      if (!appt) return res.json({ ok: false, error: 'Appointment not found' })

      const [child] = appt.child_id
        ? await sql`SELECT first_name, last_name, family_id FROM children WHERE id = ${appt.child_id}::uuid LIMIT 1`
        : [null]
      const [family] = child?.family_id
        ? await sql`SELECT email, phone, display_name FROM family_profiles WHERE id = ${child.family_id}::uuid LIMIT 1`
        : [null]
      // appt.provider_id is the NEW provider after the update
      const [newProvider] = appt.provider_id
        ? await sql`SELECT id, name, email, phone FROM providers WHERE id = ${appt.provider_id}::uuid LIMIT 1`
        : [null]
      // oldProviderId passed from UI before the update — only present when provider changed
      const oldProviderId: string | null = body.oldProviderId ?? null
      const providerChanged = oldProviderId && oldProviderId !== appt.provider_id
      const [oldProvider] = providerChanged
        ? await sql`SELECT id, name, email, phone FROM providers WHERE id = ${oldProviderId}::uuid LIMIT 1`
        : [null]

      const childName = child ? `${child.first_name} ${child.last_name}`.trim() : (isPediatric ? 'your child' : 'you')
      const newProviderName = newProvider?.name ?? 'Your provider'
      const dateFormatted = formatDate(appt.scheduled_date)
      const timeStr = (() => {
        const t = appt.scheduled_time ?? ''
        if (!t) return ''
        const [h, m] = t.split(':').map(Number)
        const ampm = h >= 12 ? 'PM' : 'AM'
        return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${ampm}`
      })()

      // 1. Family — one notification with the full updated picture
      const familyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;letter-spacing:-0.3px;">${logo('#7F77DD')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Appointment Rescheduled</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${family?.display_name ?? 'there'},<br><br>
  Your appointment for <strong>${childName}</strong> has been rescheduled. Here are the updated details:</p>
  <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;"><tr><td style="padding:20px;">
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Visit Type</span><br><span style="font-size:14px;font-weight:500;">${appt.visit_type}</span></div>
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">Provider</span><br><span style="font-size:14px;font-weight:500;">${newProviderName}</span></div>
    <div style="margin-bottom:10px;"><span style="font-size:12px;color:#999;text-transform:uppercase;">New Date</span><br><span style="font-size:14px;font-weight:500;">${dateFormatted}</span></div>
    ${timeStr ? `<div><span style="font-size:12px;color:#999;text-transform:uppercase;">New Time</span><br><span style="font-size:14px;font-weight:500;">${timeStr}</span></div>` : ''}
  </td></tr></table>
  <a href="${PORTAL_URL}/family/dashboard" style="display:inline-block;background:#1D9E75;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my appointments</a>
  ${pamBookingContactBlock()}
</td></tr>
</table></td></tr></table></body></html>`

      const reschedPracticeId = (appt.practice_id ?? null) as string | null
      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, reschedPracticeId)

      // 1. Family — escalate on hard fail.
      if (family?.email || family?.phone) {
        await notifyOrEscalate(sql, reschedPracticeId, {
          name: family?.display_name ?? null, email: family?.email ?? null, phone: family?.phone ?? null, role: 'family',
        }, {
          subject: `Appointment rescheduled — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} · ${practiceName}`,
          html: familyHtml,
          sms: `${practiceName}: Your appointment for ${childName} has been rescheduled to ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} with ${newProviderName}.`,
          context: 'appointment rescheduled — new date/time',
        })
      }

      // 2. New provider — escalate on hard fail.
      if (newProvider && (newProvider.email || newProvider.phone)) {
        const provHtml = providerNotificationEmail({ visitType: appt.visit_type, date: dateFormatted, time: timeStr, zone: appt.zone ?? '', ref: appt.id, providerName: newProviderName })
        await notifyOrEscalate(sql, reschedPracticeId, {
          name: newProviderName, email: newProvider.email ?? null, phone: newProvider.phone ?? null, role: 'provider',
        }, {
          subject: `Appointment rescheduled to you: ${childName} — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}`,
          html: provHtml,
          sms: `${practiceName}: Appointment rescheduled to your schedule — ${childName}, ${appt.visit_type}, ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}. View: ${PORTAL_URL}/today`,
          context: 'appointment rescheduled onto your schedule',
        })
      }

      // 3. Old provider — only when provider changed. Escalate on hard fail.
      if (providerChanged && oldProvider && (oldProvider.email || oldProvider.phone)) {
        const oldProvHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#7F77DD')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Schedule update</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 16px;line-height:1.6;">Hi ${oldProvider.name},<br><br>
  <strong>${childName}</strong>'s ${appt.visit_type} on ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} has been moved to ${newProviderName}'s schedule.</p>
  <a href="${PORTAL_URL}/today" style="display:inline-block;background:#1A1A2E;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View my schedule</a>
</td></tr>
</table></td></tr></table></body></html>`
        await notifyOrEscalate(sql, reschedPracticeId, {
          name: oldProvider.name, email: oldProvider.email ?? null, phone: oldProvider.phone ?? null, role: 'provider (previous assignee)',
        }, {
          subject: `Patient moved off your schedule — ${childName}`,
          html: oldProvHtml,
          sms: `${practiceName}: ${childName}'s ${appt.visit_type} on ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} has been moved to ${newProviderName}'s schedule.`,
          context: 'appointment moved off your schedule',
        })
      }

      // 4. Paired provider (CMA+tele / IV fluids) — their twin was moved by the
      // PATCH cascade; tell them the new time. Escalate on hard fail.
      if (DUAL_VISIT_TYPES.includes(appt.visit_type) && reschedPracticeId) {
        const reschedRef = String(appt.notes ?? '').match(/Ref: ([A-Z0-9-]+)/)
        if (reschedRef) {
          const twinRows = await sql`
            SELECT a.provider_id, p.name, p.email, p.phone
            FROM appointments a
            JOIN providers p ON p.id = a.provider_id
            WHERE a.practice_id = ${reschedPracticeId}::uuid
              AND a.id != ${appt.id}::uuid
              AND a.notes LIKE ${'%Ref: ' + reschedRef[1] + '%'}
              AND a.status != 'cancelled'
            LIMIT 1`
          const twin = twinRows[0] as any
          if (twin && twin.provider_id !== appt.provider_id && (twin.email || twin.phone)) {
            const twinName = (twin.name ?? 'Provider') as string
            const twinHtml = providerNotificationEmail({ visitType: appt.visit_type, date: dateFormatted, time: timeStr, zone: appt.zone ?? '', ref: appt.id, providerName: twinName })
            await notifyOrEscalate(sql, reschedPracticeId, {
              name: twinName, email: twin.email, phone: twin.phone, role: 'paired provider',
            }, {
              subject: `Paired appointment rescheduled: ${childName} — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}`,
              html: twinHtml,
              sms: `${practiceName}: Your paired appointment for ${childName} has been rescheduled to ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}. View: ${PORTAL_URL}/today`,
              context: 'paired appointment moved to new date/time',
            })
          }
        }
      }

      // 5. Admins for this practice only
      const adminMsg = providerChanged
        ? `${practiceName}: Appointment rescheduled for ${childName} to ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''} — moved from ${oldProvider?.name ?? 'previous provider'} to ${newProviderName}. View: ${PORTAL_URL}/admin/schedule`
        : `${practiceName}: Appointment rescheduled for ${childName} to ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}. View: ${PORTAL_URL}/admin/schedule`
      await notifyAdmins(sql, adminMsg, reschedPracticeId ?? undefined)
      return res.json({ ok: true })
    }

    // ── Manual appointment added by provider ──────────────────────────────────
    if (body.type === 'appointment_added') {
      const { visitType, parentEmail, providerId, providerName, date, time } = body

      const [assignedProvider] = providerId
        ? await sql`SELECT name, email, phone, practice_id FROM providers WHERE id = ${providerId}::uuid LIMIT 1`
        : [null]

      // Resolve the practice from the provider's row — Dr. Cash's test
      // booking 2026-11-16 was emailing PHC admins and labeled
      // "Pediatric Housecalls" because practice_id was never passed.
      const addedPracticeId = (assignedProvider?.practice_id as string | null | undefined) ?? body.practiceId ?? null
      const practiceName = await resolvePracticeName(sql, addedPracticeId)

      const dateFormatted = date ? formatDate(date) : ''
      const timeStr = (() => {
        if (!time) return ''
        const [h, m] = String(time).split(':').map(Number)
        const ampm = h >= 12 ? 'PM' : 'AM'
        return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${ampm}`
      })()

      if (assignedProvider?.email) {
        const html = providerNotificationEmail({ visitType, date: dateFormatted, time: timeStr, zone: body.zone ?? '', ref: '', providerName: assignedProvider.name })
        await sendEmail(assignedProvider.email, `New appointment on your schedule — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}`, html).catch(e => console.error('Appt added provider email failed:', e))
      }
      if (assignedProvider?.phone) {
        await sendSMS(assignedProvider.phone, `${practiceName}: New appointment on your schedule — ${dateFormatted}${timeStr ? ` at ${timeStr}` : ''}. View: ${PORTAL_URL}/today`).catch(e => console.error('Appt added provider SMS failed:', e))
      }

      await notifyAdmins(sql, `${practiceName}: Appointment added for ${providerName ?? 'provider'}. View: ${PORTAL_URL}/admin/schedule`, addedPracticeId ?? undefined)

      if (isIvFluidsAny(visitType) && parentEmail) {
        await sendEmail(parentEmail, `Your IV fluids request has been received — ${practiceName}`, ivFluidsEmailHtml()).catch(e => console.error('IV fluids parent email failed:', e))
      }

      return res.json({ ok: true })
    }

    // ── Broadcast created — notify all providers + admins ─────────────────────
    if (body.type === 'broadcast') {
      const [bc] = await sql`SELECT * FROM broadcasts WHERE id = ${body.broadcastId}::uuid`
      if (!bc) throw new Error('Broadcast not found')

      const broadcastPracticeId = (bc.practice_id as string | null) ?? null
      const practiceName = await resolvePracticeName(sql, broadcastPracticeId)
      const stateLabel = bc.state === 'NC' ? 'North Carolina' : bc.state === 'SC' ? 'South Carolina' : bc.state === 'VA' ? 'Virginia' : bc.state || 'your state'
      const smsBody = `${practiceName}:${bc.is_urgent ? ' [URGENT]' : ''} New broadcast request. View: ${PORTAL_URL}/broadcasts`

      const providers = broadcastPracticeId
        ? await sql`SELECT id, name, phone, email FROM providers WHERE (is_active = true OR role = 'admin') AND practice_id = ${broadcastPracticeId}::uuid`
        : []
      for (const prov of providers) {
        const firstName = prov.name.split(' ').slice(-2)[0]
        if (prov.email) {
          const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#7F77DD')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">
    ${bc.is_urgent ? '🚨 Urgent broadcast' : 'New broadcast'} — ${stateLabel}
  </div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">Hi ${firstName},<br><br>
  ${bc.created_by_name} has sent a broadcast request for a patient in ${stateLabel}.</p>
  <table width="100%" style="background:#FAFAF8;border-radius:12px;border:1px solid #E8E8E4;margin-bottom:24px;"><tr><td style="padding:20px;">
    <div style="font-size:18px;font-weight:600;margin-bottom:16px;">${bc.patient_first_name} ${bc.patient_last_name}</div>
    ${bc.patient_dob ? row('🗓', 'DOB', bc.patient_dob) : ''}
    ${bc.patient_address ? row('📍', 'Address', bc.patient_address) : ''}
    ${row('🏥', 'Request', bc.request_type)}
    ${bc.complaint ? row('💬', 'Complaint', bc.complaint) : ''}
  </td></tr></table>
  <a href="${PORTAL_URL}/broadcasts" style="display:inline-block;background:#7F77DD;color:#fff;text-decoration:none;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:500;">View &amp; accept broadcast</a>
</td></tr>
</table></td></tr></table></body></html>`
          await sendEmail(prov.email, `${bc.is_urgent ? '[URGENT] ' : ''}Broadcast: ${bc.patient_first_name} ${bc.patient_last_name} — ${bc.request_type}`, html).catch(e => console.error('Broadcast provider email failed:', e))
        }
        if (prov.phone) await sendSMS(prov.phone, smsBody).catch(e => console.error('Broadcast provider SMS failed:', e))
      }

      return res.json({ ok: true })
    }

    // ── Broadcast accepted — notify all providers ─────────────────────────────
    if (body.type === 'broadcast_accepted') {
      const [bc] = await sql`SELECT * FROM broadcasts WHERE id = ${body.broadcastId}::uuid`
      if (!bc) return res.json({ ok: true })

      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, bc.practice_id)
      const acceptedBy = body.acceptedByName || 'A provider'
      const patientName = `${bc.patient_first_name} ${bc.patient_last_name}`
      const pickupDesc = `the broadcast for ${patientName} (${bc.request_type})`
      const smsBody = `${practiceName}: A broadcast has been picked up. View: ${PORTAL_URL}/broadcasts`

      await notifyAllProviders(
        sql,
        smsBody,
        `[Pickup] ${acceptedBy} accepted a broadcast — ${patientName}`,
        (name) => pickupNotificationEmail({ recipientName: name, acceptedBy, description: pickupDesc }),
        body.acceptedById ?? null,
        bc.practice_id ?? undefined,
      )

      const familyPhone: string | null = bc.family_phone ?? null
      const familyEmail: string | null = bc.family_email ?? null
      const acceptedDate: string = body.acceptedDate || easternDateStr()
      const acceptedTime: string = body.acceptedTime || '12:00'

      const [hRaw, mRaw] = acceptedTime.split(':').map(Number)
      const ampm = hRaw >= 12 ? 'PM' : 'AM'
      const h12 = hRaw % 12 || 12
      const timeFormatted = `${h12}:${mRaw.toString().padStart(2, '0')} ${ampm}`

      const today = easternDateStr()
      const whenStr = acceptedDate === today ? 'today' : `on ${acceptedDate}`

      const isVirtual = bc.request_type !== 'In-person MD or NP house call'

      if (isVirtual) {
        const parentSms = `${practiceName}: Your appointment is confirmed. Log in to view details: ${PORTAL_URL}/family/login`
        const parentEmailHtml = `<div style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6;">
          <p>${acceptedBy} will evaluate ${isPediatric ? 'your child' : 'you'} by video telemedicine visit at <strong>${timeFormatted} ${whenStr}</strong>.</p>
          <p>At that time, please log into the ${practiceName} virtual waiting room and the provider will begin your video visit from there:</p>
          <p><a href="${TELEMEDICINE_URL}" style="color:#7F77DD;font-weight:600;">${TELEMEDICINE_URL}</a></p>
          ${pamBookingContactBlock()}
        </div>`
        if (familyPhone) await sendSMS(familyPhone, parentSms).catch(e => console.error('Broadcast accepted family SMS failed:', e))
        if (familyEmail) await sendEmail(familyEmail, `Your telemedicine visit is confirmed — ${timeFormatted} ${whenStr}`, parentEmailHtml).catch(e => console.error('Broadcast accepted family email failed:', e))
      } else {
        const parentSms = `${practiceName}: Your appointment is confirmed. Log in to view details: ${PORTAL_URL}/family/login`
        const parentEmailHtml = `<div style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6;">
          <p>${acceptedBy} will come to your home for a house call visit at <strong>${timeFormatted} ${whenStr}</strong>.</p>
          <p>Please ${isPediatric ? 'have your child ready' : 'be ready'} at that time.</p>
          ${pamBookingContactBlock()}
        </div>`
        if (familyPhone) await sendSMS(familyPhone, parentSms).catch(e => console.error('Broadcast accepted family SMS failed:', e))
        if (familyEmail) await sendEmail(familyEmail, `Your house call visit is confirmed — ${timeFormatted} ${whenStr}`, parentEmailHtml).catch(e => console.error('Broadcast accepted family email failed:', e))
      }

      return res.json({ ok: true })
    }

    // ── Pairing broadcast claimed — notify initiator + family ─────────────────
    if (body.type === 'pairing_claimed') {
      const [bc] = await sql`SELECT * FROM broadcasts WHERE id = ${body.broadcastId}::uuid`
      if (!bc) return res.json({ ok: true })

      const practiceName = await resolvePracticeName(sql, bc.practice_id)
      const claimedByName: string = body.claimedByName || 'A provider'
      const patientName = `${bc.patient_first_name} ${bc.patient_last_name}`.trim()
      const dateFormatted = bc.scheduled_date
        ? new Date(bc.scheduled_date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
        : 'your upcoming appointment'
      const timeFormatted = bc.scheduled_time
        ? (() => { const [hh, mm] = bc.scheduled_time.split(':').map(Number); const ap = hh >= 12 ? 'PM' : 'AM'; return `${hh % 12 || 12}:${mm.toString().padStart(2, '0')} ${ap}` })()
        : ''

      const isInHomeNeeded = bc.pairing_role_needed === 'CMA' || bc.pairing_role_needed === 'RN'
      const claimedRole = isInHomeNeeded ? 'in-home' : 'telemedicine'
      const initiatorRole = isInHomeNeeded ? 'telemedicine' : 'in-home'
      const visitLabel: string = bc.visit_type || 'dual-provider visit'

      // Notify the initiating provider
      if (bc.pairing_initiator_id) {
        const [initiator] = await sql`SELECT email, phone, name FROM providers WHERE id = ${bc.pairing_initiator_id}::uuid LIMIT 1`
        if (initiator) {
          const sms = `${practiceName}: ${claimedByName} has claimed the ${claimedRole} half for ${patientName} on ${dateFormatted}${timeFormatted ? ' at ' + timeFormatted : ''}. You're all set!`
          if (initiator.phone) await sendSMS(initiator.phone, sms).catch(e => console.error('Pairing claimed initiator SMS failed:', e))
          if (initiator.email) await sendEmail(
            initiator.email,
            `${claimedByName} has joined your ${patientName} visit`,
            `<div style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6;">
              <p>Hi ${(initiator.name as string).split(' ')[0]},</p>
              <p><strong>${claimedByName}</strong> has claimed the <strong>${claimedRole}</strong> portion of your ${visitLabel} with <strong>${patientName}</strong> on ${dateFormatted}${timeFormatted ? ' at ' + timeFormatted : ''}.</p>
              <p>You're handling the ${initiatorRole} half. You're all set!</p>
            </div>`
          ).catch(e => console.error('Pairing claimed initiator email failed:', e))
        }
      }

      // Notify the family that both providers are now confirmed
      const familyPhone: string | null = bc.family_phone ?? null
      const familyEmail: string | null = bc.family_email ?? null
      const initiatorName: string = bc.pairing_initiator_name || 'your provider'
      const inHomeName = isInHomeNeeded ? claimedByName : initiatorName
      const teleName = isInHomeNeeded ? initiatorName : claimedByName

      const familySms = `${practiceName}: Your ${visitLabel} is fully confirmed. ${inHomeName} will be there in person and ${teleName} will join by video on ${dateFormatted}${timeFormatted ? ' at ' + timeFormatted : ''}.`
      if (familyPhone) await sendSMS(familyPhone, familySms).catch(e => console.error('Pairing claimed family SMS failed:', e))
      if (familyEmail) await sendEmail(
        familyEmail,
        `Your visit is fully confirmed — ${dateFormatted}`,
        `<div style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6;">
          <p>Great news! Your ${visitLabel} is now fully confirmed.</p>
          <ul>
            <li><strong>${inHomeName}</strong> will come to your home for the in-person portion</li>
            <li><strong>${teleName}</strong> will join by video for the telemedicine consultation</li>
          </ul>
          <p>${dateFormatted}${timeFormatted ? ' at ' + timeFormatted : ''}</p>
        </div>`
      ).catch(e => console.error('Pairing claimed family email failed:', e))

      // Notify practice admins that a paired visit was fully booked.
      const pairingPracticeId: string | undefined = bc.practice_id ?? undefined
      await notifyAdmins(sql, `${practiceName}: ${claimedByName} claimed pairing — ${patientName} on ${dateFormatted}${timeFormatted ? ' at ' + timeFormatted : ''}. View: ${PORTAL_URL}/admin/schedule`, pairingPracticeId)

      return res.json({ ok: true })
    }

    // ── Post-visit thank-you + Google review email ────────────────────────────
    if (body.type === 'post_visit_email') {
      const { appointmentId } = body
      // Idempotency column + defensive backfill. Fires exactly once per
      // appointment, whichever happens first: encounter note signed +
      // locked, or appointment marked done. Backfill stamps every
      // existing done appointment at deploy time so no old parent
      // visits generate a brand-new email the first time anyone edits
      // an old record. Sara 2026-12-10.
      try { await sql`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS post_visit_email_sent_at timestamptz` } catch {}
      try {
        // Defensive backfill: silence every appointment that happened
        // before this feature shipped. Catches both already-done
        // appointments AND any past-date appointment that was never
        // properly marked done (status still upcoming/no-show/etc.).
        // Today's not-done appointments stay unstamped so they trigger
        // normally when a provider marks-done or signs the note later
        // in the day.
        await sql`
          UPDATE appointments
          SET post_visit_email_sent_at = NOW()
          WHERE post_visit_email_sent_at IS NULL
            AND (status = 'done' OR scheduled_date < CURRENT_DATE)`
      } catch {}

      const [appt] = await sql`SELECT * FROM appointments WHERE id = ${appointmentId}::uuid`
      if (!appt) return res.status(404).json({ ok: false, error: 'Appointment not found' })

      if (appt.post_visit_email_sent_at) {
        return res.json({ ok: true, skipped: 'already sent' })
      }
      let instructions: string | null = body.instructions || appt.after_visit_instructions || null
      if (!instructions) {
        // Race condition guard: a concurrent PATCH may still be writing instructions — wait and retry
        await new Promise(r => setTimeout(r, 800))
        const [refreshed] = await sql`SELECT after_visit_instructions FROM appointments WHERE id = ${appointmentId}::uuid`
        instructions = refreshed?.after_visit_instructions || null
      }
      console.log('[post_visit_email] instructions:', instructions ? instructions.substring(0, 60) : 'NULL')

      const [prov] = await sql`SELECT name FROM providers WHERE id = ${appt.provider_id}::uuid`

      const notes: string = appt.notes || ''
      const parentEmailMatch = notes.split('|').find((p: string) => p.startsWith('PARENTEMAIL:'))
      const parentEmailFromNotes = parentEmailMatch?.replace('PARENTEMAIL:', '').trim() || null

      const patientMatch = notes.split('|').find((p: string) => p.startsWith('PATIENT:'))
      const childFirstName = patientMatch?.replace('PATIENT:', '').trim().split(' ')[0] || null

      let familyEmail: string | null = parentEmailFromNotes
      let familyDisplayName: string | null = null

      // Look up via booking reference code in notes (family-booked appointments)
      if (!familyEmail) {
        const refMatch = notes.match(/Ref: ([A-Z0-9-]+)/)
        if (refMatch) {
          const [br] = await sql`
            SELECT fp.email, fp.display_name FROM booking_requests br
            JOIN family_profiles fp ON fp.id = br.family_id
            WHERE br.reference_code = ${refMatch[1]} LIMIT 1`
          familyEmail = br?.email || null
          familyDisplayName = br?.display_name || null
        }
      }

      // Fall back to charm_appointment_id linkage
      if (!familyEmail && appt.charm_appointment_id) {
        const [br] = await sql`SELECT family_id FROM booking_requests
          WHERE charm_appointment_id = ${appt.charm_appointment_id} LIMIT 1`
        if (br?.family_id) {
          const [fam] = await sql`SELECT email, display_name FROM family_profiles WHERE id = ${br.family_id}::uuid`
          familyEmail = fam?.email || null
          familyDisplayName = fam?.display_name || null
        }
      }

      if (!familyEmail) {
        return res.json({ ok: false, error: 'No family email found' })
      }

      const dateFormatted = appt.scheduled_date ? formatDate(appt.scheduled_date) : ''
      const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, appt.practice_id)
      try {
        await sendEmail(
          familyEmail,
          `Thank you for choosing ${practiceName} ⭐`,
          postVisitEmail({
            displayName: familyDisplayName,
            childName: childFirstName,
            providerName: prov?.name || 'Your provider',
            dateFormatted,
            instructions: instructions || null,
            appointmentId,
            practiceName,
            isPediatric,
          }),
          practiceName,
        )
        // Stamp on success so neither the sign-and-lock trigger nor the
        // mark-done trigger can double-send for this appointment later.
        try {
          await sql`UPDATE appointments SET post_visit_email_sent_at = NOW() WHERE id = ${appointmentId}::uuid`
        } catch {}
      } catch (e) {
        console.error('Post-visit email failed:', e)
      }

      return res.json({ ok: true })
    }

    // ── Write-off request reviewed by owner ──────────────────────────────────
    // Fires from AdminPendingWriteOffs after Sara approves or denies a
    // biller-submitted write-off request. Emails the requester so they
    // have a feedback loop (before this, the request just disappeared
    // from their queue with no confirmation).
    if (body.type === 'write_off_reviewed') {
      const { side, recordId, approved, reviewNote } = body as {
        side: 'statement' | 'claim'
        recordId: string
        approved: boolean
        reviewNote?: string | null
      }

      if (side !== 'statement' && side !== 'claim') return res.status(400).json({ ok: false, error: 'side must be statement|claim' })
      if (!recordId) return res.status(400).json({ ok: false, error: 'recordId required' })
      if (typeof approved !== 'boolean') return res.status(400).json({ ok: false, error: 'approved (boolean) required' })

      // Bootstrap every column this handler SELECTs — the review endpoints
      // that fire this notification already bootstrap these, but per the
      // "bootstrap on every read path" rule (feedback memory 2026-09-21)
      // any endpoint that references write-off columns re-declares them.
      try { await sql`ALTER TABLE patient_statements ADD COLUMN IF NOT EXISTS void_note text` } catch {}
      try { await sql`ALTER TABLE patient_statements ADD COLUMN IF NOT EXISTS void_reason text` } catch {}
      try { await sql`ALTER TABLE patient_statements ADD COLUMN IF NOT EXISTS write_off_requested_by uuid` } catch {}
      try { await sql`ALTER TABLE patient_statements ADD COLUMN IF NOT EXISTS write_off_denied_by uuid` } catch {}
      try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS write_off_reason text` } catch {}
      try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS write_off_note text` } catch {}
      try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS write_off_requested_by uuid` } catch {}
      try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS write_off_denied_by uuid` } catch {}
      try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS written_off_by uuid` } catch {}

      const REASON_LABEL: Record<string, string> = {
        bad_debt:       'Bad debt',
        small_balance:  'Small balance',
        hardship:       'Courtesy / hardship',
        billing_error:  'Billing error',
        timely_filing:  'Timely filing exceeded',
        other:          'Other',
      }

      let recordRow: any = null
      if (side === 'statement') {
        const [r] = await sql`
          SELECT
            ps.id,
            ps.void_reason                                     AS reason,
            ps.void_note                                       AS request_note,
            ps.voided_by                                       AS reviewer_id,
            ps.write_off_denied_by                             AS denier_id,
            ps.write_off_requested_by                          AS requester_id,
            COALESCE(ps.total_amount_due, 0)::numeric(12,2)    AS amount,
            COALESCE(ps.patient_first_name, c.patient_first_name, ch.first_name) AS patient_first_name,
            COALESCE(ps.patient_last_name,  c.patient_last_name,  ch.last_name)  AS patient_last_name,
            ch.chart_number                                    AS chart_number,
            COALESCE(ps.date_of_service::text, c.service_date::text) AS service_date
          FROM patient_statements ps
          LEFT JOIN claims c    ON c.id  = ps.claim_id
          LEFT JOIN children ch ON ch.id = COALESCE(c.child_id, (SELECT child_id FROM appointments WHERE id = c.appointment_id LIMIT 1))
          WHERE ps.id = ${recordId}::uuid
          LIMIT 1`
        recordRow = r
      } else {
        const [r] = await sql`
          SELECT
            cl.id,
            cl.write_off_reason                                AS reason,
            cl.write_off_note                                  AS request_note,
            cl.written_off_by                                  AS reviewer_id,
            cl.write_off_denied_by                             AS denier_id,
            cl.write_off_requested_by                          AS requester_id,
            COALESCE(cl.total_charge, 0)::numeric(12,2)        AS amount,
            COALESCE(cl.patient_first_name, ch.first_name)     AS patient_first_name,
            COALESCE(cl.patient_last_name,  ch.last_name)      AS patient_last_name,
            ch.chart_number                                    AS chart_number,
            cl.service_date::text                              AS service_date
          FROM claims cl
          LEFT JOIN children ch  ON ch.id = COALESCE(cl.child_id, (SELECT child_id FROM appointments WHERE id = cl.appointment_id LIMIT 1))
          WHERE cl.id = ${recordId}::uuid
          LIMIT 1`
        recordRow = r
      }
      if (!recordRow) return res.status(404).json({ ok: false, error: `${side} not found` })

      const requesterId = recordRow.requester_id as string | null
      const reviewerId  = (approved ? recordRow.reviewer_id : recordRow.denier_id) as string | null
      if (!requesterId) return res.json({ ok: true, skipped: 'no requester recorded' })

      const [requester] = await sql`SELECT id, name, email FROM providers WHERE id = ${requesterId}::uuid LIMIT 1`
      const [reviewer]  = reviewerId ? await sql`SELECT id, name FROM providers WHERE id = ${reviewerId}::uuid LIMIT 1` : [null]

      // Skip self-notification (the reviewer approving their own request).
      if (requester?.id && reviewer?.id && requester.id === reviewer.id) {
        return res.json({ ok: true, skipped: 'reviewer is requester' })
      }
      if (!requester?.email) return res.json({ ok: true, skipped: 'requester has no email on file' })

      const patientName = `${recordRow.patient_first_name ?? ''} ${recordRow.patient_last_name ?? ''}`.trim() || 'Unknown patient'
      const amountStr = `$${Number(recordRow.amount ?? 0).toFixed(2)}`
      const serviceDate = recordRow.service_date ? formatDate(recordRow.service_date as string) : null
      const reasonLabel = recordRow.reason ? (REASON_LABEL[recordRow.reason as string] ?? String(recordRow.reason)) : null
      const requestNote = recordRow.request_note ? String(recordRow.request_note) : null
      const reviewNoteStr = reviewNote && String(reviewNote).trim() ? String(reviewNote).trim() : null
      const reviewerName = (reviewer?.name as string | undefined) || 'The practice owner'
      const requesterFirst = requester.name ? String(requester.name).trim().split(/\s+/)[0] : null

      const subject = approved
        ? `Your write-off was approved — ${patientName} (${amountStr})`
        : `Your write-off was denied — ${patientName} (${amountStr})`

      await sendEmail(
        requester.email as string,
        subject,
        writeOffReviewedEmail({
          approved,
          requesterFirstName: requesterFirst,
          reviewerName,
          side,
          patientName,
          chartNumber: recordRow.chart_number as string | null,
          amount: amountStr,
          serviceDate,
          reasonLabel,
          requestNote,
          reviewNote: reviewNoteStr,
        })
      ).catch(e => console.error('[write_off_reviewed] email failed:', e))

      return res.json({ ok: true })
    }

    // ── CPR class booking ─────────────────────────────────────────────────────
    if (body.type === 'cpr_booking') {
      const { bookingRequestId } = body
      const [booking] = await sql`SELECT * FROM booking_requests WHERE id = ${bookingRequestId}::uuid`
      if (!booking) throw new Error('Booking not found')

      const [family] = await sql`SELECT email, display_name FROM family_profiles WHERE id = ${booking.family_id}::uuid`

      const dateFormatted = formatDate(booking.preferred_date)

      const notesStr: string = booking.notes || ''
      const participantMatch = notesStr.match(/PARTICIPANTS:(\d+)/)
      const participantCount = participantMatch ? parseInt(participantMatch[1]) : 1
      const namesMatch = notesStr.match(/NAMES:([^|]+)/)
      const participantNames = namesMatch ? namesMatch[1].trim() : ''
      const addrMatch = notesStr.match(/ADDR:([^|]+)/)
      const address = addrMatch ? addrMatch[1].trim() : ''
      // The booking flow lets the family override the notification
      // email at STEP_LOCATION (Sara 2026-09-20) — prefer that over
      // the account email so replies land where they asked.
      const emailMatch = notesStr.match(/PARENTEMAIL:([^|]+)/)
      const contactEmail = emailMatch ? emailMatch[1].trim() : (family?.email ?? null)

      // Family gets a lightweight acknowledgment — the full class-day
      // email (e-learning + Venmo) fires from cpr_booking_approved once
      // Melissa approves the request.
      if (contactEmail) {
        await sendEmail(
          contactEmail,
          `CPR class request received — awaiting Melissa's approval`,
          cprRequestReceivedEmail({
            displayName: family?.display_name ?? null,
            date: dateFormatted,
            time: booking.preferred_time,
            address,
            participantCount,
            participantNames,
            ref: booking.reference_code,
          })
        ).catch(e => console.error('CPR family request-received email failed:', e))
      }

      const phoneMatch = notesStr.match(/PARENTPHONE:([^|]+)/)
      const contactPhone = phoneMatch ? phoneMatch[1].trim() : null
      await sendEmail(
        'deeringmel@me.com',
        `[CPR Class] REQUEST — needs your approval (${dateFormatted} at ${booking.preferred_time})`,
        cprMelissaEmail({
          visitType: booking.visit_type,
          date: dateFormatted,
          time: booking.preferred_time,
          address,
          participantCount,
          participantNames,
          familyName: family?.display_name || 'Unknown',
          familyEmail: contactEmail || '',
          familyPhone: contactPhone,
          ref: booking.reference_code,
          bookingId: booking.id,
        })
      ).catch(e => console.error('CPR Melissa email failed:', e))

      const cprPracticeName = await resolvePracticeName(sql, booking.practice_id)
      await notifyAdmins(sql, `${cprPracticeName}: New CPR class REQUEST — needs Melissa's approval. View: ${PORTAL_URL}/admin/bookings`, booking.practice_id ?? undefined)

      return res.json({ ok: true })
    }

    // ── CPR class approved by Melissa ────────────────────────────────────────
    // Fires from AdminBookings when Melissa clicks "Approve & create
    // appointment". Sends the family the full detailed email with the
    // e-learning course links + Venmo payment instructions — content
    // that used to fire on submit before the approval flow existed.
    if (body.type === 'cpr_booking_approved') {
      const { bookingRequestId } = body
      const [booking] = await sql`SELECT * FROM booking_requests WHERE id = ${bookingRequestId}::uuid`
      if (!booking) throw new Error('Booking not found')

      const [family] = booking.family_id
        ? await sql`SELECT email, display_name FROM family_profiles WHERE id = ${booking.family_id}::uuid`
        : [null]

      const dateFormatted = formatDate(booking.preferred_date)
      const notesStr: string = booking.notes || ''
      const participantMatch = notesStr.match(/PARTICIPANTS:(\d+)/)
      const participantCount = participantMatch ? parseInt(participantMatch[1]) : 1
      const namesMatch = notesStr.match(/ATTENDEES:([^|]+)/)
      const participantNames = namesMatch ? namesMatch[1].trim() : ''
      const addrMatch = notesStr.match(/ADDR:([^|]+)/)
      const address = addrMatch ? addrMatch[1].trim() : ''
      // Prefer the contact email the family chose on STEP_LOCATION.
      const emailMatch = notesStr.match(/PARENTEMAIL:([^|]+)/)
      const contactEmail = emailMatch ? emailMatch[1].trim() : (family?.email ?? null)
      // Melissa-scheduled bookings have no family_profile — fall back to
      // the CONTACT_NAME she entered on the form for a personalized greeting.
      const contactNameMatch = notesStr.match(/CONTACT_NAME:([^|]+)/)
      const displayName = family?.display_name ?? (contactNameMatch ? contactNameMatch[1].trim() : null)

      if (contactEmail) {
        await sendEmail(
          contactEmail,
          `CPR class confirmed — ${dateFormatted} at ${booking.preferred_time}`,
          cprApprovedEmail({
            displayName,
            visitType: booking.visit_type,
            date: dateFormatted,
            time: booking.preferred_time,
            address,
            participantCount,
            participantNames,
            ref: booking.reference_code,
          })
        ).catch(e => console.error('CPR family approval email failed:', e))
      }

      // Instructor-self-scheduled flow (Sara 2026-10-10): the family flow
      // already notified admins at request-received time. For self-scheduled
      // classes there's no request step, so admins would otherwise learn
      // about new classes only by checking the schedule. Fire a one-time
      // admin email per CPR class notifications rule (email-only, no SMS).
      const isInstructorScheduled = /\bSOURCE:instructor_scheduled\b/.test(notesStr)
      if (isInstructorScheduled && booking.practice_id) {
        // Admins opted out of CPR class notifications (Sara 2026-10-10).
        // Andrea handles billing and doesn't need visibility into CPR class
        // scheduling. Keep her an admin for everything else.
        const CPR_ADMIN_NOTIFY_OPT_OUT_EMAILS = new Set(['andrea@superiorrcms.com'])
        const admins = await sql`SELECT email FROM providers WHERE is_admin = true AND practice_id = ${booking.practice_id}::uuid`
        const cprApprovedPracticeName = await resolvePracticeName(sql, booking.practice_id)
        const contactName = displayName ?? 'a new attendee'
        const adminSubject = `[${cprApprovedPracticeName} Admin] CPR class scheduled — ${dateFormatted} at ${booking.preferred_time}`
        const adminHtml = `<p style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6">
          Melissa scheduled a new CPR class.<br><br>
          <strong>Class:</strong> ${booking.visit_type}<br>
          <strong>Date / time:</strong> ${dateFormatted} at ${booking.preferred_time}<br>
          <strong>Attendee:</strong> ${contactName}${contactEmail ? ` (${contactEmail})` : ''}<br>
          ${address ? `<strong>Address:</strong> ${address}<br>` : ''}
          <strong>Participants:</strong> ${participantCount}<br>
          <strong>Ref:</strong> ${booking.reference_code}<br><br>
          <a href="${PORTAL_URL}/admin/schedule">View on schedule</a>
        </p>`
        for (const admin of admins as Array<{ email: string | null }>) {
          if (!admin.email) continue
          if (CPR_ADMIN_NOTIFY_OPT_OUT_EMAILS.has(admin.email.toLowerCase())) continue
          await sendEmail(admin.email, adminSubject, adminHtml).catch(e => console.error('CPR instructor-scheduled admin email failed:', e))
        }
      }

      return res.json({ ok: true })
    }

    // ── CPR class declined by Melissa ────────────────────────────────────────
    // Fires from AdminBookings when Melissa clicks "Decline" on a
    // pending CPR request. The decline reason (if she entered one) is
    // passed through from the client so the family sees it.
    if (body.type === 'cpr_booking_declined') {
      const { bookingRequestId, declineReason } = body
      const [booking] = await sql`SELECT * FROM booking_requests WHERE id = ${bookingRequestId}::uuid`
      if (!booking) throw new Error('Booking not found')

      const [family] = await sql`SELECT email, display_name FROM family_profiles WHERE id = ${booking.family_id}::uuid`

      const dateFormatted = formatDate(booking.preferred_date)
      const notesStr: string = booking.notes || ''
      const emailMatch = notesStr.match(/PARENTEMAIL:([^|]+)/)
      const contactEmail = emailMatch ? emailMatch[1].trim() : (family?.email ?? null)

      if (contactEmail) {
        await sendEmail(
          contactEmail,
          `CPR class request — can't accommodate this time`,
          cprDeclinedEmail({
            displayName: family?.display_name ?? null,
            date: dateFormatted,
            time: booking.preferred_time,
            declineReason: declineReason ? String(declineReason) : null,
            ref: booking.reference_code,
          })
        ).catch(e => console.error('CPR family decline email failed:', e))
      }

      return res.json({ ok: true })
    }

    // ── Provider cancels appointment — notify parent + admins ────────────────
    if (body.type === 'appointment_cancelled') {
      const { appointmentId } = body
      const [appt] = await sql`
        SELECT a.*, p.name AS provider_name, p.phone AS provider_phone, p.email AS provider_email
        FROM appointments a
        LEFT JOIN providers p ON p.id = a.provider_id
        WHERE a.id = ${appointmentId}::uuid`
      if (!appt) return res.status(404).json({ ok: false, error: 'Appointment not found' })

      const dateFormatted = formatDate(appt.scheduled_date)
      const timeFormatted = to12h(appt.scheduled_time)

      // Parse parent contact from notes blob
      const notes: string = appt.notes || ''
      const noteMap: Record<string, string> = {}
      notes.split('|').forEach((part: string) => {
        const colon = part.indexOf(':')
        if (colon > 0) noteMap[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
      })
      const parentEmail = noteMap['PARENTEMAIL'] || null
      const parentPhone = noteMap['PARENTPHONE'] || null
      const patientName = noteMap['PATIENT'] || null

      // Look up family via booking reference in notes
      let familyDisplayName: string | null = null
      const refMatch = notes.match(/Ref: ([A-Z0-9-]+)/)
      if (refMatch) {
        const [br] = await sql`
          SELECT fp.display_name FROM booking_requests br
          JOIN family_profiles fp ON fp.id = br.family_id
          WHERE br.reference_code = ${refMatch[1]} LIMIT 1`
        familyDisplayName = br?.display_name || null
      }

      const displayName = familyDisplayName || patientName
      const subject = `Your appointment has been cancelled — ${appt.visit_type} on ${dateFormatted}`
      const cancelPracticeId = (appt.practice_id ?? null) as string | null
      const cancelPracticeNameEarly = await resolvePracticeName(sql, cancelPracticeId)
      const smsToParent = `${cancelPracticeNameEarly}: Your appointment has been cancelled. Please log in to rebook: ${PORTAL_URL}/family/login`

      // Notify parent — escalate to admins if we can't reach them.
      if (parentEmail || parentPhone) {
        await notifyOrEscalate(sql, cancelPracticeId, {
          name: displayName ?? undefined,
          email: parentEmail, phone: parentPhone, role: 'family',
        }, {
          subject,
          html: appointmentCancelledByProviderEmail({ displayName, visitType: appt.visit_type, date: dateFormatted, time: timeFormatted, zone: appt.zone || '' }),
          sms: smsToParent,
          context: 'appointment cancelled by provider',
        })
      }

      // Notify admins for this practice only (plain send — admins ARE the escalation target)
      const cancelPracticeName = cancelPracticeNameEarly
      const adminSms = `${cancelPracticeName}: An appointment was cancelled. View: ${PORTAL_URL}/admin/schedule`
      const admins = cancelPracticeId
        ? await sql`SELECT id, phone, email FROM providers WHERE is_admin = true AND practice_id = ${cancelPracticeId}::uuid`
        : []
      const adminIds = admins.map((a: any) => a.id)
      for (const admin of admins) {
        if (admin.email) await sendEmail(admin.email, `[Admin] Provider cancelled: ${appt.visit_type} — ${dateFormatted}`, cancellationNotificationEmail({ recipientName: 'Admin', visitType: appt.visit_type, date: dateFormatted, time: timeFormatted, zone: appt.zone || '', familyName: displayName || 'Family' }), cancelPracticeName).catch(e => console.error('Appt cancelled admin email failed:', e))
        if (admin.phone) await sendSMS(admin.phone, adminSms).catch(e => console.error('Appt cancelled admin SMS failed:', e))
      }

      // Notify assigned provider (if not already notified as admin) — escalate on hard fail.
      if (appt.provider_id && !adminIds.includes(appt.provider_id) && (appt.provider_email || appt.provider_phone)) {
        await notifyOrEscalate(sql, cancelPracticeId, {
          name: appt.provider_name || 'Provider',
          email: appt.provider_email, phone: appt.provider_phone, role: 'provider',
        }, {
          subject: `Appointment cancelled: ${appt.visit_type} — ${dateFormatted}`,
          html: cancellationNotificationEmail({ recipientName: appt.provider_name || 'Provider', visitType: appt.visit_type, date: dateFormatted, time: timeFormatted, zone: appt.zone || '', familyName: displayName || 'Family' }),
          sms: adminSms,
          context: 'appointment cancelled from your schedule',
        })
      }

      // For CMA+telemedicine / IV fluids: notify the paired provider (twin was
      // cancelled by the PATCH cascade). Escalate on hard fail.
      if (DUAL_VISIT_TYPES.includes(appt.visit_type) && refMatch) {
        const twinRows = await sql`
          SELECT a.provider_id, p.name, p.email, p.phone
          FROM appointments a
          JOIN providers p ON p.id = a.provider_id
          WHERE a.practice_id = ${cancelPracticeId}::uuid
            AND a.id != ${appointmentId}::uuid
            AND a.notes LIKE ${'%Ref: ' + refMatch[1] + '%'}
          LIMIT 1`
        const twin = twinRows[0] as any
        if (twin && twin.provider_id !== appt.provider_id && !adminIds.includes(twin.provider_id) && (twin.email || twin.phone)) {
          const twinName = (twin.name ?? 'Provider') as string
          await notifyOrEscalate(sql, cancelPracticeId, {
            name: twinName, email: twin.email, phone: twin.phone, role: 'paired provider',
          }, {
            subject: `Appointment cancelled: ${appt.visit_type} — ${dateFormatted}`,
            html: cancellationNotificationEmail({ recipientName: twinName, visitType: appt.visit_type, date: dateFormatted, time: timeFormatted, zone: appt.zone || '', familyName: displayName || 'Family' }),
            sms: adminSms,
            context: 'paired appointment cancelled from your schedule',
          })
        }
      }

      return res.json({ ok: true })
    }

    // ── Appointment cancelled — notify provider + admins ──────────────────────
    if (body.type === 'booking_cancelled') {
      const { providerId, visitType, date, time, zone, familyName, parentEmail, parentPhone } = body
      const dateFormatted = formatDate(date)
      const subject = `Appointment cancelled — ${visitType} on ${dateFormatted}`

      // Look up the primary provider first (needed for practice_id so escalations
      // route to the right admins).
      let cancelPracticeId: string | null = null
      let primaryProviderName = 'Provider'
      let primaryEmail: string | null = null
      let primaryPhone: string | null = null
      if (providerId) {
        const [prov] = await sql`SELECT name, phone, email, practice_id FROM providers WHERE id = ${providerId}::uuid`
        primaryProviderName = prov?.name || 'Provider'
        cancelPracticeId = (prov?.practice_id ?? null) as string | null
        primaryEmail = (prov?.email ?? null) as string | null
        primaryPhone = (prov?.phone ?? null) as string | null
      }
      const practiceName = await resolvePracticeName(sql, cancelPracticeId)
      const smsText = `${practiceName}: An appointment was cancelled. View: ${PORTAL_URL}/admin/schedule`

      // Notify parent (confirmation of their cancellation) — escalate on hard fail.
      if (parentEmail || parentPhone) {
        await notifyOrEscalate(sql, cancelPracticeId, {
          name: familyName, email: parentEmail, phone: parentPhone, role: 'family',
        }, {
          subject: `Your appointment has been cancelled — ${visitType} on ${dateFormatted}`,
          html: appointmentCancelledByProviderEmail({ displayName: familyName, visitType, date: dateFormatted, time, zone: zone || '' }),
          sms: `${practiceName}: Your appointment has been cancelled. Please log in to rebook: ${PORTAL_URL}/family/login`,
          context: 'family-initiated cancellation confirmation',
        })
      }

      // Notify the primary provider — escalate on hard fail.
      if (providerId && (primaryEmail || primaryPhone)) {
        await notifyOrEscalate(sql, cancelPracticeId, {
          name: primaryProviderName, email: primaryEmail, phone: primaryPhone, role: 'provider',
        }, {
          subject,
          html: cancellationNotificationEmail({ recipientName: primaryProviderName, visitType, date: dateFormatted, time, zone: zone || '', familyName }),
          sms: smsText,
          context: 'family cancelled — appointment removed from your schedule',
        })
      }

      // For CMA+telemedicine / IV fluids: also notify the paired on-call MD/NP whose
      // appointment was cancelled by the cascade. Escalate on hard fail.
      let pairedMdId: string | null = null
      if (DUAL_VISIT_TYPES.includes(visitType) && cancelPracticeId && zone && date && time) {
        const [zoneRow] = await sql`SELECT state FROM practice_zones WHERE zone_name = ${zone} AND practice_id = ${cancelPracticeId}::uuid LIMIT 1`
        const cancelState = zoneRow?.state ?? null
        if (cancelState) {
          const onCallRows = await sql`
            SELECT oc.provider_id, p.name, p.email, p.phone FROM on_call_schedule oc
            JOIN providers p ON p.id = oc.provider_id
            WHERE oc.practice_id = ${cancelPracticeId}::uuid AND oc.date = ${date}::date AND oc.state = ${cancelState}
              AND (oc.start_time IS NULL OR oc.start_time::time <= ${time}::time)
              AND (oc.end_time   IS NULL OR oc.end_time::time   >  ${time}::time)
            LIMIT 1`
          if (onCallRows.length) {
            const md = onCallRows[0] as any
            pairedMdId = (md.provider_id ?? null) as string | null
            if (pairedMdId && pairedMdId !== providerId && (md.email || md.phone)) {
              const mdName = (md.name ?? 'Provider') as string
              await notifyOrEscalate(sql, cancelPracticeId, {
                name: mdName, email: md.email, phone: md.phone, role: 'paired provider',
              }, {
                subject,
                html: cancellationNotificationEmail({ recipientName: mdName, visitType, date: dateFormatted, time, zone: zone || '', familyName }),
                sms: smsText,
                context: 'paired appointment cancelled from your schedule',
              })
            }
          }
        }
      }

      // Notify admins for this practice only (multi-tenant safety).
      const cancelBookingPracticeName = practiceName
      const admins = cancelPracticeId
        ? await sql`SELECT id, phone, email FROM providers WHERE is_admin = true AND practice_id = ${cancelPracticeId}::uuid`
        : []
      for (const admin of admins) {
        if (admin.email) await sendEmail(admin.email, `[Admin] ${subject}`, cancellationNotificationEmail({ recipientName: 'Admin', visitType, date: dateFormatted, time, zone: zone || '', familyName }), cancelBookingPracticeName).catch(e => console.error('Booking cancelled admin email failed:', e))
        if (admin.phone) await sendSMS(admin.phone, smsText).catch(e => console.error('Booking cancelled admin SMS failed:', e))
      }

      return res.json({ ok: true })
    }

    // ── Provider note to parent ───────────────────────────────────────────────
    if (body.type === 'provider_note') {
      const { appointmentId, message } = body
      if (!message?.trim()) return res.status(400).json({ ok: false, error: 'Message required' })

      const [appt] = await sql`
        SELECT a.*, p.name AS provider_name
        FROM appointments a
        LEFT JOIN providers p ON p.id = a.provider_id
        WHERE a.id = ${appointmentId}::uuid`
      if (!appt) return res.status(404).json({ ok: false, error: 'Appointment not found' })

      // Parse parent email from notes blob
      const notes: string = appt.notes || ''
      const noteMap: Record<string, string> = {}
      notes.split('|').forEach((part: string) => {
        const colon = part.indexOf(':')
        if (colon > 0) noteMap[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
      })
      let parentEmail: string | null = noteMap['PARENTEMAIL'] || null

      // Fall back to family_profiles via booking reference
      if (!parentEmail) {
        const refMatch = notes.match(/Ref: ([A-Z0-9-]+)/)
        if (refMatch) {
          const [br] = await sql`
            SELECT fp.email FROM booking_requests br
            JOIN family_profiles fp ON fp.id = br.family_id
            WHERE br.reference_code = ${refMatch[1]} LIMIT 1`
          parentEmail = br?.email || null
        }
      }

      if (!parentEmail) return res.status(400).json({ ok: false, error: 'No parent email on file for this appointment' })

      const dateFormatted = formatDate(appt.scheduled_date)
      const providerName = appt.provider_name || 'Your provider'
      const html = `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#1A1A2E;">
          <h2 style="font-size:20px;font-weight:600;margin-bottom:4px;">A note from ${providerName}</h2>
          <p style="color:#666;font-size:13px;margin-top:0;">Regarding your ${appt.visit_type} on ${dateFormatted}</p>
          <div style="background:#F9F9F7;border:1px solid #E8E8E4;border-radius:8px;padding:16px 20px;margin:20px 0;font-size:15px;line-height:1.6;white-space:pre-wrap;">${message.trim()}</div>
          <p style="font-size:13px;color:#999;">If you have questions, please reply to this email or contact us through the portal.</p>
        </div>`
      const providerNotePracticeName = await resolvePracticeName(sql, appt.practice_id)
      await sendEmail(parentEmail, `A note from ${providerName} — ${providerNotePracticeName}`, html, providerNotePracticeName).catch(e => console.error('Provider note email failed:', e))
      return res.json({ ok: true })
    }

    // ── Appointment reassigned to a different provider ────────────────────────
    if (body.type === 'appointment_reassigned') {
      const { appointmentId, newProviderName, newProviderId, visitType, date, time } = body
      const dateFormatted = new Date(String(date) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

      // Get appointment notes for family contact
      const [appt] = await sql`SELECT notes, practice_id FROM appointments WHERE id = ${String(appointmentId)}::uuid LIMIT 1`
      const notes: string = appt?.notes || ''
      const noteMap: Record<string, string> = {}
      notes.split('|').forEach((part: string) => {
        const colon = part.indexOf(':')
        if (colon > 0) noteMap[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
      })
      let parentEmail: string | null = noteMap['PARENTEMAIL'] || null
      let parentPhone: string | null = noteMap['PARENTPHONE'] || null

      // Fall back to family_profiles via booking reference
      const refMatch = notes.match(/Ref: ([A-Z0-9-]+)/)
      if (refMatch && (!parentEmail || !parentPhone)) {
        const [br] = await sql`
          SELECT fp.email, fp.phone FROM booking_requests br
          JOIN family_profiles fp ON fp.id = br.family_id
          WHERE br.reference_code = ${refMatch[1]} LIMIT 1`
        if (!parentEmail) parentEmail = br?.email || null
        if (!parentPhone) parentPhone = br?.phone || null
      }

      // Notify family
      const reassignPracticeName = await resolvePracticeName(sql, appt?.practice_id)
      const familySms = `${reassignPracticeName}: Your case has been assigned to ${newProviderName}. They will perform your ${visitType} at ${time}. Join the visit here: ${TELEMEDICINE_URL}`
      const familyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:520px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:28px 32px;">
  <div style="font-size:20px;font-weight:600;color:#fff;">${logo('#7F77DD')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Your provider has been updated</div>
</td></tr>
<tr><td style="padding:32px;">
  <p style="font-size:15px;margin:0 0 20px;line-height:1.6;">
    Your case has been assigned to <strong>${newProviderName}</strong>. They will perform your <strong>${visitType}</strong> on ${dateFormatted} at <strong>${time}</strong>.
  </p>
  <div style="background:#EEEDFE;border-radius:10px;padding:16px 20px;margin-bottom:24px;">
    <div style="font-size:12px;color:#7F77DD;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:8px;">Join your visit</div>
    <a href="${TELEMEDICINE_URL}" style="font-size:14px;color:#3C3489;font-weight:500;">${TELEMEDICINE_URL}</a>
    <div style="font-size:12px;color:#666;margin-top:6px;">Use this link to meet your provider in the virtual waiting room at your appointment time.</div>
  </div>
  <p style="font-size:13px;color:#999;">Questions? Log in to your portal for details.</p>
</td></tr>
</table></td></tr></table></body></html>`

      if (parentEmail) await sendEmail(parentEmail, `Your provider update — ${visitType} on ${dateFormatted}`, familyHtml).catch(e => console.error('Reassigned family email failed:', e))
      if (parentPhone) await sendSMS(parentPhone, familySms).catch(e => console.error('Reassigned family SMS failed:', e))

      // Notify new provider
      const [newProv] = await sql`SELECT name, email, phone FROM providers WHERE id = ${String(newProviderId)}::uuid LIMIT 1`
      const providerSms = `${reassignPracticeName}: A case has been assigned to you — ${visitType} on ${dateFormatted} at ${time}. View: ${PORTAL_URL}/today`
      const providerHtml = `<div style="font-family:sans-serif;font-size:14px;color:#1A1A2E;line-height:1.6;max-width:520px;">
        <h2 style="font-size:18px;font-weight:600;">New case assigned to you</h2>
        <p>A <strong>${visitType}</strong> has been assigned to you for <strong>${dateFormatted} at ${time}</strong>.</p>
        <p>Please log in to the provider portal to view the patient details: <a href="${PORTAL_URL}/today" style="color:#7F77DD;">${PORTAL_URL}/today</a></p>
      </div>`
      if (newProv?.email) await sendEmail(newProv.email, `Case assigned to you — ${visitType} on ${dateFormatted}`, providerHtml).catch(e => console.error('Reassigned provider email failed:', e))
      if (newProv?.phone) await sendSMS(newProv.phone, providerSms).catch(e => console.error('Reassigned provider SMS failed:', e))

      return res.json({ ok: true })
    }

    // ── Biller question to provider ─────────────────────────────────────────
    // Biller opens a claim in AdminClaims, clicks "Notify provider", picks
    // a provider from the dropdown, and free-texts a question. We send an
    // email + SMS that identifies the patient (name + DOB), the encounter
    // date, and includes the question text so the provider knows exactly
    // which chart to look up. Signed with billerName from the caller's
    // session so the provider knows who's asking.
    if (body.type === 'biller_question_to_provider') {
      const { claimId, providerId, question, billerName } = body
      if (!claimId || !providerId) return res.status(400).json({ ok: false, error: 'claimId and providerId required' })
      if (!question || !String(question).trim()) return res.status(400).json({ ok: false, error: 'Question required' })

      const [claim] = await sql`
        SELECT patient_first_name, patient_last_name, patient_dob, service_date, encounter_note_id
        FROM claims WHERE id = ${String(claimId)}::uuid LIMIT 1`
      if (!claim) return res.status(404).json({ ok: false, error: 'Claim not found' })

      const [prov] = await sql`SELECT name, email, phone, practice_id FROM providers WHERE id = ${String(providerId)}::uuid LIMIT 1`
      if (!prov) return res.status(404).json({ ok: false, error: 'Provider not found' })
      const billerQPracticeName = await resolvePracticeName(sql, prov.practice_id)

      const patientName = [claim.patient_first_name, claim.patient_last_name].filter(Boolean).join(' ') || 'the patient'
      const fmtLocal = (d: any) => {
        if (!d) return 'unknown'
        try {
          const s = d instanceof Date ? d.toISOString() : String(d)
          const [y, m, day] = s.split('T')[0].split('-').map(Number)
          if (isNaN(y) || isNaN(m) || isNaN(day)) return s.split('T')[0] || 'unknown'
          return new Date(y, m - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        } catch { return 'unknown' }
      }
      const dob   = fmtLocal(claim.patient_dob)
      const doe   = fmtLocal(claim.service_date)
      const asker = String(billerName || 'The billing team').trim()
      const q     = String(question).trim()

      // Take the provider straight to a dedicated Answer-the-biller page
      // for this claim — shows the question + inline reply form that
      // auto-logs the response and flips the claim status back to
      // pending_review. Sara/Andrea 2026-09-30.
      const noteLink = `${PORTAL_URL}/claim-question/${String(claimId)}`

      const smsBody = `${billerQPracticeName}: ${asker} has a billing question about ${patientName} (DOB ${dob}, visit ${doe}). "${q.slice(0, 240)}${q.length > 240 ? '…' : ''}" — Reply or view: ${noteLink}`
      const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#FAFAF8;font-family:'DM Sans',system-ui,sans-serif;color:#1A1A2E;">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px;">
<table width="100%" style="max-width:560px;background:#fff;border-radius:16px;border:1px solid #E8E8E4;overflow:hidden;">
<tr><td style="background:#1A1A2E;padding:24px 32px;">
  <div style="font-size:18px;font-weight:600;color:#fff;">${logo('#7F77DD')}</div>
  <div style="font-size:12px;color:rgba(255,255,255,0.5);margin-top:4px;text-transform:uppercase;letter-spacing:0.06em;">Billing question</div>
</td></tr>
<tr><td style="padding:28px 32px;">
  <p style="font-size:14px;margin:0 0 20px;line-height:1.6;">${asker} has a question about a recent encounter:</p>
  <div style="background:#F9F9F7;border:1px solid #E8E8E4;border-radius:10px;padding:16px 20px;margin-bottom:20px;">
    <div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:4px;">Patient</div>
    <div style="font-size:16px;font-weight:600;">${patientName}</div>
    <div style="font-size:13px;color:#555;margin-top:6px;">DOB ${dob} · Visit ${doe}</div>
  </div>
  <div style="background:#EEEDFE;border:1px solid #AFA9EC;border-radius:10px;padding:16px 20px;margin-bottom:20px;">
    <div style="font-size:11px;color:#3C3489;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">Question from ${asker}</div>
    <div style="font-size:14px;white-space:pre-wrap;line-height:1.55;">${q.replace(/</g, '&lt;')}</div>
  </div>
  <p style="font-size:13px;color:#666;margin:0 0 8px;">
    <a href="${noteLink}" style="color:#7F77DD;font-weight:500;">Open this encounter in the portal →</a>
  </p>
  <p style="font-size:12px;color:#999;margin:16px 0 0;">Reply to this email or open the portal to answer — the biller is waiting on your response before finalizing the claim.</p>
</td></tr>
</table></td></tr></table></body></html>`

      let emailSent = false, smsSent = false
      if (prov.email) {
        await sendEmail(prov.email, `Billing question about ${patientName} (visit ${doe})`, html)
          .then(() => { emailSent = true })
          .catch(e => console.error('biller-question email failed:', e))
      }
      if (prov.phone) {
        await sendSMS(prov.phone, smsBody)
          .then(() => { smsSent = true })
          .catch(e => console.error('biller-question SMS failed:', e))
      }
      // Auto-log the question to the claim's activity_log AND flip status
      // to 'pending_provider_response' so the claim card visually shows
      // "Waiting on provider" and drops out of the biller's active count
      // until the provider replies. Andrea 2026-09-30 asked for both.
      try {
        await sql`
          CREATE TABLE IF NOT EXISTS claim_activity_log (
            id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            claim_id        uuid NOT NULL,
            created_at      timestamptz NOT NULL DEFAULT NOW(),
            created_by      uuid,
            created_by_name text,
            kind            text NOT NULL DEFAULT 'note',
            body            text NOT NULL
          )`
        await sql`
          INSERT INTO claim_activity_log (claim_id, created_by_name, kind, body)
          VALUES (${String(claimId)}::uuid, ${asker}, 'biller_question', ${q})`
      } catch (logErr: any) {
        console.error('biller-question activity log insert failed (non-fatal):', logErr?.message)
      }
      try {
        // Only flip if the current status is a "biller can act" state. Don't
        // clobber submitted / written_off / etc.
        await sql`
          UPDATE claims
          SET status = 'pending_provider_response', updated_at = NOW()
          WHERE id = ${String(claimId)}::uuid
            AND status IN ('pending_review', 'error', 'draft')`
      } catch (statusErr: any) {
        console.error('biller-question status update failed (non-fatal):', statusErr?.message)
      }
      return res.json({ ok: true, emailSent, smsSent, providerName: prov.name })
    }

    // ── Shift claimed ─────────────────────────────────────────────────────────
    // Sara 2026-11-11: no notifications for on-call pickups. Nobody
    // needs to be pinged when a provider claims a shift — the Shifts
    // page is the authoritative source and anyone who needs to know
    // who's on call can look there. Endpoint stays a no-op success
    // so the client-side firing code doesn't need to be ripped out.
    if (body.type === 'shift_claimed') {
      return res.json({ ok: true, suppressed: true })
    }

    // ── Booking notification (default flow) ───────────────────────────────────
    const { bookingRequestId } = body

    const [booking] = await sql`SELECT * FROM booking_requests WHERE id = ${bookingRequestId}::uuid`
    if (!booking) throw new Error('Booking not found')

    const [family] = await sql`SELECT email, display_name, phone FROM family_profiles WHERE id = ${booking.family_id}::uuid`
    const [provider] = await sql`SELECT id, name, phone, email, practice_id FROM providers WHERE id = ${booking.confirmed_provider_id}::uuid`

    // Temporary debug — remove after confirming notifications work
    if (body._debug) {
      return res.json({ hasResend: !!RESEND_API_KEY, hasTwilioSid: !!TWILIO_SID, hasTwilioKey: !!TWILIO_API_KEY, hasTwilioSecret: !!TWILIO_API_SECRET, hasFrom: !!TWILIO_FROM, familyEmail: family?.email || null, providerEmail: provider?.email || null })
    }

    const dateFormatted = formatDate(booking.preferred_date)
    const practiceId = (provider?.practice_id as string | undefined) ?? (booking.practice_id as string | undefined)
    const { name: practiceName, isPediatric } = await resolvePracticeContext(sql, practiceId ?? null)

    const notifSubject = `New appointment — ${dateFormatted} at ${booking.preferred_time}`
    const notifHtml = providerNotificationEmail({
      visitType: booking.visit_type,
      date: dateFormatted,
      time: booking.preferred_time,
      zone: booking.zone || '',
      ref: booking.reference_code,
      providerName: provider?.name || 'Provider',
    })
    const notifSms = `${practiceName}: New appointment on your schedule — ${dateFormatted} at ${booking.preferred_time}. View: ${PORTAL_URL}/today`

    // For CMA+telemedicine or In-home IV fluids: notify the paired MD/NP. Find
    // them via reference code in appointments.notes rather than re-running an
    // on_call_schedule lookup — mirrors the actual DB state (whoever was
    // captured at booking time, even if the on-call schedule changes later),
    // works regardless of whether booking.state was saved, and inherits the
    // retry + fallback + admin-escalation behavior via notifyOrEscalate.
    let onCallProviderId: string | null = null
    if (
      DUAL_VISIT_TYPES.includes(booking.visit_type) &&
      booking.reference_code && practiceId
    ) {
      const twinRows = await sql`
        SELECT a.provider_id, p.name, p.email, p.phone
        FROM appointments a
        JOIN providers p ON p.id = a.provider_id
        WHERE a.practice_id = ${practiceId}::uuid
          AND a.notes LIKE ${'%Ref: ' + booking.reference_code + '%'}
          AND a.provider_id != ${provider?.id ?? null}::uuid
          AND a.status != 'cancelled'
        LIMIT 1`
      const twin = twinRows[0] as any
      if (twin) {
        onCallProviderId = twin.provider_id as string
        if (twin.email || twin.phone) {
          const twinName = (twin.name ?? 'Provider') as string
          await notifyOrEscalate(sql, practiceId, {
            name: twinName, email: twin.email, phone: twin.phone, role: 'paired provider',
          }, {
            subject: notifSubject,
            html: notifHtml,
            sms: notifSms,
            context: 'new paired appointment on your schedule',
          })
        }
      }
    }

    // Unified booking notification rule: family + assigned provider + all admins (deduped)
    await notifyBookingParties(sql, {
      familyEmail: family?.email,
      familyPhone: family?.phone,
      provider: provider ? { id: provider.id, email: provider.email, phone: provider.phone } : null,
      practiceId,
      familySubject: `Confirmed: ${booking.visit_type} on ${dateFormatted}`,
      familyHtml: parentConfirmationEmail({
        visitType: booking.visit_type,
        date: dateFormatted,
        time: booking.preferred_time,
        provider: provider?.name || 'Your provider',
        zone: booking.zone || '',
        ref: booking.reference_code,
        displayName: family?.display_name,
        practiceName,
        isPediatric,
      }),
      familySms: `${practiceName}: Your appointment is confirmed — ${booking.visit_type} on ${dateFormatted} at ${booking.preferred_time} with ${provider?.name || 'your provider'}. View details: ${PORTAL_URL}/family/dashboard`,
      providerSubject: notifSubject,
      providerHtml: notifHtml,
      providerSms: notifSms,
      adminSms: `${practiceName}: New appointment booked for ${dateFormatted} at ${booking.preferred_time}. View: ${PORTAL_URL}/admin/schedule`,
      excludeAdminIds: onCallProviderId ? [onCallProviderId] : [],
    })

    // IV fluids gets an extra family email with preparation instructions
    if (isIvFluidsAny(booking.visit_type) && family?.email) {
      await sendEmail(family.email, `Your IV fluids request has been received — ${practiceName}`, ivFluidsEmailHtml(), practiceName).catch(e => console.error('IV fluids email failed:', e))
    }

    return res.json({ ok: true })

  } catch (err) {
    console.error('Notification error:', err)
    return res.status(500).json({ ok: false, error: (err as Error).message })
  }
}
