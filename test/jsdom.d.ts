// jsdom ships without types and @types/jsdom is not a dependency; the tests only need this much.
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string, options?: { runScripts?: 'dangerously' | 'outside-only'; url?: string })
    readonly window: Window & typeof globalThis & { eval(code: string): unknown }
  }
}
