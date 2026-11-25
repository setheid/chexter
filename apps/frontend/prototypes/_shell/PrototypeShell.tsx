/**
 * Prototype shell: renders one variant in one state, chosen via URL params,
 * with a small floating toolbar for switching. Shared by every prototype in
 * the project; don't put feature code here.
 *
 *   ?variant=B        which direction to show
 *   ?state=empty      which fixture state to render
 *   ?chrome=0         hide the toolbar (used for screenshots)
 *
 * Styled with inline styles so it doesn't depend on, or leak into, the app's
 * styling system.
 */
import { useEffect, useState, type ComponentType, type CSSProperties } from 'react'

export type VariantDef<S extends string> = {
  label: string
  rationale?: string
  Component: ComponentType<{ state: S }>
}

type Props<S extends string> = {
  title: string
  variants: Record<string, VariantDef<S>>
  states: readonly S[]
}

function readParams() {
  const p = new URLSearchParams(window.location.search)
  return { variant: p.get('variant'), state: p.get('state'), chrome: p.get('chrome') !== '0' }
}

export function PrototypeShell<S extends string>({ title, variants, states }: Props<S>) {
  const [params, setParams] = useState(readParams)
  const [open, setOpen] = useState(true)

  useEffect(() => {
    const onPop = () => setParams(readParams())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const variantKeys = Object.keys(variants)
  const variantKey = params.variant && variants[params.variant] ? params.variant : variantKeys[0]
  const state = (params.state && states.includes(params.state as S) ? params.state : states[0]) as S
  const variant = variants[variantKey]

  const update = (key: 'variant' | 'state', value: string) => {
    const url = new URL(window.location.href)
    url.searchParams.set(key, value)
    window.history.replaceState(null, '', url)
    setParams(readParams())
  }

  if (!variant) return <p style={{ padding: 24 }}>No variants defined.</p>
  const { Component } = variant

  return (
    <>
      <Component key={`${variantKey}:${state}`} state={state} />
      {params.chrome && (
        <div style={bar} data-prototype-chrome>
          {open ? (
            <>
              <strong style={{ fontWeight: 600 }}>{title}</strong>
              {variantKeys.length > 1 && (
                <label style={field}>
                  Variant
                  <select style={select} value={variantKey} onChange={(e) => update('variant', e.target.value)}>
                    {variantKeys.map((k) => (
                      <option key={k} value={k}>{variants[k].label}</option>
                    ))}
                  </select>
                </label>
              )}
              <label style={field}>
                State
                <select style={select} value={state} onChange={(e) => update('state', e.target.value)}>
                  {states.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
              {variant.rationale && <span style={{ opacity: 0.7, maxWidth: 260 }}>{variant.rationale}</span>}
              <button style={btn} onClick={() => setOpen(false)} aria-label="Collapse prototype toolbar">–</button>
            </>
          ) : (
            <button style={btn} onClick={() => setOpen(true)} aria-label="Expand prototype toolbar">Prototype ▸</button>
          )}
        </div>
      )}
    </>
  )
}

const bar: CSSProperties = {
  position: 'fixed', right: 12, bottom: 12, zIndex: 2147483647,
  display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
  padding: '8px 12px', borderRadius: 8, maxWidth: 'calc(100vw - 24px)',
  background: 'rgba(20,20,24,0.92)', color: '#fff',
  font: '12px/1.4 system-ui, sans-serif', boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
}
const field: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6 }
const select: CSSProperties = { font: 'inherit', padding: '2px 4px', borderRadius: 4 }
const btn: CSSProperties = {
  font: 'inherit', color: 'inherit', background: 'transparent',
  border: '1px solid rgba(255,255,255,0.3)', borderRadius: 4, padding: '2px 8px', cursor: 'pointer',
}
