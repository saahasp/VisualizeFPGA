// HTML side panel for the selected / focused cell: LUT truth table with the live row, carry and DFF
// settings, and "Explode into gates" (the LUT's gate-level netlist, drawn with CircuitView).
import { useMemo } from 'react'
import type { BitId, Logic, SynthResult } from '../../shared/types.ts'
import { CircuitView, logicText, valueColor } from '../render/index.ts'
import { evalCombinational } from './explode.ts'
import type { SlotInfo } from './geometry.ts'
import { isOn, LUT_INPUTS, lutInitHex, lutOutput, lutRows, pinValue, truthTable } from './lc.ts'

type Values = ReadonlyMap<BitId, Logic>

export type ExplodeState =
  { status: 'loading' } | { status: 'done'; result: SynthResult } | { status: 'error'; message: string }

function V({ v, nc }: { v: Logic; nc?: boolean }) {
  return (
    <span
      className={`ch-v ch-v-${v}${nc ? ' ch-v-nc' : ''}`}
      style={{ background: nc ? undefined : valueColor(v) }}
    >
      {nc ? '–' : logicText(v)}
    </span>
  )
}

function PinList({ s, pins, values }: { s: SlotInfo; pins: string[]; values: Values }) {
  return (
    <div className="ch-pins-list">
      {pins.map((p) => {
        const pv = pinValue(s.cell.cell, p, values)
        return (
          <span key={p} title={pv.connected ? `net ${pv.net ?? 'const'}` : 'unconnected (reads default)'}>
            {p} <V v={pv.value} nc={!pv.connected} />
            {!pv.connected && <span className="ch-dim"> ({logicText(pv.value)})</span>}
          </span>
        )
      })}
    </div>
  )
}

export function DetailPanel({
  s,
  values,
  explode,
  canExplode,
  onExplode,
  onToggle,
  onClose,
}: {
  s: SlotInfo
  values: Values
  explode?: ExplodeState
  canExplode: boolean
  onExplode: (init: string) => void
  onToggle: (port: string, bit: number) => void
  onClose: () => void
}) {
  const { cell, bel } = s.cell
  return (
    <aside className="ch-panel" onPointerDown={(e) => e.stopPropagation()}>
      <header>
        <div>
          <div className="ch-panel-title">{s.cell.type === 'ICESTORM_LC' ? 'Logic cell' : s.cell.type}</div>
          <code className="ch-dim">
            X{bel.x} Y{bel.y} / {bel.slot}
          </code>
        </div>
        <button type="button" className="ch-x" onClick={onClose} title="Close">
          ×
        </button>
      </header>
      <div className="ch-cellname" title={s.cell.name}>
        {s.cell.name}
      </div>
      {s.cell.type === 'ICESTORM_LC' ? (
        <LcDetail s={s} values={values} explode={explode} canExplode={canExplode} onExplode={onExplode} />
      ) : s.cell.type === 'SB_IO' ? (
        <section>
          <h4>I/O pad</h4>
          {s.io ? (
            <p>
              Port <b>{s.io.label}</b> ({s.io.direction}){' '}
              {s.io.direction === 'input' && (
                <button type="button" className="ch-btn" onClick={() => onToggle(s.io!.port, s.io!.bit)}>
                  Toggle
                </button>
              )}
            </p>
          ) : (
            <p className="ch-dim">Not bound to a top-level port.</p>
          )}
          <p className="ch-dim">PIN_TYPE {cell.parameters.PIN_TYPE?.slice(-6)}</p>
          <PinList s={s} pins={['PACKAGE_PIN', 'D_IN_0', 'D_OUT_0']} values={values} />
        </section>
      ) : (
        <section>
          <h4>Global buffer</h4>
          <p className="ch-dim">Drives a low-skew global network (used for clocks).</p>
          <PinList s={s} pins={['USER_SIGNAL_TO_GLOBAL_BUFFER', 'GLOBAL_BUFFER_OUTPUT']} values={values} />
        </section>
      )}
    </aside>
  )
}

