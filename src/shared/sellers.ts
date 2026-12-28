// 판매처(판매자센터) 계정과 주문 읽기 — 메인·렌더러가 같이 쓰는 타입과 판정 로직.
// 소싱처 브라우저 탭·프로필과는 별개의 세션 파티션(persist:seller-*)을 쓴다.

/** url 은 처음 여는 주소. 화면에서 고칠 수 있고, 비어 있으면 직접 넣는다 */
export const SELLER_MARKETS = [
  { key: 'coupang', name: '쿠팡 윙', url: 'https://wing.coupang.com/' },
  { key: 'lotteon', name: '롯데온', url: 'https://store.lotteon.com/' },
  { key: 'ssg', name: 'SSG', url: 'https://po.shinsegaeadm.com/' },
  { key: 'hmall', name: '현대홈쇼핑', url: 'https://partner.hmall.com/' },
  { key: 'hnsmall', name: '홈앤쇼핑', url: 'https://partners.hnsmall.com/app/index.html' },
  { key: 'gsshop', name: 'GS샵', url: 'https://partners.gsshop.com/' },
  { key: '11st', name: '11번가', url: 'https://soffice.11st.co.kr/' },
  { key: 'esm', name: 'G마켓·옥션', url: 'https://www.esmplus.com/' },
  { key: 'smartstore', name: '스마트스토어', url: 'https://sell.smartstore.naver.com/' },
  { key: 'poizon', name: '포이즌', url: 'https://seller.poizon.com/' },
  { key: 'kream', name: '크림', url: 'https://partner.kream.co.kr/' },
  { key: 'lottehome', name: '롯데홈쇼핑', url: 'https://partners.lotteimall.com/' },
  { key: 'ktalpha', name: 'KT알파', url: 'https://seller.kshop.co.kr/' },
  { key: 'toss', name: '토스', url: 'https://shopping-seller.toss.im/' }
] as const

/** order = 주문 목록 화면, claim = 취소·반품 목록 화면(모든 줄이 취소·반품) */
export type SellerPageKind = 'order' | 'claim'
export type SellerReadState = 'never' | 'ok' | 'login' | 'blocked' | 'no_table' | 'error'

/** unknown = 접속은 됐지만 로그인됐는지 화면으로 알 수 없음, in = 로그아웃 단추가 보임, out = 로그인 필요, blocked = 차단 응답이라 오늘은 멈춤, off = 자동 유지 안 함 */
export type SellerLoginState = 'unknown' | 'in' | 'out' | 'blocked' | 'error' | 'off'

/** 자동으로 접속하지 않는 판매처. 롯데온은 사무실 IP 접속 금지 규칙이 있어 뺀다 */
const NO_KEEP_ALIVE: readonly string[] = ['lotteon']

export function keepsAlive(market: string): boolean {
  return !NO_KEEP_ALIVE.includes(market)
}

/** 사무실 IP 로 직접 호출하면 안 되는(프록시 전용) 판매처. 추가·화면 열기·주소 이동을 막는다 */
const OFFICE_IP_BLOCKED: readonly string[] = ['lotteon']

export function officeBlocked(market: string): boolean {
  return OFFICE_IP_BLOCKED.includes(market)
}

/** 로그인·인증 화면 주소인지. 물음표 뒤(돌아갈 주소)는 보지 않는다 */
export function isLoginUrl(url: string): boolean {
  try {
    const u = new URL(url)
    const at = u.hostname + u.pathname + u.hash.split('?')[0]
    return /log-?in|log-?out|sign-?in|sign-?out|(^|[/._-])(sso|auth|oauth2?)([/._-]|$)/i.test(at)
  } catch {
    return false
  }
}

/** 메시브 판매처 계정 표에서 읽는 칸. 비밀번호·키는 읽지 않는다 */
export interface MesibeAccount {
  market_type: string
  account_label: string
  seller_id: string | null
}

/** 메시브 판매처 이름 → 여기 판매처. 롯데온은 사무실 IP 접속 금지 규칙이 있어 넣지 않는다 */
const FROM_MESIBE: Record<string, string> = {
  coupang: 'coupang',
  ssg: 'ssg',
  hmall: 'hmall',
  homeand: 'hnsmall',
  gsshop: 'gsshop',
  '11st': '11st',
  gmarket: 'esm',
  auction: 'esm',
  smartstore: 'smartstore',
  poison: 'poizon',
  kream: 'kream',
  lottehome: 'lottehome',
  ktalpha: 'ktalpha',
  toss: 'toss'
}

/** 셀러 아이디가 곧 로그인 아이디인 판매처. 나머지는 업체 코드·API 번호라 넣어 주지 않는다 */
const ID_IS_LOGIN: readonly string[] = ['coupang', 'lottehome', 'toss']

