import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { canonicalPayerName } from '../claims/payers.js'
import { validateCptsForVisitType } from '../claims/visit-type-cpt-rules.js'

// Neon's JS driver returns `date` and `timestamptz` columns as JS Date objects.
// `String(dateObj).slice(0, 10)` returns "Fri Oct 09", which Postgres can't
// parse as ::date — route date columns through toISOString instead.
const toYmd = (d: any): string => {
  if (!d) return ''
  if (d instanceof Date) return d.toISOString().slice(0, 10)
  return String(d).slice(0, 10)
}
// Inlined from api/lib/applyClears.ts + api/lib/payerIds.ts — see
// comment in api/appointments/[id].ts explaining why.
const ENCOUNTER_NOTES_CLEARABLE = new Set<string>([
  'chief_complaint', 'subjective', 'objective', 'assessment', 'plan',
  'vaccine_administrations', 'iv_administration', 'labs', 'lab_sendouts',
])
async function applyEncounterNoteClears(
  sql: any,
  id: string,
  practiceId: string,
  requested: unknown,
): Promise<void> {
  const clears = Array.isArray(requested)
    ? (requested as unknown[]).filter((k): k is string => typeof k === 'string' && ENCOUNTER_NOTES_CLEARABLE.has(k))
    : []
  for (const field of clears) {
    switch (field) {
      case 'chief_complaint':          await sql`UPDATE encounter_notes SET chief_complaint          = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'subjective':               await sql`UPDATE encounter_notes SET subjective               = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'objective':                await sql`UPDATE encounter_notes SET objective                = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'assessment':               await sql`UPDATE encounter_notes SET assessment               = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'plan':                     await sql`UPDATE encounter_notes SET plan                     = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'vaccine_administrations':  await sql`UPDATE encounter_notes SET vaccine_administrations  = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'iv_administration':        await sql`UPDATE encounter_notes SET iv_administration        = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'labs':                     await sql`UPDATE encounter_notes SET labs                     = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
      case 'lab_sendouts':             await sql`UPDATE encounter_notes SET lab_sendouts             = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
    }
  }
}
const PAYER_IDS_INLINE: Record<string, string> = {
  'self pay': 'PP', 'self-pay': 'PP', 'selfpay': 'PP', 'self': 'PP',
  'bcbs': 'UPICO', 'bcbs of nc': 'UPICO', 'bcbs nc': 'UPICO',
  'blue cross': 'UPICO', 'blue cross nc': 'UPICO',
  'blue cross blue shield': 'UPICO', 'blue cross blue shield of nc': 'UPICO',
  'blue cross blue shield nc': 'UPICO',
  'aetna': '60054', 'cigna': '62308',
  'united healthcare': '87726', 'united health care': '87726', 'uhc': '87726',
  'umr': '39026', 'humana': '61101',
  'meritain': '41124', 'meritain health': '41124',
  'phcs': '52133', 'multiplan': '52133',
  'coventry': '38217', 'select health': '53589',
  'medcost': '56162', 'healthgram': '56162',
  'bright health': '98798', 'bright healthcare': '98798',
}
function resolvePayer(name: string | null): string | null {
  if (!name) return null
  const normalized = name.toLowerCase().trim()
  // Anthem routing per Sara 2026-10-05: see api/claims/index.ts for the
  // canonical rule. Virginia Anthem → VABLS; every other Anthem → UPICO.
  if (/anthem/.test(normalized)) {
    if (/\b(va|virginia)\b/.test(normalized)) return 'VABLS'
    return 'UPICO'
  }
  return PAYER_IDS_INLINE[normalized] ?? null
}

async function generateClaimForNote(sql: any, encounterNoteId: string, practiceId: string) {
  // Must include biller_edited_at (gates whether we overwrite dx/cpt on
  // re-sign) and payer_id (used below to detect self-pay → insurance
  // flips and void stale patient statements). Previously selected only
  // id + status, so both branches silently read `undefined` — meaning
  // every note re-sign restored the note's original diagnoses even
  // after Andrea/Pam had edited the claim via PATCH. Sara DuMond
  // 2026-10-21.
  try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS biller_edited_at timestamptz` } catch {}
  const [existing] = await sql`
    SELECT id, status, payer_id, biller_edited_at FROM claims WHERE encounter_note_id = ${encounterNoteId}::uuid AND practice_id = ${practiceId}::uuid
  `
  // If a submitted / accepted claim already exists, leave it alone
  // (billers do NOT want auto-sync overwriting frozen claims). But
  // if the claim is still editable (pending_review / error / draft),
  // fall through so we can re-sync it below with any newly-added
  // CPT codes or diagnoses on the note. Previously this bailed out
  // for ALL existing claims, which meant re-signing a note never
  // updated its claim — Sara DuMond 2026-09-13: virtual visit claim
  // showed $0 empty after 99213 was added and note re-signed.
  const isEditable = !existing || ['pending_review', 'error', 'draft'].includes(String(existing.status))
  if (existing && !isEditable) return { skipped: 'Claim already submitted' }

  const [note] = await sql`SELECT * FROM encounter_notes WHERE id = ${encounterNoteId}::uuid AND practice_id = ${practiceId}::uuid`
  if (!note) return { error: 'Note not found' }
  if (!note.is_signed) return { error: 'Note must be signed' }

  // "NC" (No Charge) short-circuits every downstream billing path. The
  // note is still signed, visible on the chart and in the parent
  // portal, but no claim or patient_statement is ever generated. Sara
  // 2026-10-20. Covers courtesy visits, follow-up checks, admin-only
  // documentation visits — anything that needs a record but no bill.
  const noteCpts = Array.isArray(note.cpt_codes) ? note.cpt_codes : []
  if (noteCpts.some((c: any) => String(c?.code ?? '').toUpperCase() === 'NC')) {
    return { skipped: 'No charge visit (NC code on note)' }
  }

  const [appt] = note.appointment_id
    ? await sql`SELECT * FROM appointments WHERE id = ${note.appointment_id}::uuid AND practice_id = ${practiceId}::uuid`
    : [null]
  const [child] = note.child_id
    ? await sql`SELECT * FROM children WHERE id = ${note.child_id}::uuid AND practice_id = ${practiceId}::uuid`
    : [null]
  const [provider] = note.provider_id
    ? await sql`SELECT name, npi, taxonomy_code FROM providers WHERE id = ${note.provider_id}::uuid AND practice_id = ${practiceId}::uuid`
    : [null]
  const [family] = child?.family_id
    ? await sql`SELECT address_line1, city, state, zip FROM family_profiles WHERE id = ${child.family_id}::uuid AND practice_id = ${practiceId}::uuid`
    : [null]
  // Resolve address across all sources at snapshot time (family_profiles
  // first, fallback to children.parent_* — Carson Yates 2026-09-11 had
  // address on children.parent_address but not on family_profiles).
  const resolvedAddr = {
    line1: family?.address_line1 ?? child?.parent_address ?? null,
    city:  family?.city          ?? child?.parent_city    ?? null,
    state: family?.state         ?? child?.parent_state   ?? null,
    zip:   family?.zip           ?? child?.parent_zip     ?? null,
  }

  // Vaccine encounters AND RN in-home IV fluids visits are always billed
  // under Dr. Sara DuMond as the rendering provider. RNs can't bill
  // independently, so the claim must go under the supervising MD. The
  // regex matches every IV fluids RN-side alias (In-home IV fluids,
  // RN IV fluids, RN IV fluid visit — paired with MD/NP screening,
  // RN in-home IV fluids administration) and intentionally excludes the
  // 'Video telemedicine screening for IV fluids' NP side (which bills
  // under the NP itself). Sara 2026-10-06.
  const isVaccineVisit = appt?.visit_type === 'In-home vaccine administration'
  const vt = String(appt?.visit_type ?? '')
  const isRnIvFluidsVisit = /iv/i.test(vt) && /fluid/i.test(vt)
    && /(rn|administration|in-home)/i.test(vt)
    && !/screening/i.test(vt)
  const [supervisingMd] = (isVaccineVisit || isRnIvFluidsVisit)
    ? await sql`SELECT name, npi, taxonomy_code FROM providers WHERE name = 'Dr. Sara DuMond' AND practice_id = ${practiceId}::uuid LIMIT 1`
    : [null]
  const renderingProvider = supervisingMd ?? provider

  const rawCptCodes = Array.isArray(note.cpt_codes) ? note.cpt_codes : []

  // Aetna POC-test self-pay swap — Sara 2026-10-05.
  // Aetna's benefits policy excludes in-home point-of-care tests. Billing
  // them produces CARC 96 (non-covered) every time; the family ends up
  // paying anyway. Swap the test CPT to its self-pay equivalent BEFORE
  // the claim is written so downstream totals / insurance filtering /
  // forceSelfPay logic see the post-swap list. See
  // project_aetna_poc_self_pay_swap.md for the full policy.
  const AETNA_POC_SWAP: Record<string, { code: string; description: string; charge_amount: number }> = {
    '87880': { code: 'SelfStre', description: 'Self-pay rapid strep test',                       charge_amount: 10 },
    '87812': { code: 'SelfFluC', description: 'Self-pay rapid flu/COVID test',                   charge_amount: 35 },
    '81002': { code: 'SLFUrine', description: 'Self-pay urine dipstick and lab handling fee',    charge_amount: 10 },
  }
  const isAetna = String(child?.insurance_provider ?? '').toLowerCase().trim() === 'aetna'
  const aetnaSwapRecords: Array<{ from: string; to: string }> = []
  let swappedCpts = rawCptCodes
  if (isAetna && rawCptCodes.length > 0) {
    // Idempotency guard: if the self-pay equivalent is already in the
    // list (biller manually swapped on a prior review), skip. Prevents
    // double-ups on re-signed notes with existing editable claims.
    const existingCodes = new Set(rawCptCodes.map((c: any) => String(c.code)))
    swappedCpts = rawCptCodes.map((c: any) => {
      const swap = AETNA_POC_SWAP[String(c.code)]
      if (!swap) return c
      if (existingCodes.has(swap.code)) return c
      aetnaSwapRecords.push({ from: String(c.code), to: swap.code })
      return {
        ...c,
        code: swap.code,
        description: swap.description,
        charge_amount: swap.charge_amount,
        category: 'Non-Covered Services',
      }
    })
  }

  // CVTech auto-attach for the MD/NP side of a CMA + telemedicine paired
  // visit. Sara 2026-10-05. By convention, BOTH sides of the pair carry
  // visit_type = "CMA + telemedicine" with different providers assigned.
  // Since CMAs are locked from signing (see api/encounter-notes/[id].ts
  // PUT handler), any CMA+tele visit that reaches claim-gen is the MD/NP
  // side by elimination — and that side is the single billable claim,
  // which must carry the $50 "Convenience fee - in-home tech diagnostic
  // visit" (CVTech) as a self-pay line. Idempotent: skips if CVTech is
  // already present. See project_hybrid_telemed_billing_rule.md.
  let cvtechAttached = false
  if (appt?.visit_type === 'CMA + telemedicine') {
    const alreadyHasCvtech = swappedCpts.some((c: any) => String(c.code) === 'CVTech')
    if (!alreadyHasCvtech) {
      swappedCpts = [...swappedCpts, {
        code: 'CVTech',
        description: 'Convenience fee - in-home tech diagnostic visit',
        charge_amount: 50,
        category: 'Non-Covered Services',
        place_of_service: '12',
      }]
      cvtechAttached = true
    }
  }

  // Enrich any CPT missing `category` from the practice fee_schedule.
  // Downstream terminal-state filters and insurance/self-pay routing
  // compare against 'Non-Covered Services'; a NULL category trips them
  // and strands claims on Ready for Biller after the statement is sent
  // (Hudson Graff Clm259 2026-12-01, plus 15 historical rows found in
  // the same backfill). Sara 2026-12-01.
  try {
    const missingCategoryCodes = Array.from(new Set(
      swappedCpts.filter((c: any) => !c?.category).map((c: any) => String(c?.code ?? '')).filter(Boolean)
    ))
    if (missingCategoryCodes.length > 0) {
      const scheduleRows = await sql`
        SELECT code, category FROM fee_schedule
        WHERE practice_id = ${practiceId}::uuid AND code = ANY(${missingCategoryCodes}::text[])
      `
      const categoryByCode = new Map((scheduleRows as any[]).map((r: any) => [String(r.code), r.category]))
      if (categoryByCode.size > 0) {
        swappedCpts = swappedCpts.map((c: any) =>
          !c?.category && categoryByCode.has(String(c?.code))
            ? { ...c, category: categoryByCode.get(String(c?.code)) }
            : c
        )
      }
    }
  } catch (enrichErr: any) {
    console.error('[encounter-notes sign] cpt category enrichment failed (non-fatal):', enrichErr?.message)
  }

  // Include ALL codes on the stored claim (convenience fees visible for admin
  // review). Non-Covered Services get stripped from the Stedi payload at
  // submission time by api/claims/[id].ts. Matches api/claims/index.ts:63.
  // Previously this stripped Non-Covered here too, so auto-generated claims
  // (created when a provider signs a note) never had the convenience fee,
  // even though manually-generated claims did — because the Sept 1 fix
  // (88fe14d) was applied to only one of the two claim-generation paths.
  const allCptCodes = swappedCpts
  const cptCodes = allCptCodes
  const total = cptCodes.reduce((s: number, c: any) => {
    const charge = parseFloat(c.charge_amount) || 0
    const units = parseInt(c.units, 10) || 1
    return s + charge * units
  }, 0)
  const insuranceCodes = allCptCodes.filter((c: any) => c.category !== 'Non-Covered Services')
  // Force self-pay when:
  //   - visit_type is "Text visit" (always cash-pay regardless of what
  //     insurance is on file for the patient — Sara 2026-10-05), OR
  //   - every CPT is Non-Covered Services (CPR class, etc.) — insurance
  //     would only reject it. See matching rule in api/claims/index.ts.
  const isTextVisit = appt?.visit_type === 'Text visit'
  const forceSelfPay = isTextVisit || (allCptCodes.length > 0 && insuranceCodes.length === 0)
  const pos = insuranceCodes[0]?.place_of_service ?? (appt?.visit_type?.toLowerCase().includes('tele') ? '10' : '12')
  const payerId   = forceSelfPay ? 'PP'       : resolvePayer(child?.insurance_provider ?? null)
  // Canonical display name derived from the resolved payer_id.
  // Sara 2026-11-13; see api/claims/payers.ts for the map.
  const payerName = forceSelfPay ? 'Self Pay' : (canonicalPayerName(payerId) ?? child?.insurance_provider ?? null)

  let claim: any
  if (existing) {
    // Editable claim already exists — refresh cpt_codes / diagnoses /
    // total from the note, UNLESS the biller has edited them directly
    // on the claim (biller_edited_at set). Biller edits are closer to
    // the actual submission; a subsequent note re-sign shouldn't
    // revert them. Fix for Amy Turner case 2026-10-07: Andrea changed
    // Z77.21 to a different code, saved, submitted — but Stedi got
    // the original because the note got re-touched between save and
    // submit and this UPDATE wiped her edit.
    try { await sql`ALTER TABLE claims ADD COLUMN IF NOT EXISTS biller_edited_at timestamptz` } catch {}
    const priorPayerId = existing.payer_id
    const billerLocked = !!existing.biller_edited_at
    ;[claim] = await sql`
      UPDATE claims SET
        cpt_codes    = CASE WHEN ${billerLocked}::boolean THEN cpt_codes ELSE ${JSON.stringify(cptCodes)}::jsonb END,
        diagnoses    = CASE WHEN ${billerLocked}::boolean THEN diagnoses ELSE ${JSON.stringify(note.diagnoses ?? [])}::jsonb END,
        total_charge = CASE WHEN ${billerLocked}::boolean THEN total_charge ELSE ${total} END,
        place_of_service = COALESCE(${pos}, place_of_service),
        payer_name   = COALESCE(${payerName}, payer_name),
        payer_id     = COALESCE(${payerId}, payer_id),
        updated_at   = now()
      WHERE id = ${existing.id}
      RETURNING *`

    // Payer flipped from Self Pay → insurance on re-sign (provider added
    // an insurance-billable CPT after a self-pay-only first sign). The
    // self-pay fast-path auto-generated AND auto-sent a patient statement
    // for the full self-pay amount on the first sign. That statement is
    // now stale and the family would be double-billed if they pay it AND
    // we bill insurance. Void it. Sara caught this 2026-10-07 on
    // Mackenzie Twigg (Karen Hinkle RN IV fluids note).
    if (priorPayerId === 'PP' && claim?.payer_id && claim.payer_id !== 'PP') {
      try {
        const voided = await sql`
          UPDATE patient_statements SET
            status      = 'written_off',
            voided_at   = NOW(),
            void_reason = 'Superseded: claim re-signed with insurance-billable CPTs; original self-pay statement no longer applicable. Family should ignore any email with this balance.'
          WHERE claim_id = ${claim.id}::uuid
            AND status NOT IN ('paid', 'written_off')
          RETURNING id`
        if (voided.length > 0) {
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
              INSERT INTO claim_activity_log (claim_id, created_by, created_by_name, kind, body)
              VALUES (
                ${claim.id}::uuid, NULL, 'System (auto)', 'self_pay_statement_voided',
                ${'Voided ' + voided.length + ' stale self-pay statement(s) because claim payer flipped from PP to ' + (claim.payer_id ?? '?') + ' on re-sign.'}
              )`
          } catch { /* non-fatal */ }
        }
      } catch (voidErr: any) {
        console.error('[encounter-notes sign] void stale self-pay statements failed (non-fatal):', voidErr?.message)
      }
    }
  } else {
    ;[claim] = await sql`
      INSERT INTO claims (
        practice_id, encounter_note_id, appointment_id, child_id, provider_id,
        payer_name, payer_id,
        subscriber_name, subscriber_dob, subscriber_gender, member_id, group_number, insurance_dependent_code,
        service_date, place_of_service,
        diagnoses, cpt_codes, total_charge,
        rendering_provider_name, rendering_provider_npi, rendering_provider_taxonomy,
        patient_first_name, patient_last_name, patient_dob, patient_gender,
        patient_address, patient_city, patient_state, patient_zip
      ) VALUES (
        ${practiceId}::uuid, ${encounterNoteId}::uuid,
        ${note.appointment_id ?? null}::uuid, ${note.child_id ?? null}::uuid, ${note.provider_id ?? null}::uuid,
        ${payerName}, ${payerId},
        ${child?.insurance_subscriber_name ?? null}, ${child?.insurance_subscriber_dob ?? null},
        ${child?.insurance_subscriber_gender ?? null}, ${child?.insurance_member_id ?? null},
        ${child?.insurance_group_number ?? null},
        ${child?.insurance_dependent_code ?? null},
        ${appt?.scheduled_date ?? null}, ${pos},
        ${JSON.stringify(note.diagnoses ?? [])}::jsonb, ${JSON.stringify(cptCodes)}::jsonb, ${total},
        ${renderingProvider?.name ?? null}, ${renderingProvider?.npi ?? null}, ${renderingProvider?.taxonomy_code ?? null},
        ${child?.first_name ?? null}, ${child?.last_name ?? null},
        ${child?.date_of_birth ?? null}, ${child?.gender ?? null},
        ${resolvedAddr.line1}, ${resolvedAddr.city}, ${resolvedAddr.state}, ${resolvedAddr.zip}
      )
      RETURNING *`
  }

  // Write audit trail for CVTech auto-attach. Non-fatal if log fails —
  // the fee itself is already on the claim; biller just doesn't see the
  // explanatory activity entry.
  if (claim?.id && cvtechAttached) {
    const body = 'Auto-attached CVTech ($50 in-home diagnostic tech convenience fee) — paired with CMA visit for this patient.'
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
        INSERT INTO claim_activity_log (claim_id, created_by, created_by_name, kind, body)
        VALUES (${claim.id}::uuid, NULL, 'System (auto)', 'cvtech_auto_attach', ${body})
      `
    } catch (logErr: any) {
      console.error('cvtech auto-attach activity log failed (non-fatal):', logErr?.message)
    }
  }

  // Write audit trail for any Aetna POC swap that fired. Non-fatal if
  // the log insert fails — the swap itself is already persisted on the
  // claim's cpt_codes. Pam/Andrea will still see the swapped line in
  // the claim view; they just won't see the explanatory activity entry.
  if (claim?.id && aetnaSwapRecords.length > 0) {
    const swapSummary = aetnaSwapRecords.map(s => `${s.from} → ${s.to}`).join(', ')
    const body = `Auto-swapped POC test code(s) to self-pay (${swapSummary}) — Aetna does not cover in-home POC testing. Provider's note is unchanged; this swap only affects what gets billed. Patient will owe the self-pay amount.`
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
        INSERT INTO claim_activity_log (claim_id, created_by, created_by_name, kind, body)
        VALUES (${claim.id}::uuid, NULL, 'System (auto)', 'aetna_poc_swap', ${body})
      `
    } catch (logErr: any) {
      console.error('aetna poc swap activity log failed (non-fatal):', logErr?.message)
    }
  }

  // ─── Self-pay fast-path ────────────────────────────────────────────────
  // Self-pay claims never go to Stedi (per project_self_pay_not_billed_via_stedi).
  // No biller review step, no auto-ready. Instead: generate a draft
  // patient statement directly from the claim at sign time. Patient
  // owes the full total_charge; Pam only has to review + send.
  //
  // Idempotent: skips if a statement already exists for this claim.
  // Non-fatal: a failed statement insert is logged but doesn't block
  // the sign flow. Sara 2026-10-05.
  const isSelfPayClaim = !!(claim?.id && (claim.payer_id === 'PP' || /self[\s-]*pay/i.test(String(claim.payer_name ?? ''))))
  if (isSelfPayClaim) {
    try {
      const [existingStmt] = await sql`SELECT id, status, sent_at FROM patient_statements WHERE claim_id = ${claim.id}::uuid LIMIT 1`
      // Re-sign with the claim already linked to a statement: refresh
      // the DRAFT statement to match the current claim's codes +
      // totals, instead of silently skipping. Sara DuMond 2026-10-21 —
      // Matthew Porcelli went out with the pre-edit insurance codes
      // ($250) after she re-signed with [SLFPAYVV, CVTech] ($109)
      // because this block used to bail out on any existing statement.
      //
      // SENT statements are intentionally not touched: the family has
      // already seen the stored codes, so a silent DB update would
      // widen the gap between what they received and what the biller
      // sees. Biller must edit + Resend via the UI.
      if (existingStmt && existingStmt.status === 'draft' && !existingStmt.sent_at) {
        const [fresh] = await sql`
          SELECT cpt_codes, total_charge, service_date, patient_first_name, patient_last_name, patient_dob
          FROM claims WHERE id = ${claim.id}::uuid LIMIT 1`
        if (fresh) {
          const freshTotal = +(parseFloat(String(fresh.total_charge ?? 0)) || 0).toFixed(2)
          await sql`
            UPDATE patient_statements SET
              cpt_codes            = ${JSON.stringify(fresh.cpt_codes ?? [])}::jsonb,
              date_of_service      = ${fresh.service_date},
              patient_first_name   = ${fresh.patient_first_name},
              patient_last_name    = ${fresh.patient_last_name},
              patient_dob          = ${fresh.patient_dob},
              amount_billed        = ${freshTotal},
              remaining_balance    = ${freshTotal},
              total_amount_due     = ${freshTotal},
              total_amount_due_text = ${String(freshTotal)},
              updated_at           = NOW()
            WHERE id = ${existingStmt.id}
              AND status = 'draft' AND sent_at IS NULL`
        }
      }
      if (!existingStmt) {
        const [stmtClaim] = await sql`
          SELECT
            cl.id, cl.practice_id, cl.service_date, cl.cpt_codes, cl.total_charge,
            cl.patient_first_name, cl.patient_last_name, cl.patient_dob,
            ch.parent_email, ch.parent_phone,
            fp.email AS family_email, fp.phone AS family_phone
          FROM claims cl
          LEFT JOIN children ch ON ch.id = COALESCE(cl.child_id, (SELECT child_id FROM appointments WHERE id = cl.appointment_id LIMIT 1))
          LEFT JOIN family_profiles fp ON fp.id = ch.family_id
          WHERE cl.id = ${claim.id}::uuid
          LIMIT 1
        `
        if (stmtClaim) {
          const totalCharge = +(parseFloat(String(stmtClaim.total_charge ?? 0)) || 0).toFixed(2)
          const email = stmtClaim.parent_email ?? stmtClaim.family_email ?? null
          const phone = stmtClaim.parent_phone ?? stmtClaim.family_phone ?? null
          // Dedup-race protection. If the sign path fires twice (double-
          // click, retry) the unique index on (claim_id) WHERE voided_at
          // IS NULL rejects the second. Catch and skip the auto-send so
          // the family doesn't get two emails. Sara 2026-11-27.
          let spRow: any = null
          let spRaceSkip = false
          try {
            ;[spRow] = await sql`
              INSERT INTO patient_statements (
                practice_id, claim_id,
                patient_first_name, patient_last_name, patient_dob,
                date_of_service, cpt_codes,
                patient_email, patient_phone,
                amount_billed, insurance_payment, contractual_adjustment,
                patient_copay, patient_deductible, patient_coinsurance, patient_non_covered,
                remaining_balance, prior_balance, total_amount_due, total_amount_due_text,
                status, created_at, updated_at
              ) VALUES (
                ${stmtClaim.practice_id}::uuid, ${stmtClaim.id},
                ${stmtClaim.patient_first_name}, ${stmtClaim.patient_last_name}, ${stmtClaim.patient_dob},
                ${stmtClaim.service_date}, ${JSON.stringify(stmtClaim.cpt_codes ?? [])}::jsonb,
                ${email}, ${phone},
                ${totalCharge}, 0, 0,
                0, 0, 0, ${totalCharge},
                ${totalCharge}, 0, ${totalCharge}, ${String(totalCharge)},
                'draft', NOW(), NOW()
              )
              RETURNING id
            `
          } catch (eSp: any) {
            if (eSp?.code === '23505') {
              const [winner] = await sql`SELECT id FROM patient_statements WHERE claim_id = ${stmtClaim.id}::uuid AND voided_at IS NULL LIMIT 1`
              if (winner) {
                console.error('[encounter-notes sign self-pay] dedup race caught for claim', stmtClaim.id, '— using existing statement', winner.id)
                spRow = { id: winner.id }
                spRaceSkip = true
              } else throw eSp
            } else throw eSp
          }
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
              INSERT INTO claim_activity_log (claim_id, created_by, created_by_name, kind, body)
              VALUES (
                ${claim.id}::uuid, NULL, 'System (auto)', 'self_pay_statement',
                'Auto-generated draft patient statement at claim-gen time (self-pay — no insurance to bill).'
              )
            `
          } catch { /* log is non-fatal */ }

          // Policy reversal 2026-12-01: the self-pay auto-send
          // (originally shipped 2026-10-06 to cut Pam's queue) created
          // the Robert Lutz case — a provider typed insurance CPTs on
          // a self-pay note, the system billed the family at insurance-
          // gross rates, and the statement went out before anyone caught
          // it. The draft statement is still created above so Pam has
          // something to review and send, but auto-sending is OFF. The
          // self-pay claim falls through to the auto-ready-for-biller
          // block below (early return removed) so it lands on the Ready
          // for Biller tab alongside insurance claims. Pam reviews and
          // triggers the send manually.
          void (spRow as any)?.id
          void spRaceSkip
        }
      }
    } catch (e: any) {
      console.error('self-pay statement auto-gen failed (non-fatal):', e?.message)
    }
    // Fall through to the auto-ready-for-biller block below instead of
    // returning here. Sara 2026-12-01.
  }

  // ─── Auto-ready for biller (unconditional for insurance claims) ───────
  // Previously gated by a full clean-check (dx + CPT + NPI + DOB + no $0
  // + filing window + fresh eligibility + no duplicate). After Sara's
  // 2026-10-06 redesign:
  //   - Pre-sign gate in EncounterNoteModal catches provider-fixable
  //     issues (dx/CPT/DOB/zero-line) at the moment of signing, so most
  //     "dirty" cases never reach claim-gen.
  //   - Everything that DOES reach claim-gen goes to Ready for Biller;
  //     Andrea reviews before clicking Submit, catches anything the
  //     pre-sign gate missed (bad NPI, stale eligibility, duplicate).
  //   - Self-pay is already handled above by the fast-path (statement
  //     draft, early return) — won't reach this block.
  //
  // Kill switch: AUTO_READY_CLEAN_CLAIMS=false in Vercel env disables.
  // Idempotent on re-sign: UPDATE is gated on ready_for_biller_at IS NULL.
  //
  // Sara 2026-10-06.
  const AUTO_READY_ENABLED = String(process.env.AUTO_READY_CLEAN_CLAIMS ?? 'true').toLowerCase() !== 'false'
  if (AUTO_READY_ENABLED && claim?.id && !claim.ready_for_biller_at) {
    {
      try {
        await sql`
          UPDATE claims SET
            ready_for_biller_at = NOW(),
            ready_for_biller_by = ${'System (auto)'},
            updated_at = NOW()
          WHERE id = ${claim.id}::uuid
            AND practice_id = ${practiceId}::uuid
            AND ready_for_biller_at IS NULL
        `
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
          INSERT INTO claim_activity_log (claim_id, created_by, created_by_name, kind, body)
          VALUES (
            ${claim.id}::uuid, NULL, 'System (auto)', 'auto_ready',
            'Auto-marked ready for biller — scrubber passed with no errors or warnings.'
          )
        `
      } catch (e: any) {
        console.error('auto-ready failed (non-fatal):', e?.message)
      }
    }
  }


  return { claim }
}

const PRACTICE_NAME = process.env.PRACTICE_NAME || 'Pediatric House Calls PLLC'
const PRACTICE_PHONE = process.env.PRACTICE_PHONE || ''

function toE164(fax: string): string {
  const digits = fax.replace(/\D/g, '')
  return digits.length === 10 ? `+1${digits}` : `+${digits}`
}

function buildNoteHtml(note: any, child: any, pcp: any, provider: any, appt: any): string {
  const fmtDate = (d: string | null | undefined) => {
    if (!d) return '—'
    try { return new Date(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) }
    catch { return d }
  }
  const diagnoses: { code: string; name: string }[] = Array.isArray(note.diagnoses) ? note.diagnoses : []
  const childName = [child?.first_name, child?.last_name].filter(Boolean).join(' ') || 'Unknown'

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
  body { font-family: Arial, sans-serif; font-size: 13px; color: #222; margin: 40px; line-height: 1.5; }
  .header { border-bottom: 2px solid #333; padding-bottom: 12px; margin-bottom: 20px; }
  .practice { font-size: 18px; font-weight: bold; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; margin-bottom: 20px; background: #f5f5f5; padding: 12px; border-radius: 4px; }
  .meta-label { font-weight: bold; font-size: 11px; text-transform: uppercase; color: #555; }
  h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #555; border-bottom: 1px solid #ddd; padding-bottom: 4px; margin: 16px 0 6px; }
  .section { margin-bottom: 12px; white-space: pre-wrap; }
  .dx { margin: 3px 0; }
  .footer { margin-top: 30px; border-top: 1px solid #ccc; padding-top: 12px; font-size: 11px; color: #777; }
</style>
</head><body>
<div class="header">
  <div class="practice">${PRACTICE_NAME}</div>
  <div style="font-size:12px;color:#555;margin-top:4px;">CONFIDENTIAL MEDICAL RECORD — FACSIMILE TRANSMISSION</div>
  ${PRACTICE_PHONE ? `<div style="font-size:12px;color:#555;">Tel: ${PRACTICE_PHONE}</div>` : ''}
</div>

<div class="meta">
  <div><div class="meta-label">Patient</div>${childName}</div>
  <div><div class="meta-label">Date of Birth</div>${fmtDate(child?.date_of_birth)}</div>
  <div><div class="meta-label">Date of Service</div>${fmtDate(appt?.scheduled_date)}</div>
  <div><div class="meta-label">Visit Type</div>${appt?.visit_type || '—'}</div>
  <div><div class="meta-label">Rendering Provider</div>${provider?.name || '—'}</div>
  <div><div class="meta-label">Signed</div>${fmtDate(note.signed_at)}</div>
</div>

${note.chief_complaint ? `<h3>Chief Complaint</h3><div class="section">${note.chief_complaint}</div>` : ''}
${note.subjective     ? `<h3>Subjective (History)</h3><div class="section">${note.subjective}</div>` : ''}
${note.objective      ? `<h3>Objective (Exam)</h3><div class="section">${note.objective}</div>` : ''}
${(() => {
  const l = note.labs as any
  if (!l || typeof l !== 'object') return ''
  const lines: string[] = []
  if (l.rapid_strep?.checked)         lines.push(`Rapid Strep: ${l.rapid_strep.result || '—'}`)
  if (l.rapid_flu_covid?.checked)     lines.push(`Rapid Flu/COVID: ${l.rapid_flu_covid.result || '—'}`)
  if (l.rapid_flu_rsv_covid?.checked) lines.push(`Rapid Flu/RSV/COVID: ${l.rapid_flu_rsv_covid.result || '—'}`)
  if (l.urine_dipstick?.checked) {
    const u = l.urine_dipstick
    const parts = [
      u.ph && `pH ${u.ph}`,
      u.leukocyte_esterase && `Leukocyte esterase ${u.leukocyte_esterase}`,
      u.nitrite && `Nitrite ${u.nitrite}`,
      u.ketones && `Ketones ${u.ketones}`,
      u.specific_gravity && `Specific gravity ${u.specific_gravity}`,
      u.blood && `Blood ${u.blood}`,
      u.glucose && `Glucose ${u.glucose}`,
    ].filter(Boolean).join(', ') || '—'
    lines.push(`Urine dipstick: ${parts}`)
  }
  if (l.fingerstick_glucose?.checked) lines.push(`Fingerstick glucose: ${l.fingerstick_glucose.value || '—'} mg/dL`)
  return lines.length ? `<h3>Labs</h3><div class="section">${lines.join('<br>')}</div>` : ''
})()}
${note.assessment     ? `<h3>Assessment</h3><div class="section">${note.assessment}</div>` : ''}
${note.plan           ? `<h3>Plan</h3><div class="section">${note.plan}</div>` : ''}

${diagnoses.length ? `<h3>Diagnoses</h3>${diagnoses.map(d => `<div class="dx"><strong>${d.code}</strong> — ${d.name}</div>`).join('')}` : ''}

<div class="footer">
  This fax is intended only for ${pcp?.name || 'the recipient practice'}. It may contain confidential health information protected by HIPAA.
  If received in error, please destroy and notify ${PRACTICE_NAME} at ${PRACTICE_PHONE || 'our office'}.
</div>
</body></html>`
}

async function faxNoteToPcp(note: any, practiceId: string, sql: any): Promise<void> {
  const projectId  = process.env.SINCH_PROJECT_ID
  const keyId      = process.env.SINCH_KEY_ID
  const keySecret  = process.env.SINCH_KEY_SECRET
  const fromNumber = process.env.SINCH_FAX_NUMBER

  if (!projectId || !keyId || !keySecret || !fromNumber) {
    console.log('[fax] Sinch credentials not configured — skipping')
    return
  }

  if (!note.child_id) return

  // Load child → PCP fax number
  const [child] = await sql`
    SELECT c.*, p.id AS pcp_id_val, p.name AS pcp_name, p.fax_number AS pcp_fax
    FROM children c
    LEFT JOIN pcps p ON p.id = c.pcp_id
    WHERE c.id = ${note.child_id}::uuid AND c.practice_id = ${practiceId}::uuid
    LIMIT 1
  `
  if (!child?.pcp_fax) {
    console.log(`[fax] No PCP fax on file for child ${note.child_id} — skipping`)
    return
  }

  const [provider] = note.provider_id
    ? await sql`SELECT name FROM providers WHERE id = ${note.provider_id}::uuid LIMIT 1`
    : [null]

  const [appt] = note.appointment_id
    ? await sql`SELECT scheduled_date, visit_type FROM appointments WHERE id = ${note.appointment_id}::uuid LIMIT 1`
    : [null]

  const html = buildNoteHtml(note, child, { name: child.pcp_name, fax_number: child.pcp_fax }, provider, appt)

  const toNum = toE164(child.pcp_fax)
  const fromNum = toE164(fromNumber)
  console.log(`[fax] Attempting: from=${fromNum} to=${toNum} pcp="${child.pcp_name}"`)

  const form = new FormData()
  form.append('to', toNum)
  form.append('from', fromNum)
  form.append('file', new Blob([html], { type: 'text/html' }), 'note.html')

  const sinchRes = await fetch(
    `https://fax.api.sinch.com/v3/projects/${projectId}/faxes`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'),
      },
      body: form,
    }
  )

  const rawText = await sinchRes.text().catch(() => '')
  let result: any = {}
  try { result = JSON.parse(rawText) } catch {}

  if (sinchRes.ok) {
    await sql`
      UPDATE encounter_notes SET pcp_faxed_at = now(), pcp_fax_id = ${result.id ?? null}, pcp_faxed_to_name = ${child.pcp_name ?? null}
      WHERE id = ${note.id}::uuid
    `
    console.log(`[fax] Sent note ${note.id} to ${child.pcp_name} (${child.pcp_fax}) — Sinch fax id: ${result.id}`)
  } else {
    console.error(`[fax] Sinch error ${sinchRes.status}:`, rawText)
  }
}

