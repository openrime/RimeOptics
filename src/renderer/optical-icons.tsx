import type { AnalysisKind } from '../main/science'
import type { MessageArgs, MessageKey } from '../shared/i18n'

export type OpticalIconKind = 'mtf' | 'ca' | 'distortion' | 'illumination' | 'diffraction' | 'throughFocus' | 'focalField' | 'field' | 'imageSim' | 'fans' | 'ghosts' | 'spot' | 'wavefront' | 'power' | 'targets' | 'tolerance' | 'dfx'
export type SensorChartFocus = 'all' | 'mtf' | 'distortion' | 'illumination'
export type PlainMessageKey = { [K in MessageKey]: MessageArgs<K> extends [] ? K : never }[MessageKey]

export interface AnalysisQuickShortcut {
  id: OpticalIconKind
  kind: AnalysisKind | 'tolerance' | 'dfx'
  sensorFocus?: SensorChartFocus
  labelKey: PlainMessageKey
}

export const ANALYSIS_QUICK_SHORTCUTS: readonly AnalysisQuickShortcut[] = [
  { id: 'mtf', kind: 'sensor-imaging', sensorFocus: 'mtf', labelKey: 'science.quickMtf' },
  { id: 'ca', kind: 'chromatic-aberration', labelKey: 'science.quickCa' },
  { id: 'distortion', kind: 'sensor-imaging', sensorFocus: 'distortion', labelKey: 'science.quickDistortion' },
  { id: 'illumination', kind: 'sensor-imaging', sensorFocus: 'illumination', labelKey: 'science.quickIllumination' },
  { id: 'diffraction', kind: 'imaging', labelKey: 'science.quickDiffraction' },
  { id: 'throughFocus', kind: 'through-focus-imaging', labelKey: 'science.quickThroughFocus' },
  { id: 'field', kind: 'field-aberrations', labelKey: 'science.quickField' },
  { id: 'focalField', kind: 'focal-field', labelKey: 'science.quickFocalField' },
  { id: 'imageSim', kind: 'image-simulate', labelKey: 'science.quickImageSim' },
  { id: 'fans', kind: 'ray-fans', labelKey: 'science.quickFans' },
  { id: 'ghosts', kind: 'ghosts', labelKey: 'science.quickGhosts' },
  { id: 'tolerance', kind: 'tolerance', labelKey: 'science.quickTolerance' },
  { id: 'dfx', kind: 'dfx', labelKey: 'science.quickDfx' },
  { id: 'spot', kind: 'rays', labelKey: 'science.quickSpot' },
  { id: 'wavefront', kind: 'wavefront', labelKey: 'science.quickWavefront' },
  { id: 'power', kind: 'power-budget', labelKey: 'science.quickPower' },
  { id: 'targets', kind: 'targets', labelKey: 'science.quickTargets' },
]

