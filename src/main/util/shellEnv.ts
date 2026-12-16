import { execFile } from 'node:child_process'

let cached: Promise<Record<string, string>> | null = null

/**
 * Apps started from Finder get a bare PATH (/usr/bin:/bin...), so `npx`, `uvx` or `docker` from
 * Homebrew, nvm or Volta are not found. Read PATH from the user's login shell once, like a terminal.
 */
export function loginShellEnv(): Promise<Record<string, string>> {
  if (cached) return cached
  cached = new Promise((resolve) => {
    const base: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') base[k] = v
    if (process.platform === 'win32') return resolve(base)
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
    const marker = '__WREN_PATH__'
    execFile(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], { timeout: 5000, env: base }, (err, stdout) => {
      const m = !err && String(stdout).match(new RegExp(`${marker}(.*)${marker}`))
      const extra = ['/opt/homebrew/bin', '/usr/local/bin', `${process.env.HOME}/.local/bin`, `${process.env.HOME}/.cargo/bin`]
      const parts = new Set([...(m ? m[1].split(':') : []), ...(base.PATH ?? '').split(':'), ...extra].filter(Boolean))
      resolve({ ...base, PATH: [...parts].join(':') })
    })
  })
  return cached
}
