import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { keptSellerCookie } from '../src/main/sellers/cookies'
import { SCAN_SCRIPT } from '../src/main/sellers/scripts'
import {
  claimOf,
  clampReadMinutes,
  fromMesibe,
  isLoginUrl,
  keepsAlive,
  officeBlocked,
  newClaims,
  newOrders,
  ordersToCsv,
  parseOrders,
  type RawTable
} from '../src/shared/sellers'

const table = (status: string): RawTable[] => [
  {
    headers: ['주문번호', '상품명', '수령인', '연락처', '주문상태'],
    rows: [['20261223001', '신발', '홍길동', '010-1234-5678', status]]
  }
]

describe('판매처 주문 읽기', () => {
  it('구매자 정보 열은 담지 않는다', () => {
    const [o] = parseOrders(table('결제완료'), 'order')!
    expect(Object.keys(o!.cells)).toEqual(['주문번호', '상품명', '주문상태'])
  })
  it('주문번호 열이 없으면 null, 안내 줄은 주문이 아니다', () => {
    expect(parseOrders([{ headers: ['상품명'], rows: [['a']] }], 'order')).toBeNull()
    expect(
      parseOrders([{ headers: ['주문번호'], rows: [['조회 결과가 없습니다']] }], 'order')
    ).toEqual([])
  })
  it('취소불가·반품철회는 취소·반품이 아니다', () => {
    expect(claimOf('취소불가')).toBe('')
    expect(claimOf('반품 철회')).toBe('')
    expect(claimOf('취소요청')).toBe('취소')
  })
  it('새로 바뀐 것만, 한 번만 알린다', () => {
    const a = newClaims(parseOrders(table('결제완료'), 'order')!, new Set())
    expect(a.fresh).toHaveLength(0)
    const b = newClaims(parseOrders(table('취소요청'), 'order')!, new Set(a.seen))
    expect(b.fresh).toHaveLength(1)
    expect(newClaims(parseOrders(table('취소요청'), 'order')!, new Set(b.seen)).fresh).toHaveLength(
      0
    )
    expect(newClaims(parseOrders(table('취소완료'), 'claim')!, new Set(b.seen)).fresh).toHaveLength(
      0
    )
  })
})

describe('새 주문 알림·엑셀 내보내기', () => {
  it('지금 목록에 없던 주문만 새 주문으로 본다', () => {
    const a = newOrders(parseOrders(table('결제완료'), 'order')!, new Set())
    expect(a.fresh).toHaveLength(1)
    // 같은 주문을 다시 봐도 새 주문이 아니다
    expect(newOrders(parseOrders(table('결제완료'), 'order')!, new Set(a.seen)).fresh).toHaveLength(
      0
    )
  })
  it('CSV 는 BOM 으로 시작하고 구매자 정보 열은 없다', () => {
    const orders = parseOrders(table('결제완료'), 'order')!
    const csv = ordersToCsv('현대몰-a', orders)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('판매처,주문번호,구분')
    expect(csv).toContain('현대몰-a')
    expect(csv).toContain('20261223001')
    expect(csv).not.toContain('수령인')
    expect(csv).not.toContain('홍길동')
  })
  it('쉼표·따옴표가 든 값은 따옴표로 감싼다', () => {
    const csv = ordersToCsv('가,나', [
      { key: 'k', orderNo: '1', status: '', claim: '', cells: { 상품명: '신발 "A",B' } }
    ])
    expect(csv).toContain('"가,나"')
    expect(csv).toContain('"신발 ""A"",B"')
  })
  it('읽기 주기는 10~60분으로 가둔다', () => {
    expect(clampReadMinutes(1)).toBe(10)
    expect(clampReadMinutes(10)).toBe(10)
    expect(clampReadMinutes(30)).toBe(30)
    expect(clampReadMinutes(999)).toBe(60)
    expect(clampReadMinutes('x')).toBe(10)
  })
  it('구매자 이름 열은 빼고 상품이름 열은 남긴다', () => {
    const t: RawTable = {
      headers: ['주문번호', '성명', '상품이름', '수화인'],
      rows: [['20261223001', '홍길동', '운동화', '김철수']]
    }
    const orders = parseOrders([t], 'order')!
    expect(orders[0].cells).toHaveProperty('상품이름', '운동화')
    expect(orders[0].cells).not.toHaveProperty('성명')
    expect(orders[0].cells).not.toHaveProperty('수화인')
    const csv = ordersToCsv('현대몰-a', orders)
    expect(csv).not.toContain('홍길동')
    expect(csv).not.toContain('김철수')
  })
  it('= + - @ 로 시작하는 값은 앞에 작은따옴표를 붙여 수식 실행을 막는다', () => {
    const csv = ordersToCsv('가', [
      { key: 'k', orderNo: '1', status: '', claim: '', cells: { 비고: '=1+1' } }
    ])
    expect(csv).toContain("'=1+1")
    expect(csv).not.toContain(',=1+1')
  })
})