export function OpticalAnalysisIcon({ icon, size = 18 }: { icon: OpticalIconKind; size?: number }) {
  switch (icon) {
    case 'mtf':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M3 3v14h14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M3.5 5C8 5 11.5 9.2 16.5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M3.5 5C7.2 6.2 10 11.2 15.8 16.2" stroke="var(--plot-positive)" strokeWidth="1.35" strokeDasharray="2 1.6" strokeLinecap="round" />
        </svg>
      )
    case 'ca':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M6.2 3.2C8.2 7.2 8.2 12.8 6.2 16.8C4.2 12.8 4.2 7.2 6.2 3.2Z" stroke="currentColor" strokeWidth="1.35" />
          <path d="M1.8 6.2H5.2L12.5 10L5.2 13.8H1.8" stroke="#3b82f6" strokeWidth="1.25" strokeLinecap="round" />
          <path d="M7.2 6.5L15 10L7.2 13.5" stroke="#16a34a" strokeWidth="1.25" strokeLinecap="round" />
          <path d="M7.2 7.6L17.6 10L7.2 12.4" stroke="#e11d48" strokeWidth="1.25" strokeLinecap="round" />
          <line x1="12.5" y1="7.5" x2="12.5" y2="12.5" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" />
        </svg>
      )
    case 'distortion':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3.2" y="3.2" width="13.6" height="13.6" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1" strokeDasharray="2 1.5" />
          <path d="M3.4 4C8 5.3 12 5.3 16.6 4C15.3 8.5 15.3 11.5 16.6 16C12 14.7 8 14.7 3.4 16C4.7 11.5 4.7 8.5 3.4 4Z" stroke="currentColor" strokeWidth="1.45" />
          <path d="M10 4.8V15.2M4.8 10H15.2" stroke="var(--plot-positive)" strokeWidth="1.15" />
        </svg>
      )
    case 'illumination':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M2.5 16.2H17.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M10 4.2V16.2" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="1.8 1.5" />
          <path d="M3 14.8C5.4 8.2 7.5 5.4 10 5.4C12.5 5.4 14.6 8.2 17 14.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      )
    case 'spot':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="6.8" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" />
          <path d="M2.5 10H17.5M10 2.5V17.5" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1" />
          <circle cx="10" cy="10" r="1.4" fill="currentColor" />
          <circle cx="8.2" cy="8.7" r="1.15" fill="var(--plot-positive)" />
          <circle cx="11.9" cy="8.6" r="1.15" fill="var(--plot-positive)" />
          <circle cx="8.7" cy="11.8" r="1.15" fill="currentColor" />
          <circle cx="11.6" cy="11.5" r="1.1" fill="var(--plot-positive)" />
        </svg>
      )
    case 'wavefront':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M2.5 10.5H17.5" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.1" strokeDasharray="2 1.5" />
          <path d="M2.8 11C5.2 4.5 8 4.5 10 10.5C12 16.2 14.8 16.2 17.2 9.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      )
    case 'power':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M3 16.5H17" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <rect x="4.2" y="9.5" width="2.8" height="7" rx="0.7" fill="currentColor" fillOpacity="0.55" />
          <rect x="8.6" y="5.5" width="2.8" height="11" rx="0.7" fill="currentColor" />
          <rect x="13" y="7.5" width="2.8" height="9" rx="0.7" fill="var(--plot-positive)" />
        </svg>
      )
    case 'targets':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="6.8" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="10" cy="10" r="3.4" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.2" />
          <path d="M7.6 10.2L9.3 11.9L12.8 8.2" stroke="var(--plot-positive)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'tolerance':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="8.5" y="3" width="8.5" height="13.5" fill="var(--plot-negative)" fillOpacity="0.18" />
          <line x1="8.5" y1="3" x2="8.5" y2="16.5" stroke="var(--plot-negative)" strokeWidth="1.2" strokeDasharray="1.8 1.4" />
          <path d="M2.5 16.5H17.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <rect x="4" y="12.5" width="2.5" height="4" rx="0.5" fill="var(--plot-positive)" />
          <rect x="7.5" y="9" width="2.5" height="7.5" rx="0.5" fill="currentColor" />
          <rect x="11" y="5.5" width="2.5" height="11" rx="0.5" fill="currentColor" />
          <rect x="14.5" y="8" width="2.5" height="8.5" rx="0.5" fill="currentColor" fillOpacity="0.8" />
        </svg>
      )
    case 'diffraction':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.1" />
          <circle cx="10" cy="10" r="4.6" stroke="var(--plot-positive)" strokeOpacity="0.7" strokeWidth="1.2" />
          <circle cx="10" cy="10" r="2.1" fill="currentColor" />
        </svg>
      )
    case 'fans':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M2.5 10H17.5M10 3V17" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1.1" />
          <path d="M3 15.2C6.2 14.8 7.8 10 10 10C12.2 10 13.8 5.2 17 4.8" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
          <path d="M3 13C6.8 11.8 8.2 10 10 10C11.8 10 13.2 8.2 17 7" stroke="var(--plot-positive)" strokeWidth="1.25" strokeDasharray="2 1.5" strokeLinecap="round" />
        </svg>
      )
    case 'ghosts':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M6.5 3.2C8.3 7.4 8.3 12.6 6.5 16.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <path d="M12.5 3.2C14.3 7.4 14.3 12.6 12.5 16.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <path d="M2.2 7.5H7.4L13.3 9.4L7.5 11.8L17.6 13.6" stroke="var(--plot-positive)" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'dfx':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M5.5 4C7.8 7.6 7.8 12.4 5.5 16H12.5C10.5 12.4 10.5 7.6 12.5 4H5.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
          <path d="M13.2 12.4L14.8 14L17.6 10.8" stroke="var(--plot-positive)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'throughFocus':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M2.5 16H17.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <line x1="10" y1="3.5" x2="10" y2="16" stroke="currentColor" strokeOpacity="0.4" strokeDasharray="1.8 1.5" />
          <path d="M3 15C6.2 14.5 8 5.2 10 5.2C12 5.2 13.8 14.5 17 15" stroke="var(--plot-positive)" strokeWidth="1.55" strokeLinecap="round" />
        </svg>
      )
    case 'field':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <line x1="10" y1="3" x2="10" y2="17" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1.1" />
          <path d="M10 16.5C10 12 12.4 7.4 15.2 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M10 16.5C10 12.4 8.2 7.6 6.2 3.5" stroke="var(--plot-positive)" strokeWidth="1.35" strokeDasharray="2 1.5" strokeLinecap="round" />
        </svg>
      )
    case 'focalField':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M3.5 3.5L9.2 9.5L3.5 16.5M16.5 3.5L10.8 9.5L16.5 16.5" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.2" strokeLinecap="round" />
          <ellipse cx="10" cy="10" rx="2.3" ry="3.8" fill="var(--plot-positive)" fillOpacity="0.8" />
        </svg>
      )
    case 'imageSim':
      return (
        <svg className="optical-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3" y="3.5" width="14" height="13" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
          <path d="M6 7H9.5M6 9.5H9.5M6 12H9.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
          <path d="M12 7V12.5M14.2 7V12.5" stroke="var(--plot-positive)" strokeWidth="1.25" strokeLinecap="round" />
        </svg>
      )
  }
}
