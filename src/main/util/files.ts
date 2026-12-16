import { safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'

export async function readJSON<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** Write via a temp file and rename, so a crash never leaves half a file. */
export async function writeJSON(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value), 'utf8')
  await fs.rename(tmp, path)
}

/** Encrypt with the OS keychain (macOS Keychain via Electron safeStorage). */
export function encrypt(secret: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Keychain encryption is not available')
  return safeStorage.encryptString(secret).toString('base64')
}

export function decrypt(blob?: string): string | undefined {
  if (!blob) return undefined
  try {
    return safeStorage.decryptString(Buffer.from(blob, 'base64'))
  } catch {
    return undefined
  }
}

/** A map of secret values stored as one encrypted blob. */
export function encryptMap(values: Record<string, string>): string | undefined {
  return Object.keys(values).length ? encrypt(JSON.stringify(values)) : undefined
}

export function decryptMap(blob?: string): Record<string, string> {
  const raw = decrypt(blob)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, string>
  } catch {
    return {}
  }
}

/** Apply an edit where null means "keep the stored value" and '' means "remove". */
export function mergeSecrets(
  stored: Record<string, string>,
  edit: Record<string, string | null> | undefined
): Record<string, string> {
  if (!edit) return stored
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(edit)) {
    const key = k.trim()
    if (!key) continue
    if (v === null) {
      if (key in stored) out[key] = stored[key]
    } else if (v !== '') out[key] = v
  }
  return out
}
