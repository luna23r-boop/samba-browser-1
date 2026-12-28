// 판매처 IPC 등록. handlers.ts 는 이 함수 하나만 부른다
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import { IPC } from '../../shared/ipc'
import {
  clampReadMinutes,
  type SellerBounds,
  type SellerPageKind,
  type SellerSettings
} from '../../shared/sellers'
import { SellerService } from './service'

interface Deps {
  handle: <A extends unknown[], T>(channel: string, fn: (...args: A) => T | Promise<T>) => void
  handleWin: <A extends unknown[], T>(
    channel: string,
    fn: (win: BrowserWindow, ...args: A) => T | Promise<T>
  ) => void
  send: (channel: typeof IPC.sellersUpdated, payload: unknown) => void
  appWindow: () => BrowserWindow | null
}

function text(v: unknown, max = 2000): string {
  if (typeof v !== 'string' || v.length > max) throw new Error('값이 잘못됐어요')
  return v
}

function kindOf(v: unknown): SellerPageKind {
  if (v !== 'order' && v !== 'claim') throw new Error('화면 종류가 잘못됐어요')
  return v
}

/** 설정 한 항목을 받아 타입에 맞게 거른다 */
function settingOf(
  key: unknown,
  value: unknown
): [keyof SellerSettings, SellerSettings[keyof SellerSettings]] {
  if (key === 'sound' || key === 'alertNewOrders') {
    if (typeof value !== 'boolean') throw new Error('설정 값이 잘못됐어요')
    return [key, value]
  }
  if (key === 'readMinutes') return ['readMinutes', clampReadMinutes(value)]
  throw new Error('모르는 설정이에요')
}

function boundsOf(v: unknown): SellerBounds {
  const b = v as SellerBounds
  if (![b?.x, b?.y, b?.width, b?.height].every((n) => Number.isFinite(n))) {
    throw new Error('영역 값이 잘못됐어요')
  }
  return b
}

export function registerSellers(deps: Deps): SellerService {
  const s = new SellerService({
    file: join(app.getPath('userData'), 'sellers.json'),
    appWindow: deps.appWindow,
    changed: (snap) => deps.send(IPC.sellersUpdated, snap)
  })
  const { handle, handleWin } = deps
  handle(IPC.sellersList, () => s.snapshot())
  handle(IPC.sellersAdd, (market: unknown, label: unknown) => s.add(text(market), text(label)))
  handle(IPC.sellersRemove, (id: unknown) => s.remove(text(id)))
  handleWin(IPC.sellersShow, (win: BrowserWindow, id: unknown, b: unknown) =>
    s.show(text(id), win, boundsOf(b))
  )
  handle(IPC.sellersHide, () => s.hide())
  handle(IPC.sellersGo, (id: unknown, url: unknown) => s.go(text(id), text(url)))
  handle(IPC.sellersAssign, (id: unknown, kind: unknown) => s.assign(text(id), kindOf(kind)))
  handle(IPC.sellersRead, (id: unknown) => s.readAll(id === undefined ? undefined : text(id)))
  handle(IPC.sellersAlertDone, (id: unknown) => s.done(text(id)))
  handle(IPC.sellersSetSetting, (key: unknown, value: unknown) => {
    const [k, v] = settingOf(key, value)
    return s.setSetting(k, v)
  })
  handle(IPC.sellersLogout, (id: unknown) => s.logout(text(id)))
  // 엑셀(CSV) 내보내기 — 모은 주문을 사용자가 고른 곳에 파일로 저장한다
  handleWin(IPC.sellersExport, async (win: BrowserWindow, id: unknown, kind: unknown) => {
    const { name, text: body } = s.csvFor(text(id), kindOf(kind))
    const r = await dialog.showSaveDialog(win, {
      title: '엑셀로 내보내기',
      defaultPath: name,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (r.canceled || !r.filePath) return { saved: false }
    writeFileSync(r.filePath, body)
    return { saved: true, path: r.filePath }
  })
  s.start()
  return s
}
