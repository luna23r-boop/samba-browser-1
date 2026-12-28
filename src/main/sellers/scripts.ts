// 판매자센터 화면에서 표를 읽는 스크립트. 읽기만 한다 — 누르거나 글자를 넣지 않는다.
export const SCAN_SCRIPT = `(() => {
  const text = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
  const rowsOf = (root) => [...root.querySelectorAll('tr, [role="row"]')]
    .filter((r) => r.closest('table, [role="grid"], [role="table"]') === root)
    .map((r) => ({
      head: !!r.closest('thead') || !!r.querySelector('th, [role="columnheader"]'),
      cells: [...r.querySelectorAll(':scope > th, :scope > td, :scope > [role="columnheader"], :scope > [role="gridcell"], :scope > [role="cell"]')].map(text)
    }))
    .filter((r) => r.cells.length > 1);
  const tables = [];
  let pending = null;
  for (const root of document.querySelectorAll('table, [role="grid"], [role="table"]')) {
    const rows = rowsOf(root);
    if (!rows.length) continue;
    const headRows = rows.filter((r) => r.head);
    const body = rows.filter((r) => !r.head).map((r) => r.cells);
    const headers = headRows.length ? headRows[headRows.length - 1].cells : null;
    // 머리글 표와 본문 표가 나뉜 그리드
    if (headers && !body.length) { pending = headers; continue; }
    if (headers) tables.push({ headers, rows: body });
    else if (pending && body[0] && body[0].length === pending.length) tables.push({ headers: pending, rows: body });
    else if (body.length > 1) tables.push({ headers: body[0], rows: body.slice(1) });
    pending = null;
  }
  // 실제로 눈에 보이는가 — 로그인 뒤에도 로그인 칸을 밑에 깔아 두는 곳(현대홈 파트너)이 있어 다른 화면에 덮였으면 안 보이는 것으로 친다
  const onTop = (el) => {
    const r = el.getBoundingClientRect();
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
    if (r.width < 2 || r.height < 2 || (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) return false;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    // 스크롤해야 보이는 자리는 덮였는지 알 수 없어 보이는 것으로 친다
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return x >= 0 && y >= 0;
    const top = document.elementFromPoint(x, y);
    return !top || top === el || el.contains(top) || top.contains(el) || top.tagName === 'LABEL';
  };
  const page = text(document.body || document.documentElement).slice(0, 3000);
  // 로그인된 증거 — 짧은 글자·이름표가 '로그아웃' 인 요소. 접힌 메뉴 안에 있어도 센다
  const OUT = /^(로그\\s*아웃|log\\s?-?out|sign\\s?-?out|退出登录)$/i;
  const signedIn = [...document.querySelectorAll('a, button, input, img, span, div, li, p, em, strong, [role]')].some((el) =>
    [el.childElementCount < 3 ? el.textContent : '', el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('alt'), el.type === 'button' || el.type === 'submit' ? el.value : ''].some((v) => v && v.length < 40 && OUT.test(v.trim()))
  ) ||
    // 글자 없이 그림만 있는 로그아웃 단추(현대홈 파트너 등) — 화면에 보이는 것만 센다
    [...document.querySelectorAll('[id*="logout" i], [class*="logout" i], [id*="log_out" i], [class*="log-out" i]')].some(onTop);
  return {
    signedIn,
    tables,
    // 롯데홈 파트너는 비밀번호 칸이 type=text 라 칸 이름(…dvLogin…edUserPw)으로도 찾는다
    login: [...document.querySelectorAll('input[type="password"], input[type="text"][id*="login" i][id*="userpw" i]')].some(onTop),
    blocked: page.length < 1500 && /captcha|보안문자|자동입력 방지|access denied|접근이 차단|비정상적인 접근/i.test(page)
  };
})()`

/** 로그인 화면의 비어 있는 아이디 칸에 아이디만 넣는다. 비밀번호 칸은 건드리지 않고 누르지도 않는다 */
export function fillLoginId(loginId: string): string {
  return `(async () => {
  for (let i = 0; i < 10; i++) {
    const seen = [...document.querySelectorAll('input')].filter((x) => x.offsetParent !== null);
    const pw = seen.findIndex((x) => x.type === 'password');
    const box = pw < 0 ? null : seen.slice(0, pw).reverse().find((x) => ['text', 'email', ''].includes(x.type));
    if (box) {
      if (box.value) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, ${JSON.stringify(loginId)});
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
})()`
}
