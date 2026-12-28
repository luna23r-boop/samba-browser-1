import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import {
  DEFAULT_SELLER_SETTINGS,
  READ_MINUTES,
  SELLER_MARKETS,
  officeBlocked,
  type SellerPageKind,
  type SellerSettings,
  type SellerSnapshot
} from '@shared/sellers'
import type { IpcResult } from '@shared/ipc'

// 새 알림이 뜰 때 짧은 소리. 소리 파일 없이 웹오디오로 낸다(취소·반품은 두 음, 새 주문은 한 음)
/** 읽기 주기 선택 목록(분). READ_MINUTES 범위 안에서만 보여 준다 */
const READ_MINUTES_OPTIONS = [10, 15, 20, 30, 45, 60].filter(
  (m) => m >= READ_MINUTES.min && m <= READ_MINUTES.max
)

function chime(kind: 'order' | 'claim'): void {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const notes = kind === 'claim' ? [880, 660] : [660]
    notes.forEach((f, i) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = f
      const t = ctx.currentTime + i * 0.18
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(0.2, t + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16)
      o.connect(g).connect(ctx.destination)
      o.start(t)
      o.stop(t + 0.18)
    })
    setTimeout(() => void ctx.close().catch(() => undefined), 800)
  } catch {
    // 소리를 못 내도 화면 알림은 그대로 뜬다
  }
}

// 판매처 전용 브라우저에만 있는 기능(삼바브라우저에서는 undefined)
const importMesibe = (): (() => Promise<IpcResult<SellerSnapshot>>) | undefined =>
  (
    window.samba.sellers as unknown as {
      importMesibe?: () => Promise<IpcResult<SellerSnapshot>>
    }
  ).importMesibe

const STATE_TEXT = {
  never: '아직 안 읽음',
  ok: '읽음',
  login: '로그인 필요',
  blocked: '접속 차단 — 오늘은 안 읽음',
  no_table: '주문 표를 못 찾음',
  error: '읽기 실패'
} as const

const LOGIN_TEXT = {
  unknown: '로그인 확인 전',
  in: '로그인 유지 중',
  out: '로그인 필요',
  blocked: '접속 차단 — 오늘은 멈춤',
  error: '로그인 확인 실패',
  off: '자동 유지 안 함'
} as const

// 왼쪽 목록을 로그인 여부로 나눈다. 급한 것(로그인 안 됨)이 아니라 쓸 수 있는 것부터 보인다
const LOGIN_GROUPS = [
  { title: '로그인됨', states: ['in'], head: 'text-green-400', dot: 'bg-green-500' },
  { title: '로그인 안 됨', states: ['out', 'blocked'], head: 'text-red-400', dot: 'bg-red-500' },
  {
    title: '확인 안 됨',
    states: ['unknown', 'error', 'off'],
    head: 'text-neutral-400',
    dot: 'bg-neutral-500'
  }
]

const btn =
  'rounded border border-neutral-700 px-2 py-1 text-[12px] text-neutral-200 hover:bg-neutral-800 disabled:opacity-40'
const field =
  'rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-[12px] text-neutral-100'

