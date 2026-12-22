import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

// See feedback_utc_date_bug.md. Vercel runs UTC; new Date().toISOString()
// after 8 PM ET returns tomorrow's date. Use for practice-local dates.
function easternDateStr(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
}

// Normalize values before diffing so cosmetic re-saves (same string,
// same date-with-time vs date-without-time, etc.) don't log as changes.
function normAuditValue(v: unknown): string | null {
  if (v == null) return null
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).trim()
  if (s === '') return null
  // DOB columns return "2015-04-20T00:00:00.000Z" from Neon; strip time.
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10)
  return s
}

// Audit log for provider-only sticky-note edits. Content isn't stored
// in the audit log on purpose — the live text lives on the chart row
// and may be PHI; the audit row just records the fact of an edit +
// who did it so we have a change trail. Sara 2026-11-11.
async function auditStickyNoteEditIfAny(
  sql: any,
  auth: { sub: string; isFamily: boolean },
  practiceId: string,
  childId: string,
  body: Record<string, unknown>,
): Promise<void> {
  if (!('provider_sticky_notes' in (body ?? {}))) return
  try {
    const [actor] = auth.isFamily
      ? [{ id: null, name: null }]
      : await sql`SELECT id, name FROM providers WHERE cognito_sub = ${auth.sub} AND practice_id = ${practiceId}::uuid LIMIT 1`
    await sql`
      INSERT INTO phi_audit_log (provider_id, action, resource_type, resource_id)
      VALUES (${actor?.id ?? null}::uuid, 'edit_sticky_notes', 'child', ${childId})`
  } catch (e: any) {
    console.error('sticky-note audit log insert failed (non-fatal):', e?.message)
  }
}

async function auditInsuranceEdit(
  sql: any,
  auth: { sub: string; isFamily: boolean },
  practiceId: string,
  childId: string,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  fields: readonly string[],
): Promise<void> {
  if (!before || !after) return
  const changed: Record<string, { before: string | null; after: string | null }> = {}
  for (const f of fields) {
    const b = normAuditValue(before[f])
    const a = normAuditValue(after[f])
    if (b !== a) changed[f] = { before: b, after: a }
  }
  if (Object.keys(changed).length === 0) return
  try {
    const [actor] = auth.isFamily
      ? await sql`SELECT NULL::uuid AS id, display_name AS name FROM family_profiles WHERE cognito_sub = ${auth.sub} LIMIT 1`
      : await sql`SELECT id, name FROM providers WHERE cognito_sub = ${auth.sub} AND practice_id = ${practiceId}::uuid LIMIT 1`
    const detail = {
      actor_kind: auth.isFamily ? 'family' : 'provider',
      actor_name: actor?.name ?? null,
      changed,
    }
    await sql`
      INSERT INTO phi_audit_log (provider_id, action, resource_type, resource_id, detail)
      VALUES (${actor?.id ?? null}::uuid, 'edit_insurance', 'child', ${childId}, ${JSON.stringify(detail)}::jsonb)`
  } catch (e: any) {
    console.error('edit_insurance audit log insert failed (non-fatal):', e?.message)
  }
}

