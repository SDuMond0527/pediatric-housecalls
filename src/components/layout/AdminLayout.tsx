import { Outlet, useNavigate, NavLink, useLocation } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { CalendarDays, Radio, Users, Settings, LogOut, Clock, BarChart2, FileBarChart, Receipt, Building2, Stethoscope, CalendarClock, Menu, X, ShieldCheck, FileText, BookOpen, DollarSign, Ban, Library, GraduationCap, CreditCard, Megaphone, Inbox, Gem, Sliders, Bot, Link as LinkIcon, PhoneCall, FlaskConical, Sparkles, Package } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { useSettings } from '../../contexts/PracticeSettingsContext'
import type { PracticeSettings } from '../../lib/practiceSettings'
import { DemoBanner } from '../DemoBanner'
import { DEMO_MODE, PRACTICE_NAME } from '../../lib/practice'
import { getEraCount, getPendingWriteOffCount, getEligibilityFailCount, getResultsCounts } from '../../lib/api'
import { dailyAffirmation } from '../../lib/affirmations'
import { GlobalPatientSearch } from '../GlobalPatientSearch'
import { ProviderReplyBell } from '../ProviderReplyBell'

type NavItem = {
  to: string
  icon: typeof CalendarDays
  label: string
  eraBadge?: boolean
  eligibilityFailBadge?: boolean
  supplyBadge?: boolean
  aiInboxBadge?: boolean
  flag?: keyof PracticeSettings
}

const NAV: NavItem[] = [
  { to: '/admin/analytics',  icon: BarChart2,     label: 'Analytics' },
  { to: '/admin/reports',    icon: FileBarChart,  label: 'Reports' },
  { to: '/admin/ask-reports',icon: Sparkles,      label: 'Ask reports' },
  { to: '/admin/financial-reports', icon: DollarSign, label: 'Financial' },
  { to: '/admin/reports-schedule',  icon: FileBarChart, label: "Bookkeeping to-do's" },
  { to: '/admin/schedule',   icon: CalendarDays,  label: 'Schedule' },
  { to: '/admin/waitlist',   icon: Clock,         label: 'Waitlist',       flag: 'uses_waitlist' },
  { to: '/admin/referrals',  icon: Inbox,         label: 'Referral inbox', flag: 'uses_booking_requests' },
  { to: '/admin/agencies',   icon: Building2,     label: 'Referral partners', flag: 'uses_referral_partners' },
  { to: '/admin/broadcasts', icon: Radio,         label: 'Broadcasts',     flag: 'uses_broadcasts' },
  { to: '/admin/ai-inbox',   icon: Inbox,         label: 'AI inbox', aiInboxBadge: true },
  { to: '/admin/marketing',  icon: Megaphone,     label: 'Marketing' },
  { to: '/admin/claims',      icon: Receipt,       label: 'Claims', eraBadge: true, flag: 'accepts_insurance' },
  { to: '/admin/eligibility-fails', icon: ShieldCheck, label: 'Eligibility fails', eligibilityFailBadge: true, flag: 'accepts_insurance' },
  // Billing agent nav entry moved into the super-admin-only block below
  // so Andrea / Pam don't see it before Sara talks to them. Sara 2026-11-09.
  { to: '/admin/convenience-fees', icon: CreditCard, label: 'Convenience Fees', flag: 'uses_convenience_fees' },
  { to: '/admin/statements',  icon: FileText,      label: 'Statements',     flag: 'uses_self_pay_statements' },
  { to: '/admin/callbacks',          icon: PhoneCall,    label: 'Patient callbacks',  flag: 'uses_results_module' },
  { to: '/admin/diagnosis-library',  icon: FlaskConical, label: 'Diagnosis library',  flag: 'uses_results_module' },
  { to: '/admin/fee-schedule',       icon: DollarSign,   label: 'Fee schedule' },
  { to: '/admin/supply-orders',      icon: Package,      label: 'Supply orders', supplyBadge: true, flag: 'uses_supply_orders' },
  { to: '/admin/patients',   icon: Stethoscope,   label: 'Patients' },
  { to: '/admin/providers',     icon: Users,         label: 'Providers' },
  { to: '/admin/availability',  icon: CalendarClock, label: 'Availability' },
  { to: '/admin/settings',      icon: Settings,      label: 'Settings' },
  { to: '/admin/stud-options',  icon: Gem,           label: 'Stud options', flag: 'uses_ear_piercing' },
  { to: '/admin/pcps',          icon: BookOpen,      label: 'PCP Directory' },
  { to: '/admin/specialists',   icon: Building2,     label: 'Specialists', flag: 'uses_specialist_directory' },
  { to: '/admin/handbook',      icon: Library,       label: 'All things PHC', flag: 'uses_handbook' },
  { to: '/admin/school-notes',  icon: GraduationCap, label: 'School notes' },
  { to: '/admin/audit-log',     icon: ShieldCheck,   label: 'Audit Log', flag: 'accepts_insurance' },
]

