// Pure helpers for the Linux backend: reading xprop output, finding .desktop entries, and the
// Mac app names people use mapped to common Linux apps. Kept free of I/O so they are unit tested.

/** Window ids in `xprop -root _NET_CLIENT_LIST` / `_NET_ACTIVE_WINDOW` output. */
export function parseWindowIds(out: string): string[] {
  const hash = out.indexOf('#')
  if (hash < 0) return []
  return out
    .slice(hash + 1)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^0x[0-9a-f]+$/i.test(s) && !/^0x0+$/i.test(s))
}

export interface WindowProps {
  pid: number | null
  /** WM_CLASS: [instance, class]. */
  wmClass: [string, string] | null
  title: string
  hidden: boolean
  /** _NET_WM_WINDOW_TYPE is NORMAL or DIALOG (or unset). */
  normal: boolean
}

function unquoteList(v: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(v))) out.push(m[1].replace(/\\(.)/g, '$1'))
  return out
}

/** Parses `xprop -id W _NET_WM_PID WM_CLASS _NET_WM_NAME WM_NAME _NET_WM_STATE _NET_WM_WINDOW_TYPE`. */
export function parseWindowProps(out: string): WindowProps {
  const props: WindowProps = { pid: null, wmClass: null, title: '', hidden: false, normal: true }
  let legacyTitle = ''
  for (const line of out.split('\n')) {
    const m = /^([A-Z_]+)\([A-Z0-9_]+\)\s*=\s*(.*)$/.exec(line.trim())
    if (!m) continue
    const [, name, value] = m
    if (name === '_NET_WM_PID') {
      const n = Number(value)
      props.pid = Number.isSafeInteger(n) && n > 0 ? n : null
    } else if (name === 'WM_CLASS') {
      const v = unquoteList(value)
      if (v.length >= 2) props.wmClass = [v[0], v[1]]
      else if (v.length === 1) props.wmClass = [v[0], v[0]]
    } else if (name === '_NET_WM_NAME') {
      props.title = unquoteList(value)[0] ?? ''
    } else if (name === 'WM_NAME') {
      legacyTitle = unquoteList(value)[0] ?? ''
    } else if (name === '_NET_WM_STATE') {
      props.hidden = /_NET_WM_STATE_HIDDEN/.test(value)
    } else if (name === '_NET_WM_WINDOW_TYPE') {
      props.normal = /_NET_WM_WINDOW_TYPE_(NORMAL|DIALOG)/.test(value)
    }
  }
  if (!props.title) props.title = legacyTitle
  return props
}

export interface DesktopEntry {
  /** File name without .desktop, e.g. "org.gnome.TextEditor". */
  id: string
  name: string
  /** Localised names (Name[zh_CN] and the like). */
  names: string[]
  exec: string[]
  wmClass?: string
  noDisplay: boolean
}

/** Parses a .desktop file. Null for anything that is not a launchable application. */
export function parseDesktopEntry(id: string, text: string): DesktopEntry | null {
  let inMain = false
  const kv: Record<string, string> = {}
  const names: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('[')) {
      inMain = line === '[Desktop Entry]'
      continue
    }
    if (!inMain || !line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const k = line.slice(0, eq).trim()
    const v = line.slice(eq + 1).trim()
    if (/^Name\[[^\]]+\]$/.test(k)) names.push(v)
    else if (!(k in kv)) kv[k] = v
  }
  if (kv.Type !== 'Application' || !kv.Name || !kv.Exec || kv.Hidden === 'true') return null
  const exec = splitExec(kv.Exec)
  if (exec.length === 0) return null
  return {
    id,
    name: kv.Name,
    names,
    exec,
    wmClass: kv.StartupWMClass || undefined,
    noDisplay: kv.NoDisplay === 'true'
  }
}

/** Splits an Exec= line into argv, honouring quotes and dropping field codes (%f, %U, …). */
export function splitExec(exec: string): string[] {
  const argv: string[] = []
  let cur = ''
  let quoted = false
  let any = false
  for (let i = 0; i < exec.length; i++) {
    const c = exec[i]
    if (quoted) {
      if (c === '\\' && i + 1 < exec.length) cur += exec[++i]
      else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') {
      quoted = true
      any = true
    } else if (c === ' ' || c === '\t') {
      if (cur || any) argv.push(cur)
      cur = ''
      any = false
    } else {
      cur += c
      any = true
    }
  }
  if (cur || any) argv.push(cur)
  return argv
    .filter((a) => !/^%[fFuUdDnNickvm]$/.test(a))
    .map((a) => a.replace(/%%/g, '%'))
}