/** 메시브 계정 중 아직 없는 것만 새 계정으로 바꾼다 */
export function fromMesibe(
  rows: readonly MesibeAccount[],
  have: readonly SellerAccount[]
): Omit<SellerAccount, 'id'>[] {
  const seen = new Set(have.map((a) => a.source))
  const out: Omit<SellerAccount, 'id'>[] = []
  for (const r of rows) {
    const m = SELLER_MARKETS.find((x) => x.key === FROM_MESIBE[r.market_type])
    const source = `${r.market_type}|${r.seller_id ?? r.account_label}`
    if (!m || seen.has(source)) continue
    seen.add(source)
    const id = r.seller_id?.trim()
    out.push({
      market: m.key,
      label: `${m.name} ${r.account_label}`.slice(0, 60),
      homeUrl: m.url,
      source,
      ...(id && ID_IS_LOGIN.includes(m.key) ? { loginId: id } : {}),
      pages: {}
    })
  }
  return out
}

export interface SellerOrder {
  key: string
  orderNo: string
  status: string
  /** 취소·반품이면 '취소' | '반품' | '환불' | '취소·반품', 아니면 '' */
  claim: string
  /** 머리글 → 값. 구매자 정보 열은 담지 않는다 */
  cells: Record<string, string>
}

export interface SellerPageData {
  url: string
  state: SellerReadState
  readAt: number
  orders: SellerOrder[]
}

export interface SellerAccount {
  id: string
  market: string
  label: string
  homeUrl: string
  /** 메시브에서 불러온 계정의 구분값(판매처|셀러 아이디). 두 번 넣지 않는 데 쓴다 */
  source?: string
  /** 로그인 화면의 빈 아이디 칸에 넣어 줄 아이디. 비밀번호는 다루지 않는다 */
  loginId?: string
  /** 로그인된 상태로 마지막에 보던 화면. 로그인 유지는 이 주소를 다시 연다 */
  keepUrl?: string
  login?: SellerLoginState
  loginAt?: number
  pages: Partial<Record<SellerPageKind, SellerPageData>>
}

export interface SellerAlert {
  id: string
  accountId: string
  orderNo: string
  claim: string
  status: string
  at: number
  done: boolean
  /** 'claim' = 취소·반품, 'order' = 새 주문. 옛 기록엔 없어 없으면 취소·반품으로 본다 */
  kind?: SellerPageKind
}

/** 사용자가 켜고 끄는 알림 설정. 소리는 기본 켬, 새 주문 알림은 기본 끔(목록이 많아 시끄러울 수 있다) */
export interface SellerSettings {
  /** 새 알림이 뜰 때 소리를 낸다 */
  sound: boolean
  /** 취소·반품뿐 아니라 새로 들어온 주문도 알린다 */
  alertNewOrders: boolean
  /** 주문 목록을 몇 분마다 다시 읽을지. 짧을수록 실시간에 가깝지만 403·429 위험이 커진다 */
  readMinutes: number
}

export const DEFAULT_SELLER_SETTINGS: SellerSettings = {
  sound: true,
  alertNewOrders: false,
  readMinutes: 10
}

/** 읽기 주기 허용 범위(분). 10분 밑으로는 403·429 위험이 커 열지 않는다 */
export const READ_MINUTES = { min: 10, max: 60 } as const

export function clampReadMinutes(v: unknown): number {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return DEFAULT_SELLER_SETTINGS.readMinutes
  return Math.min(READ_MINUTES.max, Math.max(READ_MINUTES.min, n))
}

export interface SellerSnapshot {
  accounts: SellerAccount[]
  alerts: SellerAlert[]
  settings?: SellerSettings
}

export interface SellerBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface RawTable {
  headers: string[]
  rows: string[][]
}

// '이름'은 '상품이름' 같은 열과 겹쳐 넣지 않는다. 사람 이름은 수령/수취/주문자/성명으로 잡는다
const BUYER_HEADER =
  /수령|수취|주문자|구매자|받는|보내는|고객|회원|성명|수화인|인수자|연락처|전화|휴대|주소|배송지|이메일|우편|통관|메모|메시지|요청사항/
const ORDER_NO_HEADER = /(주문|오더)\s*(번호|no\.?|id)|order\s*(no\.?|number|id)|订单号/i
const STATUS_HEADER = /상태|클레임|처리구분|취소|반품|status/i
const PHONE = /\b0\d{1,3}[-.\s]?\d{3,4}[-.\s]?\d{4}\b/g

