// ICD-10 codes the practice has explicitly chosen to remove from pickers.
// Filtered out of every autocomplete surface that queries the NLM
// clinicaltables.nlm.nih.gov API (EncounterNoteModal, AdminSchedule
// inline edit, AdminClaims inline dx edit).
//
// Existing notes/claims that already have a blocked code stay as-is;
// this list only prevents NEW adds via the picker.

export const BLOCKED_ICD10_CODES: ReadonlySet<string> = new Set([
  // "Pain in throat" — Sara 2026-12-02. Too non-specific; providers
  // should pick J02.* (acute pharyngitis) or J03.* (acute tonsillitis)
  // with the correct etiology instead.
  'R07.0',
])

export function isBlockedIcd10(code: string | null | undefined): boolean {
  if (!code) return false
  return BLOCKED_ICD10_CODES.has(String(code).trim().toUpperCase())
}

export function filterBlockedIcdResults<T extends { code: string }>(results: T[]): T[] {
  return results.filter(r => !isBlockedIcd10(r.code))
}