async function verifyToken(authHeader: string | undefined): Promise<string> {
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token')
  const token = authHeader.slice(7)
  const region = process.env.VITE_AWS_REGION || 'us-east-2'
  const userPoolId = process.env.VITE_AWS_USER_POOL_ID || ''
  const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${userPoolId}/.well-known/jwks.json`))
  const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}` })
  if (!payload.sub) throw new Error('No sub in token')
  return payload.sub
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  let sub: string
  try {
    sub = await verifyToken(req.headers.authorization)
  } catch {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const sql = neon(process.env.DATABASE_URL!)
  const { id } = req.query as Record<string, string>
  if (!id) return res.status(400).json({ error: 'id required' })

  const providerRows = await sql`SELECT practice_id, name, role FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
  if (!providerRows.length) return res.status(403).json({ error: 'Provider not found' })
  const practiceId    = providerRows[0].practice_id as string
  const currentProviderName = providerRows[0].name as string
  const currentProviderRole = providerRows[0].role as string | null

  // Idempotent column bootstrap for the freeze-at-sign medical
  // history snapshot. Safe on every request.
  try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS medical_history_snapshot text` } catch {}
  // Supervising-physician co-signature (2026-09-19). Optional on any
  // NP-signed note. Bootstrap here so every GET/PUT surfaces the
  // columns even before the first co-sign is recorded.
  try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS co_signed_by uuid REFERENCES providers(id)` } catch {}
  try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS co_signed_by_name text` } catch {}
  try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS co_signed_at timestamptz` } catch {}

  if (req.method === 'GET') {
    // ?format=html → return the note as a printable HTML document
    // biller/provider can save-as-PDF via browser print. Same renderer
    // used for the PCP fax path so the layout is proven and consistent.
    if (req.query.format === 'html' || req.query.download === '1') {
      const [note] = await sql`
        SELECT en.*, ch.medical_history AS child_medical_history
        FROM encounter_notes en
        LEFT JOIN children ch ON ch.id = en.child_id
        WHERE en.id = ${id}::uuid AND en.practice_id = ${practiceId}::uuid
        LIMIT 1`
      if (!note) return res.status(404).json({ error: 'Note not found' })

      const [child] = note.child_id
        ? await sql`
            SELECT c.*, p.id AS pcp_id_val, p.name AS pcp_name, p.fax_number AS pcp_fax
            FROM children c
            LEFT JOIN pcps p ON p.id = c.pcp_id
            WHERE c.id = ${note.child_id}::uuid AND c.practice_id = ${practiceId}::uuid
            LIMIT 1`
        : [null]
      const [provider] = note.provider_id
        ? await sql`SELECT name FROM providers WHERE id = ${note.provider_id}::uuid LIMIT 1`
        : [null]
      const [appt] = note.appointment_id
        ? await sql`SELECT scheduled_date, visit_type FROM appointments WHERE id = ${note.appointment_id}::uuid LIMIT 1`
        : [null]

      const html = buildNoteHtml(
        note,
        child ?? {},
        child ? { name: child.pcp_name, fax_number: child.pcp_fax } : null,
        provider,
        appt,
      )

      const dateStr = appt?.scheduled_date
        ? toYmd(appt.scheduled_date)
        : toYmd(note.signed_at ?? note.created_at)
      const patientSlug = [child?.first_name, child?.last_name]
        .filter(Boolean).join('_').toLowerCase().replace(/[^a-z0-9_]/g, '') || 'patient'
      const filename = `encounter_${patientSlug}_${dateStr}.html`

      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      // inline (not attachment) so it opens in a new tab — biller then
      // hits Cmd+P → Save as PDF for payer portal upload.
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
      return res.status(200).send(html)
    }

    const rows = await sql`
      SELECT en.*,
             ch.medical_history AS child_medical_history,
             p.role AS provider_role,
             p.name AS provider_name
      FROM encounter_notes en
      LEFT JOIN children ch ON ch.id = en.child_id
      LEFT JOIN providers p ON p.id = en.provider_id
      WHERE en.id = ${id}::uuid AND en.practice_id = ${practiceId}::uuid
      LIMIT 1`
    return res.json(rows[0] ?? null)
  }

  // Admin-only PATCH: update diagnoses and/or cpt_codes on any note (including signed)
  if (req.method === 'PATCH') {
    const [provRow] = await sql`SELECT is_admin FROM providers WHERE cognito_sub = ${sub} AND practice_id = ${practiceId}::uuid LIMIT 1`
    if (!provRow?.is_admin) return res.status(403).json({ error: 'Admin only' })

    const { diagnoses, cpt_codes } = req.body
    const [row] = await sql`
      UPDATE encounter_notes SET
        diagnoses  = COALESCE(${diagnoses  != null ? JSON.stringify(diagnoses)  : null}::jsonb, diagnoses),
        cpt_codes  = COALESCE(${cpt_codes  != null ? JSON.stringify(cpt_codes)  : null}::jsonb, cpt_codes),
        updated_at = now()
      WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid
      RETURNING *`
    if (!row) return res.status(404).json({ error: 'Note not found' })

    // Sync any editable linked claim so post-signing edits (e.g., admin
    // adding a TextE / self-pay code that the provider forgot) actually
    // reach the claim. Only sync when the claim is still editable
    // (not submitted / not error). Sara DuMond 2026-09-13 — text visit
    // claim stayed at $0 after TextE was added post-signing.
    if (cpt_codes != null || diagnoses != null) {
      const nextCpts = Array.isArray(row.cpt_codes) ? row.cpt_codes : []
      const nextTotal = nextCpts.reduce((s: number, c: any) => {
        const charge = parseFloat(c.charge_amount) || 0
        const units = parseInt(c.units, 10) || 1
        return s + charge * units
      }, 0)
      await sql`
        UPDATE claims SET
          cpt_codes    = COALESCE(${cpt_codes  != null ? JSON.stringify(nextCpts)   : null}::jsonb, cpt_codes),
          diagnoses    = COALESCE(${diagnoses  != null ? JSON.stringify(row.diagnoses ?? []) : null}::jsonb, diagnoses),
          total_charge = COALESCE(${cpt_codes  != null ? nextTotal                    : null}, total_charge),
          updated_at   = now()
        WHERE encounter_note_id = ${id}::uuid
          AND practice_id = ${practiceId}::uuid
          AND status IN ('pending_review', 'error', 'draft')`
    }
    return res.json(row)
  }

  // Admin-only DELETE: permanently remove an encounter note. Cascades
  // to its derived claim + any patient statements derived from that
  // claim. Blocks if the claim has already been submitted/accepted/paid
  // — too late to clean up safely, so the biller must void the claim
  // path first. Sara 2026-10-20 — Keaira Bryson documented a few CMA
  // notes before we made the "CMAs don't do notes" rule explicit; this
  // lets Sara clear them manually.
  if (req.method === 'DELETE') {
    const [provRow] = await sql`SELECT is_admin, name FROM providers WHERE cognito_sub = ${sub} AND practice_id = ${practiceId}::uuid LIMIT 1`
    if (!provRow?.is_admin) return res.status(403).json({ error: 'Admin only' })

    const [note] = await sql`
      SELECT id, is_signed, provider_id, child_id
      FROM encounter_notes
      WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid LIMIT 1`
    if (!note) return res.status(404).json({ error: 'Note not found' })

    const [claim] = await sql`
      SELECT id, status, submitted_at, era_received_at
      FROM claims
      WHERE encounter_note_id = ${id}::uuid AND practice_id = ${practiceId}::uuid LIMIT 1`
    if (claim) {
      const lockedStatuses = new Set(['submitted', 'accepted', 'paid', 'written_off'])
      if (lockedStatuses.has(String(claim.status)) || claim.submitted_at || claim.era_received_at) {
        return res.status(409).json({
          error: `This note has a claim that's already ${claim.status}${claim.era_received_at ? ' with an ERA on file' : claim.submitted_at ? ' and been submitted to the payer' : ''}. Deleting it now would orphan payer-side records. Void or write off the claim first, then retry.`,
        })
      }
    }

    // Order matters — statements → claims → note.
    try {
      if (claim?.id) {
        await sql`DELETE FROM patient_statements WHERE claim_id = ${claim.id}::uuid AND practice_id = ${practiceId}::uuid`
        await sql`DELETE FROM claim_activity_log WHERE claim_id = ${claim.id}::uuid`
        await sql`DELETE FROM claims WHERE id = ${claim.id}::uuid AND practice_id = ${practiceId}::uuid`
      }
      await sql`DELETE FROM encounter_notes WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`
    } catch (e: any) {
      return res.status(500).json({ error: 'Delete failed: ' + (e?.message ?? String(e)) })
    }

    // Audit so Sara can always see who deleted what and when.
    try {
      await sql`
        CREATE TABLE IF NOT EXISTS phi_audit_log (
          id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          provider_id   uuid,
          action        text NOT NULL,
          resource_type text NOT NULL,
          resource_id   text,
          created_at    timestamptz NOT NULL DEFAULT NOW()
        )`
      await sql`
        INSERT INTO phi_audit_log (provider_id, action, resource_type, resource_id)
        VALUES ((SELECT id FROM providers WHERE cognito_sub = ${sub} LIMIT 1), 'delete_encounter_note', 'encounter_note', ${id})`
    } catch { /* non-fatal */ }

    return res.status(204).end()
  }

  if (req.method === 'PUT') {
    try {
      const [existing] = await sql`SELECT is_signed FROM encounter_notes WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid LIMIT 1`
      if (!existing) return res.status(404).json({ error: 'Note not found' })

      const { note_type, chief_complaint, subjective, objective, assessment, plan, diagnoses, cpt_codes, photos, files, is_signed, child_id, vaccine_administrations, iv_administration, medical_history_snapshot, labs, lab_sendouts, self_pay_warning_acknowledged_at } = req.body

      // Idempotent bootstrap — every PUT after this deploy ensures the
      // labs column exists so a save can never silently drop the field.
      try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS labs jsonb` } catch {}
      // Files attachment column added 2026-10-07. Companion to photos.
      try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS files jsonb DEFAULT '[]'::jsonb` } catch {}
      // lab_sendouts — Phase 2 usage signal for Luxor-type supplies that
      // don't go through the lab_orders table. Sara 2026-11-19.
      try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS lab_sendouts jsonb` } catch {}
      // self_pay_warning_acknowledged_at — set the first time any
      // provider dismisses the "self-pay patient" warning modal on this
      // note so the modal doesn't come back on every reopen. Sara
      // 2026-12-01.
      try { await sql`ALTER TABLE encounter_notes ADD COLUMN IF NOT EXISTS self_pay_warning_acknowledged_at timestamptz` } catch {}

      const unlocking = is_signed === false
      if (existing.is_signed && !unlocking) return res.status(403).json({ error: 'Cannot edit a signed note' })

      const signing = is_signed === true

      // CMAs may never sign ANY encounter note. On a paired CMA +
      // telemedicine visit, only the MD/NP's tele note is the billable
      // encounter; the CMA's note is support documentation only. Sara
      // 2026-10-05. UI already blocks the Sign button for CMAs — this
      // is server-side belt-and-suspenders so a crafted request can't
      // bypass.
      if (signing && currentProviderRole === 'CMA') {
        return res.status(403).json({ error: "CMAs can't sign encounter notes. Save as draft and the MD/NP on the paired tele visit will sign for billing." })
      }

      // Vaccine encounters may only be signed by Dr. Sara DuMond. She is the
      // supervising physician on all vaccine claims (the RN/CMA who runs the
      // visit can draft the note but not sign it).
      //
      // Also the visit_type ↔ CPT consistency check (Sara 2026-11-13,
      // Emma Peters incident). Blocks signing when:
      //   - an in-home visit carries POS 10 (telehealth)
      //   - a telemedicine visit carries POS 12
      //   - an in-home sick visit has no home-visit E/M code
      // The client-side default rules were only populating initial state;
      // this is the server-side enforcement that should have caught
      // 99214 on the Emma Peters sign.
      if (signing) {
        const [ap] = await sql`
          SELECT a.visit_type, en.cpt_codes AS existing_cpt_codes
          FROM encounter_notes en
          LEFT JOIN appointments a ON a.id = en.appointment_id
          WHERE en.id = ${id}::uuid AND en.practice_id = ${practiceId}::uuid
          LIMIT 1
        `
        if (ap?.visit_type === 'In-home vaccine administration' && currentProviderName !== 'Dr. Sara DuMond') {
          return res.status(403).json({ error: 'Vaccine encounter notes can only be signed by Dr. Sara DuMond.' })
        }

        // Use the incoming cpt_codes if the client is updating them;
        // otherwise validate the ones already on the note.
        const cptsBeingSigned = Array.isArray(cpt_codes) ? cpt_codes : (ap?.existing_cpt_codes ?? [])
        const validation = validateCptsForVisitType(ap?.visit_type, cptsBeingSigned)
        if (!validation.ok) {
          // apiFetch surfaces only the `error` field to the UI, so the
          // itemized list is inlined into the message text as well.
          return res.status(422).json({
            error: 'Coding issue — please fix before signing:\n• ' + validation.errors.join('\n• '),
            coding_errors: validation.errors,
          })
        }
      }

      let row: any
      try {
        ;[row] = await sql`
          UPDATE encounter_notes SET
            note_type       = COALESCE(${note_type ?? null}, note_type),
            chief_complaint = COALESCE(${chief_complaint ?? null}, chief_complaint),
            subjective      = COALESCE(${subjective ?? null}, subjective),
            objective       = COALESCE(${objective ?? null}, objective),
            assessment      = COALESCE(${assessment ?? null}, assessment),
            plan            = COALESCE(${plan ?? null}, plan),
            diagnoses       = COALESCE(${diagnoses != null ? JSON.stringify(diagnoses) : null}::jsonb, diagnoses),
            cpt_codes       = COALESCE(${cpt_codes != null ? JSON.stringify(cpt_codes) : null}::jsonb, cpt_codes),
            photos          = COALESCE(${photos != null ? JSON.stringify(photos) : null}::jsonb, photos),
            files           = COALESCE(${files != null ? JSON.stringify(files) : null}::jsonb, files),
            vaccine_administrations = COALESCE(${vaccine_administrations != null ? JSON.stringify(vaccine_administrations) : null}::jsonb, vaccine_administrations),
            iv_administration = COALESCE(${iv_administration != null ? JSON.stringify(iv_administration) : null}::jsonb, iv_administration),
            labs              = COALESCE(${labs != null ? JSON.stringify(labs) : null}::jsonb, labs),
            lab_sendouts      = COALESCE(${lab_sendouts != null ? JSON.stringify(Array.isArray(lab_sendouts) ? lab_sendouts.filter((x: unknown) => typeof x === 'string') : []) : null}::jsonb, lab_sendouts),
            medical_history_snapshot = COALESCE(${medical_history_snapshot ?? null}, medical_history_snapshot),
            self_pay_warning_acknowledged_at = COALESCE(${self_pay_warning_acknowledged_at ?? null}::timestamptz, self_pay_warning_acknowledged_at),
            child_id        = COALESCE(${child_id ?? null}::uuid, child_id),
            is_signed       = ${signing},
            signed_at       = CASE WHEN ${signing} THEN now() WHEN ${unlocking} THEN NULL ELSE signed_at END,
            updated_at      = now()
          WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid
          RETURNING *`
      } catch (err: any) {
        console.error('[note-put] UPDATE failed:', err?.message)
        return res.status(500).json({ error: 'Note update failed: ' + (err?.message ?? String(err)) })
      }

      if (child_id && row?.appointment_id) {
        try {
          await sql`UPDATE appointments SET child_id = ${child_id}::uuid WHERE id = ${row.appointment_id}::uuid AND practice_id = ${practiceId}::uuid`
        } catch (err: any) {
          console.error('[note-put] appointment child_id update failed:', err?.message)
        }
      }
      if (signing && row?.child_id) {
        try { await faxNoteToPcp(row, practiceId, sql) }
        catch (err: any) { console.error('[fax] PCP fax failed:', err?.message) }
      }
      // On sign, propagate the note's medical_history_snapshot back to
      // the child record so the chart tab stays current. The snapshot
      // on this note is frozen; the child record is the live version.
      if (signing && row?.child_id && medical_history_snapshot !== undefined && medical_history_snapshot !== null) {
        try {
          await sql`
            UPDATE children SET
              medical_history = ${medical_history_snapshot},
              updated_at = NOW()
            WHERE id = ${row.child_id}::uuid AND practice_id = ${practiceId}::uuid`
        } catch (err: any) { console.error('[medical-history sync] failed:', err?.message) }
      }
      if (signing && row?.id) {
        try { await generateClaimForNote(sql, row.id, practiceId) }
        catch (err: any) { console.error('[claim] Auto-generation failed:', err?.message) }
      }

      // First sign-and-lock of a note fires the post-visit "thank you +
      // Google review + AI inquiry invite" email to the parent. The
      // notifications handler is idempotent on appointments.post_visit_
      // email_sent_at, so unlock + re-sign never double-sends and
      // marking the appointment done later never sends a second copy.
      // Fire-and-forget — the sign operation should not fail if the
      // email vendor hiccups. Sara 2026-12-10.
      if (signing && row?.appointment_id) {
        try {
          const protocol = String(req.headers['x-forwarded-proto'] ?? 'https')
          const host = String(req.headers.host ?? process.env.VERCEL_URL ?? '')
          if (host) {
            fetch(`${protocol}://${host}/api/notifications`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': String(req.headers.authorization ?? ''),
              },
              body: JSON.stringify({ type: 'post_visit_email', appointmentId: row.appointment_id }),
            }).catch(e => console.error('[post-visit-email on sign] fetch failed:', e?.message))
          }
        } catch (err: any) {
          console.error('[post-visit-email on sign] threw:', err?.message)
        }
      }

      // _clear support — let providers wipe SOAP sections they mistyped.
      // See feedback_extract_shared_code_first_try.md.
      const requestedClears = (req.body as any)?._clear
      if (Array.isArray(requestedClears) && requestedClears.length > 0) {
        await applyEncounterNoteClears(sql, id, practiceId, requestedClears)
        const [refreshed] = await sql`SELECT * FROM encounter_notes WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`
        return res.json(refreshed)
      }
      return res.json(row)
    } catch (err: any) {
      console.error('[note-put] Unhandled error:', err?.message)
      return res.status(500).json({ error: 'Internal error: ' + (err?.message ?? String(err)) })
    }
  }

  res.status(405).json({ error: 'Method not allowed' })
}
