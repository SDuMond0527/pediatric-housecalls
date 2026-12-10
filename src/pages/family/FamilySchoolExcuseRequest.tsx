import { useEffect, useMemo, useState } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { format } from 'date-fns'
import { CheckCircle2, ArrowLeft } from 'lucide-react'
import { familyGetEncounterNotes, familyGetBookingRequests, familySubmitSchoolExcuseRequest, familyGetAppointmentForSchoolNote } from '../../lib/api'
import { useFamilyAuth } from '../../contexts/FamilyAuthContext'
import { Button } from '../../components/ui/Button'

/**
 * Reached from the post-visit email link:
 *   /family/school-excuse-request?appointment=<uuid>
 *
 * Auto-fills patient / DOB / visit date from the appointment (owned by
 * this family; server verifies again). Parent adds excuse dates + any
 * extra notes; on submit we email pam@pedshousecalls.com.
 */
export function FamilySchoolExcuseRequest() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const appointmentId = params.get('appointment') || ''
  const { children } = useFamilyAuth()

  const [loading, setLoading] = useState(true)
  const [appointment, setAppointment] = useState<any>(null)
  // Every child seen at this visit — primary first, then any siblings
  // added via the "any siblings also need to be seen?" prompt at
  // booking. Blank-checkbox UX per Sara 2026-12-10 — parent explicitly
  // picks who needs a note so we never generate an unwanted PDF.
  const [visitChildren, setVisitChildren] = useState<Array<{ id: string; first_name: string | null; last_name: string | null; date_of_birth: string | null }>>([])
  const [selectedChildIds, setSelectedChildIds] = useState<Set<string>>(new Set())
  const [excuseDates, setExcuseDates] = useState('')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submittedNames, setSubmittedNames] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  function toggleChild(id: string) {
    setSelectedChildIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  useEffect(() => {
    let cancelled = false
    async function load() {
      if (!appointmentId) { setLoading(false); return }
      try {
        // PRIMARY: query appointments table directly via the new
        // family lookup endpoint. Covers every path — self-booked,
        // waitlist-accepted, provider manual-add — regardless of
        // whether the encounter note has been signed yet. Fixes the
        // 2026-10-06 "visit not showing" bug a parent reported.
        try {
          const row = await familyGetAppointmentForSchoolNote(appointmentId)
          if (!cancelled && row) {
            const primary = children?.find(c => c.id === row.child_id) ?? {
              id: row.child_id,
              first_name: row.child_first_name,
              last_name: row.child_last_name,
              date_of_birth: row.child_dob,
            }
            setAppointment({
              appointment_id: row.appointment_id,
              scheduled_date: row.scheduled_date,
              visit_type: row.visit_type,
              child_id: row.child_id,
            })
            // Build the full roster seen at this visit: primary + siblings.
            // Prefer the fresh names off `children` from family auth context
            // when available, so DOB etc. is current; fall back to whatever
            // the server returned for siblings we don't know about locally.
            const roster: Array<{ id: string; first_name: string | null; last_name: string | null; date_of_birth: string | null }> = []
            roster.push({
              id: String(primary.id),
              first_name: primary.first_name ?? null,
              last_name: primary.last_name ?? null,
              date_of_birth: primary.date_of_birth ?? null,
            })
            for (const sib of (row.siblings ?? [])) {
              const local = children?.find(c => c.id === sib.id)
              roster.push(local ?? sib)
            }
            setVisitChildren(roster)
            // Blank-checkbox default: NOTHING pre-selected, parent must pick.
            setSelectedChildIds(new Set())
            return
          }
        } catch { /* fall through to legacy sources below */ }

        // FALLBACK (legacy): if the primary lookup somehow misses — e.g.
        // appointment pre-dates the field we now join on — try the
        // encounter-notes + booking-requests sources the UI used before
        // the 2026-10-06 fix.
        const [notes, brs] = await Promise.all([
          familyGetEncounterNotes().catch(() => []),
          familyGetBookingRequests().catch(() => []),
        ])
        if (cancelled) return
        const noteMatch = (notes ?? []).find((n: any) => n.appointment_id === appointmentId)
        const brMatch = (brs ?? []).find((br: any) => br.appointment_id === appointmentId)
        const appt = noteMatch ?? brMatch ?? null
        if (appt) {
          const kidId = appt.child_id ?? brMatch?.child_id ?? null
          const kid = children?.find(c => c.id === kidId) ?? null
          setAppointment(appt)
          // Legacy fallback — siblings aren't available via encounter-notes
          // or booking-requests sources. Primary child only in the roster.
          if (kid) {
            setVisitChildren([{
              id: String(kid.id),
              first_name: kid.first_name ?? null,
              last_name: kid.last_name ?? null,
              date_of_birth: kid.date_of_birth ?? null,
            }])
            setSelectedChildIds(new Set())
          }
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [appointmentId, children])

  const visitDateFormatted = useMemo(() => {
    const d = appointment?.scheduled_date
    if (!d) return '—'
    try {
      const [y, m, day] = String(d).split('T')[0].split('-').map(Number)
      return format(new Date(y, m - 1, day), 'EEEE, MMMM d, yyyy')
    } catch { return String(d) }
  }, [appointment])

  // DOB + child name now render per-row in the checkbox list below, so
  // the previous page-level dobFormatted / childName derivations are
  // no longer needed.

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (selectedChildIds.size === 0) {
      setError('Please pick at least one child who needs a school note.')
      return
    }
    if (!excuseDates.trim()) {
      setError('Please tell us which dates need to be excused.')
      return
    }
    setSubmitting(true)
    try {
      const chosen = Array.from(selectedChildIds)
      await familySubmitSchoolExcuseRequest({
        appointment_id: appointmentId,
        excuse_dates: excuseDates.trim(),
        additional_notes: notes.trim(),
        child_ids: chosen,
      })
      const names = visitChildren
        .filter(c => selectedChildIds.has(String(c.id)))
        .map(c => [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Patient')
      setSubmittedNames(names)
      setSubmitted(true)
    } catch (err: any) {
      setError(err?.message ?? 'Something went wrong. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  if (submitted) {
    const noteCount = submittedNames.length
    const subject = noteCount === 1 ? 'School note sent' : `${noteCount} school notes sent`
    const who = noteCount <= 1
      ? ''
      : noteCount === 2
        ? ` — one for ${submittedNames[0]} and one for ${submittedNames[1]}`
        : ` — one for each: ${submittedNames.join(', ')}`
    return (
      <div className="max-w-xl mx-auto">
        <div className="bg-white border border-[#A9DFBF] rounded-2xl p-8 text-center shadow-sm">
          <CheckCircle2 size={40} className="text-[#1D9E75] mx-auto mb-3" />
          <h2 className="font-display text-[20px] font-semibold text-[#1A1A2E] mb-2">{subject}</h2>
          <p className="text-[14px] text-[#1A1A2E]/80 leading-relaxed">
            We just emailed your {noteCount === 1 ? 'school note' : 'school notes'}{who}. Check your inbox (and spam folder, just in case){noteCount === 1 ? ' — the note is attached as a PDF.' : ' — each note is attached as its own PDF.'}
          </p>
          <Button onClick={() => navigate('/family/dashboard')} className="mt-6">
            Back to dashboard
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-xl mx-auto">
      <button
        onClick={() => navigate(-1)}
        className="inline-flex items-center gap-1 text-[13px] text-[#7F77DD] hover:underline mb-4">
        <ArrowLeft size={14} /> Back
      </button>

      <div className="mb-6">
        <h1 className="font-display text-[22px] font-semibold text-[#1A1A2E]">Request a school note</h1>
        <p className="text-[13px] text-[#1A1A2E] mt-1">
          Fill in the dates you need excused. We'll email your school note right away as a PDF.
        </p>
      </div>

      {loading && <div className="py-10 text-center text-[13px] text-[#1A1A2E]/70">Loading visit details…</div>}

      {!loading && !appointment && (
        <div className="bg-[#FCEBEB] border border-[#F5C6C6] rounded-xl p-4 text-[13px] text-[#991B1B]">
          We couldn't find this visit. If you just had a visit, please try again from the email link.
        </div>
      )}

      {!loading && appointment && (
        <form onSubmit={handleSubmit} className="bg-white border border-[#E8E8E4] rounded-2xl p-6 shadow-sm space-y-5">
          {/* Visit date */}
          <div className="bg-[#FAFAF8] rounded-xl border border-[#E8E8E4] p-4 text-[13px]">
            <div className="flex justify-between">
              <span className="text-[#555]">Visit date</span>
              <span className="text-[#1A1A2E]">{visitDateFormatted}</span>
            </div>
          </div>

          {/* Which children need a school note? Blank checkboxes — parent
              must pick. When a visit had siblings also seen, each is
              listed here so the parent can request a note for any
              combination. Sara 2026-12-10. */}
          <div>
            <label className="block text-[12px] font-semibold text-[#555] mb-2 uppercase tracking-wider">
              Who needs a school note? <span className="text-[#B91C1C]">*</span>
            </label>
            <div className="space-y-2">
              {visitChildren.map(c => {
                const fullName = [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Patient'
                const dob = c.date_of_birth
                  ? (() => {
                      try {
                        const [y, m, d] = String(c.date_of_birth).split('T')[0].split('-').map(Number)
                        return format(new Date(y, m - 1, d), 'MMM d, yyyy')
                      } catch { return String(c.date_of_birth) }
                    })()
                  : ''
                const isSelected = selectedChildIds.has(String(c.id))
                return (
                  <label
                    key={c.id}
                    className={`flex items-center gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#EEEDFE] border-[#7F77DD]' : 'bg-white border-[#E8E8E4] hover:border-[#AFA9EC]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleChild(String(c.id))}
                      className="h-4 w-4 accent-[#7F77DD]"
                    />
                    <div className="flex-1">
                      <div className="text-[14px] font-medium text-[#1A1A2E]">{fullName}</div>
                      {dob && <div className="text-[12px] text-[#555]">DOB {dob}</div>}
                    </div>
                  </label>
                )
              })}
            </div>
            {visitChildren.length > 1 && (
              <p className="text-[12px] text-[#1A1A2E]/70 mt-2 leading-relaxed">
                We'll send one PDF per child — each addressed to that child only.
              </p>
            )}
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#555] mb-1.5 uppercase tracking-wider">
              What dates does your child need to be excused for? <span className="text-[#B91C1C]">*</span>
            </label>
            <input
              type="text"
              value={excuseDates}
              onChange={e => setExcuseDates(e.target.value)}
              placeholder="e.g. September 9 – 11, 2026"
              className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10"
              required
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#555] mb-1.5 uppercase tracking-wider">
              Anything else specific to include on the school note?
            </label>
            <p className="text-[12px] text-[#1A1A2E]/70 mb-2 leading-relaxed">
              For example: that they were tested for COVID and it was negative, that your child needs to use an inhaler or other medication at school, activity or gym restrictions, or any other instructions for the school. What you type here will appear on the school note exactly as written, in a section labeled <em>“Additional information provided by parent.”</em>
            </p>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={5}
              placeholder="Leave blank if you don't need anything beyond the dates excused."
              className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] outline-none focus:border-[#7F77DD] focus:ring-2 focus:ring-[#7F77DD]/10 resize-y"
            />
          </div>

          {error && (
            <div className="bg-[#FCEBEB] border border-[#F5C6C6] rounded-lg p-3 text-[13px] text-[#991B1B]">
              {error}
            </div>
          )}

          <div className="flex gap-2 justify-end pt-2">
            <Button variant="secondary" onClick={() => navigate(-1)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              {selectedChildIds.size > 1 ? `Generate & email ${selectedChildIds.size} school notes` : 'Generate & email school note'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
