import type { AXTree } from './macHelper'
import { toShotPoint, type ShotGeometry } from './geometry'

const ROLE_NAMES: Record<string, string> = {
  AXButton: 'button', AXCheckBox: 'checkbox', AXRadioButton: 'radio', AXTextField: 'textfield',
  AXTextArea: 'textarea', AXStaticText: 'text', AXLink: 'link', AXMenuItem: 'menuitem', AXMenuBarItem: 'menubaritem',
  AXMenuButton: 'menubutton', AXPopUpButton: 'popup', AXComboBox: 'combobox', AXSlider: 'slider', AXTabGroup: 'tabs',
  AXTab: 'tab', AXWindow: 'window', AXSheet: 'sheet', AXDialog: 'dialog', AXToolbar: 'toolbar', AXGroup: 'group',
  AXScrollArea: 'scrollarea', AXTable: 'table', AXOutline: 'outline', AXRow: 'row', AXCell: 'cell', AXList: 'list',
  AXImage: 'image', AXWebArea: 'webarea', AXHeading: 'heading', AXSplitGroup: 'splitgroup', AXDisclosureTriangle: 'disclosure',
  AXSearchField: 'searchfield', AXIncrementor: 'stepper', AXColorWell: 'colorwell', AXMenu: 'menu', AXMenuBar: 'menubar'
}

function clean(s: string | undefined, max: number): string {
  if (!s) return ''
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

/**
 * Renders an Accessibility tree as compact indented lines, one element per line:
 *   - button "Send" [ref=a3.17] @(812,540)
 * The @(x,y) is the element centre in screenshot pixels (when on the captured display), so the
 * model can either act by ref (mac_ax_action) or click by coordinate.
 */
export function formatAXTree(tree: AXTree, geometry?: ShotGeometry): string {
  const lines: string[] = [`App: ${tree.app.name} (${tree.app.bundleId}, pid ${tree.app.pid})`]
  for (const n of tree.nodes) {
    const role = ROLE_NAMES[n.role] ?? n.role.replace(/^AX/, '').toLowerCase()
    const label = clean(n.title, 100) || clean(n.description, 100) || clean(n.help, 60)
    let s = `${'  '.repeat(n.depth)}- ${role}`
    if (n.subrole && n.subrole !== 'AXUnknown') s += `(${n.subrole.replace(/^AX/, '')})`
    if (label) s += ` "${label.replace(/"/g, "'")}"`
    const value = clean(n.value, 120)
    if (value && value !== label) s += ` value="${value.replace(/"/g, "'")}"`
    s += ` [ref=${n.ref}]`
    if (n.enabled === false) s += ' [disabled]'
    if (n.focused) s += ' [focused]'
    if (n.selected) s += ' [selected]'
    if (n.frame && geometry && n.frame.width > 0 && n.frame.height > 0) {
      const [x, y] = toShotPoint(geometry, { x: n.frame.x + n.frame.width / 2, y: n.frame.y + n.frame.height / 2 })
      if (x >= 0 && y >= 0 && x < geometry.width && y < geometry.height) s += ` @(${x},${y})`
      else s += ' (offscreen)'
    }
    lines.push(s)
  }
  if (tree.truncated) lines.push('[Tree truncated. Ask for a deeper/larger tree or narrow to a window.]')
  return lines.join('\n')
}
