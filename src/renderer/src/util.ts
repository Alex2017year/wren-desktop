export const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2)

export function fileToImage(file: File): Promise<{ mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => {
      const s = String(r.result)
      const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.*)$/.exec(s)
      if (!m) reject(new Error('不支持的图片格式'))
      else resolve({ mediaType: m[1] as 'image/png', data: m[2] })
    }
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}
