import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { updateMyFamily, createChild, lookupChild, familyUploadInsuranceCard, familySearchPharmacies, getPracticeZones, getAiInquirySignupPrefill, linkAiInquiryToChild } from '../../lib/api'
import { useFamilyAuth } from '../../contexts/FamilyAuthContext'
import { Button } from '../../components/ui/Button'
import { Input } from '../../components/ui/Input'
import { AuthHelpFooter } from '../../components/AuthHelpFooter'
import { PracticeLogo } from '../../lib/practice'
import {
  ChildIntakeForm,
  emptyChild,
  emptyChildInheritingFrom,
  childIsComplete,
  buildChildCreatePayload,
  type ChildEntry,
} from '../../components/ChildIntakeForm'

const US_STATES: [string, string][] = [
  ['AL','Alabama'],['AK','Alaska'],['AZ','Arizona'],['AR','Arkansas'],['CA','California'],
  ['CO','Colorado'],['CT','Connecticut'],['DE','Delaware'],['FL','Florida'],['GA','Georgia'],
  ['HI','Hawaii'],['ID','Idaho'],['IL','Illinois'],['IN','Indiana'],['IA','Iowa'],
  ['KS','Kansas'],['KY','Kentucky'],['LA','Louisiana'],['ME','Maine'],['MD','Maryland'],
  ['MA','Massachusetts'],['MI','Michigan'],['MN','Minnesota'],['MS','Mississippi'],['MO','Missouri'],
  ['MT','Montana'],['NE','Nebraska'],['NV','Nevada'],['NH','New Hampshire'],['NJ','New Jersey'],
  ['NM','New Mexico'],['NY','New York'],['NC','North Carolina'],['ND','North Dakota'],['OH','Ohio'],
  ['OK','Oklahoma'],['OR','Oregon'],['PA','Pennsylvania'],['RI','Rhode Island'],['SC','South Carolina'],
  ['SD','South Dakota'],['TN','Tennessee'],['TX','Texas'],['UT','Utah'],['VT','Vermont'],
  ['VA','Virginia'],['WA','Washington'],['WV','West Virginia'],['WI','Wisconsin'],['WY','Wyoming'],
]

