// AI inquiry actions — claim and resolve.
// PATCH /api/ai-inquiries/[id]
//   body: { action: 'claim' | 'unclaim' | 'resolve', resolution_note? }
//
// Visibility rule mirrors the list endpoint: MD / PNP / admin only.

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { createRemoteJWKSet, jwtVerify } from 'jose'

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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'PATCH') return res.status(405).json({ error: 'Method not allowed' })

  let sub: string
  try { sub = await verifyToken(req.headers.authorization) }
  catch { return res.status(401).json({ error: 'Unauthorized' }) }

  const sql = neon(process.env.DATABASE_URL!)
  const [provider] = await sql`SELECT id, practice_id, role, name FROM providers WHERE cognito_sub = ${sub} LIMIT 1`
  if (!provider) return res.status(403).json({ error: 'Provider not found' })

  const role = String(provider.role ?? '')
  if (!['MD', 'PNP', 'admin'].includes(role)) {
    return res.status(403).json({ error: 'Not permitted' })
  }

  const inquiryId = req.query.id as string
  if (!inquiryId) return res.status(400).json({ error: 'id required' })

  const { action, resolution_note } = req.body ?? {}

  const [existing] = await sql`
    SELECT id, claimed_by_provider_id, resolved_at FROM ai_inquiries
    WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid LIMIT 1
  `
  if (!existing) return res.status(404).json({ error: 'Inquiry not found' })

  if (action === 'claim') {
    if (existing.claimed_by_provider_id && existing.claimed_by_provider_id !== provider.id) {
      return res.status(409).json({ error: 'Already claimed by another provider. Refresh to see the latest.' })
    }
    const [row] = await sql`
      UPDATE ai_inquiries
      SET claimed_at = NOW(),
          claimed_by_provider_id = ${provider.id}::uuid,
          claimed_by_name = ${provider.name},
          updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *
    `
    return res.status(200).json(row)
  }

  if (action === 'unclaim') {
    if (existing.claimed_by_provider_id !== provider.id) {
      return res.status(403).json({ error: 'Only the provider who claimed it can release it.' })
    }
    const [row] = await sql`
      UPDATE ai_inquiries
      SET claimed_at = NULL, claimed_by_provider_id = NULL, claimed_by_name = NULL, updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *
    `
    return res.status(200).json(row)
  }

  if (action === 'resolve') {
    const note = String(resolution_note ?? '').trim() || null
    const [row] = await sql`
      UPDATE ai_inquiries
      SET resolved_at = NOW(),
          resolved_by_provider_id = ${provider.id}::uuid,
          resolved_by_name = ${provider.name},
          resolution_note = ${note},
          -- Auto-claim on resolve so the trail shows who handled it even
          -- if they never explicitly clicked Claim first.
          claimed_at = COALESCE(claimed_at, NOW()),
          claimed_by_provider_id = COALESCE(claimed_by_provider_id, ${provider.id}::uuid),
          claimed_by_name = COALESCE(claimed_by_name, ${provider.name}),
          updated_at = NOW()
      WHERE id = ${inquiryId}::uuid AND practice_id = ${provider.practice_id}::uuid
      RETURNING *
    `
    return res.status(200).json(row)
  }

  return res.status(400).json({ error: 'Unknown action' })
}
