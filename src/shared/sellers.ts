// 판매처(판매자센터) 계정과 주문 읽기 — 메인·렌더러가 같이 쓰는 타입과 판정 로직.
// 소싱처 브라우저 탭·프로필과는 별개의 세션 파티션(persist:seller-*)을 쓴다.

/** url 은 처음 여는 주소. 화면에서 고칠 수 있고, 비어 있으면 직접 넣는다 */
export const SELLER_MARKETS = [
  { key: 'coupang', name: '쿠팡 윙', url: 'https://wing.coupang.com/' },
  { key: 'lotteon', name: '롯데온', url: 'https://store.lotteon.com/' },
  { key: 'ssg', name: 'SSG', url: 'https://po.ssgadm.com/' },
  { key: 'hmall', name: '현대홈쇼핑', url: '' },
  { key: 'hnsmall', name: '홈앤쇼핑', url: '' },
  { key: 'gsshop', name: 'GS샵', url: 'https://partners.gsshop.com/' },
  { key: '11st', name: '11번가', url: 'https://soffice.11st.co.kr/' },
  { key: 'esm', name: 'G마켓·옥션', url: 'https://www.esmplus.com/' },
  { key: 'smartstore', name: '스마트스토어', url: 'https://sell.smartstore.naver.com/' },
  { key: 'poizon', name: '포이즌', url: 'https://seller.poizon.com/' },
  { key: 'kream', name: '크림', url: 'https://partner.kream.co.kr/' },
  { key: 'lottehome', name: '롯데홈쇼핑', url: '' },
  { key: 'ktalpha', name: 'KT알파', url: '' }
] as const

/** order = 주문 목록 화면, claim = 취소·반품 목록 화면(모든 줄이 취소·반품) */
export type SellerPageKind = 'order' | 'claim'
export type SellerReadState = 'never' | 'ok' | 'login' | 'blocked' | 'no_table' | 'error'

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
}

export interface SellerSnapshot {
  accounts: SellerAccount[]
  alerts: SellerAlert[]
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

const BUYER_HEADER =
  /수령|수취|주문자|구매자|받는|보내는|고객|회원|연락처|전화|휴대|주소|배송지|이메일|우편|통관/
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
