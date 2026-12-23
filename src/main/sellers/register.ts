// 판매처 IPC 등록. handlers.ts 는 이 함수 하나만 부른다
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { IPC } from '../../shared/ipc'
import type { SellerBounds, SellerPageKind } from '../../shared/sellers'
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
  s.start()
  return s
}
