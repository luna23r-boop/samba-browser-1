// 판매처 전용 브라우저의 화면이 쓰는 API. window.samba 중 sellers 만 있다(형태는 preload/renderer.ts 와 같다)
import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc'

const call =
  (channel: string) =>
  (...args: unknown[]): Promise<unknown> =>
    ipcRenderer.invoke(channel, ...args)

contextBridge.exposeInMainWorld('samba', {
  sellers: {
    list: call(IPC.sellersList),
    add: call(IPC.sellersAdd),
    remove: call(IPC.sellersRemove),
    show: call(IPC.sellersShow),
    hide: call(IPC.sellersHide),
    go: call(IPC.sellersGo),
    assign: call(IPC.sellersAssign),
    read: call(IPC.sellersRead),
    done: call(IPC.sellersAlertDone),
    setSetting: call(IPC.sellersSetSetting),
    exportOrders: call(IPC.sellersExport),
    logout: call(IPC.sellersLogout),
    importMesibe: call('sellers:importMesibe'),
    onUpdated: (cb: (s: unknown) => void): (() => void) => {
      const h = (_: unknown, s: unknown): void => cb(s)
      ipcRenderer.on(IPC.sellersUpdated, h)
      return () => ipcRenderer.off(IPC.sellersUpdated, h)
    }
  }
})
