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
  const page = text(document.body || document.documentElement).slice(0, 3000);
  return {
    tables,
    login: [...document.querySelectorAll('input[type="password"]')].some((i) => i.offsetParent !== null),
    blocked: page.length < 1500 && /captcha|보안문자|자동입력 방지|access denied|접근이 차단|비정상적인 접근/i.test(page)
  };
})()`
