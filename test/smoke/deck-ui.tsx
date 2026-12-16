// Visual and click-through check of the 更新 PPT 指标页 panel, backed by the real DeckService.
// Bundle for node (cjs), load in an Electron window with nodeIntegration, and drive it from deck-smoke.
import { createRoot } from 'react-dom/client'
import { access, readFile, writeFile } from 'node:fs/promises'
import { DeckService } from '../../src/main/deck/service'
import { DeckPanel } from '../../src/renderer/src/components/DeckPanel'

const q = new URLSearchParams(location.search)
const pptx = q.get('pptx')!
const data = q.getAll('data')
const svc = new DeckService({
  fs: {
    read: (p) => readFile(p),
    write: (p, d) => writeFile(p, d),
    exists: (p) =>
      access(p).then(
        () => true,
        () => false
      )
  }
})
const written: string[] = []
;(window as unknown as { wren: unknown; deckWritten: string[] }).deckWritten = written
;(window as unknown as { wren: unknown }).wren = {
  deck: {
    pickPptx: async () => pptx,
    pickData: async () => data,
    analyze: (req: Parameters<DeckService['analyze']>[0]) => svc.analyze(req),
    cancel: async () => {},
    edit: (id: string, e: Parameters<DeckService['edit']>[1]) => svc.edit(id, e),
    write: async (id: string) => {
      const r = await svc.write(id)
      written.push(r.path)
      return r
    },
    open: async () => true
  }
}
document.documentElement.dataset.theme = q.get('theme') ?? 'light'
createRoot(document.getElementById('root')!).render(
  <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', width: 560 }}>
    <DeckPanel />
  </div>
)
