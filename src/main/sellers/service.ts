// 판매처 계정마다 분리된 세션(persist:seller-<id>)의 화면을 두고, 지정한 주문·취소 화면을 주기적으로 읽는다.
// TabManager 를 타지 않으므로 탭 바·AI 도구·확장·소싱처 로그인과 섞이지 않는다.
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { BrowserWindow, Notification, WebContentsView, session } from 'electron'
import {
  clampReadMinutes,
  DEFAULT_SELLER_SETTINGS,
  SELLER_MARKETS,
  fromMesibe,
  isLoginUrl,
  keepsAlive,
  officeBlocked,
  newClaims,
  newOrders,
  ordersToCsv,
  parseOrders,
  type MesibeAccount,
  type RawTable,
  type SellerAccount,
  type SellerBounds,
  type SellerLoginState,
  type SellerOrder,
  type SellerPageKind,
  type SellerReadState,
  type SellerSettings,
  type SellerSnapshot
} from '../../shared/sellers'
import { keptSellerCookie } from './cookies'
import { SCAN_SCRIPT, fillLoginId } from './scripts'

// 앱을 켠 직후 한 번 — 꺼져 있던 동안 로그인이 남았는지 바로 본다
const FIRST_CHECK_MS = 30_000
const MAX_ALERTS = 500
const SCAN_MS = 8_000

interface Stored extends SellerSnapshot {
  seen: Record<string, string[]>
  /** 새 주문 알림용 — 계정별로 직전에 본 주문 열쇠들 */
  seenOrders: Record<string, string[]>
  /** 차단 화면이 뜬 계정은 그날 다시 읽지 않는다 */
  blockedOn: Record<string, string>
  settings: SellerSettings
}

interface Deps {
  file: string
  appWindow: () => BrowserWindow | null
  changed: (s: SellerSnapshot) => void
}

const today = (): string => new Date().toLocaleDateString('sv-SE')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 화면 하나가 끝없이 뜨는 중이어도 다음 계정이 밀리지 않게 20초까지만 기다린다 */
async function openPage(wc: Electron.WebContents, url: string): Promise<void> {
  await Promise.race([wc.loadURL(url).catch(() => undefined), sleep(20_000)])
}

/** 응답 없는 화면(알림창에 멈춘 화면 등) 하나가 뒤 계정 전부를 세우지 않게 기다림에 끝을 둔다 */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([work.catch(() => null), sleep(ms).then(() => null)])
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

export class SellerService {
  private data: Stored = {
    accounts: [],
    alerts: [],
    seen: {},
    seenOrders: {},
    blockedOn: {},
    settings: { ...DEFAULT_SELLER_SETTINGS }
  }
  private views = new Map<string, { view: WebContentsView; status: number }>()
  private hidden: BrowserWindow | null = null
  private shown: { id: string; win: BrowserWindow } | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private first: ReturnType<typeof setTimeout> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  /** 한 바퀴가 도는 중인지. 겹쳐 돌지 않게 */
  private cycling = false