function LcDetail({
  s,
  values,
  explode,
  canExplode,
  onExplode,
}: {
  s: SlotInfo
  values: Values
  explode?: ExplodeState
  canExplode: boolean
  onExplode: (init: string) => void
}) {
  const c = s.cell.cell
  const init = c.parameters.LUT_INIT ?? '0'.repeat(16)
  const ins = LUT_INPUTS.map((p) => pinValue(c, p, values))
  const inVals = ins.map((p) => p.value)
  const active = new Set(lutRows(inVals))
  const tt = useMemo(() => truthTable(init), [init])
  const dffOn = isOn(c, 'DFF_ENABLE')
  const carryOn = isOn(c, 'CARRY_ENABLE')
  const hasSr = !!c.connections.SR?.length
  return (
    <>
      <section>
        <h4>
          LUT4 <code className="ch-dim">{lutInitHex(init)}</code>
        </h4>
        <PinList s={s} pins={[...LUT_INPUTS]} values={values} />
        <table className="ch-tt">
          <thead>
            <tr>
              <th>I3</th>
              <th>I2</th>
              <th>I1</th>
              <th>I0</th>
              <th>O</th>
            </tr>
          </thead>
          <tbody>
            {tt.map((r) => (
              <tr
                key={r.index}
                className={active.has(r.index) ? (active.size === 1 ? 'ch-row-live' : 'ch-row-maybe') : ''}
              >
                {[3, 2, 1, 0].map((i) => (
                  <td key={i} className={ins[i].connected ? '' : 'ch-dim'}>
                    {r.inputs[i]}
                  </td>
                ))}
                <td className={r.out ? 'ch-one' : ''}>{r.out}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="ch-dim">
          Output now: <V v={lutOutput(init, inVals)} />
          {active.size > 1 && ' (some inputs are x: all consistent rows shaded)'}
        </p>
        {canExplode && (
          <button
            type="button"
            className="ch-btn ch-btn-primary"
            disabled={explode?.status === 'loading'}
            onClick={() => onExplode(init)}
          >
            {explode?.status === 'loading' ? 'Synthesizing…' : 'Explode into gates'}
          </button>
        )}
        {explode && <Exploded state={explode} init={init} inputs={inVals} />}
      </section>
      <section>
        <h4>Carry</h4>
        {carryOn ? (
          <>
            <p>
              COUT = I1·I2 + (I1+I2)·CI, CI ={' '}
              {isOn(c, 'CIN_CONST') ? <b>constant {isOn(c, 'CIN_SET') ? 1 : 0}</b> : 'CIN net'}
            </p>
            <PinList s={s} pins={['CIN', 'COUT']} values={values} />
          </>
        ) : (
          <p className="ch-dim">Not used.</p>
        )}
      </section>
      <section>
        <h4>Flip-flop</h4>
        {dffOn ? (
          <>
            <ul className="ch-settings">
              <li>Clock: {isOn(c, 'NEG_CLK') ? 'falling edge ↓' : 'rising edge ↑'}</li>
              <li>Enable: {c.connections.CEN?.length ? 'CEN net' : 'always (CEN unconnected = 1)'}</li>
              <li>
                Set/reset:{' '}
                {hasSr
                  ? `${isOn(c, 'SET_NORESET') ? 'set to 1' : 'reset to 0'}, ${isOn(c, 'ASYNC_SR') ? 'asynchronous' : 'synchronous'}`
                  : 'none'}
              </li>
            </ul>
            <PinList s={s} pins={['CLK', 'CEN', 'SR', 'O']} values={values} />
          </>
        ) : (
          <p className="ch-dim">Bypassed: O = LUT output (combinational).</p>
        )}
      </section>
    </>
  )
}

function Exploded({ state, init, inputs }: { state: ExplodeState; init: string; inputs: Logic[] }) {
  const result = state.status === 'done' ? state.result : null
  const gate = result?.ok ? result : null
  const values = useMemo(() => {
    if (!gate) return new Map<BitId, Logic>()
    const mod = gate.netlist.modules[gate.top]
    return evalCombinational(mod, { I0: inputs[0], I1: inputs[1], I2: inputs[2], I3: inputs[3] })
  }, [gate, inputs])
  if (state.status === 'loading') return <p className="ch-dim">Synthesizing the LUT function…</p>
  if (state.status === 'error') return <p className="ch-err">Explode failed: {state.message}</p>
  if (!gate) {
    const errs = result && !result.ok ? result.errors : []
    return (
      <p className="ch-err">Explode failed: {errs.map((e) => e.message).join('; ') || 'unknown error'}</p>
    )
  }
  const outBit = gate.netlist.modules[gate.top].ports.O?.bits[0]
  const gateOut =
    typeof outBit === 'number' ? (values.get(outBit) ?? 'x') : outBit === '1' ? 1 : outBit === '0' ? 0 : 'x'
  const lutOut = lutOutput(init, inputs)
  const cells = Object.keys(gate.netlist.modules[gate.top].cells).length
  return (
    <div className="ch-exploded">
      <div className="ch-dim">
        {cells} gate{cells === 1 ? '' : 's'} · O = <V v={gateOut} />{' '}
        {gateOut === lutOut ? '✓ matches the LUT' : `≠ LUT (${logicText(lutOut)})`}
      </div>
      <div className="ch-exploded-view">
        <CircuitView netlist={gate.netlist} top={gate.top} values={values} />
      </div>
    </div>
  )
}
