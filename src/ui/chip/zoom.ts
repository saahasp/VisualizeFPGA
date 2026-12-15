// Semantic zoom: which level of detail a zoom factor k (screen px per world unit) shows, and smooth
// cross-fades between levels (computed in log space so they feel uniform while zooming).

export type ZoomLevel = 'board' | 'chip' | 'tile' | 'cell'

export const ZOOM_LEVELS: readonly ZoomLevel[] = ['board', 'chip', 'tile', 'cell']

/** k at which each level starts. Tile = 240 world units, logic-cell slot = 112 x 52. */
export const LEVEL_START = { chip: 0.07, tile: 0.9, cell: 4.5 } as const

export function zoomLevel(k: number): ZoomLevel {
  if (k >= LEVEL_START.cell) return 'cell'
  if (k >= LEVEL_START.tile) return 'tile'
  if (k >= LEVEL_START.chip) return 'chip'
  return 'board'
}

/** 0 well below `threshold`, 1 well above, smoothstep over a band of ×/÷ `band` around it. */
export function fadeIn(k: number, threshold: number, band = 1.5): number {
  const t = (Math.log(k / threshold) / Math.log(band) + 1) / 2
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}

export interface LayerOpacity {
  /** Package lid with markings (board level). */
  lid: number
  /** Chip-level summaries: used-cell counts, IO pin labels. */
  chipLabels: number
  /** Routed nets (dimmed once tile detail shows, so they don't hide it). */
  routes: number
  /** Logic-cell slots, IO cells (tile level and deeper). */
  tileDetail: number
  /** Pin names, LUT bit strip, DFF settings inside a slot. */
  cellDetail: number
}

export function layerOpacity(k: number): LayerOpacity {
  const chip = fadeIn(k, LEVEL_START.chip)
  const tile = fadeIn(k, LEVEL_START.tile)
  const cell = fadeIn(k, LEVEL_START.cell)
  return {
    lid: 1 - chip,
    chipLabels: chip * (1 - tile),
    routes: chip * (1 - 0.7 * tile),
    tileDetail: tile,
    cellDetail: cell,
  }
}
