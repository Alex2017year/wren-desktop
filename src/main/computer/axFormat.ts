import type { AXNode, AXTree } from './desktopHelper'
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
/** Containers that only lay things out. Without a label or state of their own they are left out. */
const LAYOUT_ROLES = new Set([
  'AXGroup', 'AXScrollArea', 'AXSplitGroup', 'AXSplitter', 'AXUnknown', 'AXLayoutArea', 'AXLayoutItem', 'AXLayoutRow',
  'AXMatte', 'AXGrowArea', 'AXScrollBar', 'AXValueIndicator', 'AXRuler', 'AXRulerMarker'
])

const PASSIVE_ACTIONS = new Set(['AXScrollToVisible', 'AXShowMenu', 'dodefault', 'showcontextmenu'])

function isLayout(n: AXNode): boolean {
  if (!LAYOUT_ROLES.has(n.role)) return false
  if (clean(n.title, 1) || clean(n.description, 1) || clean(n.value, 1)) return false
  if (n.focused || n.selected) return false
  // Every Chromium node offers "do default" and a context menu; neither makes a container worth showing.
  return !(n.actions ?? []).some((a) => !PASSIVE_ACTIONS.has(a))
}

/**
 * Drops unlabeled layout containers and moves their children up, the way Skydive prunes the
 * accessibility tree before it reaches the model (about half the nodes of a typical window are
 * groups and scroll areas with nothing to read or press). Refs stay as the helper gave them.
 */
export function pruneAXTree(nodes: AXNode[]): AXNode[] {
  const out: AXNode[] = []
  // Stack of [original depth, dropped?] for the current ancestors.
  const stack: Array<{ depth: number; dropped: boolean }> = []
  for (const n of nodes) {
    while (stack.length && stack[stack.length - 1].depth >= n.depth) stack.pop()
    const droppedAbove = stack.filter((a) => a.dropped).length
    const drop = isLayout(n)
    stack.push({ depth: n.depth, dropped: drop })
    if (drop) continue
    // A static text that only repeats its parent's label adds nothing.
    const prev = out[out.length - 1]
    if (n.role === 'AXStaticText' && prev && prev.depth === n.depth - droppedAbove - 1) {
      const t = clean(n.value || n.title, 200)
      if (t && (t === clean(prev.title, 200) || t === clean(prev.description, 200))) continue
    }
    out.push({ ...n, depth: n.depth - droppedAbove })
  }
  return out
}

export function formatAXTree(tree: AXTree, geometry?: ShotGeometry, opts: { prune?: boolean } = {}): string {
  const lines: string[] = [`App: ${tree.app.name} (${tree.app.bundleId}, pid ${tree.app.pid})`]
  const nodes = opts.prune === false ? tree.nodes : pruneAXTree(tree.nodes)
  for (const n of nodes) {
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
