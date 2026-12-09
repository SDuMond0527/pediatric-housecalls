// Seed the "AI inquiry inbox" handbook section + entry for Pediatric
// Housecalls. Idempotent — reuses the existing section if one is
// already there and only inserts the entry when missing. Sara asked
// 2026-12-09 for the provider workflow to live permanently in All
// Things PHC instead of only in chat.
//
// Run with:
//   node --env-file=.env scripts/seed-handbook-ai-inquiry-workflow.mjs

import { neon } from '@neondatabase/serverless'

const sql = neon(process.env.DATABASE_URL)

const SECTION_TITLE = 'AI inquiry inbox'
const ENTRY_TITLE   = 'Provider workflow'
const ENTRY_BODY    = `When a parent fills out the public AI inquiry form (phc-team.com/ai-inquiry) their message lands in the **AI inbox** in your left sidebar. Here's how to work it.

**1. Watch for the red badge** on the "AI inbox" nav item in the left sidebar. Any number means there are open inquiries waiting.

**2. Open the inbox.** The Open tab is the queue. Each card shows the parent's name + phone, the child's name + DOB, and when it was received. If the child's name + DOB + phone matches an existing chart, the patient name is a purple link straight to their chart. If no match, you'll see a yellow "Unmatched — possibly new patient" badge.

**3. Click the card to expand it** and read the parent's full AI chat on the right.

**4. Claim it** before you start working on it. That puts a "You claimed this" badge on it and moves it to your Claimed tab so no one else duplicates your effort. If you realize it should go to someone else, you can un-claim.

**5. Handle the inquiry** — text the parent back, book them, write an Rx, give advice, whatever fits. If it's a matched patient, open the chart from the link in the card. If it's unmatched, use Add Patient / Add Appointment if they need a visit.

**5a. For unmatched inquiries, consider the "Text sign-up link" button** instead of hand-building a chart. It texts the parent a secure link to the family sign-up page, prefilled with everything they already typed. When they finish signing up (full intake — address, allergies, meds, pharmacy, PCP, insurance, cards), their new chart automatically links back to this inquiry and the card flips from Unmatched to Matched. No skeleton charts, no manual re-matching.

**6. If your reply is clinical work, create a Text visit for billing.** Any response that gives medical advice, triage, Rx, or a treatment recommendation = a billable $50 Text visit (self-pay). Parents are warned about this up front when they submit. Purely administrative/logistics replies ("we're open 9-5", "yes we take BCBS") are not charged — no Text visit needed for those.

**7. Resolve it.** Hit Resolve, type a short note about what you did ("texted parent, booked tomorrow 9 AM" or "advised OTC, no visit needed"). The note is saved on the inquiry for the audit trail, and it moves to the Resolved tab.

**8. What the parent sees on their end:**
- A banner telling them a clinical reply becomes a $50 Text visit (card on file for existing families, invoice for new families).
- Either how many providers are on duty right now OR the next time someone will be available (based on visit-type availability set to "AI inbox duty"). No reply-time promise, no PHI, no auto-replies.

**9. Who sees the inbox:** MDs, PNPs, and admins (including Pam and Andrea). RN and CMA are excluded by design.

**10. Notifications.** When a new inquiry comes in, every active MD and PNP gets both an email and a text, regardless of their on-duty schedule. Admins are opted in individually — right now Pam is on the notification list; Andrea (billing) is not. If you want another admin added or removed, let Sara know.`

const [practice] = await sql`SELECT id, name FROM practices WHERE name ILIKE '%pediatric house%' LIMIT 1`
if (!practice) throw new Error('Pediatric Housecalls practice not found')
console.log('practice:', practice.id, practice.name)

// Reuse an existing section if the title already exists — keep this idempotent.
let [section] = await sql`
  SELECT id, title, sort_order FROM handbook_sections
  WHERE practice_id = ${practice.id}::uuid AND title = ${SECTION_TITLE}
  LIMIT 1`

if (!section) {
  const [maxRow] = await sql`SELECT COALESCE(MAX(sort_order), -1) AS n FROM handbook_sections WHERE practice_id = ${practice.id}::uuid`
  const nextOrder = Number(maxRow?.n ?? -1) + 1
  ;[section] = await sql`
    INSERT INTO handbook_sections (practice_id, title, sort_order)
    VALUES (${practice.id}::uuid, ${SECTION_TITLE}, ${nextOrder})
    RETURNING id, title, sort_order`
  console.log('created section:', section.id)
} else {
  console.log('reusing section:', section.id)
}

// Same idempotency for the entry.
const [existingEntry] = await sql`
  SELECT id FROM handbook_entries
  WHERE section_id = ${section.id}::uuid AND title = ${ENTRY_TITLE}
  LIMIT 1`

if (existingEntry) {
  await sql`
    UPDATE handbook_entries
    SET body = ${ENTRY_BODY}, updated_at = NOW()
    WHERE id = ${existingEntry.id}::uuid`
  console.log('updated entry:', existingEntry.id)
} else {
  const [entry] = await sql`
    INSERT INTO handbook_entries (section_id, title, body, sort_order)
    VALUES (${section.id}::uuid, ${ENTRY_TITLE}, ${ENTRY_BODY}, 0)
    RETURNING id`
  console.log('created entry:', entry.id)
}

console.log('done.')