describe('판매처 로그인 유지', () => {
  it('로그인 화면 주소를 알아본다', () => {
    expect(isLoginUrl('https://accounts.commerce.naver.com/login?url=x')).toBe(true)
    expect(isLoginUrl('https://xauth.example.com/auth/realms/seller')).toBe(true)
    expect(isLoginUrl('https://a.example.com/#/signin')).toBe(true)
  })
  it('돌아갈 주소나 비슷한 낱말은 로그인 화면이 아니다', () => {
    expect(isLoginUrl('https://a.example.com/home?from=login')).toBe(false)
    expect(isLoginUrl('https://a.example.com/authority/list')).toBe(false)
    expect(isLoginUrl('')).toBe(false)
  })
  it('롯데온은 자동으로 접속하지 않는다', () => {
    expect(keepsAlive('lotteon')).toBe(false)
    expect(keepsAlive('coupang')).toBe(true)
  })
  it('롯데온은 사무실 IP 직접 접속 금지라 추가·열기를 막는다', () => {
    expect(officeBlocked('lotteon')).toBe(true)
    expect(officeBlocked('coupang')).toBe(false)
    expect(officeBlocked('toss')).toBe(false)
  })
})

describe('판매처 로그인 창 판정', () => {
  // jsdom 은 화면 배치를 하지 않아, 칸이 보이는 자리에 있고 맨 위에 무엇이 있는지를 정해 준다
  const login = (html: string, cover = false): boolean => {
    const { window } = new JSDOM(`<body>${html}<div id="cover"></div></body>`, {
      runScripts: 'outside-only'
    })
    const { document } = window
    Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', {
      get: () => document.body
    })
    window.Element.prototype.getBoundingClientRect = () =>
      ({ left: 10, top: 10, width: 100, height: 20 }) as DOMRect
    document.elementFromPoint = () => document.querySelector(cover ? '#cover' : 'input')
    return (window.eval(SCAN_SCRIPT) as { login: boolean }).login
  }
  const lotte = '<input type="text" id="mainframe.frameLogin.form.dvLogin.form.edUserPw:input">'
  it('롯데홈처럼 비밀번호 칸이 글자 칸이어도 로그인 창으로 본다', () => {
    expect(login(lotte)).toBe(true)
    expect(login('<input type="password">')).toBe(true)
  })
  it('다른 화면에 덮였거나 로그인 칸이 아니면 로그인 창이 아니다', () => {
    expect(login(lotte, true)).toBe(false)
    expect(login('<input type="text" id="frameMain.form.edUserPw:input">')).toBe(false)
    expect(login('<input type="text" id="lastLoginDate">')).toBe(false)
  })
})

describe('판매처 로그인 쿠키', () => {
  const base = { name: 'sid', value: 'v', path: '/', secure: true, sameSite: 'lax' as const }
  it('세션 쿠키에 만료를 얹고, 호스트 전용이면 domain 을 넣지 않는다', () => {
    const host = keptSellerCookie(
      { ...base, domain: 'wing.example.com', hostOnly: true, session: true },
      100
    )!
    expect(host.url).toBe('https://wing.example.com/')
    expect(host.domain).toBeUndefined()
    expect(host.expirationDate).toBeGreaterThan(100)
    const wide = keptSellerCookie(
      { ...base, domain: '.example.com', hostOnly: false, session: true },
      100
    )!
    expect(wide.domain).toBe('.example.com')
  })
  it('이미 만료가 있는 쿠키는 그대로 둔다', () => {
    expect(keptSellerCookie({ ...base, domain: 'a.com', session: false }, 100)).toBeNull()
  })
})

describe('메시브 계정 불러오기', () => {
  const rows = [
    { market_type: 'coupang', account_label: '가-a1', seller_id: 'a1' },
    { market_type: 'homeand', account_label: '나-E1', seller_id: 'E1' },
    { market_type: 'lotteon', account_label: '다-b1', seller_id: 'b1' }
  ]
  it('판매처를 맞추고, 업체 코드는 로그인 아이디로 쓰지 않고, 롯데온은 뺀다', () => {
    const got = fromMesibe(rows, [])
    expect(got.map((a) => [a.market, a.loginId])).toEqual([
      ['coupang', 'a1'],
      ['hnsmall', undefined]
    ])
  })
  it('두 번 불러와도 겹치지 않는다', () => {
    const have = fromMesibe(rows, []).map((a, i) => ({ ...a, id: String(i) }))
    expect(fromMesibe(rows, have)).toEqual([])
  })
})
