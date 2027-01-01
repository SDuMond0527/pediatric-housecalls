import { useState, useEffect } from 'react'
import { LayoutDashboard, AlertCircle } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import { getOutreachScorecard } from '../../lib/api'

const MARKETS = ['Charlotte','Raleigh','Leesburg/NOVA','Greenville (SC)','Charleston (SC)','Winston-Salem','Greensboro'] as const

const STATUS_COLORS: Record<string, string> = {
  not_contacted: 'bg-[#F1EFE8] text-[#888]',
  visited: 'bg-[#EEF1F8] text-[#31447A]',
  interested: 'bg-[#FEF3C7] text-[#92400E]',
  referring: 'bg-[#E1F5EE] text-[#085041]',
}
const STATUS_LABELS: Record<string, string> = {
  not_contacted: 'Not contacted', visited: 'Visited', interested: 'Interested', referring: 'Referring',
}
const REASON_LABELS: Record<string, string> = {
  no_clinician: 'No clinician', outside_service_area: 'Outside area',
  under_weight_minimum: 'Under weight min', other: 'Other',
}

function isOverdue(d: string | null) { return !!d && new Date(d) < new Date(new Date().toDateString()) }

// Default to current quarter
function defaultFrom() {
  const now = new Date()
  const q = Math.floor(now.getMonth() / 3)
  return new Date(now.getFullYear(), q * 3, 1).toISOString().slice(0, 10)
}
function defaultTo() { return new Date().toISOString().slice(0, 10) }

