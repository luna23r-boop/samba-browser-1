import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import { SELLER_MARKETS, type SellerPageKind, type SellerSnapshot } from '@shared/sellers'
import type { IpcResult } from '@shared/ipc'

const STATE_TEXT = {
  never: '아직 안 읽음',
  ok: '읽음',
  login: '로그인 필요',
  blocked: '접속 차단 — 오늘은 안 읽음',
  no_table: '주문 표를 못 찾음',
  error: '읽기 실패'
} as const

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

  useEffect(() => setUrl(account?.homeUrl ?? ''), [account?.id, account?.homeUrl])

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
          소싱처 브라우저와 로그인이 분리돼 있어요. 지정한 화면을 10분마다 읽기만 해요.
        </div>
      </div>
      {open.length > 0 && (
        <div className="max-h-40 shrink-0 overflow-auto border-b border-red-900 bg-red-950/60 px-4 py-2">
          <div className="text-[13px] font-semibold text-red-300">새 취소·반품 {open.length}건</div>
          {open.map((a) => (
            <div key={a.id} className="flex items-center gap-3 py-0.5 text-[12px]">
              <span>{name(a.accountId)}</span>
              <span className="text-red-300">{a.claim}</span>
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
          <select className={field} value={market} onChange={(e) => setMarket(e.target.value)}>
            {SELLER_MARKETS.map((m) => (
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
            {snap.accounts.map((a) => (
              <button
                key={a.id}
                onClick={() => setSel(a.id)}
                className={`block w-full rounded px-2 py-1.5 text-left text-[13px] ${a.id === sel ? 'bg-neutral-800' : 'hover:bg-neutral-900'}`}
              >
                {a.label}
                <span className="block text-[11px] text-neutral-500">
                  {STATE_TEXT[a.pages.order?.state ?? 'never']}
                </span>
              </button>
            ))}
          </div>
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
                      <div className="mb-1 text-[13px] font-semibold">
                        {title} {page.orders.length}건
                        <span className="ml-2 font-normal text-neutral-500">
                          {STATE_TEXT[page.state]}
                          {page.readAt > 0 && ` · ${new Date(page.readAt).toLocaleString('ko-KR')}`}
                        </span>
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