/** Mac app names (what canonicalApp and the model say) → Linux apps to try, in order. */
export const LINUX_APP_ALIASES: Record<string, string[]> = {
  safari: ['firefox', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'],
  'google chrome': ['google-chrome', 'chromium', 'chromium-browser'],
  chrome: ['google-chrome', 'chromium', 'chromium-browser'],
  terminal: ['gnome-terminal', 'org.gnome.Terminal', 'org.gnome.Console', 'konsole', 'xfce4-terminal', 'xterm'],
  textedit: ['org.gnome.TextEditor', 'gnome-text-editor', 'org.gnome.gedit', 'gedit', 'kate', 'mousepad', 'xed'],
  finder: ['org.gnome.Nautilus', 'nautilus', 'dolphin', 'thunar', 'nemo', 'pcmanfm'],
  'system settings': ['gnome-control-center', 'org.gnome.Settings', 'systemsettings', 'xfce4-settings-manager'],
  calculator: ['org.gnome.Calculator', 'gnome-calculator', 'kcalc', 'galculator'],
  calendar: ['org.gnome.Calendar', 'gnome-calendar'],
  mail: ['thunderbird', 'org.gnome.Evolution', 'evolution'],
  notes: ['org.gnome.TextEditor', 'gnome-text-editor', 'gedit', 'obsidian'],
  'activity monitor': ['gnome-system-monitor', 'org.gnome.SystemMonitor', 'plasma-systemmonitor', 'xfce4-taskmanager'],
  preview: ['org.gnome.Evince', 'evince', 'org.gnome.Loupe', 'eog', 'okular'],
  photos: ['org.gnome.Loupe', 'eog', 'shotwell', 'gwenview'],
  music: ['rhythmbox', 'spotify'],
  'app store': ['org.gnome.Software', 'gnome-software', 'plasma-discover']
}

/** How well a desktop entry matches what the user asked for; 0 = not at all. */
export function scoreEntry(e: DesktopEntry, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const bin = (e.exec[0] ?? '').split('/').pop()!.toLowerCase()
  const id = e.id.toLowerCase()
  const short = id.split('.').pop()!
  const name = e.name.toLowerCase()
  const exact = [name, id, short, bin, (e.wmClass ?? '').toLowerCase(), ...e.names.map((n) => n.toLowerCase())]
  let score = 0
  if (exact.includes(q)) score = 100
  else if (name.startsWith(q) || e.names.some((n) => n.toLowerCase().startsWith(q))) score = 60
  else if (name.includes(q) || id.includes(q)) score = 30
  if (score && e.noDisplay) score -= 20
  return Math.max(0, score)
}

/** Best entry for a query, trying the Linux aliases of Mac names too. */
export function findEntry(entries: DesktopEntry[], query: string): DesktopEntry | null {
  const tries = [query, ...(LINUX_APP_ALIASES[query.trim().toLowerCase()] ?? [])]
  for (const t of tries) {
    let best: DesktopEntry | null = null
    let bestScore = 0
    for (const e of entries) {
      const s = scoreEntry(e, t)
      if (s > bestScore) {
        best = e
        bestScore = s
      }
    }
    // An alias only counts when it matches exactly; a fuzzy hit on "chrome" for Safari is wrong.
    if (best && (t === query ? bestScore >= 30 : bestScore >= 100)) return best
  }
  return null
}

/** Whether a running window class belongs to what the user asked for. */
export function classMatches(wmClass: [string, string] | null, query: string, entry?: DesktopEntry | null): boolean {
  if (!wmClass) return false
  const have = wmClass.map((s) => s.toLowerCase())
  const want = new Set<string>([query.trim().toLowerCase(), ...(LINUX_APP_ALIASES[query.trim().toLowerCase()] ?? [])])
  if (entry) {
    want.add(entry.name.toLowerCase())
    want.add(entry.id.toLowerCase())
    want.add(entry.id.toLowerCase().split('.').pop()!)
    want.add((entry.exec[0] ?? '').split('/').pop()!.toLowerCase())
    if (entry.wmClass) want.add(entry.wmClass.toLowerCase())
  }
  for (const w of want) {
    if (!w) continue
    if (have.includes(w)) return true
    if (have.some((h) => h.split('.').pop() === w.split('.').pop())) return true
  }
  return false
}
