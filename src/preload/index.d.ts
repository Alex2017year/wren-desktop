import type { WrenApi } from './index'

declare global {
  interface Window {
    wren: WrenApi
  }
}

export {}
