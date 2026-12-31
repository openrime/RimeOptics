import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ProjectBridge } from '../shared/contracts'
import { translate, type Locale, type Translator } from '../shared/i18n'

interface I18nValue { locale: Locale; t: Translator; setLocale: (locale: Locale) => void }
const Context = createContext<I18nValue | null>(null)
export function I18nProvider({ bridge, children, initialLocale = 'zh-CN' }: { bridge?: ProjectBridge; children: ReactNode; initialLocale?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale)
  const [error, setError] = useState(false)
  const [ready, setReady] = useState(!bridge)
  const writes = useRef(Promise.resolve())
  const selectionRevision = useRef(0)
  useEffect(() => {
    let active = true
    const revision = selectionRevision.current
    setReady(!bridge)
    void bridge?.getLocale().then(value => {
      if (active && revision === selectionRevision.current) { setLocaleState(value); setReady(true) }
    }).catch(() => { if (active) setReady(true) })
    return () => { active = false }
  }, [bridge])
  useEffect(() => { document.documentElement.lang = locale }, [locale])
  const setLocale = (value: Locale) => {
    if (!ready) return
    const revision = ++selectionRevision.current
    writes.current = writes.current.then(async () => {
      try {
        const saved = bridge ? await bridge.setLocale(value) : value
        if (revision === selectionRevision.current) {
          setLocaleState(saved)
          setError(false)
        }
      } catch {
        let persisted = locale
        try { persisted = bridge ? await bridge.getLocale() : locale } catch {}
        if (revision === selectionRevision.current) {
          setLocaleState(persisted)
          setError(true)
        }
      }
    })
  }
  return <Context.Provider value={{ locale, setLocale, t: (key, ...args) => translate(locale, key, ...args) }}>{error && <div role="alert">{translate(locale, 'app.localeSaveFailed')}</div>}{children}</Context.Provider>
}
export function useI18n(): I18nValue {
  const value = useContext(Context)
  if (!value) throw new Error('I18nProvider is missing')
  return value
}
