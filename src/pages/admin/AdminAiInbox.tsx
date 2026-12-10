import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Inbox, User, Phone, Calendar, ExternalLink, Check, RefreshCw, AlertCircle, Send, MapPin, CalendarClock } from 'lucide-react'
import {
  getAiInquiries, claimAiInquiry, unclaimAiInquiry, resolveAiInquiry,
  sendAiInquirySignupLink, getAiInquirySlots,
  createAppointmentWithOverlapRetry, createWaitlistEntry,
  type AiInquiry, type AiInquirySlotsResponse,
} from '../../lib/api'
import { Button } from '../../components/ui/Button'
import { useAuth } from '../../contexts/AuthContext'

// "9:00 AM" → 'HH:MM:SS' for the appointments.scheduled_time column.
function displayTo24(disp: string): string {
  const [t, ampm] = disp.split(' ')
  let [h, m] = t.split(':').map(Number)
  if (ampm === 'PM' && h !== 12) h += 12
  if (ampm === 'AM' && h === 12) h = 0
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`
}

type Tab = 'open' | 'claimed' | 'resolved'

function formatDate(s: string | null | undefined): string {
  if (!s) return '—'
  try {
    const d = new Date(s)
    if (isNaN(d.getTime())) return '—'
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  } catch { return '—' }
}
function formatDob(s: string | null | undefined): string {
  if (!s) return '—'
  try {
    const d = new Date(s + 'T12:00:00')
    if (isNaN(d.getTime())) return s
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  } catch { return s ?? '—' }
}
function formatPhone(raw: string | null | undefined): string {
  if (!raw) return '—'
  const digits = String(raw).replace(/\D/g, '')
  if (digits.length !== 10) return raw
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
}

export function AdminAiInbox() {
  const { provider } = useAuth()
  const [tab, setTab] = useState<Tab>('open')
  const [rows, setRows] = useState<AiInquiry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [resolveNote, setResolveNote] = useState<string>('')

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const data = await getAiInquiries(tab)
      setRows(data ?? [])
    } catch (e: any) {
      setError(e?.message ?? 'Failed to load inbox')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [tab])

  // Tell the sidebar + admin layout to re-fetch counts right now so the
  // red badge shrinks in the same tick the provider acts, instead of
  // waiting up to 60s for the next poll. Sara 2026-12-09.
  function notifyInboxChanged() {
    try { window.dispatchEvent(new Event('ai-inbox:changed')) } catch {}
  }

  async function handleClaim(id: string) {
    setBusy(id)
    try { await claimAiInquiry(id); notifyInboxChanged(); await load() }
    catch (e: any) { alert(e?.message ?? 'Failed to claim') }
    finally { setBusy(null) }
  }

  async function handleUnclaim(id: string) {
    setBusy(id)
    try { await unclaimAiInquiry(id); notifyInboxChanged(); await load() }
    catch (e: any) { alert(e?.message ?? 'Failed to release') }
    finally { setBusy(null) }
  }

  async function handleSendSignupLink(id: string, parentPhone: string) {
    const ok = window.confirm(
      `Text a secure sign-up link to ${formatPhone(parentPhone)}?\n\n` +
      `They'll fill out the full intake themselves (address, allergies, meds, insurance, etc.). ` +
      `When they finish, this inquiry automatically links to their new chart.`
    )
    if (!ok) return
    setBusy(id)
    try {
      await sendAiInquirySignupLink(id)
      notifyInboxChanged()
      await load()
    } catch (e: any) {
      alert(e?.message ?? 'Failed to send sign-up link')
    } finally { setBusy(null) }
  }

  async function handleResolve(id: string) {
    setBusy(id)
    try {
      await resolveAiInquiry(id, resolveNote.trim() || undefined)
      notifyInboxChanged()
      setResolveNote('')
      setExpanded(null)
      await load()
    } catch (e: any) {
      alert(e?.message ?? 'Failed to mark resolved')
    } finally { setBusy(null) }
  }

  // ── Service-area availability + booking (matched inquiries only) ──
  // slotsByInquiry: null = not fetched; object = result payload.
  // slotsLoading: inquiry id currently fetching.
  const [slotsByInquiry, setSlotsByInquiry] = useState<Record<string, AiInquirySlotsResponse>>({})
  const [slotsLoading, setSlotsLoading] = useState<string | null>(null)

  async function handleSearchSlots(id: string) {
    setSlotsLoading(id)
    try {
      const data = await getAiInquirySlots(id)
      setSlotsByInquiry(prev => ({ ...prev, [id]: data }))
    } catch (e: any) {
      alert(e?.message ?? 'Could not load availability for this patient.')
    } finally { setSlotsLoading(null) }
  }

  async function handleBookSlot(
    inquiry: AiInquiry,
    payload: AiInquirySlotsResponse,
    providerId: string,
    providerName: string,
    date: string,
    displayTime: string,
  ) {
    const niceDate = new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
    const ok = window.confirm(
      `Book an ${payload.visit_type.toLowerCase()} for ${payload.patient_name} with ${providerName} on ${niceDate} at ${displayTime}?`
    )
    if (!ok) return
    setBusy(inquiry.id)
    try {
      // Prefill the appointment notes with the parent's inquiry text so
      // the provider has the same context the inbox did when they open
      // the appointment on their schedule. Sara 2026-12-10.
      const noteLines = [
        `From AI inquiry — ${inquiry.parent_name}:`,
        inquiry.inquiry_text,
      ]
      await createAppointmentWithOverlapRetry(
        {
          provider_id: providerId,
          visit_type: payload.visit_type,
          zone: payload.zone ?? payload.zip ?? 'Unspecified',
          scheduled_time: displayTo24(displayTime),
          scheduled_date: date,
          status: 'upcoming',
          notes: noteLines.join('|'),
          duration_minutes: payload.duration_minutes,
          child_id: inquiry.child_id ?? undefined,
        },
        msg => window.confirm(`${msg}\n\nOK to double-book this provider?`),
      )
      await resolveAiInquiry(
        inquiry.id,
        `Booked ${payload.visit_type.toLowerCase()} with ${providerName} on ${niceDate} at ${displayTime}.`,
      )
      notifyInboxChanged()
      setExpanded(null)
      await load()
    } catch (e: any) {
      alert(`Could not book: ${e?.message ?? 'unknown error'}`)
    } finally { setBusy(null) }
  }

  async function handleAddToWaitlist(inquiry: AiInquiry, payload: AiInquirySlotsResponse) {
    const ok = window.confirm(
      `Add ${payload.patient_name} to the waitlist for ${payload.visit_type.toLowerCase()} in ${payload.zone ?? 'their area'}?`
    )
    if (!ok) return
    setBusy(inquiry.id)
    try {
      await createWaitlistEntry({
        child_id: inquiry.child_id ?? undefined,
        visit_type: payload.visit_type,
        zone: payload.zone ?? undefined,
        notes: `From AI inquiry — ${inquiry.parent_name}: ${inquiry.inquiry_text}`,
      })
      await resolveAiInquiry(
        inquiry.id,
        `Added to waitlist for ${payload.visit_type.toLowerCase()} — no openings in the next 2 days.`,
      )
      notifyInboxChanged()
      setExpanded(null)
      await load()
    } catch (e: any) {
      alert(`Could not add to waitlist: ${e?.message ?? 'unknown error'}`)
    } finally { setBusy(null) }
  }

  const myProviderId = (provider as any)?.id ?? null

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="max-w-2xl">
          <h1 className="font-display text-2xl font-medium text-[#1A1A2E]">AI Inquiry inbox</h1>
          <p className="text-[13px] text-[#1A1A2E] mt-2 leading-relaxed">
            When a parent asks ChatGPT, Claude, or any AI about their child's symptoms, they can
            paste the conversation into a secure HIPAA-compliant link and send it straight to your
            clinical team. Each submission lands here — chart-matched to the right patient
            automatically whenever possible.
          </p>
          <p className="text-[13px] text-[#1A1A2E] mt-3 leading-relaxed">
            <span className="font-semibold">It's also a high-conversion referral channel.</span>{' '}
            Most inquiries end with you offering an appointment right in your text reply — turning
            a parent's worried AI search into a booked visit with almost no friction. If the
            issue is something you can handle by message, the consult itself is a billable
            encounter too.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={load} loading={loading}>
          <RefreshCw size={13} /> Refresh
        </Button>
      </div>

      {/* How-it-works strip — surfaces the four-step provider workflow
          so first-time GoRoam visitors browsing the demo understand what
          they'd be doing in this inbox without having to read docs. */}
      <div className="bg-[#FAFAF8] border border-[#E8E8E4] rounded-xl p-4">
        <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-3">How it works</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { n: 1, t: 'Parent submits', d: 'They paste their AI chat at your public link. It arrives here; you + any other on-duty MD/PNP get a text + email alert.' },
            { n: 2, t: 'Claim it', d: "Tap Claim on the one you'll take so the rest of the team knows it's yours — no two providers working the same message." },
            { n: 3, t: 'Reply + book or message-consult', d: 'Text the parent back from your usual HIPAA-safe line. Most of the time you offer an appointment — a worried AI search turns into a booked visit. If it is a message-only consult, that visit type is billable too.' },
            { n: 4, t: 'Resolve + note', d: 'Mark resolved with a one-line note — what you told the parent, whether you booked a visit. The trail stays in the chart.' },
          ].map(s => (
            <div key={s.n} className="flex gap-3">
              <div className="w-6 h-6 rounded-full bg-[#EEEDFE] text-[#3C3489] text-[12px] font-semibold flex items-center justify-center flex-shrink-0">{s.n}</div>
              <div>
                <div className="text-[13px] font-semibold text-[#1A1A2E] leading-snug">{s.t}</div>
                <div className="text-[12px] text-[#555] leading-snug mt-0.5">{s.d}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-[#E8E8E4]">
        {(['open', 'claimed', 'resolved'] as Tab[]).map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-[13px] font-medium capitalize border-b-2 transition-colors ${
              tab === t ? 'border-[#7F77DD] text-[#1A1A2E]' : 'border-transparent text-[#555] hover:text-[#1A1A2E]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-[#FCEBEB] border border-[#FCA5A5] text-[13px] text-[#791F1F] flex items-center gap-2">
          <AlertCircle size={15} /> {error}
        </div>
      )}

      {loading && rows.length === 0 && (
        <div className="text-center py-12 text-[13px] text-[#555]">Loading…</div>
      )}

      {!loading && rows.length === 0 && (
        <div className="text-center py-16 text-[13px] text-[#555]">
          <Inbox size={28} className="mx-auto mb-3 text-[#999]" />
          No {tab} inquiries right now.
        </div>
      )}

      <div className="space-y-3">
        {rows.map(r => {
          const isOpen = expanded === r.id
          const isMine = !!(r.claimed_at && myProviderId && r.claimed_by_provider_id === myProviderId)
          const claimedBySomeoneElse = !!r.claimed_at && !isMine
          return (
            <div key={r.id} className="bg-white border border-[#E8E8E4] rounded-xl overflow-hidden">
              <button
                onClick={() => setExpanded(isOpen ? null : r.id)}
                className="w-full p-4 text-left hover:bg-[#FAFAF8] transition-colors"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-[14px] font-medium text-[#1A1A2E]">{r.parent_name}</span>
                      <span className="text-[12px] text-[#555]">for</span>
                      {r.match_status === 'matched' && r.child_id ? (
                        <Link
                          to={`/chart/${r.child_id}`}
                          onClick={e => e.stopPropagation()}
                          className="text-[13px] font-medium text-[#7F77DD] hover:underline inline-flex items-center gap-1"
                        >
                          {r.matched_first_name} {r.matched_last_name}
                          {r.matched_chart_number && <span className="text-[11px] text-[#555] font-normal">({r.matched_chart_number})</span>}
                          <ExternalLink size={10} />
                        </Link>
                      ) : (
                        <span className="text-[13px] font-medium text-[#1A1A2E]">
                          {r.child_first_name_input} {r.child_last_name_input}
                        </span>
                      )}
                      {r.match_status === 'unmatched' && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#FFF8E6] text-[#92400E] border border-[#FAC775]">
                          Unmatched — possibly new patient
                        </span>
                      )}
                      {r.match_status === 'ambiguous' && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#FFF8E6] text-[#92400E] border border-[#FAC775]">
                          Multiple matches — pick the right chart
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 flex-wrap text-[12px] text-[#555]">
                      <span className="inline-flex items-center gap-1"><Phone size={11} /> {formatPhone(r.parent_phone)}</span>
                      <span className="inline-flex items-center gap-1"><Calendar size={11} /> DOB {formatDob(r.child_dob_input)}</span>
                      <span>Received {formatDate(r.created_at)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {r.claimed_at && (
                      <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${
                        isMine ? 'bg-[#EEEDFE] text-[#3C3489]' : 'bg-[#FAFAF8] text-[#555] border border-[#E8E8E4]'
                      }`}>
                        <User size={10} /> {isMine ? 'You claimed this' : `Claimed by ${r.claimed_by_name}`}
                      </span>
                    )}
                    {r.resolved_at && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#E1F5EE] text-[#085041] inline-flex items-center gap-1">
                        <Check size={10} /> Resolved
                      </span>
                    )}
                  </div>
                </div>
              </button>

              {isOpen && (
                <div className="border-t border-[#E8E8E4] bg-[#FAFAF8] p-4 space-y-4">
                  <div>
                    <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">Parent's AI chat</div>
                    <div className="bg-white border border-[#E8E8E4] rounded-lg p-3 text-[13px] text-[#1A1A2E] whitespace-pre-wrap font-mono leading-relaxed max-h-96 overflow-y-auto">
                      {r.inquiry_text}
                    </div>
                  </div>

                  {/* Service-area availability — only offered for matched
                      inquiries that aren't resolved yet. Clicking fetches
                      open in-home sick visit slots for the patient's
                      zone across today + next 2 days. Sara 2026-12-10. */}
                  {r.match_status === 'matched' && r.child_id && !r.resolved_at && (
                    <div>
                      {!slotsByInquiry[r.id] ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={slotsLoading === r.id}
                          onClick={() => handleSearchSlots(r.id)}
                        >
                          <MapPin size={13} /> Search availability for in-home sick visit in this patient's area
                        </Button>
                      ) : (() => {
                        const payload = slotsByInquiry[r.id]
                        const totalSlots = payload.providers.reduce((n, p) => n + p.days.reduce((m, d) => m + d.slots.length, 0), 0)
                        return (
                          <div className="bg-white border border-[#E8E8E4] rounded-xl p-4 space-y-3">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider inline-flex items-center gap-1">
                                <CalendarClock size={12} />
                                {payload.visit_type} · {payload.zone ?? payload.zip ?? 'service area'}
                              </div>
                              <button
                                className="text-[11px] text-[#7F77DD] hover:underline"
                                onClick={() => handleSearchSlots(r.id)}
                                disabled={slotsLoading === r.id}
                              >
                                {slotsLoading === r.id ? 'Refreshing…' : 'Refresh'}
                              </button>
                            </div>

                            {totalSlots === 0 ? (
                              <div className="bg-[#FFF8E6] border border-[#FAC775]/40 rounded-xl p-4 space-y-3">
                                <div className="text-[13px] text-[#78350F]">
                                  {payload.zone
                                    ? <>No providers available for an in-home sick visit in <strong>{payload.zone}</strong> in the next 2 days.</>
                                    : payload.zip
                                      ? <>No service-area zone configured for zip <strong>{payload.zip}</strong>. Check Practice settings → Zones.</>
                                      : <>No address on file for this patient — can't look up service area.</>}
                                </div>
                                {payload.zone && (
                                  <>
                                    <div className="text-[13px] font-medium text-[#78350F]">
                                      Add <strong>{payload.patient_name}</strong> to the waitlist so they're first in line when a slot opens?
                                    </div>
                                    <Button
                                      size="sm"
                                      variant="primary"
                                      loading={busy === r.id}
                                      onClick={() => handleAddToWaitlist(r, payload)}
                                    >
                                      Add {payload.patient_name} to the waitlist
                                    </Button>
                                  </>
                                )}
                              </div>
                            ) : (
                              <div className="space-y-3">
                                {payload.providers.map(p => {
                                  const providerTotal = p.days.reduce((n, d) => n + d.slots.length, 0)
                                  if (providerTotal === 0) return null
                                  return (
                                    <div key={p.provider_id} className="border border-[#E8E8E4] rounded-lg p-3 bg-[#FAFAF8]">
                                      <div className="text-[13px] font-semibold text-[#1A1A2E] mb-2">{p.provider_name}</div>
                                      <div className="space-y-2">
                                        {p.days.map(d => d.slots.length > 0 && (
                                          <div key={d.date}>
                                            <div className="text-[11px] font-medium text-[#555] mb-1">{d.label}</div>
                                            <div className="flex flex-wrap gap-1.5">
                                              {d.slots.map(s => (
                                                <button
                                                  key={s}
                                                  disabled={busy === r.id}
                                                  onClick={() => handleBookSlot(r, payload, p.provider_id, p.provider_name, d.date, s)}
                                                  className="px-2 py-1 rounded-md border border-[#7F77DD] bg-white text-[12px] font-medium text-[#7F77DD] hover:bg-[#EEEDFE] disabled:opacity-50"
                                                  title={`Book ${payload.visit_type.toLowerCase()} with ${p.provider_name} on ${d.label} at ${s}`}
                                                >
                                                  {s}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>
                  )}

                  {r.resolution_note && (
                    <div>
                      <div className="text-[11px] font-semibold text-[#555] uppercase tracking-wider mb-2">Resolution note</div>
                      <div className="bg-white border border-[#E8E8E4] rounded-lg p-3 text-[13px] text-[#1A1A2E] whitespace-pre-wrap leading-relaxed">
                        {r.resolution_note}
                      </div>
                      {r.resolved_by_name && (
                        <div className="text-[11px] text-[#555] mt-1">
                          Marked resolved by {r.resolved_by_name} on {formatDate(r.resolved_at)}
                        </div>
                      )}
                    </div>
                  )}

                  {!r.resolved_at && (
                    <div className="space-y-2">
                      <div className="flex gap-2 flex-wrap items-center">
                        {!r.claimed_at && (
                          <Button size="sm" variant="teal" loading={busy === r.id} onClick={() => handleClaim(r.id)}>
                            Claim this one
                          </Button>
                        )}
                        {isMine && (
                          <Button size="sm" variant="secondary" loading={busy === r.id} onClick={() => handleUnclaim(r.id)}>
                            Release claim
                          </Button>
                        )}
                        {claimedBySomeoneElse && (
                          <span className="text-[12px] text-[#555] italic py-1.5">
                            {r.claimed_by_name} is working on this one.
                          </span>
                        )}
                        {/* Unmatched → offer to text the parent a magic
                            link to FamilySetup. Hidden once the inquiry
                            matches (nothing to invite anyone to). */}
                        {r.match_status === 'unmatched' && (isMine || !r.claimed_at) && (
                          <Button size="sm" variant="secondary" loading={busy === r.id} onClick={() => handleSendSignupLink(r.id, r.parent_phone)}>
                            <Send size={13} /> {r.signup_link_sent_at ? 'Resend sign-up link' : 'Text sign-up link'}
                          </Button>
                        )}
                        {r.signup_link_sent_at && !r.signup_completed_at && (
                          <span className="text-[11px] font-medium text-[#3C3489] bg-[#EEEDFE] px-2 py-1 rounded-full">
                            Sign-up link sent {formatDate(r.signup_link_sent_at)}
                          </span>
                        )}
                        {r.signup_completed_at && (
                          <span className="text-[11px] font-medium text-[#085041] bg-[#E1F5EE] px-2 py-1 rounded-full">
                            Parent completed sign-up
                          </span>
                        )}
                      </div>

                      {(isMine || !r.claimed_at) && (
                        <>
                          <textarea
                            value={expanded === r.id ? resolveNote : ''}
                            onChange={e => setResolveNote(e.target.value)}
                            placeholder="Optional note — e.g., 'Texted mom via iplum: increase fluids, recheck in AM' or 'Booked for 3pm sick visit'"
                            className="w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[13px] min-h-[60px] bg-white"
                          />
                          <Button size="sm" variant="primary" loading={busy === r.id} onClick={() => handleResolve(r.id)}>
                            <Check size={13} /> Mark resolved
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