// 판매처 — 계정별 분리 로그인 화면과 주문·취소·반품 목록. 화면은 메인의 네이티브 뷰가 올라온다
export function SellersPage(): React.JSX.Element {
  const [snap, setSnap] = useState<SellerSnapshot>({ accounts: [], alerts: [] })
  const [sel, setSel] = useState('')
  const [tab, setTab] = useState<'site' | 'orders'>('site')
  const [market, setMarket] = useState<string>(SELLER_MARKETS[0].key)
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const account = snap.accounts.find((a) => a.id === sel)
  const settings: SellerSettings = snap.settings ?? DEFAULT_SELLER_SETTINGS
  // 새 알림이 늘어날 때만 소리를 낸다(첫 화면에서는 울리지 않게 기준을 둔다)
  const lastAlert = useRef<string | null>(null)
  const ready = useRef(false)

  const api = window.samba.sellers as unknown as {
    setSetting?: (
      k: keyof SellerSettings,
      v: SellerSettings[keyof SellerSettings]
    ) => Promise<IpcResult<SellerSnapshot>>
    exportOrders?: (
      id: string,
      kind: SellerPageKind
    ) => Promise<IpcResult<{ saved: boolean; path?: string }>>
    logout?: (id: string) => Promise<IpcResult<SellerSnapshot>>
  }

  const run = async (job: Promise<IpcResult<SellerSnapshot>>): Promise<void> => {
    setBusy(true)
    const r = await job
    setBusy(false)
    if (r.ok) {
      setSnap(r.data)
      setError('')
    } else setError(r.error)
  }

  useEffect(() => {
    const off = window.samba.sellers.onUpdated(setSnap)
    void run(window.samba.sellers.list())
    return off
  }, [])

  const doExport = async (id: string, kind: SellerPageKind): Promise<void> => {
    if (!api.exportOrders) return
    const r = await api.exportOrders(id, kind)
    if (!r.ok) setError(r.error)
    else setError(r.data.saved ? '' : error)
  }

  useEffect(() => setUrl(account?.homeUrl ?? ''), [account?.id, account?.homeUrl])

  // 새 알림(취소·반품/새 주문)이 뜨면 소리를 낸다. 가장 최근 알림이 바뀐 것만 본다
  useEffect(() => {
    const top = snap.alerts[0]
    if (!ready.current) {
      ready.current = true
      lastAlert.current = top?.id ?? null
      return
    }
    if (top && top.id !== lastAlert.current) {
      lastAlert.current = top.id
      if (settings.sound) chime(top.kind === 'order' ? 'order' : 'claim')
    }
  }, [snap.alerts, settings.sound])

  useEffect(() => {
    const el = area.current
    if (!el || !sel || tab !== 'site') return
    const send = (): void => {
      const r = el.getBoundingClientRect()
      void window.samba.sellers.show(sel, { x: r.x, y: r.y, width: r.width, height: r.height })
    }
    send()
    const ro = new ResizeObserver(send)
    ro.observe(el)
    window.addEventListener('resize', send)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', send)
      void window.samba.sellers.hide()
    }
  }, [sel, tab])

  const open = snap.alerts.filter((a) => !a.done)
  const name = (id: string): string => snap.accounts.find((a) => a.id === id)?.label ?? ''
  const count = (values: string[]): [string, number][] =>
    Object.entries(
      values.reduce<Record<string, number>>((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {})
    )

  return (
    <div className="flex h-full min-w-0 flex-col bg-neutral-950 text-neutral-100">
      <div className="border-b border-neutral-800 px-4 py-3 [-webkit-app-region:drag]">
        <div className="text-[16px] font-semibold">판매처</div>
        <div className="text-[12px] text-neutral-400">
          소싱처 브라우저와 로그인이 분리돼 있어요. 한 번 로그인하면 10분마다 접속해 로그인을
          유지해요.
        </div>
      </div>
      {open.length > 0 && (
        <div className="max-h-40 shrink-0 overflow-auto border-b border-red-900 bg-red-950/60 px-4 py-2">
          <div className="text-[13px] font-semibold text-red-300">새 알림 {open.length}건</div>
          {open.map((a) => (
            <div key={a.id} className="flex items-center gap-3 py-0.5 text-[12px]">
              <span>{name(a.accountId)}</span>
              <span className="text-red-300">{a.claim || '새 주문'}</span>
              <span>{a.orderNo}</span>
              <span className="text-neutral-400">{a.status}</span>
              <span className="text-neutral-500">{new Date(a.at).toLocaleString('ko-KR')}</span>
              <button className={btn} onClick={() => void run(window.samba.sellers.done(a.id))}>
                확인
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <div className="flex w-56 shrink-0 flex-col gap-2 border-r border-neutral-800 p-2">
          {importMesibe() && (
            <>
              <button
                className={`${btn} border-green-700`}
                disabled={busy}
                onClick={() => void run(importMesibe()!())}
              >
                메시브 계정 불러오기
              </button>
              <div className="rounded border border-neutral-800 p-2 text-[11px] leading-5 text-neutral-400">
                <div>
                  계정 {snap.accounts.length}개 · 로그인됨{' '}
                  {snap.accounts.filter((a) => a.login === 'in').length}개
                </div>
                {(() => {
                  const have = new Set(snap.accounts.map((a) => a.market))
                  const miss = SELLER_MARKETS.filter((m) => !have.has(m.key))
                  return miss.length ? (
                    <div className="text-amber-400">
                      아직 없는 판매처: {miss.map((m) => m.name).join(', ')}
                    </div>
                  ) : (
                    <div className="text-green-500">모든 판매처가 들어와 있어요</div>
                  )
                })()}
              </div>
            </>
          )}
          <select className={field} value={market} onChange={(e) => setMarket(e.target.value)}>
            {SELLER_MARKETS.filter((m) => !officeBlocked(m.key)).map((m) => (
              <option key={m.key} value={m.key}>
                {m.name}
              </option>
            ))}
          </select>
          <input
            className={field}
            placeholder="계정 이름(선택)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <button
            className={btn}
            onClick={() => {
              void run(window.samba.sellers.add(market, label))
              setLabel('')
            }}
          >
            계정 추가
          </button>
          <div className="min-h-0 flex-1 overflow-auto">
            {LOGIN_GROUPS.map((g) => {
              const list = snap.accounts.filter((a) => g.states.includes(a.login ?? 'unknown'))
              if (!list.length) return null
              return (
                <div key={g.title} className="mb-3">
                  <div className={`px-2 py-1 text-[12px] font-semibold ${g.head}`}>
                    {g.title} {list.length}
                  </div>
                  {list.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => setSel(a.id)}
                      className={`flex w-full gap-2 rounded px-2 py-1.5 text-left text-[13px] ${a.id === sel ? 'bg-neutral-800' : 'hover:bg-neutral-900'}`}
                    >
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${g.dot}`} />
                      <span className="min-w-0">
                        {a.label}
                        <span className={`block text-[11px] ${g.head}`}>
                          {a.login === 'unknown'
                            ? '접속은 이어 주는 중 · 화면에서 확인'
                            : LOGIN_TEXT[a.login ?? 'unknown']}
                          {a.loginAt &&
                            ` · ${new Date(a.loginAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )
            })}
          </div>
          {api.setSetting && (
            <div className="rounded border border-neutral-800 p-2 text-[12px] text-neutral-300">
              <label className="flex items-center gap-2 py-0.5">
                <input
                  type="checkbox"
                  checked={settings.sound}
                  onChange={(e) => void run(api.setSetting!('sound', e.target.checked))}
                />
                알림 소리
              </label>
              <label className="flex items-center gap-2 py-0.5">
                <input
                  type="checkbox"
                  checked={settings.alertNewOrders}
                  onChange={(e) => void run(api.setSetting!('alertNewOrders', e.target.checked))}
                />
                새 주문도 알림
              </label>
              <label className="flex items-center gap-2 py-0.5">
                읽기 주기
                <select
                  className={field}
                  value={settings.readMinutes}
                  onChange={(e) => void run(api.setSetting!('readMinutes', Number(e.target.value)))}
                >
                  {READ_MINUTES_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {m}분
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <button
            className={btn}
            disabled={busy}
            onClick={() => void run(window.samba.sellers.read())}
          >
            전체 지금 읽기
          </button>
        </div>
        {!account ? (
          <div className="p-6 text-[13px] text-neutral-400">
            {error && <div className="mb-2 text-red-400">{error}</div>}
            판매처 계정을 추가하고 고르세요. 로그인은 화면에서 직접 하세요.
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 p-2">
              <button className={btn} onClick={() => setTab(tab === 'site' ? 'orders' : 'site')}>
                {tab === 'site' ? '주문 목록 보기' : '판매처 화면 보기'}
              </button>
              <form
                className="flex min-w-48 flex-1 gap-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  void run(window.samba.sellers.go(account.id, url))
                }}
              >
                <input
                  className={`${field} min-w-0 flex-1`}
                  placeholder="판매자센터 주소를 넣고 Enter"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </form>
              {(['order', 'claim'] as SellerPageKind[]).map((k) => (
                <button
                  key={k}
                  className={btn}
                  disabled={busy || tab !== 'site'}
                  onClick={() => void run(window.samba.sellers.assign(account.id, k))}
                >
                  {k === 'order' ? '이 화면 = 주문 목록' : '이 화면 = 취소·반품 목록'}
                </button>
              ))}
              <button
                className={btn}
                disabled={busy}
                onClick={() => void run(window.samba.sellers.read(account.id))}
              >
                지금 읽기
              </button>
              {api.logout && (
                <button
                  className={btn}
                  disabled={busy}
                  onClick={() => {
                    if (
                      !window.confirm(
                        `${account.label}의 로그인(저장된 세션)만 지울까요? 계정은 남습니다.`
                      )
                    )
                      return
                    void run(api.logout!(account.id))
                  }}
                >
                  로그아웃
                </button>
              )}
              <button
                className={btn}
                onClick={() => {
                  if (!window.confirm(`${account.label} 계정과 저장된 로그인을 지울까요?`)) return
                  setSel('')
                  void run(window.samba.sellers.remove(account.id))
                }}
              >
                삭제
              </button>
            </div>
            {error && <div className="px-3 py-1 text-[12px] text-red-400">{error}</div>}
            {tab === 'site' ? (
              <div ref={area} className="min-h-0 flex-1" />
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-3">
                {(['order', 'claim'] as SellerPageKind[]).map((k) => {
                  const page = account.pages[k]
                  const title = k === 'order' ? '주문 목록' : '취소·반품 목록'
                  if (!page)
                    return (
                      <div key={k} className="mb-4 text-[12px] text-neutral-500">
                        {title}: 지정 안 됨
                      </div>
                    )
                  const cols = Object.keys(page.orders[0]?.cells ?? {})
                  return (
                    <div key={k} className="mb-6">
                      <div className="mb-1 flex items-center gap-2 text-[13px] font-semibold">
                        <span>
                          {title} {page.orders.length}건
                          <span className="ml-2 font-normal text-neutral-500">
                            {STATE_TEXT[page.state]}
                            {page.readAt > 0 &&
                              ` · ${new Date(page.readAt).toLocaleString('ko-KR')}`}
                          </span>
                        </span>
                        {api.exportOrders && page.orders.length > 0 && (
                          <button className={btn} onClick={() => void doExport(account.id, k)}>
                            엑셀로 내보내기
                          </button>
                        )}
                      </div>
                      <div className="mb-2 flex flex-wrap gap-2">
                        {count(page.orders.map((o) => o.claim || o.status || '상태 없음')).map(
                          ([s, n]) => (
                            <span
                              key={s}
                              className="rounded bg-neutral-800 px-2 py-0.5 text-[12px]"
                            >
                              {s} {n}
                            </span>
                          )
                        )}
                      </div>
                      <table className="text-[12px]">
                        <thead>
                          <tr>
                            {cols.map((c) => (
                              <th key={c} className="border border-neutral-800 px-2 py-1 text-left">
                                {c}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {page.orders.map((o) => (
                            <tr key={o.key} className={o.claim ? 'bg-red-950/50' : ''}>
                              {cols.map((c) => (
                                <td key={c} className="border border-neutral-800 px-2 py-1">
                                  {o.cells[c]}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
