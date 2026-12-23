// 판매처 계정마다 분리된 세션(persist:seller-<id>)의 화면을 두고, 지정한 주문·취소 화면을 주기적으로 읽는다.
// TabManager 를 타지 않으므로 탭 바·AI 도구·확장·소싱처 로그인과 섞이지 않는다.
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { BrowserWindow, Notification, WebContentsView, session } from 'electron'
import {
  SELLER_MARKETS,
  newClaims,
  parseOrders,
  type RawTable,
  type SellerAccount,
  type SellerBounds,
  type SellerPageKind,
  type SellerReadState,
  type SellerSnapshot
} from '../../shared/sellers'
import { persistentCookieDetails } from '../daangn/cookies'
import { SCAN_SCRIPT } from './scripts'

const READ_EVERY_MS = 10 * 60_000
const MAX_ALERTS = 500

interface Stored extends SellerSnapshot {
  seen: Record<string, string[]>
  /** 차단 화면이 뜬 계정은 그날 다시 읽지 않는다 */
  blockedOn: Record<string, string>
}

interface Deps {
  file: string
  appWindow: () => BrowserWindow | null
  changed: (s: SellerSnapshot) => void
}

const today = (): string => new Date().toLocaleDateString('sv-SE')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

export class SellerService {
  private data: Stored = { accounts: [], alerts: [], seen: {}, blockedOn: {} }
  private views = new Map<string, { view: WebContentsView; status: number }>()
  private hidden: BrowserWindow | null = null
  private shown: { id: string; win: BrowserWindow } | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: Deps) {
    try {
      this.data = { ...this.data, ...JSON.parse(readFileSync(deps.file, 'utf8')) }
    } catch (err) {
      // 파일이 없으면 처음 켠 것이다. 깨졌으면 덮어쓰기 전에 옆에 남겨 둔다
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        try {
          renameSync(deps.file, `${deps.file}.broken-${Date.now()}`)
        } catch {
          // 남기지 못해도 앱은 켜야 한다
        }
      }
    }
  }

  start(): void {
    this.timer ??= setInterval(() => void this.readAll(), READ_EVERY_MS)
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.hide()
    for (const id of [...this.views.keys()]) this.drop(id)
    if (this.hidden && !this.hidden.isDestroyed()) this.hidden.destroy()
    this.hidden = null
  }

  snapshot(): SellerSnapshot {
    return { accounts: this.data.accounts, alerts: this.data.alerts }
  }

  add(market: string, label: string): SellerSnapshot {
    const m = SELLER_MARKETS.find((x) => x.key === market)
    if (!m) throw new Error('모르는 판매처예요')
    this.data.accounts.push({
      id: randomUUID(),
      market,
      label: label.trim().slice(0, 40) || m.name,
      homeUrl: m.url,
      pages: {}
    })
    return this.save()
  }

  remove(id: string): SellerSnapshot {
    this.account(id)
    if (this.shown?.id === id) this.hide()
    this.drop(id)
    const ses = session.fromPartition(`persist:seller-${id}`)
    void ses.clearStorageData().catch(() => undefined)
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id)
    this.data.alerts = this.data.alerts.filter((a) => a.accountId !== id)
    delete this.data.seen[id]
    delete this.data.blockedOn[id]
    return this.save()
  }

  /** 앱 창의 지정 영역에 그 계정 화면을 보인다. 사용자가 직접 로그인하고 주문 화면으로 간다 */
  async show(id: string, win: BrowserWindow, b: SellerBounds): Promise<void> {
    if (this.shown && (this.shown.id !== id || this.shown.win !== win)) this.hide()
    const account = this.account(id)
    const { view } = this.viewOf(id)
    this.shown = { id, win }
    win.contentView.addChildView(view)
    view.setBounds({
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.max(1, Math.round(b.width)),
      height: Math.max(1, Math.round(b.height))
    })
    if (!view.webContents.getURL() && isHttps(account.homeUrl)) {
      await view.webContents.loadURL(account.homeUrl).catch(() => undefined)
    }
  }

  hide(): void {
    const s = this.shown
    this.shown = null
    const v = s && this.views.get(s.id)
    if (!s || !v) return
    if (!s.win.isDestroyed()) s.win.contentView.removeChildView(v.view)
    const host = this.host()
    host.contentView.addChildView(v.view)
    v.view.setBounds({ x: 0, y: 0, width: 1280, height: 900 })
  }

  async go(id: string, url: string): Promise<SellerSnapshot> {
    const account = this.account(id)
    const full = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`
    if (!isHttps(full)) throw new Error('https 주소만 열 수 있어요')
    account.homeUrl = full
    await this.viewOf(id)
      .view.webContents.loadURL(full)
      .catch(() => undefined)
    return this.save()
  }

  /** 지금 보고 있는 화면을 주문(또는 취소·반품) 목록으로 지정하고 바로 읽는다 */
  async assign(id: string, kind: SellerPageKind): Promise<SellerSnapshot> {
    const account = this.account(id)
    const url = this.viewOf(id).view.webContents.getURL()
    if (!isHttps(url)) throw new Error('먼저 판매처 화면을 열어 주세요')
    account.pages[kind] = { url, state: 'never', readAt: 0, orders: [] }
    await this.enqueue(() => this.read(id, kind, false))
    return this.snapshot()
  }

  async readAll(only?: string): Promise<SellerSnapshot> {
    await this.enqueue(async () => {
      for (const a of [...this.data.accounts]) {
        if (only && a.id !== only) continue
        for (const kind of ['order', 'claim'] as const) {
          // 사용자가 보고 있는 화면은 주기 읽기가 다른 주소로 바꾸지 않는다
          if (!a.pages[kind] || (this.shown?.id === a.id && !only)) continue
          await this.read(a.id, kind, true)
        }
      }
    })
    return this.snapshot()
  }

  done(alertId: string): SellerSnapshot {
    const a = this.data.alerts.find((x) => x.id === alertId)
    if (a) a.done = true
    return this.save()
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const next = this.queue.then(fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async read(id: string, kind: SellerPageKind, reload: boolean): Promise<void> {
    const account = this.data.accounts.find((a) => a.id === id)
    const page = account?.pages[kind]
    if (!account || !page || this.data.blockedOn[id] === today()) return
    let state: SellerReadState = 'error'
    try {
      const entry = this.viewOf(id)
      const wc = entry.view.webContents
      if (reload) {
        entry.status = 200
        await wc.loadURL(page.url).catch(() => undefined)
      }
      let tables: RawTable[] = []
      let login = false
      let blocked = false
      // 표가 늦게 그려지는 화면을 위해 잠시 기다리며 다시 읽는다
      for (let i = 0; i < 5; i++) {
        await sleep(i === 0 && !reload ? 0 : 2000)
        tables = []
        for (const frame of wc.mainFrame.framesInSubtree) {
          const r = (await frame.executeJavaScript(SCAN_SCRIPT).catch(() => null)) as {
            tables: RawTable[]
            login: boolean
            blocked: boolean
          } | null
          if (!r) continue
          tables.push(...r.tables)
          login ||= r.login
          blocked ||= r.blocked
        }
        if (login || blocked || parseOrders(tables, kind)?.length) break
      }
      blocked ||= entry.status === 403 || entry.status === 429
      const orders = parseOrders(tables, kind)
      if (blocked) {
        state = 'blocked'
        this.data.blockedOn[id] = today()
      } else if (login) state = 'login'
      else if (!orders) state = 'no_table'
      else {
        state = 'ok'
        // 처음 읽은 것은 기준으로만 삼는다(이미 있던 취소·반품은 알리지 않는다)
        const first = page.readAt === 0
        const result = newClaims(orders, new Set(this.data.seen[id] ?? []))
        this.data.seen[id] = result.seen
        page.orders = orders
        page.readAt = Date.now()
        if (!first && result.fresh.length) this.alert(account, result.fresh)
      }
    } catch {
      state = 'error'
    }
    const loggedOut = state === 'login' && page.state !== 'login'
    page.state = state
    this.save()
    if (loggedOut)
      this.notify(`${account.label} 로그인이 풀렸어요`, '판매처 화면에서 다시 로그인해 주세요')
  }

  private alert(
    account: SellerAccount,
    orders: { orderNo: string; claim: string; status: string }[]
  ): void {
    const at = Date.now()
    this.data.alerts.unshift(
      ...orders.map((o) => ({
        id: randomUUID(),
        accountId: account.id,
        orderNo: o.orderNo,
        claim: o.claim,
        status: o.status,
        at,
        done: false
      }))
    )
    this.data.alerts.length = Math.min(this.data.alerts.length, MAX_ALERTS)
    this.notify(
      `${account.label} 취소·반품 ${orders.length}건`,
      orders
        .slice(0, 5)
        .map((o) => `${o.claim} ${o.orderNo}`)
        .join('\n')
    )
  }

  private notify(title: string, body: string): void {
    const n = new Notification({ title, body })
    n.on('click', () => {
      const w = this.deps.appWindow()
      if (!w) return
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    })
    n.show()
  }

  private account(id: string): SellerAccount {
    const a = this.data.accounts.find((x) => x.id === id)
    if (!a) throw new Error('없는 판매처 계정이에요')
    return a
  }

  private host(): BrowserWindow {
    if (!this.hidden || this.hidden.isDestroyed()) {
      this.hidden = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: { backgroundThrottling: false }
      })
    }
    return this.hidden
  }

  private viewOf(id: string): { view: WebContentsView; status: number } {
    const have = this.views.get(id)
    if (have) return have
    const ses = session.fromPartition(`persist:seller-${id}`)
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false
      }
    })
    const entry = { view, status: 200 }
    view.webContents.on('did-navigate', (_e, _url, code) => (entry.status = code))
    view.webContents.on('did-finish-load', () => void this.keepLogin(id))
    // 로그인·인증 팝업은 같은 세션으로 열린다
    view.webContents.setWindowOpenHandler(({ url }) => ({
      action: isHttps(url) ? 'allow' : 'deny'
    }))
    this.host().contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 1280, height: 900 })
    this.views.set(id, entry)
    return entry
  }

  /**
   * 로그인 쿠키가 만료 없는 세션 쿠키면 앱을 끌 때 사라진다 — 만료가 있는 쿠키로 다시 심어 로그인을 남긴다.
   * 판매처 서버가 정한 로그인 만료까지는 늘리지 못한다
   */
  private async keepLogin(id: string): Promise<void> {
    try {
      const ses = session.fromPartition(`persist:seller-${id}`)
      const nowSec = Math.floor(Date.now() / 1000)
      for (const c of await ses.cookies.get({})) {
        const d = persistentCookieDetails(c, nowSec)
        if (d) await ses.cookies.set(d).catch(() => undefined)
      }
      await ses.cookies.flushStore()
    } catch {
      // 다음 화면 로드 때 다시 한다
    }
  }

  private drop(id: string): void {
    const v = this.views.get(id)
    this.views.delete(id)
    if (!v) return
    if (this.hidden && !this.hidden.isDestroyed()) this.hidden.contentView.removeChildView(v.view)
    if (!v.view.webContents.isDestroyed()) v.view.webContents.close()
  }

  private save(): SellerSnapshot {
    const tmp = `${this.deps.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data))
    renameSync(tmp, this.deps.file)
    const s = this.snapshot()
    this.deps.changed(s)
    return s
  }
}
