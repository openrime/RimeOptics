import { useState } from 'react'
import { useI18n } from './i18n'
import {
  layoutCalloutPositions,
  type MultiConfigLayoutStack,
  type PrototypeLayoutModel,
  type PrototypeMaterialCategory,
} from '../shared/prototype-layout'

function pickZoomAdjustedScaleBar(baseSpanMm: number, zoom: number): number {
  const visibleSpan = Math.max(0.1, baseSpanMm / Math.max(0.2, zoom))
  const target = visibleSpan * 0.16
  const candidates = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500]
  let best = candidates[0]!
  let bestDiff = Infinity
  for (const c of candidates) {
    const diff = Math.abs(Math.log(c / target))
    if (diff < bestDiff) {
      bestDiff = diff
      best = c
    }
  }
  return best
}

import type { PlainMessageKey } from './optical-icons'

const MATERIAL_LEGEND_KEYS: Record<PrototypeMaterialCategory, PlainMessageKey> = {
  crown: 'layout.legendCrown',
  flint: 'layout.legendFlint',
  polymer: 'layout.legendPolymer',
  cover: 'layout.legendCover',
  mirror: 'layout.legendMirror',
  moving: 'layout.legendMoving',
}

export function PrototypeSectionCanvas({
  model,
  selectedId,
  onSelect,
  zoom = 1,
  pan = [0, 0],
  onPanChange,
  showDimensions = true,
  showCallouts = true,
  showRays = true,
  compact = false,
}: {
  model: PrototypeLayoutModel
  selectedId?: string
  onSelect?: (id: string) => void
  zoom?: number
  pan?: [number, number]
  onPanChange?: (updater: (prev: [number, number]) => [number, number]) => void
  showDimensions?: boolean
  showCallouts?: boolean
  showRays?: boolean
  compact?: boolean
}) {
  const { t } = useI18n()
  const W = 860
  const H = compact ? 250 : 360
  const padLeft = 48
  const padRight = 48
  const padTop = showCallouts ? (compact ? 52 : 66) : 28
  const padBot = showDimensions ? (compact ? 56 : 74) : 42

  const zSpan = Math.max(1e-3, model.bounds.zMax - model.bounds.zMin)
  const tSpan = Math.max(1e-3, model.bounds.tMax - model.bounds.tMin)
  const scale = Math.min((W - padLeft - padRight) / zSpan, (H - padTop - padBot) / tSpan)
  const zMid = (model.bounds.zMin + model.bounds.zMax) / 2
  const tMid = (model.bounds.tMin + model.bounds.tMax) / 2
  const cx = padLeft + (W - padLeft - padRight) / 2
  const cy = padTop + (H - padTop - padBot) / 2

  const sx = (z: number) => cx + (z - zMid) * scale
  const sy = (t: number) => cy - (t - tMid) * scale

  const axisY = sy(0)
  const axisX0 = Math.max(18, sx(model.bounds.zMin) - 22)
  const axisX1 = Math.min(W - 18, sx(model.bounds.zMax) + 22)

  const positionedCallouts = showCallouts
    ? layoutCalloutPositions(model.callouts, sx, 26, W - 26)
    : []

  const presentCategories = [...new Set(model.polygons.map(p => p.category))]
  const liveScaleMm = pickZoomAdjustedScaleBar(zSpan, zoom)
  const liveScalePx = Math.min(220, Math.max(28, liveScaleMm * scale * zoom))
  const yDimBase = H - (compact ? 32 : 42)

  return (
    <div className={`prototype-layout-wrap${compact ? ' prototype-compact' : ''}`}>
      <svg
        className="optics-svg prototype-layout-svg"
        viewBox={`0 0 ${W} ${H}`}
        aria-label={t('layout.modePrototype')}
        onPointerDown={e => {
          if (!onPanChange || e.button !== 0) return
          const svg = e.currentTarget
          try {
            svg.setPointerCapture(e.pointerId)
            svg.dataset.last = `${e.clientX},${e.clientY}`
          } catch {
            delete svg.dataset.last
          }
        }}
        onPointerMove={e => {
          if (!onPanChange) return
          const svg = e.currentTarget
          if (!svg.hasPointerCapture(e.pointerId)) return
          const last = (svg.dataset.last ?? `${e.clientX},${e.clientY}`).split(',').map(Number)
          const dx = e.clientX - last[0]!
          const dy = e.clientY - last[1]!
          const cw = svg.clientWidth > 0 ? svg.clientWidth : W
          const ch = svg.clientHeight > 0 ? svg.clientHeight : H
          onPanChange(prev => [prev[0] + (dx * W) / cw, prev[1] + (dy * H) / ch])
          svg.dataset.last = `${e.clientX},${e.clientY}`
        }}
        onPointerUp={e => {
          const svg = e.currentTarget
          delete svg.dataset.last
          try {
            if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId)
          } catch {}
        }}
        onPointerCancel={e => {
          const svg = e.currentTarget
          delete svg.dataset.last
          try {
            if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId)
          } catch {}
        }}
      >
        <g transform={`translate(${W / 2 + pan[0]} ${H / 2 + pan[1]}) scale(${zoom}) translate(${-W / 2} ${-H / 2})`}>
          {/* Optical axis centerline */}
          <line
            x1={axisX0}
            y1={axisY}
            x2={axisX1}
            y2={axisY}
            className="prototype-axis-line"
            vectorEffect="non-scaling-stroke"
          />

          {/* Meridional ray fans */}
          {showRays && model.rays.map(r => (
            <polyline
              key={r.id}
              className={`${r.role === 'chief' ? 'ray-chief' : 'ray-pupil'} prototype-ray prototype-field-${r.fieldIndex % 4}`}
              points={r.points.map(([z, tv]) => `${sx(z).toFixed(2)},${sy(tv).toFixed(2)}`).join(' ')}
              fill="none"
              vectorEffect="non-scaling-stroke"
            >
              <title>{`${r.fieldLabel} · ${r.wavelengthNm} nm`}</title>
            </polyline>
          ))}

          {/* True-scale 2D sag lens polygons */}
          {model.polygons.map(p => {
            const d = p.points.map(([z, tv], idx) => `${idx === 0 ? 'M' : 'L'}${sx(z).toFixed(2)},${sy(tv).toFixed(2)}`).join(' ') + ' Z'
            const isSel = selectedId !== undefined && selectedId === p.componentId
            const matInfo = p.refractiveIndexNd !== null
              ? ` · nd=${p.refractiveIndexNd.toFixed(4)}${p.abbeVd !== null ? ` Vd=${p.abbeVd.toFixed(1)}` : ''}`
              : ''
            return (
              <path
                key={p.id}
                d={d}
                className={`prototype-lens prototype-mat-${p.category}${isSel ? ' prototype-selected' : ''}`}
                vectorEffect="non-scaling-stroke"
                onClick={() => onSelect?.(p.componentId)}
              >
                <title>{`${p.label}${matInfo} · CT ${p.centerThicknessMm.toFixed(3)} mm · ET ${p.edgeThicknessMm.toFixed(3)} mm`}</title>
              </path>
            )
          })}

          {/* Clear-aperture tick marks */}
          {model.surfaces.map(s => (
            <g key={s.id} className="prototype-surface-ticks">
              {s.ticks.map(([a, b], idx) => (
                <line
                  key={idx}
                  x1={sx(a[0])}
                  y1={sy(a[1])}
                  x2={sx(b[0])}
                  y2={sy(b[1])}
                  className="prototype-ca-tick"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          ))}

          {/* Standard Aperture Stop T-jaw baffles */}
          {model.stops.map(s => {
            const x = sx(s.zMm)
            const yTopIn = sy(s.centerTMm + s.openingRadiusMm)
            const yTopOut = sy(s.centerTMm + s.outerRadiusMm) - 4 / zoom
            const yBotIn = sy(s.centerTMm - s.openingRadiusMm)
            const yBotOut = sy(s.centerTMm - s.outerRadiusMm) + 4 / zoom
            const cap = 4.5 / zoom
            return (
              <g
                key={s.id}
                className="prototype-stop layout-element"
                onClick={() => onSelect?.(s.componentId)}
              >
                <title>{`${s.label} · Stop Ø ${(s.openingRadiusMm * 2).toFixed(2)} mm`}</title>
                <line x1={x} y1={yTopOut} x2={x} y2={yTopIn} vectorEffect="non-scaling-stroke" />
                <line x1={x - cap} y1={yTopIn} x2={x + cap} y2={yTopIn} vectorEffect="non-scaling-stroke" />
                <line x1={x} y1={yBotIn} x2={x} y2={yBotOut} vectorEffect="non-scaling-stroke" />
                <line x1={x - cap} y1={yBotIn} x2={x + cap} y2={yBotIn} vectorEffect="non-scaling-stroke" />
              </g>
            )
          })}

          {/* Active sensor / observation plane bar */}
          {model.observations.map(o => {
            const x = sx(o.zMm)
            const y0 = sy(o.tMaxMm)
            const y1 = sy(o.tMinMm)
            const cap = 3.5 / zoom
            return (
              <g
                key={o.id}
                className="prototype-sensor layout-element"
                onClick={() => onSelect?.(o.id)}
              >
                <title>{`${o.label} · ±${o.halfHeightMm.toFixed(2)} mm`}</title>
                <line x1={x} y1={y0} x2={x} y2={y1} vectorEffect="non-scaling-stroke" />
                <line x1={x - cap} y1={y0} x2={x + cap} y2={y0} vectorEffect="non-scaling-stroke" />
                <line x1={x - cap} y1={y1} x2={x + cap} y2={y1} vectorEffect="non-scaling-stroke" />
              </g>
            )
          })}

          {/* Collision-free top leader-line callouts */}
          {showCallouts && positionedCallouts.map(({ callout, anchorX, labelX, row }) => {
            const anchorY = Math.max(padTop - 8, sy(callout.anchorTMm) - 3)
            const labelY = compact ? (row === 0 ? 18 : 31) : (row === 0 ? 22 : 38)
            const elbowY = labelY + 6
            return (
              <g
                key={callout.id}
                className="prototype-callout layout-element"
                onClick={() => onSelect?.(callout.componentId)}
              >
                <title>{callout.fullLabel}</title>
                <polyline
                  points={`${anchorX.toFixed(2)},${anchorY.toFixed(2)} ${anchorX.toFixed(2)},${elbowY.toFixed(2)} ${labelX.toFixed(2)},${(labelY + 2).toFixed(2)}`}
                  fill="none"
                  className="prototype-callout-line"
                  vectorEffect="non-scaling-stroke"
                />
                <text x={labelX} y={labelY} textAnchor="middle" fontSize={10 / zoom} className="prototype-callout-text">
                  {callout.shortLabel}
                </text>
              </g>
            )
          })}

          {/* TTL & BFL double-arrow engineering dimensions */}
          {showDimensions && model.ttlMm !== null && model.firstVertexZMm !== null && model.sensorZMm !== null && (
            <g className="prototype-dim-group">
              <line
                x1={sx(model.firstVertexZMm)}
                y1={yDimBase - 11}
                x2={sx(model.firstVertexZMm)}
                y2={yDimBase + 4}
                className="prototype-dim-ext"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={sx(model.sensorZMm)}
                y1={yDimBase - 11}
                x2={sx(model.sensorZMm)}
                y2={yDimBase + 4}
                className="prototype-dim-ext"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={sx(model.firstVertexZMm)}
                y1={yDimBase}
                x2={sx(model.sensorZMm)}
                y2={yDimBase}
                className="prototype-dim-line"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={(sx(model.firstVertexZMm) + sx(model.sensorZMm)) / 2}
                y={yDimBase - 3.5}
                textAnchor="middle"
                fontSize={10 / zoom}
                className="prototype-dim-text"
              >
                {`TTL ${model.ttlMm.toFixed(2)} mm`}
              </text>
            </g>
          )}
          {showDimensions &&
            model.bflMm !== null &&
            model.lastVertexZMm !== null &&
            model.sensorZMm !== null &&
            sx(model.sensorZMm) - sx(model.lastVertexZMm) > 32 && (
              <g className="prototype-dim-group">
                <line
                  x1={sx(model.lastVertexZMm)}
                  y1={yDimBase - 15}
                  x2={sx(model.sensorZMm)}
                  y2={yDimBase - 15}
                  className="prototype-dim-line"
                  vectorEffect="non-scaling-stroke"
                />
                <text
                  x={(sx(model.lastVertexZMm) + sx(model.sensorZMm)) / 2}
                  y={yDimBase - 18}
                  textAnchor="middle"
                  fontSize={9 / zoom}
                  className="prototype-dim-subtext"
                >
                  {`BFL ${model.bflMm.toFixed(2)} mm`}
                </text>
              </g>
            )}
        </g>

        {/* Fixed screen-space scale bar & equal-scale footer */}
        <g className="prototype-hud">
          <line x1={W - 24 - liveScalePx} y1={H - 12} x2={W - 24} y2={H - 12} className="prototype-scalebar" />
          <line x1={W - 24 - liveScalePx} y1={H - 16} x2={W - 24 - liveScalePx} y2={H - 8} className="prototype-scalebar" />
          <line x1={W - 24} y1={H - 16} x2={W - 24} y2={H - 8} className="prototype-scalebar" />
          <text x={W - 24 - liveScalePx / 2} y={H - 17} textAnchor="middle" className="prototype-hud-text">
            {`${liveScaleMm} mm`}
          </text>
          <text x={14} y={H - 10} className="prototype-hud-muted">
            {`${model.primaryWavelengthNm} nm · ${t('layout.equalScaleBadge')}`}
          </text>
        </g>
      </svg>

      {/* Compact legend & solids engineering strip */}
      <div className="prototype-meta-bar">
        <div className="prototype-legend-row">
          {presentCategories.map(cat => (
            <span key={cat} className="prototype-legend-item">
              <i className={`prototype-swatch prototype-mat-${cat}`} />
              {t(MATERIAL_LEGEND_KEYS[cat])}
            </span>
          ))}
          {showRays && model.fieldLegend.map(f => (
            <span key={`fld-${f.fieldIndex}`} className="prototype-legend-item">
              <i className={`prototype-ray-swatch prototype-field-${f.fieldIndex % 4}`} />
              {f.label}
            </span>
          ))}
        </div>
        <div className="prototype-badges-row">
          <span className="spec-pill">
            {t(
              model.rayBasis === 'engine'
                ? 'layout.rayBasisEngine'
                : model.rayBasis === 'snell-preview'
                  ? 'layout.rayBasisPreview'
                  : 'layout.rayBasisNone',
            )}
          </span>
          {model.solidsSummary && (
            <span className={`spec-pill ${model.solidsSummary.valid ? 'badge-match' : 'warning'}`}>
              {model.solidsSummary.valid
                ? t('layout.solidsValid', {
                    ct: model.solidsSummary.minCentreThicknessMm?.toFixed(2) ?? '—',
                    et: model.solidsSummary.minEdgeThicknessMm?.toFixed(2) ?? '—',
                  })
                : t('layout.solidsIssues', { count: model.solidsSummary.issueCount })}
            </span>
          )}
        </div>
      </div>

      {!compact && model.offAxisElements.length > 0 && (
        <p className="source-note">
          {t('layout.offAxisNotice', {
            items: model.offAxisElements
              .slice(0, 6)
              .map(e => `${e.id} (Δt=${e.lateralMm} mm, θ=${e.tiltDeg}°)`)
              .join(', '),
          })}
        </p>
      )}
    </div>
  )
}

export function MultiConfigStackCanvas({
  stack,
  onSelectConfig,
  onSelectElement,
}: {
  stack: MultiConfigLayoutStack
  onSelectConfig?: (configurationId: string) => void
  onSelectElement?: (id: string) => void
}) {
  const { t } = useI18n()
  const [showRays, setShowRays] = useState(true)
  const W = 860
  const rowH = 148
  const topH = 26
  const botH = 34
  const H = topH + stack.configurations.length * rowH + botH
  const padLeft = 104
  const padRight = 44

  const zSpan = Math.max(1e-3, stack.sharedBounds.zMax - stack.sharedBounds.zMin)
  const tSpan = Math.max(1e-3, stack.sharedBounds.tMax - stack.sharedBounds.tMin)
  const scale = Math.min((W - padLeft - padRight) / zSpan, (rowH - 32) / tSpan)
  const zMid = (stack.sharedBounds.zMin + stack.sharedBounds.zMax) / 2
  const cx = padLeft + (W - padLeft - padRight) / 2
  const sx = (z: number) => cx + (z - zMid) * scale
  const barPx = Math.min(200, Math.max(28, stack.scaleBarMm * scale))

  return (
    <div className="prototype-layout-wrap">
      <div className="prototype-meta-bar">
        <strong>{t('layout.multiConfigCaption')}</strong>
        <div className="prototype-badges-row">
          {stack.movingComponentIds.length > 0 && (
            <span className="spec-pill warning">
              {t('layout.movingGroups', { groups: stack.movingComponentIds.join(', ') })}
            </span>
          )}
          <label className="plot-toggle">
            <input type="checkbox" checked={showRays} onChange={e => setShowRays(e.target.checked)} />
            {t('layout.showRays')}
          </label>
        </div>
      </div>

      <svg className="optics-svg prototype-layout-svg" viewBox={`0 0 ${W} ${H}`} aria-label={t('layout.modeMultiConfig')}>
        {/* Shared sensor Z=0 vertical alignment datum line */}
        {stack.alignedToSensor && (
          <line
            x1={sx(0)}
            y1={topH - 6}
            x2={sx(0)}
            y2={H - botH + 4}
            className="prototype-datum-line"
          />
        )}

        {stack.configurations.map((entry, idx) => {
          const cy = topH + idx * rowH + rowH / 2
          const sy = (tv: number) => cy - tv * scale
          const m = entry.layout
          return (
            <g key={entry.configurationId} className="multiconfig-row">
              <line
                x1={padLeft - 10}
                y1={cy}
                x2={W - padRight + 10}
                y2={cy}
                className="prototype-axis-line"
              />
              <text
                x={14}
                y={cy - 4}
                className="multiconfig-title"
                onClick={() => onSelectConfig?.(entry.configurationId)}
              >
                {entry.configurationId}
              </text>
              {m.ttlMm !== null && (
                <text x={14} y={cy + 12} className="prototype-hud-muted">
                  {`TTL ${m.ttlMm.toFixed(1)} mm`}
                </text>
              )}

              {showRays && m.rays.map(r => (
                <polyline
                  key={r.id}
                  className={`${r.role === 'chief' ? 'ray-chief' : 'ray-pupil'} prototype-ray prototype-field-${r.fieldIndex % 4}`}
                  points={r.points.map(([z, tv]) => `${sx(z).toFixed(2)},${sy(tv).toFixed(2)}`).join(' ')}
                  fill="none"
                />
              ))}

              {m.polygons.map(p => {
                const d = p.points.map(([z, tv], k) => `${k === 0 ? 'M' : 'L'}${sx(z).toFixed(2)},${sy(tv).toFixed(2)}`).join(' ') + ' Z'
                return (
                  <path
                    key={p.id}
                    d={d}
                    className={`prototype-lens prototype-mat-${p.category}`}
                    onClick={() => onSelectElement?.(p.componentId)}
                  >
                    <title>{`${entry.configurationId} · ${p.label}`}</title>
                  </path>
                )
              })}

              {m.stops.map(s => {
                const x = sx(s.zMm)
                return (
                  <g key={s.id} className="prototype-stop">
                    <line x1={x} y1={sy(s.centerTMm + s.outerRadiusMm)} x2={x} y2={sy(s.centerTMm + s.openingRadiusMm)} />
                    <line x1={x} y1={sy(s.centerTMm - s.openingRadiusMm)} x2={x} y2={sy(s.centerTMm - s.outerRadiusMm)} />
                  </g>
                )
              })}

              {m.observations.map(o => {
                const x = sx(o.zMm)
                return (
                  <line
                    key={o.id}
                    x1={x}
                    y1={sy(o.tMaxMm)}
                    x2={x}
                    y2={sy(o.tMinMm)}
                    className="prototype-sensor-line"
                  />
                )
              })}
            </g>
          )
        })}

        <g className="prototype-hud">
          <line x1={W - padRight - barPx} y1={H - 12} x2={W - padRight} y2={H - 12} className="prototype-scalebar" />
          <line x1={W - padRight - barPx} y1={H - 16} x2={W - padRight - barPx} y2={H - 8} className="prototype-scalebar" />
          <line x1={W - padRight} y1={H - 16} x2={W - padRight} y2={H - 8} className="prototype-scalebar" />
          <text x={W - padRight - barPx / 2} y={H - 17} textAnchor="middle" className="prototype-hud-text">
            {`${stack.scaleBarMm} mm`}
          </text>
          <text x={14} y={H - 10} className="prototype-hud-muted">
            {t('layout.equalScaleBadge')}
          </text>
        </g>
      </svg>
    </div>
  )
}
