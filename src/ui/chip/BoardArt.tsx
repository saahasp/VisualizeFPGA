// Original, stylized drawing of a USB-stick FPGA board (iCEstick-like): PCB, USB plug, a USB-UART chip,
// oscillator, header holes, LEDs (lit by the design's outputs), IR window and a 2x6 side header.
// World units; see geometry.ts for the board/package rectangles.
import { memo } from 'react'
import type { Logic } from '../../shared/types.ts'
import type { Rect } from '../render/index.ts'
import { BOARD, PACKAGE, USB_PLUG } from './geometry.ts'

const holeRow = (x0: number, x1: number, y: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / (n - 1), y }))

const TOP_HOLES = holeRow(10900, 15700, 420, 10)
const BOTTOM_HOLES = holeRow(10900, 15700, BOARD.height - 420, 10)
const PMOD_HOLES = [0, 1].flatMap((c) =>
  holeRow(2250, 5350, 0, 6).map((p) => ({ x: 25150 + c * 450, y: p.x })),
)

const PASSIVES = [
  [7000, 1700],
  [7600, 1700],
  [7000, 5900],
  [9300, 2200],
  [9300, 2700],
  [9300, 4900],
  [9300, 5400],
  [17100, 1600],
  [17100, 2100],
  [17100, 5500],
  [17100, 6000],
  [18200, 6200],
  [22300, 1500],
  [22800, 1500],
] as const

/** Traces from the package to the parts around it (decoration). */
const TRACES = [
  'M6300,3000 H8600 V2500 H10600',
  'M6300,3600 H10600',
  'M6300,4200 H8800 V5100 H10600',
  'M16000,2400 H18500 V3000 H19900',
  'M16000,3800 H19900',
  'M16000,5200 H18500 V4600 H19900',
  'M16000,1700 H23000 V3100',
  'M16000,5900 H23000 V4500',
  'M13300,1100 V420',
  'M13300,6500 V7180',
]

const LED_POSITIONS = [
  { x: 20500, y: 2650 },
  { x: 21650, y: 3800 },
  { x: 20500, y: 4950 },
  { x: 19350, y: 3800 },
  { x: 20500, y: 3800 }, // center (green)
] as const

/** Paint servers shared by the board, package and die (referenced from ChipView.css via url(#…)). */
export function ChipDefs() {
  return (
    <>
      <radialGradient id="ch-g-pcb" cx="38%" cy="30%" r="85%">
        <stop offset="0" className="ch-stop-pcb-hi" />
        <stop offset="0.55" className="ch-stop-pcb-mid" />
        <stop offset="1" className="ch-stop-pcb-lo" />
      </radialGradient>
      <linearGradient id="ch-g-gold" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#f3dc96" />
        <stop offset="0.5" stopColor="#cfa850" />
        <stop offset="1" stopColor="#a5802f" />
      </linearGradient>
      <linearGradient id="ch-g-metal" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#e4e8ec" />
        <stop offset="0.18" stopColor="#c3c9d0" />
        <stop offset="0.5" stopColor="#9da5ae" />
        <stop offset="0.82" stopColor="#b9c0c8" />
        <stop offset="1" stopColor="#868e97" />
      </linearGradient>
      <linearGradient id="ch-g-ic" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#2a2f36" />
        <stop offset="1" stopColor="#15181c" />
      </linearGradient>
      <linearGradient id="ch-g-die" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#111a26" />
        <stop offset="0.45" stopColor="#0b1119" />
        <stop offset="0.7" stopColor="#121624" />
        <stop offset="1" stopColor="#0a0f16" />
      </linearGradient>
      <radialGradient id="ch-g-glow-g">
        <stop offset="0" className="ch-stop-glow-g" />
        <stop offset="1" className="ch-stop-glow-g" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="ch-g-glow-r">
        <stop offset="0" className="ch-stop-glow-r" />
        <stop offset="1" className="ch-stop-glow-r" stopOpacity="0" />
      </radialGradient>
    </>
  )
}

