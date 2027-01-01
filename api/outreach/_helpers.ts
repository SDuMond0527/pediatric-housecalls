// Shared auth helpers for outreach API routes.
// Underscore prefix → Vercel treats this as a private file, not a route.

import { createRemoteJWKSet, jwtVerify } from 'jose'

export async function verifyProviderToken(authHeader: string | undefined): Promise<string> {
  if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token')
  const token = authHeader.slice(7)
  const region = process.env.VITE_AWS_REGION || 'us-east-2'
  const userPoolId = process.env.VITE_AWS_USER_POOL_ID || ''
  const JWKS = createRemoteJWKSet(
    new URL(`https://cognito-idp.${region}.amazonaws.com/${userPoolId}/.well-known/jwks.json`)
  )
  const { payload } = await jwtVerify(token, JWKS, {
    issuer: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`,
  })
  if (!payload.sub) throw new Error('No sub in token')
  return payload.sub as string
}

export interface Caller {
  id: string
  practice_id: string
  is_admin: boolean
  is_outreach: boolean
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getCaller(sql: any, sub: string): Promise<Caller | null> {
  const [row] = await sql`
    SELECT id, practice_id, is_admin, is_outreach
    FROM providers
    WHERE cognito_sub = ${sub}
    LIMIT 1
  `
  return row ?? null
}

// Derives a referral code from an account name.
// e.g. "St. John's Pediatrics" → "STJOHNSPEDIA"
// Collisions resolved by the accounts POST handler by appending 2, 3 …
export function codeFromName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12)
}

export const MARKETS = [
  'Charlotte',
  'Raleigh',
  'Leesburg/NOVA',
  'Greenville (SC)',
  'Charleston (SC)',
  'Winston-Salem',
  'Greensboro',
] as const

export const ACCOUNT_TYPES = [
  'pediatric_office',
  'urgent_care',
  'school',
  'daycare',
  'ob_lactation',
  'other',
] as const

export const ACCOUNT_STATUSES = [
  'not_contacted',
  'visited',
  'interested',
  'referring',
] as const

export const ACTIVITY_TYPES = [
  'in_person',
  'phone',
  'email',
  'other',
] as const

export const TURNED_AWAY_REASONS = [
  'no_clinician',
  'outside_service_area',
  'under_weight_minimum',
  'other',
] as const
