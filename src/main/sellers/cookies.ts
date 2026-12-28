// 판매처 로그인 쿠키 유지 — 만료 없는 세션 쿠키는 앱을 끌 때 사라지므로 만료를 얹어 다시 저장한다(순수 계산만).
import type { Cookie, CookiesSetDetails } from 'electron'

const KEEP_SEC = 30 * 24 * 3600

/** 세션 쿠키면 만료를 얹은 저장 요청, 아니면 null. 호스트 전용 쿠키는 domain 없이 써야 복제본이 안 생긴다 */
export function keptSellerCookie(c: Cookie, nowSec: number): CookiesSetDetails | null {
  if (!c.session || !c.domain) return null
  const path = c.path || '/'
  return {
    url: `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${path}`,
    name: c.name,
    value: c.value,
    ...(c.hostOnly ? {} : { domain: c.domain }),
    path,
    secure: c.secure === true,
    httpOnly: c.httpOnly === true,
    ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    expirationDate: nowSec + KEEP_SEC
  }
}
