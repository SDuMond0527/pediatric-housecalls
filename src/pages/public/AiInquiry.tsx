import { useState } from 'react'
import { Check, Loader2, Shield } from 'lucide-react'
import { submitAiInquiry } from '../../lib/api'
import { PRACTICE_NAME } from '../../lib/practice'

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
              <label className={labelCls}>Paste your AI chat below</label>
              <textarea
                className={`${inputCls} min-h-[180px] font-mono`}
                value={inquiryText}
                onChange={e => setInquiryText(e.target.value)}
                placeholder="Paste the whole conversation here — the provider will see exactly what you discussed."
                required
              />
              <p className="text-[11px] text-[#555] mt-1.5">
                Tip: include the question you asked AND the answer you got back, so the provider has the full picture.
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