/** Silkscreen corner marks around a component footprint. */
function SilkCorners({ x, y, width, height, m, len }: Rect & { m: number; len: number }) {
  const l = x - m
  const t = y - m
  const r = x + width + m
  const b = y + height + m
  const d =
    `M${l},${t + len}V${t}H${l + len}M${r - len},${t}H${r}V${t + len}` +
    `M${r},${b - len}V${b}H${r - len}M${l + len},${b}H${l}V${b - len}`
  return <path className="ch-silk-line" d={d} />
}

export const BoardArt = memo(function BoardArt() {
  const { x, y, width, height } = BOARD
  return (
    <g className="ch-board">
      {/* soft drop shadow (stacked rects: no filter, stays cheap at any zoom) */}
      <rect
        className="ch-shadow"
        x={x - 300}
        y={y + 80}
        width={width + 600}
        height={height + 520}
        rx={1300}
      />
      <rect
        className="ch-shadow"
        x={x - 120}
        y={y + 160}
        width={width + 240}
        height={height + 220}
        rx={1050}
      />
      {/* USB plug: metal shell + tongue */}
      <rect
        className="ch-usb"
        x={USB_PLUG.x}
        y={USB_PLUG.y}
        width={USB_PLUG.width}
        height={USB_PLUG.height}
        rx={120}
      />
      <rect
        className="ch-usb-tongue"
        x={USB_PLUG.x + 400}
        y={USB_PLUG.y + 1100}
        width={2600}
        height={1600}
        rx={60}
      />
      <rect className="ch-usb-hole" x={USB_PLUG.x + 700} y={USB_PLUG.y + 500} width={500} height={400} />
      <rect className="ch-usb-hole" x={USB_PLUG.x + 700} y={USB_PLUG.y + 2900} width={500} height={400} />

      <rect className="ch-pcb" x={x} y={y} width={width} height={height} rx={900} />
      <rect
        className="ch-pcb-edge"
        x={x + 160}
        y={y + 160}
        width={width - 320}
        height={height - 320}
        rx={760}
      />
      {TRACES.map((d) => (
        <path key={d} className="ch-trace" d={d} />
      ))}
      <SilkCorners x={3500} y={2300} width={2800} height={2800} m={260} len={600} />
      <SilkCorners {...PACKAGE} m={400} len={900} />
      <text className="ch-silk-sm" x={3500} y={2000}>
        U2
      </text>
      <text className="ch-silk-sm" x={PACKAGE.x - 560} y={PACKAGE.y + 160} textAnchor="end">
        U1
      </text>

      {/* USB-UART bridge chip */}
      <rect className="ch-ic" x={3500} y={2300} width={2800} height={2800} rx={80} />
      <circle className="ch-ic-dot" cx={3800} cy={2600} r={90} />
      <text className="ch-ic-text" x={4900} y={3800} textAnchor="middle">
        USB ⇄ UART
      </text>

      {/* Oscillator */}
      <rect className="ch-osc" x={7700} y={5500} width={1500} height={700} rx={300} />
      <text className="ch-silk-sm" x={8450} y={6560} textAnchor="middle">
        12 MHz
      </text>

      {PASSIVES.map(([px, py]) => (
        <rect key={`${px},${py}`} className="ch-passive" x={px} y={py} width={360} height={200} rx={30} />
      ))}

      {[...TOP_HOLES, ...BOTTOM_HOLES, ...PMOD_HOLES].map((h) => (
        <circle key={`${h.x},${h.y}`} className="ch-hole" cx={h.x} cy={h.y} r={120} />
      ))}
      <rect className="ch-header-outline" x={24900} y={1900} width={950} height={3800} rx={80} />

      {/* IR transceiver */}
      <rect className="ch-ic" x={23200} y={3150} width={1300} height={1300} rx={500} />
      <text className="ch-silk-sm" x={23850} y={4950} textAnchor="middle">
        IR
      </text>

      {/* Mounting holes */}
      {[
        [700, 700],
        [700, height - 700],
        [width - 1600, 700],
        [width - 1600, height - 700],
      ].map(([cx, cy]) => (
        <circle key={`${cx},${cy}`} className="ch-mount" cx={cx} cy={cy} r={260} />
      ))}

      <text className="ch-silk" x={1300} y={height - 380}>
        HX1K USB STICK
      </text>
      <text className="ch-silk-sm" x={13300} y={900} textAnchor="middle">
        J1
      </text>
      <text className="ch-silk-sm" x={25375} y={1700} textAnchor="middle">
        PMOD
      </text>

      {/* TQ144 package: body + 36 gull-wing pins per side */}
      <PackagePins />
      <rect
        className="ch-package"
        x={PACKAGE.x}
        y={PACKAGE.y}
        width={PACKAGE.width}
        height={PACKAGE.height}
        rx={40}
      />
    </g>
  )
})

