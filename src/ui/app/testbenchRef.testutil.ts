// TEST ONLY: a small reference implementation of the Phase 9 testbench language (SPEC.md § Phase 9), so
// the UI's testbench/time-travel flows can be tested before src/engine/testbench (Engineer A) is merged.
// Not imported by the app.
import {
  MAX_TB_CYCLES,
  type Logic,
  type ParseTestbenchFn,
  type RunTestbenchFn,
  type TbBit,
  type TbCheck,
  type TbCommand,
  type TbError,
} from '../../shared/types.ts'

type Val = { bits: TbBit[] } | { error: string }

function parseValue(tok: string, width: number, allowWild: boolean): Val {
  const t = tok.replace(/_/g, '')
  if (t === 'x') return { bits: Array<TbBit>(width).fill('x') }
  let base: 2 | 16 | 10
  let digits: string
  let size: number | null = null
  let neg = false
  let m: RegExpMatchArray | null
  if ((m = /^(\d+)'([bhd])(.+)$/i.exec(t))) {
    size = Number(m[1])
    base = m[2].toLowerCase() === 'b' ? 2 : m[2].toLowerCase() === 'h' ? 16 : 10
    digits = m[3]
  } else if ((m = /^0x(.+)$/i.exec(t))) [base, digits] = [16, m[1]]
  else if ((m = /^0b(.+)$/i.exec(t))) [base, digits] = [2, m[1]]
  else if ((m = /^(-?)(\d+)$/.exec(t))) [base, digits, neg] = [10, m[2], m[1] === '-']
  else return { error: `bad value "${tok}"` }
  let bits: TbBit[] = []
  if (base === 10) {
    if (!/^\d+$/.test(digits)) return { error: `bad value "${tok}"` }
    let n = BigInt(digits)
    const w = size ?? width
    if (neg) {
      if (n > 1n << BigInt(w - 1)) return { error: `${tok} does not fit in ${w} bits` }
      n = (1n << BigInt(w)) - n
      if (n === 1n << BigInt(w)) n = 0n
    }
    for (let i = 0; n > 0n || i < 1; i++, n >>= 1n) bits.push(n & 1n ? 1 : 0)
    if (neg) while (bits.length < w) bits.push(1)
  } else {
    const per = base === 2 ? 1 : 4
    for (const ch of [...digits].reverse()) {
      const c = ch.toLowerCase()
      if (c === 'x' || c === '?') {
        if (c === '?' && !allowWild) return { error: `'?' is only allowed in checks` }
        for (let i = 0; i < per; i++) bits.push(c as TbBit)
        continue
      }
      const d = parseInt(c, base)
      if (Number.isNaN(d)) return { error: `bad value "${tok}"` }
      for (let i = 0; i < per; i++) bits.push((d >> i) & 1 ? 1 : 0)
    }
  }
  if (size !== null) {
    while (bits.length > size && bits[bits.length - 1] === 0) bits.pop()
    if (bits.length > size) return { error: `${tok} does not fit in ${size} bits` }
  }
  while (bits.length > width && bits[bits.length - 1] === 0) bits.pop()
  if (bits.length > width) return { error: `${tok} does not fit in ${width} bit${width > 1 ? 's' : ''}` }
  while (bits.length < width) bits.push(0)
  return { bits }
}

export const parseTestbenchRef: ParseTestbenchFn = (text, ports) => {
  const commands: TbCommand[] = []
  const errors: TbError[] = []
  const names = ports.map((p) => p.name).join(', ')
  text.split('\n').forEach((raw, li) => {
    const line = li + 1
    const noComment = raw.replace(/("[^"]*")|#.*$|\/\/.*$/g, (_m, str) => str ?? '')
    for (const part of noComment.split(';')) {
      const s = part.trim()
      if (!s) continue
      const err = (message: string) => errors.push({ line, message })
      let m: RegExpExecArray | null
      if ((m = /^set\s+(\S+)\s*=\s*(\S+)$/.exec(s))) {
        const p = ports.find((q) => q.name === m![1])
        if (!p) err(`unknown port "${m[1]}" (ports: ${names})`)
        else if (p.direction === 'output') err(`"${p.name}" is an output; only inputs can be set`)
        else {
          const v = parseValue(m[2], p.width, false)
          if ('error' in v) err(v.error)
          else commands.push({ kind: 'set', line, port: p.name, value: v.bits as Logic[] })
        }
      } else if ((m = /^step(?:\s+(\d+))?$/.exec(s))) {
        commands.push({ kind: 'step', line, count: m[1] ? Number(m[1]) : 1 })
      } else if (s === 'reset') commands.push({ kind: 'reset', line })
      else if ((m = /^(?:check|expect)\s+(\S+)\s*(==|!=)\s*(\S+)(?:\s+"([^"]*)")?$/.exec(s))) {
        const p = ports.find((q) => q.name === m![1])
        if (!p) err(`unknown port "${m[1]}" (ports: ${names})`)
        else {
          const v = parseValue(m[3], p.width, true)
          if ('error' in v) err(v.error)
          else
            commands.push({
              kind: 'check',
              line,
              port: p.name,
              op: m[2] as '==' | '!=',
              expected: v.bits,
              ...(m[4] !== undefined ? { message: m[4] } : {}),
            })
        }
      } else err(`can't read "${s}"`)
    }
  })
  return errors.length ? { ok: false, errors } : { ok: true, commands }
}

export const runTestbenchRef: RunTestbenchFn = (text, sim, recorder) => {
  const parsed = parseTestbenchRef(text, sim.ports)
  if (!parsed.ok) return parsed
  recorder.clear()
  sim.reset()
  recorder.sample()
  const checks: TbCheck[] = []
  let cycles = 0
  for (const c of parsed.commands) {
    if (c.kind === 'set') sim.setInput(c.port, c.value)
    else if (c.kind === 'reset') sim.reset()
    else if (c.kind === 'step') {
      if (cycles + c.count > MAX_TB_CYCLES)
        return { ok: false, errors: [{ line: c.line, message: `more than ${MAX_TB_CYCLES} cycles` }] }
      for (let i = 0; i < c.count; i++) sim.step()
      cycles += c.count
    } else {
      const actual = sim.getPortValues()[c.port]
      const eq = c.expected.every((e, i) => e === '?' || e === actual[i])
      checks.push({
        line: c.line,
        port: c.port,
        op: c.op,
        expected: c.expected,
        actual,
        pass: c.op === '==' ? eq : !eq,
        sample: recorder.trace.samples.length - 1,
        cycle: sim.cycle,
        ...(c.message !== undefined ? { message: c.message } : {}),
      })
      continue
    }
    recorder.sample()
  }
  const passed = checks.filter((c) => c.pass).length
  return {
    ok: true,
    checks,
    passed,
    failed: checks.length - passed,
    samples: recorder.trace.samples.length,
    cycles,
  }
}