function SidebarContent({ provider, signOut, eraCount, pendingWriteOffCount, eligibilityFailCount, supplyPendingCount, aiInboxCount, onNav }: { provider: any; signOut: () => void; eraCount: number; pendingWriteOffCount: number; eligibilityFailCount: number; supplyPendingCount: number; aiInboxCount: number; onNav?: () => void }) {
  const navigate = useNavigate()
  const { settings } = useSettings()
  const soloPractice = (provider?.practice_provider_count ?? 2) <= 1
  // Non-admin clinicians (MDs / PNPs) can land here via the AI inbox
  // route allowlist. They should ONLY see the handful of items they're
  // authorized for — not the full admin menu. Sara 2026-12-09.
  const isActualAdmin = !!(provider?.is_admin || provider?.is_super_admin)
  const NON_ADMIN_VISIBLE = new Set(['/admin/ai-inbox'])
  const visibleNav = NAV.filter(item => !item.flag || settings[item.flag]).filter(item => {
    // Hide the admin Availability nav for solo practices — redundant
    // with the provider's own /availability page since there's only
    // one provider to pick from anyway. Sara 2026-11-15.
    if (item.to === '/admin/availability' && soloPractice) return false
    // Non-admins: hide everything except the explicit allowlist.
    if (!isActualAdmin && !NON_ADMIN_VISIBLE.has(item.to)) return false
    return true
  })
  return (
    <aside className="w-[220px] h-screen bg-[#1A1A2E] flex flex-col">
      <div className="px-5 py-5 border-b border-white/8 flex items-center justify-between">
        <div>
          <div className="font-display text-base font-medium text-white leading-snug">{provider?.practice_name || PRACTICE_NAME}</div>
          <div className="text-[11px] text-white/40 mt-0.5">{isActualAdmin ? 'Admin portal' : 'Provider portal'}</div>
        </div>
        {onNav && (
          <button onClick={onNav} className="text-white/40 hover:text-white md:hidden">
            <X size={18} />
          </button>
        )}
      </div>

      <div className="px-5 py-4 border-b border-white/8 flex items-center gap-2.5">
        <div className="w-9 h-9 rounded-full bg-[#F1EFE8] flex items-center justify-center text-[11px] font-medium text-[#888780] flex-shrink-0">
          {provider?.initials || 'A'}
        </div>
        <div>
          <div className="text-[13px] font-medium text-white">{provider?.name || 'Admin'}</div>
          <div className="text-[11px] text-white/40 mt-0.5">Administrator</div>
        </div>
      </div>

      <nav className="flex-1 py-3 space-y-0.5 overflow-y-auto">
        {visibleNav.map(({ to, icon: Icon, label, eraBadge, eligibilityFailBadge, supplyBadge, aiInboxBadge }) => (
          <NavLink key={to} to={to} onClick={onNav}
            className={({ isActive }) =>
              `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
              ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
            }>
            <Icon size={16} className="opacity-70" />
            {label}
            {eraBadge && eraCount > 0 && (
              <span className="ml-auto bg-[#1D9E75] text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full">
                {eraCount}
              </span>
            )}
            {eligibilityFailBadge && eligibilityFailCount > 0 && (
              <span className="ml-auto bg-[#DC2626] text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full">
                {eligibilityFailCount}
              </span>
            )}
            {supplyBadge && supplyPendingCount > 0 && (
              <span className="ml-auto bg-[#DC2626] text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full">
                {supplyPendingCount}
              </span>
            )}
            {aiInboxBadge && aiInboxCount > 0 && (
              <span className="ml-auto bg-[#DC2626] text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full">
                {aiInboxCount}
              </span>
            )}
          </NavLink>
        ))}
        {provider?.is_super_admin && (
          <>
            <div className="mx-5 my-2 border-t border-white/10" />
            <NavLink to="/admin/billing-agent" onClick={onNav}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
                ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
              }>
              <Bot size={16} className="opacity-70" />
              Billing agent
            </NavLink>
            <NavLink to="/admin/ncci-preview" onClick={onNav}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
                ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
              }>
              <ShieldCheck size={16} className="opacity-70" />
              NCCI modal preview
            </NavLink>
            <NavLink to="/admin/unmatched-eras" onClick={onNav}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
                ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
              }>
              <LinkIcon size={16} className="opacity-70" />
              Unmatched ERAs
            </NavLink>
            <NavLink to="/admin/pending-write-offs" onClick={onNav}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
                ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
              }>
              <Ban size={16} className="opacity-70" />
              Pending write-offs
              {pendingWriteOffCount > 0 && (
                <span className="ml-auto bg-[#EF4444] text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full">
                  {pendingWriteOffCount}
                </span>
              )}
            </NavLink>
            <NavLink to="/admin/provision" onClick={onNav}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
                ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
              }>
              <Building2 size={16} className="opacity-70" />
              Practices
            </NavLink>
            <NavLink to="/admin/practice-settings" onClick={onNav}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-5 py-2.5 text-[13px] font-medium transition-all border-l-3 border-transparent
                ${isActive ? 'bg-[#7F77DD]/15 text-white border-l-[#7F77DD]' : 'text-white/55 hover:bg-white/5 hover:text-white/85'}`
              }>
              <Sliders size={16} className="opacity-70" />
              Practice Settings
            </NavLink>
          </>
        )}
      </nav>

      <div className="px-5 py-4 border-t border-white/8">
        {/* Shortcut back to the clinician home screen — shown for any
            provider who is ALSO a clinician (admin+MD like Sara, plus
            non-admin MDs/PNPs who landed here via the AI inbox). */}
        {(provider?.role === 'MD' || provider?.role === 'PNP') && (
          <button onClick={() => { navigate('/today'); onNav?.() }}
            className="w-full flex items-center justify-center gap-2 text-[12px] text-[#1D9E75]/80 hover:text-[#1D9E75] py-1.5 rounded-lg border border-[#1D9E75]/20 hover:bg-[#1D9E75]/10 transition-all mb-2">
            <CalendarDays size={13} /> My provider schedule
          </button>
        )}
        <button onClick={signOut}
          className="w-full flex items-center justify-center gap-2 text-[12px] text-white/40 hover:text-white/70 py-1.5 rounded-lg border border-white/10 hover:bg-white/5 transition-all">
          <LogOut size={13} /> Sign out
        </button>
      </div>
    </aside>
  )
}

function greetingFor(): string {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

// Prefer an explicit greeting_name the provider set (Option C per
// Sara 2026-11-15 after Sarah Cash's "Good morning, Cash,!" bug).
// Falls back to parsing provider.name: strip comma-suffixed
// credentials ("Sarah Cash, MD" → "Sarah Cash") so the old
// slice(-2)[0] convention still picks the first name correctly
// for formats like "Dr. Sara DuMond" AND "Sarah Cash, MD".
function greetingNameFor(provider: any): string {
  if (provider?.greeting_name && String(provider.greeting_name).trim()) {
    return String(provider.greeting_name).trim()
  }
  const raw = String(provider?.name ?? 'friend')
    .replace(/,\s*(MD|DO|NP|PA|RN|PhD|DNP|DMD|DDS|LCSW|MBA)\.?$/i, '')
    .trim()
  return raw.split(/\s+/).slice(-2)[0] ?? 'friend'
}

export function AdminLayout() {
  const { user, provider, loading, signOut } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [eraCount, setEraCount] = useState(0)
  const [pendingWriteOffCount, setPendingWriteOffCount] = useState(0)
  const [eligibilityFailCount, setEligibilityFailCount] = useState(0)
  const [supplyPendingCount, setSupplyPendingCount] = useState(0)
  const [aiInboxCount, setAiInboxCount] = useState(0)

  useEffect(() => {
    if (loading) return
    if (!user) { navigate('/login'); return }
    // Non-admins must not see /admin/* surfaces. The sidebar's "Switch
    // to admin view" button is already is_admin-gated, but browser
    // history, bookmarks, or a shared URL can still drop a regular
    // provider onto an admin route. Bounce them to the provider
    // homepage instead of silently rendering admin-only data.
    // Sara 2026-12-08 — Dr. Daly reported seeing admin stuff on login.
    //
    // Exception: a few /admin/* routes are intentionally open to every
    // role on the inbox allowlist (MDs/PNPs/admins), not just admins.
    // The AI inbox is one — it's a clinical triage surface that happens
    // to live under /admin/ for layout reuse, and non-admin clinicians
    // MUST be able to reach it or they can never respond to a parent's
    // inquiry. Sara 2026-12-09 — regression from the admin gate.
    const NON_ADMIN_ALLOWED = ['/admin/ai-inbox']
    const path = location.pathname
    const isNonAdminAllowed = NON_ADMIN_ALLOWED.some(p => path === p || path.startsWith(p + '/'))
    if (provider && !(provider as any).is_admin && !(provider as any).is_super_admin && !isNonAdminAllowed) {
      navigate('/today', { replace: true })
    }
  }, [user, provider, loading, location.pathname])

  useEffect(() => {
    if (!user) return
    const refresh = () => {
      getEraCount().then(d => setEraCount(d?.count ?? 0)).catch(() => {})
      getPendingWriteOffCount().then(d => setPendingWriteOffCount(d?.count ?? 0)).catch(() => {})
      getEligibilityFailCount().then(d => setEligibilityFailCount(d?.count ?? 0)).catch(() => {})
      getResultsCounts().then(d => {
        setSupplyPendingCount(d?.supply_requests_pending ?? 0)
        setAiInboxCount(d?.ai_inbox_open ?? 0)
      }).catch(() => {})
    }
    refresh()
    const interval = setInterval(refresh, 60000)
    // AdminClaims dispatches this after every mutation so the sidebar
    // badge updates in the same tick instead of after the 60s poll.
    // Andrea 2026-09-30 flagged the stale count.
    const onClaimsChanged = () => refresh()
    window.addEventListener('claims:changed', onClaimsChanged)
    // Same pattern for AI inbox mutations (claim / unclaim / resolve /
    // send-signup-link). Sara 2026-12-09 — she doesn't want providers
    // refreshing the page to watch the badge go down.
    const onAiInboxChanged = () => refresh()
    window.addEventListener('ai-inbox:changed', onAiInboxChanged)
    return () => {
      clearInterval(interval)
      window.removeEventListener('claims:changed', onClaimsChanged)
      window.removeEventListener('ai-inbox:changed', onAiInboxChanged)
    }
  }, [user])

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center bg-[#FAFAF8]">
      <div className="font-display text-lg text-[#1A1A2E]/40">Loading...</div>
    </div>
  )

  return (
    <div className="min-h-screen bg-[#FAFAF8]">
      {/* Desktop sidebar */}
      <div className="hidden md:fixed md:left-0 md:top-0 md:block md:z-40">
        <SidebarContent provider={provider} signOut={signOut} eraCount={eraCount} pendingWriteOffCount={pendingWriteOffCount} eligibilityFailCount={eligibilityFailCount} supplyPendingCount={supplyPendingCount} aiInboxCount={aiInboxCount}/>
      </div>

      {/* Mobile overlay sidebar */}
      {sidebarOpen && (
        <div className="md:hidden fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/40" onClick={() => setSidebarOpen(false)} />
          <div className="relative">
            <SidebarContent provider={provider} signOut={signOut} eraCount={eraCount} pendingWriteOffCount={pendingWriteOffCount} eligibilityFailCount={eligibilityFailCount} supplyPendingCount={supplyPendingCount} aiInboxCount={aiInboxCount} onNav={() => setSidebarOpen(false)} />
          </div>
        </div>
      )}

      <div className="md:ml-[220px]">
        {DEMO_MODE && <DemoBanner />}
        {/* Mobile header */}
        <div className="md:hidden flex items-center gap-3 px-4 h-14 bg-[#1A1A2E] border-b border-white/10">
          <button onClick={() => setSidebarOpen(true)} className="p-2 rounded-lg hover:bg-white/10">
            <Menu size={18} className="text-white" />
          </button>
          <span className="font-display font-medium text-white">{provider?.practice_name || PRACTICE_NAME}</span>
        </div>
        {/* Greeting bar — visible above every admin page. Mirrors the
            Today page's header so admins get the same warm welcome as
            providers. */}
        {provider && (
          <div className="bg-white border-b border-[#E8E8E4] px-6 md:px-8 py-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-display text-[18px] font-medium text-[#1A1A2E] truncate">
                {greetingFor()}, {greetingNameFor(provider)}!
              </div>
              <div className="text-[12px] text-[#7F77DD] mt-0.5 font-medium truncate">
                {dailyAffirmation()}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <ProviderReplyBell />
              <div className="hidden sm:block w-full max-w-xs">
                <GlobalPatientSearch />
              </div>
            </div>
          </div>
        )}
        <Outlet />
      </div>
    </div>
  )
}