function PackagePins() {
  const n = 36
  const pitch = PACKAGE.width / (n + 1)
  const len = 260
  const w = pitch * 0.5
  let d = ''
  for (let i = 1; i <= n; i++) {
    const o = i * pitch - w / 2
    d += `M${PACKAGE.x + o},${PACKAGE.y - len}h${w}v${len}h${-w}z`
    d += `M${PACKAGE.x + o},${PACKAGE.y + PACKAGE.height}h${w}v${len}h${-w}z`
    d += `M${PACKAGE.x - len},${PACKAGE.y + o}h${len}v${w}h${-len}z`
    d += `M${PACKAGE.x + PACKAGE.width},${PACKAGE.y + o}h${len}v${w}h${-len}z`
  }
  return <path className="ch-pins" d={d} />
}

/** The package lid with its markings (fades out as you zoom into the die). */
export const PackageLid = memo(function PackageLid() {
  const { x, y, width, height } = PACKAGE
  return (
    <g className="ch-lid" data-chip="1">
      <title>iCE40-HX1K (TQ144) — click to zoom in</title>
      <rect x={x} y={y} width={width} height={height} rx={40} />
      <circle className="ch-lid-dot" cx={x + 420} cy={y + 420} r={150} />
      <text x={x + width / 2} y={y + height / 2 - 500} textAnchor="middle" className="ch-lid-brand">
        LATTICE
      </text>
      <text x={x + width / 2} y={y + height / 2 + 150} textAnchor="middle" className="ch-lid-part">
        iCE40HX1K
      </text>
      <text x={x + width / 2} y={y + height / 2 + 700} textAnchor="middle" className="ch-lid-sub">
        TQ144 · 1280 LC
      </text>
    </g>
  )
})

/** Tooltip for the LED cluster: no pin constraints are used, so these are virtual probes. */
export const VIRTUAL_LEDS_TITLE =
  'These LEDs show the first five output bits of the design. No pin constraint file is used: nextpnr ' +
  'placed the I/O pins automatically, so the real iCEstick LEDs are not necessarily connected to these outputs.'

/** LEDs lit by the first output bits of the design (virtual probes, not the board's wired LEDs). */
export function Leds({ leds }: { leds: { label: string; value: Logic }[] }) {
  return (
    <g className="ch-leds">
      <title>{VIRTUAL_LEDS_TITLE}</title>
      <rect className="ch-leds-frame" x={18700} y={2050} width={3600} height={3700} rx={260} />
      <text className="ch-leds-caption" x={20500} y={6130} textAnchor="middle">
        Virtual LEDs
      </text>
      <text className="ch-leds-caption" x={20500} y={6430} textAnchor="middle">
        automatic pin placement
      </text>
      {LED_POSITIONS.map((p, i) => {
        const led = leds[i]
        const green = i === 4
        const state = !led ? 'off' : led.value === 1 ? 'on' : led.value === 0 ? 'off' : 'x'
        return (
          <g key={i} transform={`translate(${p.x},${p.y})`}>
            {state === 'on' && <circle className={green ? 'ch-glow-g' : 'ch-glow-r'} r={700} />}
            <rect
              className={`ch-led ch-led-${state} ${green ? 'ch-led-green' : 'ch-led-red'}`}
              x={-280}
              y={-170}
              width={560}
              height={340}
              rx={60}
            />
            {led && (
              <text className="ch-led-label" y={480} textAnchor="middle">
                {led.label}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}
