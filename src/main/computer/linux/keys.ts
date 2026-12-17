// Key combos in macctl's vocabulary ("cmd+shift+t", "return", "pgdn") → X keysym chords for
// xdotool ("ctrl+shift+t", "Return", "Next"). Pure, so it is unit tested.
//
// cmd/command become ctrl, so the shortcuts the instant voice commands and the model know from the
// Mac (cmd+c, cmd+t, cmd+w) do the same thing on Linux. super/meta/win stay the Super key.

const MODIFIERS: Record<string, string> = {
  cmd: 'ctrl', command: 'ctrl', ctrl: 'ctrl', control: 'ctrl', primary: 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt',
  shift: 'shift',
  super: 'super', meta: 'super', win: 'super', windows: 'super'
}

const ALIASES: Record<string, string> = {
  ret: 'return', bksp: 'backspace', back_space: 'backspace', del: 'delete', forwarddelete: 'delete',
  arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
  pgup: 'pageup', pgdn: 'pagedown', prior: 'pageup', next: 'pagedown', page_up: 'pageup', page_down: 'pagedown',
  escape_key: 'escape', esc: 'escape', enter: 'return'
}

const KEYSYMS: Record<string, string> = {
  return: 'Return', kp_enter: 'KP_Enter', tab: 'Tab', space: 'space', backspace: 'BackSpace', delete: 'Delete',
  escape: 'Escape', left: 'Left', right: 'Right', up: 'Up', down: 'Down', home: 'Home', end: 'End',
  pageup: 'Prior', pagedown: 'Next', insert: 'Insert', help: 'Help', capslock: 'Caps_Lock',
  volumeup: 'XF86AudioRaiseVolume', volumedown: 'XF86AudioLowerVolume', mute: 'XF86AudioMute',
  plus: 'plus', minus: 'minus', equal: 'equal', comma: 'comma', period: 'period', slash: 'slash',
  semicolon: 'semicolon', apostrophe: 'apostrophe', quote: 'apostrophe', bracketleft: 'bracketleft',
  bracketright: 'bracketright', backslash: 'backslash', grave: 'grave',
  '=': 'equal', '-': 'minus', ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon', "'": 'apostrophe',
  '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '`': 'grave'
}

export interface Chord {
  /** xdotool modifier names, in the order given, without duplicates. */
  mods: string[]
  /** X keysym, or null when only modifiers were named. */
  key: string | null
}

function keysym(name: string): string | null {
  const n = ALIASES[name] ?? name
  if (/^[a-z0-9]$/.test(n)) return n
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(n)) return n.toUpperCase()
  return KEYSYMS[n] ?? null
}

/** Parses a combo. Throws on unknown keys or more than one non-modifier key. */
export function parseChord(combo: string): Chord {
  const trimmed = combo.trim()
  const parts = trimmed.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
  // A bare "+" or a combo ending in "++" means the plus key.
  if (trimmed === '+' || trimmed.endsWith('++')) parts.push('plus')
  const mods: string[] = []
  let key: string | null = null
  for (const p of parts) {
    const m = MODIFIERS[p]
    if (m) {
      if (!mods.includes(m)) mods.push(m)
      continue
    }
    const k = keysym(p)
    if (!k) throw new Error(`Unknown key: ${p}`)
    if (key) throw new Error(`Only one key per combo: ${combo}`)
    key = k
  }
  if (!key && mods.length === 0) throw new Error(`Empty key combo: ${combo}`)
  return { mods, key }
}

/** Only modifiers, as used by clicks and scrolls ("shift", "cmd+shift"). Empty string → none. */
export function parseModifiers(s: string | undefined): string[] {
  if (!s || !s.trim()) return []
  const c = parseChord(s)
  if (c.key) throw new Error(`Expected only modifier keys, got: ${s}`)
  return c.mods
}

/** The argument for `xdotool key`: "ctrl+shift+t", or the modifiers alone. */
export function xdotoolChord(c: Chord): string {
  return [...c.mods, ...(c.key ? [c.key] : [])].join('+')
}
