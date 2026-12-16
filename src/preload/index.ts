import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentEvent,
  Attachment,
  Conversation,
  ConversationSummary,
  HudState,
  Part,
  PermissionStatus,
  Settings,
  SettingsUpdate
} from '@shared/types'

const on = <T>(channel: string, cb: (v: T) => void): (() => void) => {
  const h = (_e: unknown, v: T): void => cb(v)
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.removeListener(channel, h)
}

const api = {
  platform: process.platform,
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    update: (u: SettingsUpdate): Promise<Settings> => ipcRenderer.invoke('settings:update', u)
  },
  conversations: {
    list: (): Promise<ConversationSummary[]> => ipcRenderer.invoke('conv:list'),
    get: (id: string): Promise<Conversation | undefined> => ipcRenderer.invoke('conv:get', id),
    create: (): Promise<Conversation> => ipcRenderer.invoke('conv:new'),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('conv:delete', id),
    setComputerUse: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('conv:setComputerUse', id, on)
  },
  agent: {
    send: (id: string, parts: Part[]): Promise<void> => ipcRenderer.invoke('agent:send', id, parts),
    stop: (id: string): Promise<void> => ipcRenderer.invoke('agent:stop', id),
    onEvent: (cb: (e: AgentEvent) => void) => on<AgentEvent>('agent:event', cb)
  },
  browser: {
    attach: (webContentsId: number): Promise<void> => ipcRenderer.invoke('browser:attach', webContentsId),
    pick: (): Promise<Attachment | null> => ipcRenderer.invoke('browser:pick'),
    cancelPick: (): Promise<void> => ipcRenderer.invoke('browser:cancelPick'),
    pageAttachment: (): Promise<Attachment> => ipcRenderer.invoke('browser:pageAttachment'),
    onOpenRequest: (cb: () => void) => on<void>('browser:open', cb)
  },
  permissions: {
    check: (): Promise<PermissionStatus> => ipcRenderer.invoke('permissions:check'),
    request: (kind: 'accessibility' | 'screenRecording'): Promise<PermissionStatus> =>
      ipcRenderer.invoke('permissions:request', kind)
  },
  hud: {
    onState: (cb: (s: HudState) => void) => on<HudState>('hud:state', cb),
    stop: (): void => ipcRenderer.send('hud:stop')
  }
}

export type WrenApi = typeof api

contextBridge.exposeInMainWorld('wren', api)