export function claimOf(text: string): string {
  // '취소불가', '반품 철회' 같은 말은 취소·반품이 아니다
  const t = text.replace(/(취소|반품|환불)\s*(불가|철회|거부|거절|없음|가능|안내|방어)/g, '')
  if (/반품|return/i.test(t)) return '반품'
  if (/취소|cancel/i.test(t)) return '취소'
  if (/환불|refund/i.test(t)) return '환불'
  return ''
}

/** 주문번호 열이 있는 표만 읽는다. 하나도 없으면 null */
export function parseOrders(
  tables: readonly RawTable[],
  kind: SellerPageKind
): SellerOrder[] | null {
  let found = false
  const out = new Map<string, SellerOrder>()
  for (const table of tables) {
    const headers = table.headers.map((h) => h.replace(/\s+/g, ' ').trim())
    const noAt = headers.findIndex((h) => ORDER_NO_HEADER.test(h) && !BUYER_HEADER.test(h))
    if (noAt < 0) continue
    found = true
    for (const row of table.rows) {
      const orderNo = (row[noAt] ?? '').trim().split(/\s+/)[0] ?? ''
      // 안내 문구 줄('조회 결과가 없습니다')은 주문이 아니다
      if (!/^[A-Za-z0-9_-]*\d{4}[A-Za-z0-9_-]*$/.test(orderNo)) continue
      const cells: Record<string, string> = {}
      const statuses: string[] = []
      let claim = ''
      headers.forEach((h, i) => {
        if (!h || BUYER_HEADER.test(h)) return
        const v = (row[i] ?? '').replace(PHONE, '***').replace(/\s+/g, ' ').trim()
        cells[h] = v
        if (!STATUS_HEADER.test(h)) return
        if (v) statuses.push(v)
        claim = claim || claimOf(v)
      })
      if (kind === 'claim') claim = claim || '취소·반품'
      const item = headers
        .map((h, i) => (/옵션|상품(주문)?번호|option|sku/i.test(h) ? (row[i] ?? '').trim() : ''))
        .join('|')
      const key = `${orderNo}|${item}`
      out.set(key, { key, orderNo, status: statuses.join(' / '), claim, cells })
    }
  }
  return found ? [...out.values()] : null
}

/**
 * 직전에 읽은 것과 비교해 새로 취소·반품이 된 주문만 고른다.
 * 같은 주문은 한 번만 알린다(주문 목록과 취소 목록 양쪽에 보여도). 주문 단위(orderNo+종류)로 센다
 */
export function newClaims(
  orders: readonly SellerOrder[],
  seen: ReadonlySet<string>
): { fresh: SellerOrder[]; seen: string[] } {
  const next = new Set(seen)
  const fresh: SellerOrder[] = []
  for (const o of orders) {
    if (!o.claim) continue
    const k = `${o.orderNo}|${o.claim === '취소·반품' ? '' : o.claim}`
    const any = `${o.orderNo}|`
    if (next.has(k) || (o.claim === '취소·반품' && [...next].some((s) => s.startsWith(any))))
      continue
    const onlyGeneric = next.has(any)
    next.add(k)
    if (!onlyGeneric) fresh.push(o)
  }
  return { fresh, seen: [...next] }
}

/**
 * 새로 들어온 주문만 고른다. 취소·반품과 달리 지금 목록에 있는 주문 열쇠만 기억한다
 * (목록에서 빠지면 다시 들어올 때 또 알린다) — 기억이 끝없이 커지지 않게.
 */
export function newOrders(
  orders: readonly SellerOrder[],
  seen: ReadonlySet<string>
): { fresh: SellerOrder[]; seen: string[] } {
  const fresh = orders.filter((o) => !seen.has(o.key))
  return { fresh, seen: orders.map((o) => o.key) }
}

/**
 * 한 칸을 CSV 값으로 감싼다. 쉼표·따옴표·줄바꿈이 있으면 따옴표로 묶고 따옴표는 두 번 쓴다.
 * = + - @ 로 시작하는 값은 엑셀이 수식으로 실행하지 않게 앞에 '를 붙인다(CSV 수식 주입 막기)
 */
function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/**
 * 모은 주문을 엑셀에서 바로 열리는 CSV 글자로 만든다. 구매자 정보 열은 이미 빠져 있다.
 * 맨 앞에 BOM 을 넣어 엑셀이 한글을 깨뜨리지 않게 한다
 */
export function ordersToCsv(label: string, orders: readonly SellerOrder[]): string {
  const cols = [...new Set(orders.flatMap((o) => Object.keys(o.cells)))]
  const head = ['판매처', '주문번호', '구분', ...cols]
  const lines = [head.map(csvCell).join(',')]
  for (const o of orders) {
    const row = [label, o.orderNo, o.claim || '', ...cols.map((c) => o.cells[c] ?? '')]
    lines.push(row.map(csvCell).join(','))
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