async function verifyAnyToken(authHeader: string | undefined): Promise<{ sub: string; isFamily: boolean }> {
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token')
  const token = authHeader.slice(7)
  const region = process.env.VITE_AWS_REGION || 'us-east-2'
  const familyPoolId = process.env.VITE_FAMILY_USER_POOL_ID || ''
  if (familyPoolId) {
    try {
      const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${familyPoolId}/.well-known/jwks.json`))
      const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${familyPoolId}` })
      if (payload.sub) return { sub: payload.sub, isFamily: true }
    } catch {}
  }
  const providerPoolId = process.env.VITE_AWS_USER_POOL_ID || ''
  const JWKS = createRemoteJWKSet(new URL(`https://cognito-idp.${region}.amazonaws.com/${providerPoolId}/.well-known/jwks.json`))
  const { payload } = await jwtVerify(token, JWKS, { issuer: `https://cognito-idp.${region}.amazonaws.com/${providerPoolId}` })
  if (!payload.sub) throw new Error('No sub in token')
  return { sub: payload.sub, isFamily: false }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  let auth: { sub: string; isFamily: boolean }
  try {
    auth = await verifyAnyToken(req.headers.authorization)
  } catch {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const sql = neon(process.env.DATABASE_URL!)
  // Idempotent bootstrap so a PATCH that includes insurance_dependent_code
  // can never fail with "column does not exist" on a fresh deploy.
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS insurance_dependent_code text` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS insurance_no_dependent_code boolean DEFAULT false` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS insurance_eligibility_payer_id text` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS insurance_eligibility_payer_name text` } catch {}
  // Provider-only sticky-note field. Free text, never surfaced to the
  // family portal. Audit-logged on every edit. Sara 2026-11-11.
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS provider_sticky_notes text` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS provider_sticky_notes_updated_at timestamptz` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS provider_sticky_notes_updated_by_name text` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS dosespot_pharmacy_id integer` } catch {}
  try { await sql`ALTER TABLE children ADD COLUMN IF NOT EXISTS dosespot_pharmacy_source_text text` } catch {}
  // Audit table — the chart edit PATCH logs every insurance_* mutation
  // here so we can trace changes after the fact (Sophie Slutzker member
  // ID silently changed between 10/29 and 10/31 with no trail).
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS phi_audit_log (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        provider_id   uuid,
        action        text NOT NULL,
        resource_type text NOT NULL,
        resource_id   text,
        detail        jsonb,
        created_at    timestamptz NOT NULL DEFAULT NOW()
      )`
  } catch {}
  // Older deployments created phi_audit_log without the detail column.
  try { await sql`ALTER TABLE phi_audit_log ADD COLUMN IF NOT EXISTS detail jsonb` } catch {}

  let practiceId: string
  if (auth.isFamily) {
    // Phase 3B — strict family practice_id read, no env fallback. See
    // comment in api/children/index.ts for full context.
    const familyRows = await sql`SELECT practice_id FROM family_profiles WHERE cognito_sub = ${auth.sub} LIMIT 1`
    if (!familyRows.length) return res.status(403).json({ error: 'Family not found' })
    if (!familyRows[0].practice_id) return res.status(403).json({ error: 'Family not assigned to a practice' })
    practiceId = familyRows[0].practice_id as string
  } else {
    const providerRows = await sql`SELECT practice_id FROM providers WHERE cognito_sub = ${auth.sub} LIMIT 1`
    if (!providerRows.length) return res.status(403).json({ error: 'Provider not found' })
    practiceId = providerRows[0].practice_id as string
  }

  const { id } = req.query as { id: string }

  // Strip provider-only fields (sticky notes) from responses if the
  // caller is a family. Any accidental RETURNING * must not leak
  // provider-visible-only data to the parent portal. Sara 2026-11-11.
  const safeForCaller = (row: any) => {
    if (!row || !auth.isFamily) return row
    const clone = { ...row }
    delete clone.provider_sticky_notes
    delete clone.provider_sticky_notes_updated_at
    delete clone.provider_sticky_notes_updated_by_name
    return clone
  }

  if (req.method === 'PATCH') {
    try {
      const b = req.body

      // Normalize gender fields on every PATCH so any legacy "Male"/"Female"
      // words coming from an older client, or an admin edit, get stored as
      // the canonical M/F. Same helper as api/children/index.ts.
      const normalizeGender = (v: any): string | null => {
        if (v == null) return null
        const s = String(v).trim().toLowerCase()
        if (s === '') return null
        if (s === 'm' || s === 'male')   return 'M'
        if (s === 'f' || s === 'female') return 'F'
        return null
      }
      if (b && b.gender !== undefined) b.gender = normalizeGender(b.gender)
      if (b && b.insurance_subscriber_gender !== undefined) b.insurance_subscriber_gender = normalizeGender(b.insurance_subscriber_gender)

      // Subscriber name must include both first + last if provided.
      // Empty is fine (self-pay / not-yet-collected). Single-word is
      // rejected downstream by Blue Cross — catch it here so bad data
      // never lands in children.insurance_subscriber_name.
      if (b?.insurance_subscriber_name && String(b.insurance_subscriber_name).trim()) {
        const parts = String(b.insurance_subscriber_name).trim().split(/\s+/).filter(Boolean)
        if (parts.length < 2) {
          return res.status(400).json({ error: 'Subscriber name must include both first and last name (e.g., "Sarah Rodgers").' })
        }
      }

      // ── Archive / unarchive patient ──────────────────────────────────────────
      if (b._action === 'archive') {
        const [row] = await sql`
          UPDATE children SET is_archived = true, archived_at = NOW()
          WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid
          RETURNING *`
        if (!row) return res.status(404).json({ error: 'Not found' })
        return res.json(safeForCaller(row))
      }

      if (b._action === 'unarchive') {
        const [row] = await sql`
          UPDATE children SET is_archived = false, archived_at = NULL
          WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid
          RETURNING *`
        if (!row) return res.status(404).json({ error: 'Not found' })
        return res.json(safeForCaller(row))
      }

      // ── Archive current insurance and clear it ────────────────────────────────
      if (b._action === 'archive_insurance') {
        const [current] = await sql`SELECT * FROM children WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`
        if (!current) return res.status(404).json({ error: 'Not found' })

        const entry = {
          insurance_provider:                current.insurance_provider                ?? null,
          insurance_member_id:               current.insurance_member_id               ?? null,
          insurance_group_number:            current.insurance_group_number            ?? null,
          insurance_dependent_code:          current.insurance_dependent_code          ?? null,
          insurance_no_dependent_code:       current.insurance_no_dependent_code       ?? null,
          insurance_subscriber_name:         current.insurance_subscriber_name         ?? null,
          insurance_subscriber_dob:          current.insurance_subscriber_dob          ?? null,
          insurance_subscriber_gender:       current.insurance_subscriber_gender       ?? null,
          insurance_subscriber_relationship: current.insurance_subscriber_relationship ?? null,
          insurance_card_front_url:          current.insurance_card_front_url          ?? null,
          insurance_card_back_url:           current.insurance_card_back_url           ?? null,
          deactivated_at: easternDateStr(),
        }
        const hasData = entry.insurance_provider || entry.insurance_member_id || entry.insurance_group_number
        const history = [
          ...(Array.isArray(current.previous_insurance) ? current.previous_insurance : []),
          ...(hasData ? [entry] : []),
        ]

        // Clear EVERY insurance field on archive — missing any of these
        // leaves stale values bleeding into the next plan. Lucas Wells
        // 2026-11-16 (Pam): archive left insurance_dependent_code='00'
        // behind so the "no dep code" toggle fought the stored value.
        const [row] = await sql`
          UPDATE children SET
            previous_insurance                 = ${JSON.stringify(history)}::jsonb,
            insurance_provider                 = NULL,
            insurance_member_id                = NULL,
            insurance_group_number             = NULL,
            insurance_dependent_code           = NULL,
            insurance_no_dependent_code        = false,
            insurance_subscriber_name          = NULL,
            insurance_subscriber_dob           = NULL,
            insurance_subscriber_gender        = NULL,
            insurance_subscriber_relationship  = NULL,
            insurance_card_front_url           = NULL,
            insurance_card_back_url            = NULL
          WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid
          RETURNING *`
        return res.json(safeForCaller(row))
      }

      const dob = b.date_of_birth || null
      const newFirst = b.first_name || null
      const newLast  = b.last_name  || null

      // Sticky notes: never trust the client to tell us who's editing.
      // Resolve the authenticated actor and inject the name server-side
      // so the audit trail is tamper-proof. Sara 2026-11-11.
      if ('provider_sticky_notes' in (b ?? {})) {
        if (auth.isFamily) {
          return res.status(403).json({ error: 'Provider sticky notes are not editable by families.' })
        }
        const [actorRow] = await sql`SELECT name FROM providers WHERE cognito_sub = ${auth.sub} LIMIT 1`
        b.provider_sticky_notes_updated_by_name = actorRow?.name ?? 'Provider'
      }

      // Snapshot of insurance fields BEFORE any UPDATE in this request —
      // used to decide whether an edit_insurance audit row needs to be
      // written, and to capture a before/after diff when it does. Sara
      // 2026-11-09 (Sophie Slutzker member ID silently mutated with no
      // audit trail — this plugs that gap).
      const INSURANCE_AUDIT_FIELDS = [
        'insurance_provider', 'insurance_member_id', 'insurance_group_number',
        'insurance_dependent_code', 'insurance_no_dependent_code',
        'insurance_subscriber_name', 'insurance_subscriber_dob',
        'insurance_subscriber_gender', 'insurance_subscriber_relationship',
        'insurance_card_front_url', 'insurance_card_back_url',
      ] as const
      const [preAudit] = await sql`
        SELECT insurance_provider, insurance_member_id, insurance_group_number,
               insurance_dependent_code, insurance_no_dependent_code,
               insurance_subscriber_name, insurance_subscriber_dob,
               insurance_subscriber_gender, insurance_subscriber_relationship,
               insurance_card_front_url, insurance_card_back_url
        FROM children WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`

      // Family-wide fields — cascade to every sibling in the same family.
      // Parents typing these into any child's chart / intake should NOT
      // have to repeat themselves for their other kids. See memory:
      // feedback_all_patient_info_required_and_displayed.md
      //
      // Runs BEFORE the target-child UPDATE so the target row always ends
      // up with the newest values too (the target's own UPDATE re-applies
      // them via COALESCE with the same value — no conflict).
      const FAMILY_WIDE_KEYS = [
        'parent_phone', 'parent_email', 'parent_address',
        'parent_city',  'parent_state', 'parent_zip',
        'insurance_provider', 'insurance_member_id', 'insurance_group_number',
        'insurance_subscriber_name', 'insurance_subscriber_dob',
        'insurance_subscriber_gender', 'insurance_subscriber_relationship',
        'insurance_card_front_url', 'insurance_card_back_url',
        'preferred_pharmacy', 'pcp', 'pcp_id',
      ] as const
      const familyWideUpdate: Record<string, any> = {}
      for (const k of FAMILY_WIDE_KEYS) {
        const v = b[k]
        if (v != null && String(v).trim() !== '') familyWideUpdate[k] = v
      }
      if (Object.keys(familyWideUpdate).length > 0) {
        const [tgt] = await sql`SELECT family_id FROM children WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid LIMIT 1`
        const familyId = (tgt as any)?.family_id
        if (familyId) {
          // Overwrite family-wide fields on ALL siblings (including target).
          // These fields are the same for every kid in the family — new
          // input wins. Per-child fields (name, DOB, allergies, meds, PMH,
          // vaccination_status) are handled by the per-target UPDATE below.
          await sql`
            UPDATE children SET
              parent_phone   = COALESCE(${familyWideUpdate.parent_phone   ?? null}, parent_phone),
              parent_email   = COALESCE(${familyWideUpdate.parent_email   ?? null}, parent_email),
              parent_address = COALESCE(${familyWideUpdate.parent_address ?? null}, parent_address),
              parent_city    = COALESCE(${familyWideUpdate.parent_city    ?? null}, parent_city),
              parent_state   = COALESCE(${familyWideUpdate.parent_state   ?? null}, parent_state),
              parent_zip     = COALESCE(${familyWideUpdate.parent_zip     ?? null}, parent_zip),
              insurance_provider           = COALESCE(${familyWideUpdate.insurance_provider           ?? null}, insurance_provider),
              insurance_member_id          = COALESCE(${familyWideUpdate.insurance_member_id          ?? null}, insurance_member_id),
              insurance_group_number       = COALESCE(${familyWideUpdate.insurance_group_number       ?? null}, insurance_group_number),
              insurance_subscriber_name    = COALESCE(${familyWideUpdate.insurance_subscriber_name    ?? null}, insurance_subscriber_name),
              insurance_subscriber_dob     = COALESCE(${familyWideUpdate.insurance_subscriber_dob     ?? null}::date, insurance_subscriber_dob),
              insurance_subscriber_gender  = COALESCE(${familyWideUpdate.insurance_subscriber_gender  ?? null}, insurance_subscriber_gender),
              insurance_subscriber_relationship = COALESCE(${familyWideUpdate.insurance_subscriber_relationship ?? null}, insurance_subscriber_relationship),
              insurance_card_front_url     = COALESCE(${familyWideUpdate.insurance_card_front_url     ?? null}, insurance_card_front_url),
              insurance_card_back_url      = COALESCE(${familyWideUpdate.insurance_card_back_url      ?? null}, insurance_card_back_url),
              preferred_pharmacy           = COALESCE(${familyWideUpdate.preferred_pharmacy           ?? null}, preferred_pharmacy),
              pcp                          = COALESCE(${familyWideUpdate.pcp                          ?? null}, pcp),
              pcp_id                       = COALESCE(${familyWideUpdate.pcp_id                       ?? null}::uuid, pcp_id)
            WHERE family_id = ${familyId}::uuid
              AND practice_id = ${practiceId}::uuid
              AND (is_archived IS NULL OR is_archived = false)
          `
        }
      }

      // When the shared InsuranceEditor saves, it always resends ALL
      // insurance fields — a null on insurance_dependent_code means the
      // biller intentionally cleared it (or ticked "No dep code"), NOT
      // "leave it alone." The default `COALESCE(val || null, existing)`
      // can't tell those apart, so an empty field silently preserved a
      // stale "00" on Lucas Wells 2026-11-16 → BCBS silently rejected
      // every eligibility check. Treat an explicit null / empty string
      // on the body as a real clear, while a missing key is still a
      // no-op (preserves the existing value for non-insurance PATCHes).
      const depCodeInBody = Object.prototype.hasOwnProperty.call(b as any, 'insurance_dependent_code')
      const depCodeRaw    = (b as any).insurance_dependent_code
      const depCodeExplicitClear = depCodeInBody &&
        (depCodeRaw === null || (typeof depCodeRaw === 'string' && depCodeRaw.trim() === ''))
      const depCodeNewVal = typeof depCodeRaw === 'string' ? depCodeRaw.trim() : null
      const [row] = await sql`
        UPDATE children SET
          first_name           = COALESCE(${newFirst}, first_name),
          last_name            = COALESCE(${newLast},  last_name),
          display_label        = CASE
            WHEN ${newFirst}::text IS NOT NULL OR ${newLast}::text IS NOT NULL
            THEN TRIM(COALESCE(${newFirst}::text, first_name) || ' ' || COALESCE(${newLast}::text, last_name))
            ELSE display_label
          END,
          date_of_birth        = COALESCE(${dob}::date,                      date_of_birth),
          insurance_provider   = COALESCE(${b.insurance_provider   || null}, insurance_provider),
          insurance_member_id  = COALESCE(${b.insurance_member_id  || null}, insurance_member_id),
          insurance_group_number = COALESCE(${b.insurance_group_number || null}, insurance_group_number),
          insurance_dependent_code = CASE
            WHEN ${depCodeExplicitClear}::boolean THEN NULL
            ELSE COALESCE(${depCodeNewVal || null}, insurance_dependent_code)
          END,
          insurance_no_dependent_code = COALESCE(${b.insurance_no_dependent_code ?? null}::boolean, insurance_no_dependent_code),
          insurance_card_front_url     = COALESCE(${b.insurance_card_front_url     || null}, insurance_card_front_url),
          insurance_card_back_url      = COALESCE(${b.insurance_card_back_url      || null}, insurance_card_back_url),
          gender                       = COALESCE(${b.gender                       || null}, gender),
          insurance_subscriber_name    = COALESCE(${b.insurance_subscriber_name    || null}, insurance_subscriber_name),
          insurance_subscriber_dob     = COALESCE(${b.insurance_subscriber_dob     || null}::date, insurance_subscriber_dob),
          insurance_subscriber_gender  = COALESCE(${b.insurance_subscriber_gender  || null}, insurance_subscriber_gender),
          insurance_subscriber_relationship = COALESCE(${b.insurance_subscriber_relationship || null}, insurance_subscriber_relationship),
          -- Eligibility payer override (TPA-administered self-funded plans).
          -- Null = eligibility routes to the main insurance_provider. Sara
          -- 2026-11-20 (Ella Gidaly / MedCost → IMS). Clears flow through
          -- the _clear machinery below.
          insurance_eligibility_payer_id   = COALESCE(${b.insurance_eligibility_payer_id   || null}, insurance_eligibility_payer_id),
          insurance_eligibility_payer_name = COALESCE(${b.insurance_eligibility_payer_name || null}, insurance_eligibility_payer_name),
          allergies            = COALESCE(${b.allergies            || null}, allergies),
          current_medications  = COALESCE(${b.current_medications  || null}, current_medications),
          medical_history      = COALESCE(${b.medical_history      || null}, medical_history),
          -- Provider-only sticky notes. When present in the body, the
          -- update also stamps who + when so the chart UI can show
          -- "last edited by X on Y." Clearing goes through the _clear
          -- machinery below.
          provider_sticky_notes = COALESCE(${b.provider_sticky_notes ?? null}, provider_sticky_notes),
          provider_sticky_notes_updated_at = CASE WHEN ${b.provider_sticky_notes ?? null}::text IS NOT NULL THEN NOW() ELSE provider_sticky_notes_updated_at END,
          provider_sticky_notes_updated_by_name = CASE WHEN ${b.provider_sticky_notes ?? null}::text IS NOT NULL THEN ${b.provider_sticky_notes_updated_by_name ?? null}::text ELSE provider_sticky_notes_updated_by_name END,
          preferred_pharmacy   = COALESCE(${b.preferred_pharmacy   || null}, preferred_pharmacy),
          dosespot_pharmacy_id = COALESCE(${b.dosespot_pharmacy_id ?? null}, dosespot_pharmacy_id),
          pcp                  = COALESCE(${b.pcp                  || null}, pcp),
          pcp_id               = COALESCE(${b.pcp_id               || null}::uuid, pcp_id),
          phi_sharing_consent  = COALESCE(${b.phi_sharing_consent  ?? null}, phi_sharing_consent),
          charm_patient_id     = COALESCE(${b.charm_patient_id     || null}, charm_patient_id),
          parent_name          = COALESCE(${b.parent_name          ?? null}, parent_name),
          parent_phone         = COALESCE(${b.parent_phone         ?? null}, parent_phone),
          parent_email         = COALESCE(${b.parent_email         ?? null}, parent_email),
          parent_address       = COALESCE(${b.parent_address       ?? null}, parent_address),
          parent_city          = COALESCE(${b.parent_city          ?? null}, parent_city),
          parent_state         = COALESCE(${b.parent_state         ?? null}, parent_state),
          parent_zip           = COALESCE(${b.parent_zip           ?? null}, parent_zip),
          nickname             = COALESCE(${b.nickname             ?? null}, nickname),
          vaccination_status   = COALESCE(${b.vaccination_status   ?? null}, vaccination_status),
          previously_seen_by_phc = COALESCE(${b.previously_seen_by_phc ?? null}, previously_seen_by_phc)
        WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid
        RETURNING *`

      // Explicit-clear support. Every field in b._clear (if it's on the
      // whitelist) is set to NULL after the COALESCE-based update above.
      // This lets a user actually wipe a stale allergy list or remove
      // an old PCP entry — previously impossible because the client's
      // `field || null` pattern converted empty strings to null, and
      // COALESCE preserved the old value on null input. See memory:
      // feedback_extract_shared_code_first_try.md.
      const CLEARABLE = new Set([
        'nickname',
        'allergies', 'current_medications', 'medical_history', 'provider_sticky_notes',
        'preferred_pharmacy', 'dosespot_pharmacy_id', 'pcp', 'pcp_id', 'vaccination_status',
        'insurance_provider', 'insurance_member_id', 'insurance_group_number', 'insurance_dependent_code',
        'insurance_subscriber_name', 'insurance_subscriber_dob',
        'insurance_subscriber_gender', 'insurance_subscriber_relationship',
        'insurance_card_front_url', 'insurance_card_back_url',
        'insurance_eligibility_payer_id', 'insurance_eligibility_payer_name',
        // Contact fields — not typically cleared but allowed for editors.
        'parent_phone', 'parent_email',
        'parent_address', 'parent_city', 'parent_state', 'parent_zip',
      ])
      const requestedClears: unknown = (b as any)?._clear
      const clears = Array.isArray(requestedClears)
        ? (requestedClears as unknown[]).filter((k): k is string => typeof k === 'string' && CLEARABLE.has(k))
        : []
      if (clears.length > 0) {
        // Build one UPDATE that nulls every requested clearable field.
        // Neon serverless doesn't allow tagged-template column list
        // interpolation, so we branch by field name.
        for (const field of clears) {
          switch (field) {
            case 'nickname':                            await sql`UPDATE children SET nickname = NULL                            WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'allergies':                           await sql`UPDATE children SET allergies = NULL                           WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'current_medications':                 await sql`UPDATE children SET current_medications = NULL                 WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'medical_history':                     await sql`UPDATE children SET medical_history = NULL                     WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'provider_sticky_notes':               await sql`UPDATE children SET provider_sticky_notes = NULL, provider_sticky_notes_updated_at = NULL, provider_sticky_notes_updated_by_name = NULL WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'preferred_pharmacy':                  await sql`UPDATE children SET preferred_pharmacy = NULL                  WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'pcp':                                 await sql`UPDATE children SET pcp = NULL                                 WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'pcp_id':                              await sql`UPDATE children SET pcp_id = NULL                              WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'vaccination_status':                  await sql`UPDATE children SET vaccination_status = NULL                  WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_provider':                  await sql`UPDATE children SET insurance_provider = NULL                  WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_member_id':                 await sql`UPDATE children SET insurance_member_id = NULL                 WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_group_number':              await sql`UPDATE children SET insurance_group_number = NULL              WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_subscriber_name':           await sql`UPDATE children SET insurance_subscriber_name = NULL           WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_subscriber_dob':            await sql`UPDATE children SET insurance_subscriber_dob = NULL            WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_subscriber_gender':         await sql`UPDATE children SET insurance_subscriber_gender = NULL         WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_subscriber_relationship':   await sql`UPDATE children SET insurance_subscriber_relationship = NULL   WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_card_front_url':            await sql`UPDATE children SET insurance_card_front_url = NULL            WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_card_back_url':             await sql`UPDATE children SET insurance_card_back_url = NULL             WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'parent_phone':                        await sql`UPDATE children SET parent_phone = NULL                        WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'parent_email':                        await sql`UPDATE children SET parent_email = NULL                        WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'parent_address':                      await sql`UPDATE children SET parent_address = NULL                      WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'parent_city':                         await sql`UPDATE children SET parent_city = NULL                         WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'parent_state':                        await sql`UPDATE children SET parent_state = NULL                        WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'parent_zip':                          await sql`UPDATE children SET parent_zip = NULL                          WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_eligibility_payer_id':      await sql`UPDATE children SET insurance_eligibility_payer_id = NULL      WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
            case 'insurance_eligibility_payer_name':    await sql`UPDATE children SET insurance_eligibility_payer_name = NULL    WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`; break
          }
        }
        // Re-fetch after nulls so the response reflects the cleared state.
        const [refreshed] = await sql`SELECT * FROM children WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`
        await auditInsuranceEdit(sql, auth, practiceId, id, preAudit, refreshed, INSURANCE_AUDIT_FIELDS)
        await auditStickyNoteEditIfAny(sql, auth, practiceId, id, b)
        return res.json(safeForCaller(refreshed))
      }

      await auditInsuranceEdit(sql, auth, practiceId, id, preAudit, row, INSURANCE_AUDIT_FIELDS)
      await auditStickyNoteEditIfAny(sql, auth, practiceId, id, b)

      // Keep claims + patient_statements in sync with the child record.
      // Non-fatal — the child update already committed.
      try {
        await sql`
          UPDATE claims SET
            patient_first_name = ${row.first_name ?? null},
            patient_last_name  = ${row.last_name  ?? null},
            patient_dob        = ${row.date_of_birth ?? null}::date
          WHERE child_id = ${id}::uuid
            AND practice_id = ${practiceId}::uuid`
        await sql`
          UPDATE patient_statements SET
            patient_first_name = ${row.first_name ?? null},
            patient_last_name  = ${row.last_name  ?? null}
          WHERE claim_id IN (
            SELECT id FROM claims WHERE child_id = ${id}::uuid AND practice_id = ${practiceId}::uuid
          )`
      } catch (e) {
        console.error('[children PATCH] claim/statement sync failed (non-fatal):', e)
      }

      return res.json(row)
    } catch (err: any) {
      return res.status(500).json({ error: err.message ?? String(err) })
    }
  }

  if (req.method === 'DELETE') {
    await sql`DELETE FROM children WHERE id = ${id}::uuid AND practice_id = ${practiceId}::uuid`
    return res.status(204).end()
  }

  res.status(405).json({ error: 'Method not allowed' })
}
