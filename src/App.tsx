// Placeholder shell. Engineer B replaces this with src/ui/app (keep this file as a thin re-export).
import { EXAMPLES } from './shared/examples.ts'

export default function App() {
  return (
    <main style={{ fontFamily: 'system-ui', padding: 24 }}>
      <h1>FPGA Visualizer</h1>
      <p>Scaffold OK. Examples: {EXAMPLES.map((e) => e.name).join(', ')}</p>
    </main>
  )
}