export function FamilySetup() {
  const { user, loading, refreshFamily } = useFamilyAuth()
  const navigate = useNavigate()

  useEffect(() => {
    if (!loading && !user) navigate('/family/login')
  }, [user, loading])

  const [displayName, setDisplayName] = useState('')
  // Phone was previously read only from sessionStorage (stashed on the
  // preceding Signup page) and never editable here — if sessionStorage
  // was wiped between signup and setup (browser closed, new tab, strict
  // privacy mode, session timeout), the phone was silently lost and
  // the parent got "10-digit phone required — go back to signup" with
  // no recovery path. Now we render an actual input, pre-populate from
  // sessionStorage if present, and always let the parent edit. Sara
  // 2026-09-25.
  const [phone, setPhone] = useState<string>(() => {
    try {
      const stashed = sessionStorage.getItem('phc_signup_phone') || ''
      return stashed.replace(/\D/g, '').slice(0, 10)
    } catch { return '' }
  })
  const [addressLine1, setAddressLine1] = useState('')
  const [city, setCity] = useState('')
  const [state, setState] = useState('')
  const [zip, setZip] = useState('')
  const [children, setChildren] = useState<ChildEntry[]>([emptyChild()])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  // Served states (set of two-letter codes) fetched from the public
  // /api/practice-zones endpoint. Used to short-circuit a save when the
  // parent picks a state we don't currently serve, so instead of a raw
  // 500 they get a friendly modal. Sara 2026-10-12. If fetch fails we
  // leave the set empty — the server-side gate catches that case.
  const [servedStates, setServedStates] = useState<Set<string>>(new Set())
  const [outOfServiceModal, setOutOfServiceModal] = useState<{ state: string; servedList: string } | null>(null)

  useEffect(() => {
    const practiceId = import.meta.env.VITE_PRACTICE_ID || undefined
    getPracticeZones(practiceId)
      .then((zones: any[]) => {
        const codes = new Set(
          (zones ?? [])
            .map(z => String((z as any)?.state ?? '').toUpperCase())
            .filter(Boolean)
        )
        setServedStates(codes)
      })
      .catch(() => { /* fail-safe: server-side gate catches it */ })
  }, [])

  // Magic-link arrival: if the parent came in via the AI inquiry signup
  // link, prefill what they already typed (parent name, phone, child
  // first+last+DOB) so they don't retype it on this page. Token lives
  // in sessionStorage because FamilySignup stashed it before Cognito
  // redirected us here. Non-fatal if the token is expired/stale — the
  // form just shows blank and the parent fills it in normally.
  useEffect(() => {
    let token = ''
    try { token = sessionStorage.getItem('phc_signup_inquiry_token') || '' } catch {}
    if (!token) return
    getAiInquirySignupPrefill(token).then(pre => {
      if (!pre) return
      setDisplayName(prev => prev || String(pre.parent_name || ''))
      setPhone(prev => prev || String(pre.parent_phone || '').replace(/\D/g, '').slice(0, 10))
      setChildren(prev => {
        if (prev.length === 0) return prev
        const dobIso = pre.child_dob ? String(pre.child_dob).split('T')[0] : ''
        const first = { ...prev[0], first_name: prev[0].first_name || String(pre.child_first_name || ''),
                        last_name: prev[0].last_name || String(pre.child_last_name || ''),
                        date_of_birth: prev[0].date_of_birth || dobIso }
        return [first, ...prev.slice(1)]
      })
    })
  }, [])

  function stateFullName(code: string): string {
    return US_STATES.find(([c]) => c === code)?.[1] ?? code
  }
  function servedStatesPretty(): string {
    const names = [...servedStates].sort().map(stateFullName)
    if (names.length <= 2) return names.join(' and ')
    return names.slice(0, -1).join(', ') + ', and ' + names[names.length - 1]
  }

  const lookupTimers = useRef<Record<number, ReturnType<typeof setTimeout>>>({})

  function updateChildField(i: number, field: keyof ChildEntry, value: string | boolean | number | null) {
    setChildren(prev => prev.map((c, idx) => idx !== i ? c : { ...c, [field]: value } as ChildEntry))

    if (field === 'first_name' || field === 'last_name' || field === 'date_of_birth') {
      const updated = { ...children[i], [field]: value } as ChildEntry
      if (updated.first_name.trim() && updated.last_name.trim() && updated.date_of_birth) {
        clearTimeout(lookupTimers.current[i])
        lookupTimers.current[i] = setTimeout(async () => {
          try {
            const match = await lookupChild(updated.first_name.trim(), updated.last_name.trim(), updated.date_of_birth)
            setChildren(prev => prev.map((c, idx) => idx !== i ? c : { ...c, match: match ?? null, matchDismissed: false, matchConfirmed: false }))
          } catch { /* non-fatal */ }
        }, 600)
      }
    }
  }

  function confirmMatch(i: number) {
    setChildren(prev => prev.map((c, idx) => idx !== i ? c : { ...c, matchConfirmed: true, matchDismissed: false }))
  }
  function dismissMatch(i: number) {
    setChildren(prev => prev.map((c, idx) => idx !== i ? c : { ...c, matchDismissed: true, matchConfirmed: false }))
  }

  async function save() {
    setError('')

    if (!addressLine1.trim() || !city.trim() || !state || !zip) {
      setError('Please enter your full home address (street, city, state, zip).')
      return
    }
    if (zip.length < 5) { setError('Please enter a 5-digit zip code.'); return }

    // Out-of-service-state check — open the friendly modal instead of
    // letting the parent hit a 500 downstream. Only applies when we
    // successfully loaded the served-state list; empty set means
    // fail-open so a flaky /api/practice-zones can't block signups.
    if (servedStates.size > 0 && !servedStates.has(state.toUpperCase())) {
      setOutOfServiceModal({ state: stateFullName(state), servedList: servedStatesPretty() })
      return
    }

    if (children.length === 0) { setError('Please add at least one child.'); return }
    for (let i = 0; i < children.length; i++) {
      const missing = childIsComplete(children[i])
      if (missing) {
        setError(`Child ${i + 1}: ${missing} is required. Every field must be filled in before we can create your account.`)
        // Scroll the parent's viewport to the incomplete child's card so
        // they don't have to hunt for "Child N" in a long form. Sara
        // 2026-09-25.
        try {
          document.getElementById(`family-setup-child-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        } catch { /* not fatal */ }
        return
      }
    }

    // Phone is required. Read from the on-page input FIRST (source of
    // truth — parent can always type or correct it). Fall back to the
    // sessionStorage value if the input is empty (helps parents who
    // navigate directly here without touching the field).
    let sessionPhone = ''
    try { sessionPhone = sessionStorage.getItem('phc_signup_phone') || '' } catch {}
    const digits = (phone || sessionPhone).replace(/\D/g, '')
    if (digits.length !== 10) {
      setError('A 10-digit mobile phone number is required.')
      return
    }

    setSaving(true)

    try {
      await updateMyFamily({
        email:         user!.email ?? null,
        display_name:  displayName || null,
        phone:         digits,
        address_line1: addressLine1.trim(),
        city:          city.trim(),
        state:         state,
        zip:           zip,
        practice_id:   import.meta.env.VITE_PRACTICE_ID || null,
      })
      try { sessionStorage.removeItem('phc_signup_phone') } catch {}
    } catch (e: any) {
      setError('Profile save failed: ' + (e?.message || String(e)))
      setSaving(false)
      return
    }

    let firstChildId: string | null = null
    try {
      const parent = { phone: digits, email: user!.email ?? null, address: addressLine1.trim(), city: city.trim(), state, zip }
      for (const child of children) {
        const created = await createChild(buildChildCreatePayload(child, parent))
        if (firstChildId == null && created?.id) firstChildId = String(created.id)
      }
    } catch (e: any) {
      setError('Child save failed: ' + (e?.message || String(e)))
      setSaving(false)
      return
    }

    // If this signup came in via an AI inquiry magic link, close the
    // loop: tell the server to attach the completed child to the
    // originating inquiry so it flips from Unmatched → Matched in the
    // provider's inbox. Non-fatal — if the link call errors the
    // inquiry stays unmatched and the provider can re-link manually.
    try {
      const token = sessionStorage.getItem('phc_signup_inquiry_token') || ''
      if (token && firstChildId) {
        await linkAiInquiryToChild(token, firstChildId)
      }
      sessionStorage.removeItem('phc_signup_inquiry_token')
    } catch { /* non-fatal */ }

    try {
      await refreshFamily()
      navigate('/family/dashboard')
    } catch (e: any) {
      setError('Refresh failed: ' + (e?.message || String(e)))
      setSaving(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#FAFAF8] flex items-start justify-center p-4 pt-12">
      <div className="w-full max-w-2xl">
        <div className="text-center mb-8">
          <div className="font-display text-2xl font-medium text-[#1A1A2E] mb-1">
            <PracticeLogo />
          </div>
          <p className="text-[13px] text-[#1A1A2E] mt-1">Let's set up your family profile</p>
        </div>

        <div className="bg-white border border-[#E8E8E4] rounded-xl shadow-sm p-7 space-y-5">
          <div>
            <h2 className="font-display text-lg font-medium text-[#1A1A2E] mb-3">Your family</h2>
            <div className="mb-3">
              <Input label="Family display name (optional)"
                placeholder="e.g. The Smith Family, or just your first name"
                value={displayName} onChange={e => setDisplayName(e.target.value)} />
              <p className="text-[11px] text-[#aeaeb2] mt-1">This is just how we'll greet you in the portal.</p>
            </div>
            <div className="mb-3">
              <Input label="Mobile phone *"
                type="tel"
                placeholder="(704) 555-0000"
                value={phone}
                onChange={e => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} />
              <p className="text-[11px] text-[#aeaeb2] mt-1">Providers use this to reach you about appointments and prescriptions. Required.</p>
            </div>
            <div className="space-y-3">
              <Input label="Home street address *" placeholder="123 Main St"
                value={addressLine1} onChange={e => setAddressLine1(e.target.value)} />
              <div className="grid grid-cols-3 gap-3">
                <Input label="City *" placeholder="Charlotte"
                  value={city} onChange={e => setCity(e.target.value)} />
                <div>
                  <label className="text-[11px] font-medium text-[#555] uppercase tracking-wider block mb-1">State *</label>
                  <select value={state} onChange={e => setState(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#E8E8E4] rounded-lg text-[14px] font-sans bg-white">
                    <option value="">Select</option>
                    {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                  </select>
                </div>
                <Input label="Zip *" placeholder="28078" maxLength={5} value={zip} onChange={e => setZip(e.target.value)} />
              </div>
            </div>
          </div>

          <div className="border-t border-[#E8E8E4] pt-5">
            <div className="flex items-center justify-between mb-1">
              <h2 className="font-display text-lg font-medium text-[#1A1A2E]">Children</h2>
              <button onClick={() => setChildren(prev => [
                // Inherit family-wide fields (pharmacy, PCP, insurance) from
                // the previous sibling in this same signup session so the
                // parent doesn't retype what they just entered above.
                ...prev,
                prev.length > 0 ? emptyChildInheritingFrom(prev[prev.length - 1]) : emptyChild(),
              ])}
                className="flex items-center gap-1.5 text-[12px] text-[#7F77DD] font-medium hover:underline">
                <Plus size={13} /> Add another
              </button>
            </div>
            <p className="text-[12px] text-[#1A1A2E] mb-4">
              We need a complete profile for each child — allergies, medications, insurance, and everything on the intake form.
              This lets us prescribe medications, order labs, and file insurance claims from your very first visit.
            </p>

            <div className="space-y-6">
              {children.map((child, i) => (
                // The wrapping id lets save() scroll the parent to the
                // specific child card whose form is incomplete, so they
                // don't have to hunt for "Child 3" on a long page.
                // Sara 2026-09-25.
                <div key={i} id={`family-setup-child-${i}`}>
                  <ChildIntakeForm
                    index={i}
                    child={child}
                    removable={children.length > 1}
                    uploadCard={(f, s) => familyUploadInsuranceCard(user?.id || user?.email || 'unknown', f, s)}
                    searchPharmacies={familySearchPharmacies}
                    defaultZip={zip}
                    defaultState={state}
                    onField={(k, v) => updateChildField(i, k, v)}
                    onRemove={() => setChildren(prev => prev.filter((_, idx) => idx !== i))}
                    onConfirmMatch={() => confirmMatch(i)}
                    onDismissMatch={() => dismissMatch(i)}
                  />
                </div>
              ))}
            </div>
          </div>

          {error && <div className="p-3 rounded-lg bg-[#FCEBEB] text-[13px] text-[#791F1F]">{error}</div>}

          <Button className="w-full !py-2.5" loading={saving} onClick={save}>Save and continue</Button>
          <p className="text-[11px] text-[#1A1A2E] text-center">
            Nothing is saved until every field is complete. If any field is missing we'll tell you which one — we never create a half-empty chart.
          </p>
        </div>
        <AuthHelpFooter />
      </div>

      {outOfServiceModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setOutOfServiceModal(null)}>
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl"
            onClick={e => e.stopPropagation()}>
            <h3 className="font-display text-lg font-medium text-[#1A1A2E] mb-2">
              We're not in {outOfServiceModal.state} yet
            </h3>
            <p className="text-[13px] text-[#1A1A2E] leading-relaxed">
              Thanks so much for your interest! We currently provide in-home visits in {outOfServiceModal.servedList} only.
              We'll let you know as soon as we expand to {outOfServiceModal.state}.
            </p>
            <p className="text-[12px] text-[#aeaeb2] mt-3 leading-relaxed">
              If you entered the wrong state, close this and update it.
            </p>
            <button onClick={() => setOutOfServiceModal(null)}
              className="w-full mt-5 py-2.5 bg-[#7F77DD] text-white rounded-xl text-[13px] font-semibold hover:bg-[#6C64C8] transition-colors">
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
