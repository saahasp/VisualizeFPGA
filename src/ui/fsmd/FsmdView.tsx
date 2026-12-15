// FSM-D view: controller + datapath block diagram, and the live state diagram of the selected FSM.
import { useState } from 'react'
import type { FsmdViewProps } from '../../shared/types.ts'
import { DatapathPane } from './DatapathPane.tsx'
import { StatePane } from './StatePane.tsx'
import './FsmdView.css'

export function FsmdView({ analysis, netlist, top, values, previousValues, onEvent }: FsmdViewProps) {
  // Which FSM's state diagram is open; remembered per analysis (a new design opens its first FSM).
  const [open, setOpen] = useState<{ analysis: unknown; fsm: number | null }>({ analysis: null, fsm: null })
  const fsmIndex = open.analysis === analysis ? open.fsm : analysis.fsms.length ? 0 : null
  const fsm = fsmIndex !== null ? analysis.fsms[fsmIndex] : undefined
  const mod = analysis.netlist.modules[analysis.top]

  return (
    <div className="fd-root">
      <DatapathPane
        analysis={analysis}
        netlist={netlist}
        top={top}
        values={values}
        onEvent={onEvent}
        onOpenFsm={(i) => setOpen({ analysis, fsm: i })}
      />
      {fsm && mod && (
        <StatePane
          key={fsm.cell}
          fsm={fsm}
          mod={mod}
          netlist={netlist}
          top={top}
          values={values}
          previousValues={previousValues}
          onClose={() => setOpen({ analysis, fsm: null })}
        />
      )}
    </div>
  )
}