export function AdminOutreachScorecard() {
  const { provider } = useAuth()
  const navigate = useNavigate()
  const isAdmin = !!(provider?.is_admin || provider?.is_super_admin)

  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(defaultTo)
  const [market, setMarket] = useState('')
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    const params: Record<string, string> = { from, to }
    if (market) params.market = market
    getOutreachScorecard(params)
      .then(setData)
      .catch(console.error)
      .finally(() => setLoading(false))
  }, [from, to, market])

  const overdueAccounts = (data?.accounts ?? []).filter((a: any) => isOverdue(a.next_step_date))
  const onTimeAccounts  = (data?.accounts ?? []).filter((a: any) => !isOverdue(a.next_step_date))

  return (
    <div className="p-5 md:p-8 max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-2.5 mb-6">
        <LayoutDashboard size={22} className="text-[#7F77DD]" />
        <h1 className="text-[22px] font-semibold text-[#1A1A2E]">Outreach scorecard</h1>
      </div>

      {/* Filters */}
      <div className="flex gap-2 flex-wrap mb-6">
        <div className="flex items-center gap-1.5">
          <label className="text-[12px] text-[#888]">From</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            className="border border-[#E8E8E4] rounded-lg px-3 py-2 text-[13px] text-[#1A1A2E]" />
        </div>
        <div className="flex items-center gap-1.5">
          <label className="text-[12px] text-[#888]">To</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)}
            className="border border-[#E8E8E4] rounded-lg px-3 py-2 text-[13px] text-[#1A1A2E]" />
        </div>
        <select value={market} onChange={e => setMarket(e.target.value)}
          className="border border-[#E8E8E4] rounded-lg px-3 py-2 text-[13px] text-[#1A1A2E] bg-white">
          <option value="">All markets</option>
          {MARKETS.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>

      {loading ? (
        <div className="text-center py-16 text-[#888] text-[14px]">Loading…</div>
      ) : !data ? null : (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
            <div className="bg-white border border-[#E8E8E4] rounded-xl p-4">
              <div className="text-[28px] font-bold text-[#1A1A2E]">{data.accounts_visited}</div>
              <div className="text-[12px] text-[#888] mt-0.5 leading-snug">Accounts with activity</div>
            </div>
            <div className="bg-white border border-[#E8E8E4] rounded-xl p-4">
              <div className="text-[28px] font-bold text-[#085041]">{data.accounts_referring}</div>
              <div className="text-[12px] text-[#888] mt-0.5 leading-snug">Accounts that referred</div>
            </div>
            <div className="bg-white border border-[#E8E8E4] rounded-xl p-4">
              <div className="text-[28px] font-bold text-[#7F77DD]">{data.referred_visits}</div>
              <div className="text-[12px] text-[#888] mt-0.5 leading-snug">Completed referred visits</div>
            </div>
            <div className="bg-white border border-[#E8E8E4] rounded-xl p-4">
              <div className="text-[28px] font-bold text-[#DC2626]">{data.turned_away_total}</div>
              <div className="text-[12px] text-[#888] mt-0.5 leading-snug">Requests turned away</div>
            </div>
          </div>

          {/* Turned-away breakdown */}
          {data.turned_away_total > 0 && (
            <div className="bg-white border border-[#E8E8E4] rounded-xl p-4 mb-6">
              <h2 className="text-[14px] font-semibold text-[#1A1A2E] mb-3">Turned away by reason</h2>
              <div className="flex flex-wrap gap-2">
                {(data.turned_away_by_reason ?? []).map((r: any) => (
                  <div key={r.reason} className="bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2 text-[13px]">
                    <span className="font-medium text-[#DC2626]">{r.count}</span>
                    <span className="text-[#888] ml-1.5">{REASON_LABELS[r.reason] ?? r.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Overdue accounts */}
          {overdueAccounts.length > 0 && (
            <div className="mb-4">
              <div className="flex items-center gap-1.5 mb-2">
                <AlertCircle size={14} className="text-[#DC2626]" />
                <h2 className="text-[14px] font-semibold text-[#DC2626]">Follow-up overdue ({overdueAccounts.length})</h2>
              </div>
              <div className="space-y-1.5">
                {overdueAccounts.map((a: any) => (
                  <AccountRow key={a.id} account={a} onClick={() => navigate(`/admin/outreach/${a.id}`)} isAdmin={isAdmin} />
                ))}
              </div>
            </div>
          )}

          {/* All accounts table */}
          <div>
            <h2 className="text-[14px] font-semibold text-[#1A1A2E] mb-2">
              All accounts {onTimeAccounts.length > 0 && <span className="font-normal text-[#888]">({onTimeAccounts.length})</span>}
            </h2>
            {onTimeAccounts.length === 0 ? (
              <div className="text-center py-8 text-[#888] text-[13px]">No accounts in this period.</div>
            ) : (
              <div className="space-y-1.5">
                {onTimeAccounts.map((a: any) => (
                  <AccountRow key={a.id} account={a} onClick={() => navigate(`/admin/outreach/${a.id}`)} isAdmin={isAdmin} />
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function AccountRow({ account: a, onClick, isAdmin }: { account: any; onClick: () => void; isAdmin: boolean }) {
  return (
    <button onClick={onClick}
      className="w-full bg-white border border-[#E8E8E4] rounded-xl px-4 py-3 text-left hover:border-[#7F77DD]/40 transition-colors flex items-center gap-3">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[14px] font-medium text-[#1A1A2E]">{a.name}</span>
          <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${STATUS_COLORS[a.status]}`}>
            {STATUS_LABELS[a.status]}
          </span>
          {a.referred_visit_count > 0 && (
            <span className="text-[11px] font-medium text-[#085041]">{a.referred_visit_count} referred</span>
          )}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0 mt-0.5 text-[12px] text-[#888]">
          {a.market && <span>{a.market}</span>}
          {isAdmin && a.owner_name && <span>{a.owner_name}</span>}
          {a.last_activity_date && <span>Last: {new Date(a.last_activity_date).toLocaleDateString()}</span>}
          {a.next_step_date && (
            <span className={isOverdue(a.next_step_date) ? 'text-[#DC2626] font-medium' : ''}>
              Next: {new Date(a.next_step_date).toLocaleDateString()}
            </span>
          )}
        </div>
      </div>
    </button>
  )
}
