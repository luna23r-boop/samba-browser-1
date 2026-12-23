import { describe, expect, it } from 'vitest'
import { claimOf, newClaims, parseOrders, type RawTable } from '../src/shared/sellers'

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
