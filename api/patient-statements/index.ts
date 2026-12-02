import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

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
  try {
    const sub = await verifyToken(req.headers.authorization)
    const sql = neon(process.env.DATABASE_URL!)

    // Look up provider's practice_id from cognito sub
    const [provider] = await sql`SELECT practice_id FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
    if (!provider) return res.status(403).json({ error: 'Provider not found' })
    const practiceId = provider.practice_id

    if (req.method === 'GET') {
      const claimId = req.query.claim_id as string | undefined
      const stmtId  = req.query.id as string | undefined
      // id (statement id) takes precedence over claim_id so that, when
      // multiple statements exist for one claim (the dedup race bug),
      // the caller can load the specific statement they clicked on
      // instead of always getting the first one back. Sara 2026-11-27 —
      // Eliza Starrs case: the list showed 3 duplicate statements but
      // every Edit click opened the same statement because the modal
      // was loading by claim_id with LIMIT 1.
      if (!claimId && !stmtId) return res.status(400).json({ error: 'claim_id or id required' })

      const rows = stmtId
        ? await sql`
            SELECT ps.*,
              COALESCE(fp.email, '') as family_email,
              COALESCE(fp.phone, ch.parent_phone, '') as family_phone
            FROM patient_statements ps
            LEFT JOIN claims c ON c.id = ps.claim_id
            LEFT JOIN children ch ON ch.id = COALESCE(c.child_id, (SELECT child_id FROM appointments WHERE id = c.appointment_id LIMIT 1))
            LEFT JOIN family_profiles fp ON fp.id = ch.family_id
            WHERE ps.id = ${stmtId}::uuid AND ps.practice_id = ${practiceId}::uuid
            LIMIT 1
          `
        : await sql`
            SELECT ps.*,
              COALESCE(fp.email, '') as family_email,
              COALESCE(fp.phone, ch.parent_phone, '') as family_phone
            FROM patient_statements ps
            LEFT JOIN claims c ON c.id = ps.claim_id
            LEFT JOIN children ch ON ch.id = COALESCE(c.child_id, (SELECT child_id FROM appointments WHERE id = c.appointment_id LIMIT 1))
            LEFT JOIN family_profiles fp ON fp.id = ch.family_id
            WHERE ps.claim_id = ${claimId} AND ps.practice_id = ${practiceId}::uuid
            LIMIT 1
          `
      return res.status(200).json(rows[0] ?? null)
    }

    if (req.method === 'POST') {
      const {
        claim_id,
        patient_first_name,
        patient_last_name,
        patient_dob,
        date_of_service,
        cpt_codes,
        patient_email,
        patient_phone,
        amount_billed,
        insurance_payment,
        contractual_adjustment,
        patient_copay,
        patient_deductible,
        patient_coinsurance,
        patient_non_covered,
        remaining_balance,
        prior_balance,
        total_amount_due,
        explanations,
      } = req.body

      const num = (v: any) => (v === '' || v == null ? null : Number(v))

      // Dedup-race protection. If the unique index is in place and
      // this INSERT would create a second active statement for the
      // same claim, return the existing statement instead. Biller
      // sees the already-existing row — never a duplicate going out.
      let row: any = null
      try {
        ;[row] = await sql`
          INSERT INTO patient_statements (
            practice_id,
            claim_id,
            patient_first_name,
            patient_last_name,
            patient_dob,
            date_of_service,
            cpt_codes,
            patient_email,
            patient_phone,
            amount_billed,
            insurance_payment,
            contractual_adjustment,
            patient_copay,
            patient_deductible,
            patient_coinsurance,
            patient_non_covered,
            remaining_balance,
            prior_balance,
            total_amount_due,
            total_amount_due_text,
            explanations,
            status,
            created_at,
            updated_at
          ) VALUES (
            ${practiceId}::uuid,
            ${claim_id},
            ${patient_first_name || null},
            ${patient_last_name || null},
            ${patient_dob || null},
            ${date_of_service || null},
            ${JSON.stringify(cpt_codes ?? [])}::jsonb,
            ${patient_email || null},
            ${patient_phone || null},
            ${num(amount_billed)},
            ${num(insurance_payment)},
            ${num(contractual_adjustment)},
            ${num(patient_copay)},
            ${num(patient_deductible)},
            ${num(patient_coinsurance)},
            ${num(patient_non_covered)},
            ${num(remaining_balance)},
            ${num(prior_balance)},
            ${num(total_amount_due)},
            ${num(total_amount_due) != null ? String(num(total_amount_due)) : null},
            ${JSON.stringify(explanations ?? [])}::jsonb,
            'draft',
            NOW(),
            NOW()
          )
          RETURNING *
        `
      } catch (e: any) {
        if (e?.code === '23505' && claim_id) {
          const [existing] = await sql`SELECT * FROM patient_statements WHERE claim_id = ${claim_id} AND voided_at IS NULL AND practice_id = ${practiceId}::uuid LIMIT 1`
          if (existing) {
            console.error('[patient-statements POST] dedup race caught for claim', claim_id, '— returning existing statement', existing.id)
            return res.status(200).json(existing)
          }
        }
        throw e
      }

      // Self-pay mirror: see api/patient-statements/[id].ts PATCH for the
      // full comment. Keeps claim.cpt_codes / total_charge in lockstep with
      // the statement for self-pay claims, where the claim is just an
      // accounting stub. No-op for insurance claims. Kylie Carpenter
      // 2026-12-02.
      if (claim_id && cpt_codes != null) {
        try {
          const [claim] = await sql`
            SELECT id, payer_id, payer_name FROM claims
            WHERE id = ${claim_id} AND practice_id = ${practiceId}::uuid
            LIMIT 1
          `
          if (claim) {
            const isSelfPayClaim = claim.payer_id === 'PP' ||
              /self[\s-]*pay/i.test(String(claim.payer_name ?? ''))
            if (isSelfPayClaim) {
              const codes: any[] = Array.isArray(cpt_codes) ? cpt_codes.map((c: any) => ({ ...c })) : []
              const missingCat = Array.from(new Set(
                codes.filter((c: any) => !c?.category).map((c: any) => String(c?.code ?? '')).filter(Boolean)
              ))
              if (missingCat.length > 0) {
                const scheduleRows = await sql`
                  SELECT code, category FROM fee_schedule
                  WHERE practice_id = ${practiceId}::uuid AND code = ANY(${missingCat}::text[])
                `
                const catByCode = new Map((scheduleRows as any[]).map((r: any) => [String(r.code), r.category]))
                for (const c of codes) {
                  if (!c.category && catByCode.has(String(c.code))) {
                    c.category = catByCode.get(String(c.code))
                  }
                }
              }
              const newTotal = codes.reduce((sum, c: any) => {
                const charge = parseFloat(String(c?.charge_amount ?? 0)) || 0
                const units  = parseInt(String(c?.units ?? 1), 10) || 1
                return sum + charge * units
              }, 0)
              await sql`
                UPDATE claims
                SET cpt_codes    = ${JSON.stringify(codes)}::jsonb,
                    total_charge = ${newTotal.toFixed(2)},
                    updated_at   = NOW()
                WHERE id = ${claim.id}::uuid AND practice_id = ${practiceId}::uuid
              `
            }
          }
        } catch (mirrorErr: any) {
          console.error('[patient-statements POST] self-pay claim mirror failed (non-fatal):', mirrorErr?.message)
        }
      }

      return res.status(201).json(row)
    }

    return res.status(405).json({ error: 'Method not allowed' })
  } catch (e: any) {
    console.error('patient-statements index error:', e)
    return res.status(500).json({ error: e.message ?? 'Internal server error' })
  }
}
