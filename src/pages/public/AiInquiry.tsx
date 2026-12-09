import { useEffect, useState } from 'react'
import { Check, Loader2, Shield, ClipboardPaste, UserCheck, Clock, DollarSign } from 'lucide-react'
import { submitAiInquiry, getAiOnDutyStatus, type AiOnDutyStatus } from '../../lib/api'
import { PRACTICE_NAME } from '../../lib/practice'

const DRAFT_KEY = 'phc_ai_inquiry_draft_v1'

const inputCls = 'w-full px-3 py-2 border border-[#E8E8E4] rounded-lg text-[14px] focus:outline-none focus:border-[#7F77DD] bg-white'
const labelCls = 'block text-[12px] font-medium text-[#1A1A2E] mb-1.5'

export function AiInquiry() {
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState<{ matched: boolean } | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const [parentName, setParentName] = useState('')
  const [parentPhone, setParentPhone] = useState('')
  const [childFirst, setChildFirst] = useState('')
  const [childLast, setChildLast] = useState('')
  const [childDob, setChildDob] = useState('')
  const [inquiryText, setInquiryText] = useState('')
  const [pasteState, setPasteState] = useState<'idle' | 'pasted' | 'blocked'>('idle')
  const [duty, setDuty] = useState<AiOnDutyStatus | null>(null)

  // Fetch the on-duty count on load so the parent sees whether anyone's
  // actively on the inbox right now or when the next provider will be
  // available. Public endpoint — no auth. Fails quietly if the lookup
  // errors; we'd rather show nothing than block the submit page.
  useEffect(() => {
    let cancelled = false
    getAiOnDutyStatus()
      .then(d => { if (!cancelled) setDuty(d) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Auto-save the form to sessionStorage so a parent can bounce back to
  // their AI tab to copy the chat without losing what they've typed.
  // Sara 2026-12-06 — she hit this exact flow during testing.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY)
      if (!raw) return
      const d = JSON.parse(raw)
      if (d.parentName) setParentName(d.parentName)
      if (d.parentPhone) setParentPhone(d.parentPhone)
      if (d.childFirst) setChildFirst(d.childFirst)
      if (d.childLast) setChildLast(d.childLast)
      if (d.childDob) setChildDob(d.childDob)
      if (d.inquiryText) setInquiryText(d.inquiryText)
    } catch {}
  }, [])
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
        parentName, parentPhone, childFirst, childLast, childDob, inquiryText,
      }))
    } catch {}
  }, [parentName, parentPhone, childFirst, childLast, childDob, inquiryText])

  // Auto-paste on first user interaction — the only way to approximate
  // "fully automatic" without violating browser clipboard sandboxing.
  // If the parent copied the chat BEFORE tapping the link, the chat box
  // fills itself as soon as they tap anywhere on the page. If their
  // clipboard is empty or holds something unrelated-looking, we silently
  // no-op and the manual paste button stays as the backup.
  useEffect(() => {
    let handled = false
    const tryPaste = async () => {
      if (handled) return
      handled = true
      if (inquiryText && inquiryText.trim()) return
      try {
        if (!navigator.clipboard?.readText) return
        const text = await navigator.clipboard.readText()
        const trimmed = (text ?? '').trim()
        // Guard: only auto-fill when the clipboard has something that
        // plausibly came from an AI chat. Too-short strings are almost
        // certainly a random snippet (a phone number, a URL, etc.) and
        // shouldn't get silently dropped into the clinical field.
        if (trimmed.length >= 40) {
          setInquiryText(trimmed)
          setPasteState('pasted')
          window.setTimeout(() => setPasteState('idle'), 2000)
        }
      } catch {
        // Permission denied / Safari private mode / etc. Silent — the
        // manual paste button handles this case.
      }
    }
    document.addEventListener('click', tryPaste, { once: true })
    document.addEventListener('touchstart', tryPaste, { once: true })
    document.addEventListener('focusin', tryPaste, { once: true })
    return () => {
      document.removeEventListener('click', tryPaste)
      document.removeEventListener('touchstart', tryPaste)
      document.removeEventListener('focusin', tryPaste)
    }
    // We only want this to arm ONCE per page load. Deliberately empty deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function pasteFromClipboard() {
    try {
      if (!navigator.clipboard?.readText) throw new Error('clipboard not supported')
      const text = await navigator.clipboard.readText()
      if (!text || !text.trim()) {
        setPasteState('idle')
        setErr('Nothing was on your clipboard. Copy your AI chat first, then tap this again.')
        return
      }
      setInquiryText(prev => prev && prev.trim() ? `${prev}\n\n${text}` : text)
      setPasteState('pasted')
      setErr(null)
      window.setTimeout(() => setPasteState('idle'), 2000)
    } catch {
      setPasteState('blocked')
      setErr('Your browser blocked the paste button. You can long-press the big text box below and tap Paste manually.')
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    if (!parentName.trim() || !parentPhone.trim() || !childFirst.trim() || !childLast.trim() || !childDob || !inquiryText.trim()) {
      setErr('Please fill in every field below.')
      return
    }
    const digits = parentPhone.replace(/\D/g, '')
    if (digits.length !== 10) {
      setErr('Please enter a valid 10-digit phone number.')
      return
    }
    setSubmitting(true)
    try {
      const resp = await submitAiInquiry({
        parent_name: parentName.trim(),
        parent_phone: parentPhone.trim(),
        child_first_name: childFirst.trim(),
        child_last_name: childLast.trim(),
        child_dob: childDob,
        inquiry_text: inquiryText.trim(),
      })
      setDone({ matched: resp.matched })
      try { sessionStorage.removeItem(DRAFT_KEY) } catch {}
    } catch (e: any) {
      setErr(e?.message ?? 'Something went wrong. Please try again, or text us directly.')
    } finally {
      setSubmitting(false)
    }
  }

  if (done) {
    return (
      <div className="min-h-screen bg-[#FAFAF8] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border border-[#E8E8E4] rounded-xl shadow-sm p-7 text-center">
          <div className="w-12 h-12 rounded-full bg-[#E1F5EE] flex items-center justify-center mx-auto mb-4">
            <Check size={22} className="text-[#1D9E75]" />
          </div>
          <h1 className="font-display text-xl font-medium text-[#1A1A2E] mb-2">Message received</h1>
          <p className="text-[13px] text-[#1A1A2E] leading-relaxed">
            Thanks — one of our providers will review your message shortly and reach out by text.
            {done.matched
              ? " We found your child's chart, so the provider will have the full history ready when they respond."
              : " We couldn't automatically match your child to a chart, so the provider may ask a few extra questions when they respond."}
          </p>
          <p className="text-[12px] text-[#555] mt-4 leading-relaxed">
            If this is a medical emergency, hang up this page and call 911.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#FAFAF8] py-10 px-4">
      <div className="w-full max-w-lg mx-auto">
        <div className="text-center mb-6">
          <div className="font-display text-2xl font-medium text-[#1A1A2E] mb-1">{PRACTICE_NAME}</div>
          <div className="text-[13px] text-[#1A1A2E]">Share your AI chat with your provider</div>
        </div>

        {/* HIPAA assurance strip */}
        <div className="bg-[#E1F5EE] border border-[#1D9E75]/20 rounded-xl p-4 mb-4 flex items-start gap-3">
          <Shield size={18} className="text-[#085041] flex-shrink-0 mt-0.5" />
          <div className="text-[13px] text-[#085041] leading-snug">
            <span className="font-semibold">This link is HIPAA-compliant.</span> Your submission is encrypted in transit
            and only visible to our clinical team — the same secure infrastructure as our patient portal.
          </div>
        </div>

        {/* Text-visit fee disclaimer — sets the parent's expectation
            before they submit. Clinical replies become a billable Text
            visit; logistics / scheduling questions are free. Sara
            2026-12-09. Keep this ABOVE the on-duty banner so it's the
            first thing a new parent sees after HIPAA. */}
        <div className="bg-[#FFF8E6] border border-[#FAC775]/40 rounded-xl p-4 mb-4 flex items-start gap-3">
          <DollarSign size={18} className="text-[#92400E] flex-shrink-0 mt-0.5" />
          <div className="text-[13px] text-[#78350F] leading-snug">
            <span className="font-semibold">Heads up — $50 Text visit fee.</span>{' '}
            If a provider responds with medical advice, triage, or a treatment recommendation,
            this becomes a billable Text visit at $50 (self-pay). Existing families are charged on the card on file;
            new families will be invoiced. Scheduling or administrative questions are not charged.
          </div>
        </div>

        {/* On-duty indicator — tells the parent whether a provider is
            actively monitoring the inbox right now, or when the next one
            comes on. We deliberately do NOT promise a reply-speed
            expectation ("within an hour", etc.) — only the on-duty
            count and the scheduled next-available start. Sara 2026-12-06. */}
        {duty && (
          duty.on_duty_count > 0 ? (
            <div className="bg-[#EEEDFE] border border-[#7F77DD]/20 rounded-xl p-3 mb-4 flex items-start gap-3">
              <UserCheck size={17} className="text-[#3C3489] flex-shrink-0 mt-0.5" />
              <div className="text-[13px] text-[#3C3489] leading-snug">
                <span className="font-semibold">{duty.on_duty_count} {duty.on_duty_count === 1 ? 'provider is' : 'providers are'} on duty now.</span>
              </div>
            </div>
          ) : (
            <div className="bg-[#FFF8E6] border border-[#FAC775]/40 rounded-xl p-3 mb-4 flex items-start gap-3">
              <Clock size={17} className="text-[#92400E] flex-shrink-0 mt-0.5" />
              <div className="text-[13px] text-[#78350F] leading-snug">
                <span className="font-semibold">No providers are on duty at the moment.</span>{' '}
                {duty.next_available_time
                  ? `The next provider available to field this message will be on at ${duty.next_available_time}.`
                  : 'Your message is safe in the queue — a provider will pick it up when they\'re next on.'}
              </div>
            </div>
          )
        )}

        <div className="bg-white border border-[#E8E8E4] rounded-xl shadow-sm p-6">
          <h1 className="font-display text-lg font-medium text-[#1A1A2E] mb-2">Send us your AI chat</h1>
          <p className="text-[13px] text-[#1A1A2E] mb-4 leading-relaxed">
            Paste your conversation (and any results) from your AI chat below. One of our providers will review it and
            text you back. <span className="font-medium">If the provider sees your message and feels like an
            appointment would be helpful, they can help set that up for you to make life easier!</span>
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className={labelCls}>Your name</label>
              <input className={inputCls} value={parentName} onChange={e => setParentName(e.target.value)} placeholder="Jane Doe" required />
            </div>

            <div>
              <label className={labelCls}>Your mobile phone (we'll text you back)</label>
              <input className={inputCls} type="tel" value={parentPhone} onChange={e => setParentPhone(e.target.value)} placeholder="(704) 555-0000" required />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Child's first name</label>
                <input className={inputCls} value={childFirst} onChange={e => setChildFirst(e.target.value)} required />
              </div>
              <div>
                <label className={labelCls}>Child's last name</label>
                <input className={inputCls} value={childLast} onChange={e => setChildLast(e.target.value)} required />
              </div>
            </div>

            <div>
              <label className={labelCls}>Child's date of birth</label>
              <input className={inputCls} type="date" value={childDob} onChange={e => setChildDob(e.target.value)} required />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                <label className="text-[12px] font-medium text-[#1A1A2E]">Paste your AI chat below</label>
                <button
                  type="button"
                  onClick={pasteFromClipboard}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold border transition-colors ${
                    pasteState === 'pasted'
                      ? 'bg-[#E1F5EE] border-[#1D9E75]/30 text-[#085041]'
                      : 'bg-[#EEEDFE] border-[#7F77DD]/20 text-[#3C3489] hover:bg-[#DCDAFC]'
                  }`}
                >
                  {pasteState === 'pasted' ? (<><Check size={13} /> Pasted</>) : (<><ClipboardPaste size={13} /> Paste from clipboard</>)}
                </button>
              </div>
              <textarea
                className={`${inputCls} min-h-[180px] font-mono`}
                value={inquiryText}
                onChange={e => setInquiryText(e.target.value)}
                placeholder="Paste the whole conversation here — the provider will see exactly what you discussed."
                required
              />
              <p className="text-[11px] text-[#555] mt-1.5 leading-relaxed">
                <strong>Haven't copied your chat yet?</strong> Switch back to the AI app, select the conversation, copy it,
                then come back here and tap <em>Paste from clipboard</em> — the info you've already typed above will still be here.
              </p>
            </div>

            {err && (
              <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">{err}</div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 bg-[#7F77DD] text-white rounded-xl text-[14px] font-semibold hover:bg-[#6C64C8] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {submitting ? (<><Loader2 size={15} className="animate-spin" /> Sending…</>) : 'Send to my provider'}
            </button>

            <p className="text-[11px] text-[#555] text-center leading-relaxed">
              Not a substitute for emergency care. If this is a medical emergency, call 911.
            </p>
          </form>
        </div>
      </div>
    </div>
  )
}