  constructor(private readonly deps: Deps) {
    try {
      const saved = JSON.parse(readFileSync(deps.file, 'utf8')) as Partial<Stored>
      this.data = {
        ...this.data,
        ...saved,
        seenOrders: saved.seenOrders ?? {},
        // 옛 기록엔 설정이 없거나 일부만 있어 기본값 위에 얹는다(새로 생긴 항목도 채운다).
        // readMinutes 는 예전에 저장된 10분 미만 값도 지금 하한으로 끌어올린다
        settings: (() => {
          const s = { ...DEFAULT_SELLER_SETTINGS, ...saved.settings }
          s.readMinutes = clampReadMinutes(s.readMinutes)
          return s
        })()
      }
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

  /** 한 바퀴(모두 읽기 + 로그인 유지)를 돈다. 앞 바퀴가 아직 돌고 있으면 건너뛴다(대기열이 쌓이지 않게) */
  private runCycle(): void {
    if (this.cycling) return
    this.cycling = true
    void this.readAll()
      .then(() => this.keepAlive())
      .finally(() => {
        this.cycling = false
      })
  }

  start(): void {
    if (this.timer) return
    this.first = setTimeout(() => this.runCycle(), FIRST_CHECK_MS)
    this.timer = setInterval(() => this.runCycle(), this.data.settings.readMinutes * 60_000)
  }

  /** 읽기 주기가 바뀌면 타이머를 새 간격으로 다시 건다(다음 틱부터 적용) */
  private restartTimer(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = setInterval(() => this.runCycle(), this.data.settings.readMinutes * 60_000)
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.first) clearTimeout(this.first)
    this.first = null
    this.hide()
    for (const id of [...this.views.keys()]) this.drop(id)
    if (this.hidden && !this.hidden.isDestroyed()) this.hidden.destroy()
    this.hidden = null
  }

  snapshot(): SellerSnapshot {
    return { accounts: this.data.accounts, alerts: this.data.alerts, settings: this.data.settings }
  }

  /** 알림 소리·새 주문 알림·읽기 주기 설정을 바꾼다 */
  setSetting<K extends keyof SellerSettings>(key: K, value: SellerSettings[K]): SellerSnapshot {
    this.data.settings = { ...this.data.settings, [key]: value }
    if (key === 'readMinutes') this.restartTimer()
    return this.save()
  }

  /** 한 계정의 로그인(세션 저장분)만 비우고 다시 홈으로 — 계정은 남긴다. 계정별 분리를 손으로 초기화한다 */
  async logout(id: string): Promise<SellerSnapshot> {
    const account = this.account(id)
    const wasShown = this.shown?.id === id
    if (wasShown) this.hide()
    this.drop(id)
    const ses = session.fromPartition(`persist:seller-${id}`)
    await ses.clearStorageData().catch(() => undefined)
    delete account.keepUrl
    delete account.loginAt
    account.login = 'out'
    delete this.data.seen[id]
    delete this.data.seenOrders[id]
    // blockedOn 은 지우지 않는다 — 오늘 403·429 로 막힌 계정을 로그아웃으로 되살리지 않게.
    // 롯데온(사무실 IP 금지)·오늘 막힌 판매처는 다시 열지 않는다
    if (
      isHttps(account.homeUrl) &&
      keepsAlive(account.market) &&
      this.data.blockedOn[id] !== today() &&
      !this.marketBlocked(account.market)
    )
      await this.viewOf(id)
        .view.webContents.loadURL(account.homeUrl)
        .catch(() => undefined)
    return this.save()
  }

  /** 모은 주문을 CSV 글자와 추천 파일 이름으로 돌려준다(파일 저장은 호출부가 한다) */
  csvFor(id: string, kind: SellerPageKind): { name: string; text: string } {
    const account = this.account(id)
    const page = account.pages[kind]
    if (!page || !page.orders.length) throw new Error('내보낼 주문이 없어요')
    const stamp = new Date().toLocaleDateString('sv-SE')
    const what = kind === 'order' ? '주문' : '취소반품'
    const safe = account.label.replace(/[\\/:*?"<>|]/g, '_')
    return { name: `${safe}_${what}_${stamp}.csv`, text: ordersToCsv(account.label, page.orders) }
  }

  add(market: string, label: string): SellerSnapshot {
    const m = SELLER_MARKETS.find((x) => x.key === market)
    if (!m) throw new Error('모르는 판매처예요')
    if (officeBlocked(market))
      throw new Error(`${m.name}은 사무실 IP 직접 접속 금지라 이 앱에서 열 수 없어요`)
    this.data.accounts.push({
      id: randomUUID(),
      market,
      label: label.trim().slice(0, 40) || m.name,
      homeUrl: m.url,
      pages: {}
    })
    return this.save()
  }

  /** 메시브 계정 중 아직 없는 것만 더한다. 있던 계정·로그인은 건드리지 않는다 */
  importMesibe(rows: readonly MesibeAccount[]): SellerSnapshot {
    for (const a of fromMesibe(rows, this.data.accounts))
      this.data.accounts.push({ id: randomUUID(), ...a })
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
    delete this.data.seenOrders[id]
    delete this.data.blockedOn[id]
    return this.save()
  }

  /** 앱 창의 지정 영역에 그 계정 화면을 보인다. 사용자가 직접 로그인하고 주문 화면으로 간다 */
  async show(id: string, win: BrowserWindow, b: SellerBounds): Promise<void> {
    if (this.shown && (this.shown.id !== id || this.shown.win !== win)) this.hide()
    const account = this.account(id)
    if (officeBlocked(account.market)) return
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
    // 로그인된 화면에서 떠났으면 그 주소로 로그인을 유지한다
    const url = v.view.webContents.isDestroyed() ? '' : v.view.webContents.getURL()
    const account = this.data.accounts.find((a) => a.id === s.id)
    if (account && isHttps(url) && !isLoginUrl(url))
      void this.look(v.view.webContents)
        .then((seen) => {
          if (seen.signedIn && !seen.login) account.keepUrl = url
        })
        .catch(() => undefined)
    if (!s.win.isDestroyed()) s.win.contentView.removeChildView(v.view)
    const host = this.host()
    host.contentView.addChildView(v.view)
    v.view.setBounds({ x: 0, y: 0, width: 1280, height: 900 })
  }

  async go(id: string, url: string): Promise<SellerSnapshot> {
    const account = this.account(id)
    if (officeBlocked(account.market))
      throw new Error('롯데온은 사무실 IP 직접 접속 금지라 이 앱에서 열 수 없어요')
    const full = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`
    if (!isHttps(full)) throw new Error('https 주소만 열 수 있어요')
    account.homeUrl = full
    delete account.keepUrl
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

  /** 로그인만 해 둔 계정도 풀리지 않게 한 계정씩 차례로 접속을 이어 준다 */
  async keepAlive(): Promise<void> {
    await this.enqueue(async () => {
      for (const { id } of [...this.data.accounts]) await this.keepOne(id)
    })
  }

  private async keepOne(id: string): Promise<void> {
    const account = this.data.accounts.find((a) => a.id === id)
    if (!account) return
    if (!keepsAlive(account.market)) return this.setLogin(account, 'off')
    if (this.data.blockedOn[id] === today()) return this.setLogin(account, 'blocked')
    // 같은 판매처가 오늘 한 번이라도 막았으면 다른 계정으로도 더 두드리지 않는다(상태는 그대로 둔다)
    if (this.marketBlocked(account.market)) return
    const shown = this.shown?.id === id
    // 주문 화면을 지정한 계정은 방금 주기 읽기가 접속했다
    if (!shown && (account.pages.order || account.pages.claim)) return
    const target = account.keepUrl ?? account.homeUrl
    if (!isHttps(target)) return
    let state: SellerLoginState = 'error'
    try {
      const entry = this.viewOf(id)
      const wc = entry.view.webContents
      const now = wc.getURL()
      const here = now && !wc.isLoadingMainFrame() ? await this.look(wc) : null
      if (here?.login) {
        // 로그인하는 중(인증번호 대기 등)일 수 있어 화면을 건드리지 않는다
        return this.setLogin(account, 'out')
      }
      if (shown || (here?.signedIn && !here.login)) {
        // 보고 있는 화면과 이미 로그인된 화면은 다시 열지 않고 뒤에서 한 번만 접속한다.
        // 현대홈·롯데홈 파트너처럼 새로 열면 첫 화면부터 시작하는 곳은 다시 열 때 로그인이 풀릴 수 있다
        if (!isHttps(now) || wc.isLoadingMainFrame()) return
        const r = (await within(
          wc.executeJavaScript(
            `fetch(location.href, { credentials: 'include', cache: 'no-store' })
            .then((r) => ({ status: r.status, url: r.url }), () => null)`
          ),
          20_000
        )) as { status: number; url: string } | null
        if (r) {
          const blocked = r.status === 403 || r.status === 429
          state = blocked
            ? 'blocked'
            : r.status === 401 || isLoginUrl(r.url)
              ? 'out'
              : here?.signedIn
                ? 'in'
                : 'unknown'
          if (r.status >= 500) state = 'error'
        }
      } else {
        entry.status = 0
        await openPage(wc, target)
        // 로그인 화면으로 늦게 넘어가는 곳이 있어 잠시 기다린다
        await sleep(4000)
        // 기다리는 사이 사용자가 연 화면도 그대로 판정만 한다
        const seen = await this.look(wc)
        if (seen.blocked || entry.status === 403 || entry.status === 429) state = 'blocked'
        else if (seen.login || entry.status === 401) state = 'out'
        else if (entry.status >= 200 && entry.status < 400) state = seen.signedIn ? 'in' : 'unknown'
      }
      if (state === 'in' || state === 'unknown') await this.keepLogin(id)
    } catch {
      state = 'error'
    }
    // 확인하는 사이 삭제된 계정이면 남기지 않는다
    if (!this.data.accounts.includes(account)) return
    if (state === 'blocked') this.data.blockedOn[id] = today()
    this.setLogin(account, state)
  }

  private marketBlocked(market: string): boolean {
    return this.data.accounts.some(
      (a) => a.market === market && this.data.blockedOn[a.id] === today()
    )
  }

  private async look(
    wc: Electron.WebContents
  ): Promise<{ login: boolean; blocked: boolean; signedIn: boolean }> {
    let login = isLoginUrl(wc.getURL())
    let blocked = false
    let signedIn = false
    const scans = wc.mainFrame.framesInSubtree.map((f) =>
      within(f.executeJavaScript(SCAN_SCRIPT), SCAN_MS)
    )
    for (const scan of scans) {
      const r = (await scan) as {
        login: boolean
        blocked: boolean
        signedIn: boolean
      } | null
      login ||= !!r?.login
      blocked ||= !!r?.blocked
      signedIn ||= !!r?.signedIn
    }
    return { login, blocked, signedIn }
  }

  private setLogin(account: SellerAccount, state: SellerLoginState): void {
    const before = account.login
    account.login = state
    account.loginAt = Date.now()
    this.save()
    if (before === state) return
    if (state === 'out' && before === 'in')
      this.notify(`${account.label} 로그인이 풀렸어요`, '판매처 화면에서 다시 로그인해 주세요')
    if (state === 'blocked')
      this.notify(`${account.label} 접속이 막혔어요`, '오늘은 자동 접속을 멈춥니다')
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
    // 롯데온은 사무실 IP 직접 호출 금지 규칙이라 손으로 넣어도 자동으로 읽지 않는다
    if (!keepsAlive(account.market)) return
    if (this.marketBlocked(account.market)) return
    let state: SellerReadState = 'error'
    try {
      const entry = this.viewOf(id)
      const wc = entry.view.webContents
      if (reload) {
        entry.status = 200
        await openPage(wc, page.url)
      }
      let tables: RawTable[] = []
      let login = false
      let blocked = false
      // 표가 늦게 그려지는 화면을 위해 잠시 기다리며 다시 읽는다
      for (let i = 0; i < 5; i++) {
        await sleep(i === 0 && !reload ? 0 : 2000)
        tables = []
        const scans = wc.mainFrame.framesInSubtree.map((f) =>
          within(f.executeJavaScript(SCAN_SCRIPT), SCAN_MS)
        )
        for (const scan of scans) {
          const r = (await scan) as {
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
        // 새 주문 알림(설정 켬): 취소·반품이 아닌 새 주문만, 주문 목록 화면에서
        let freshOrders: SellerOrder[] = []
        if (kind === 'order' && this.data.settings.alertNewOrders) {
          const o = newOrders(orders, new Set(this.data.seenOrders[id] ?? []))
          this.data.seenOrders[id] = o.seen
          freshOrders = o.fresh.filter((x) => !x.claim)
        }
        page.orders = orders
        page.readAt = Date.now()
        if (!first) {
          if (result.fresh.length) this.alert(account, result.fresh, 'claim')
          if (freshOrders.length) this.alert(account, freshOrders, 'order')
        }
      }
    } catch {
      state = 'error'
    }
    page.state = state
    // 표를 못 찾은 화면은 로그인됐는지 알 수 없어 앞 상태를 그대로 둔다
    const login = ({ ok: 'in', login: 'out', blocked: 'blocked' } as const)[state as 'ok']
    if (login) this.setLogin(account, login)
    else this.save()
  }

  private alert(
    account: SellerAccount,
    orders: { orderNo: string; claim: string; status: string }[],
    kind: SellerPageKind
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
        done: false,
        kind
      }))
    )
    this.data.alerts.length = Math.min(this.data.alerts.length, MAX_ALERTS)
    const what = kind === 'order' ? '새 주문' : '취소·반품'
    this.notify(
      `${account.label} ${what} ${orders.length}건`,
      orders
        .slice(0, 5)
        .map((o) => `${o.claim || '새 주문'} ${o.orderNo}`)
        .join('\n')
    )
  }

  private notify(title: string, body: string): void {
    const n = new Notification({ title, body, silent: !this.data.settings.sound })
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
    view.webContents.on('did-finish-load', () => {
      void this.keepLogin(id)
      const loginId = this.data.accounts.find((a) => a.id === id)?.loginId
      if (loginId)
        void view.webContents.executeJavaScript(fillLoginId(loginId)).catch(() => undefined)
    })
    // 뒤에 있는 화면이 '나가시겠습니까' 로 유지 접속을 막지 못하게 한다
    view.webContents.on('will-prevent-unload', (e) => {
      if (this.shown?.id !== id) e.preventDefault()
    })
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
      for (const old of await ses.cookies.get({})) {
        if (!old.session) continue
        // 쓰기 직전 값을 다시 읽는다 — 그 사이 사이트가 바꾼 새 값을 옛 값으로 되돌리지 않게
        const c = (await ses.cookies.get({ name: old.name, domain: old.domain })).find(
          (x) => x.domain === old.domain && x.path === old.path && x.hostOnly === old.hostOnly
        )
        const d = c && keptSellerCookie(c, nowSec)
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
