// 판매처 전용 브라우저 — 소싱처를 쓰는 삼바브라우저와 실행 파일·창·로그인 저장 폴더가 모두 다르다.
// 판매처 화면(SellersPage)과 SellerService 만 띄운다. 창을 닫아도 작업표시줄 알림 영역에서 로그인을 계속 유지한다.
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
  type IpcMainInvokeEvent
} from 'electron'
import { chromeUserAgent } from '../main/browser/webstore-ua'
import { registerSellers } from '../main/sellers/register'
import type { SellerService } from '../main/sellers/service'
import { readMesibeAccounts } from './mesibe'

const TITLE = '삼바 판매처'

// 로그인은 실행 파일 옆 data 폴더에 둔다. 소싱처 브라우저의 자료 폴더는 열지 않는다
app.setPath(
  'userData',
  process.env.SAMBA_SELLERS_DATA || join(process.execPath, '..', '..', 'data')
)
// 삼바브라우저와 같은 이유: 가려진 창 멈춤과 저절로 뜨는 암호 키 창을 막는다
app.commandLine.appendSwitch(
  'disable-features',
  'CalculateNativeWinOcclusion,WebAuthenticationConditionalUI'
)
app.userAgentFallback = chromeUserAgent(app.userAgentFallback)
app.setAppUserModelId(process.execPath)

let win: BrowserWindow | null = null
let tray: Tray | null = null
let sellers: SellerService | null = null
let quitting = false

const icon = (): Electron.NativeImage => nativeImage.createFromPath(join(__dirname, '../icon.ico'))

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1500,
    height: 950,
    title: TITLE,
    icon: icon(),
    autoHideMenuBar: true,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: join(__dirname, '../preload/sellers.js'),
      sandbox: true,
      contextIsolation: true
    }
  })
  w.on('page-title-updated', (e) => e.preventDefault())
  // 닫기 단추는 숨기기만 한다 — 끄면 로그인 유지 접속도 멈춘다
  w.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    w.hide()
  })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  void w.loadFile(join(__dirname, '../renderer/sellers.html'))
  return w
}

function showWindow(): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function guard(e: IpcMainInvokeEvent): BrowserWindow {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) throw new Error('forbidden')
  return win
}

async function wrap<T>(
  fn: () => T | Promise<T>
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await fn() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function quit(): Promise<void> {
  const r = await dialog.showMessageBox({
    type: 'question',
    title: TITLE,
    message: '판매처 브라우저를 끌까요?',
    detail: '꺼 두는 동안에는 로그인 유지 접속이 멈춥니다.',
    buttons: ['계속 켜 두기', '끄기'],
    defaultId: 0,
    cancelId: 0
  })
  if (r.response === 1) app.quit()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)
  app.on('before-quit', () => (quitting = true))
  app.on('will-quit', () => sellers?.dispose())
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    sellers = registerSellers({
      handle: (channel, fn) => {
        ipcMain.handle(channel, (e, ...args) =>
          wrap(() => {
            guard(e)
            return fn(...(args as Parameters<typeof fn>))
          })
        )
      },
      handleWin: (channel, fn) => {
        ipcMain.handle(channel, (e, ...args) => wrap(() => fn(guard(e), ...(args as never))))
      },
      send: (channel, payload) => {
        if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
      },
      appWindow: () => win
    })
    ipcMain.handle('sellers:importMesibe', (e) =>
      wrap(async () => {
        guard(e)
        const rows = await readMesibeAccounts()
        return sellers!.importMesibe(rows)
      })
    )
    win = createWindow()
    tray = new Tray(icon())
    tray.setToolTip(TITLE)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '열기', click: showWindow },
        { type: 'separator' },
        { label: '끄기…', click: () => void quit() }
      ])
    )
    tray.on('click', showWindow)
  })
}
