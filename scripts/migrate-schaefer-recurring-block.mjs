// One-off migration for Sara Schaefer's one legacy recurring time_block.
// Her block is Mon–Fri 3:15 PM – 4:00 PM. This populates the new
// structured columns (days_of_week + start_time + end_time) on her
// existing row so the booking path enforces it. Old free-text columns
// (days, time_range) are left untouched.
//
// Run with: DATABASE_URL=... node scripts/migrate-schaefer-recurring-block.mjs
// Prints every row it touches. Safe to re-run (ON CONFLICT not needed —
// we WHERE-filter on the current legacy state).

import { neon } from '@neondatabase/serverless'

const sql = neon(process.env.DATABASE_URL)

// Look up Sara Schaefer's provider row. Matches by name only — bail out
// if we find zero or more than one, since both mean "don't guess."
const providers = await sql`
  SELECT id, name, practice_id FROM providers WHERE name ILIKE 'Sara Schaefer'
`
if (providers.length === 0) {
  console.error('No provider named "Sara Schaefer" found. Aborting.')
  process.exit(1)
}
if (providers.length > 1) {
  console.error(`Expected 1 provider named "Sara Schaefer", found ${providers.length}. Aborting.`)
  console.error(providers)
  process.exit(1)
}
const schaefer = providers[0]
console.log(`Found Sara Schaefer: ${schaefer.id} (practice ${schaefer.practice_id})`)

// Find her legacy recurring block(s) — days_of_week NULL and date NULL
// means "legacy free-text recurring."
const legacy = await sql`
  SELECT id, label, days, time_range, start_time, end_time, days_of_week
  FROM time_blocks
  WHERE provider_id = ${schaefer.id}::uuid
    AND date IS NULL
    AND days_of_week IS NULL
`
console.log(`Legacy recurring blocks for Sara Schaefer: ${legacy.length}`)
console.log(JSON.stringify(legacy, null, 2))

if (legacy.length === 0) {
  console.log('Nothing to migrate.')
  process.exit(0)
}

// Update each one to Mon–Fri 3:15 PM – 4:00 PM.
for (const b of legacy) {
  const [updated] = await sql`
    UPDATE time_blocks
    SET days_of_week = ARRAY[1, 2, 3, 4, 5]::int[],
        start_time = '15:15',
        end_time   = '16:00'
    WHERE id = ${b.id}::uuid
    RETURNING id, label, days, time_range, days_of_week, start_time::text, end_time::text
  `
  console.log(`\nMigrated block ${b.id}:`)
  console.log(JSON.stringify(updated, null, 2))
}

console.log('\nDone.')
