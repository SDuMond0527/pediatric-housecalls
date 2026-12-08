import type { VercelRequest, VercelResponse } from '@vercel/node'
import { put } from '@vercel/blob'
import { createRemoteJWKSet, jwtVerify } from 'jose'

// Public blob upload for marketing email images. The returned URL is
// embedded directly in the campaign HTML as <img src="…">, so Resend
// can fetch it when rendering the email. Non-PHI by design —
// marketing content never references patient data.
//
// Mirrors api/upload-note-photo.ts (same raw-body passthrough, same
// @vercel/blob put) but kept separate so blob prefixes stay honest:
// marketing-images/ vs note-photos/.

export const config = { api: { bodyParser: false } }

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
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  try { await verifyToken(req.headers.authorization) } catch {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const filename = (req.query.filename as string) || `image-${Date.now()}.jpg`
  const contentType = (req.headers['content-type'] as string) || 'image/jpeg'

  const blob = await put(`marketing-images/${Date.now()}-${filename}`, req as any, {
    access: 'public',
    contentType,
  })

  return res.json({ url: blob.url })
}
