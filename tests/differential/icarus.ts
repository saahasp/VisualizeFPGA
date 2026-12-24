// Run Icarus Verilog (iverilog + vvp) on RTL + a generated testbench. Node only.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseIcarus } from './harness.ts'

/** True if `iverilog` and `vvp` are on PATH. */
export function hasIcarus(): boolean {
  const ok = (cmd: string, arg: string) => spawnSync(cmd, [arg], { stdio: 'ignore' }).status === 0
  return ok('iverilog', '-V') && ok('vvp', '-V')
}

/** Compile `rtl` + `testbench` (top module `tb`) with -g2012, run it, return the parsed sample lines. */
export function runIcarus(rtl: string, testbench: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'fpga-diff-'))
  try {
    writeFileSync(join(dir, 'dut.sv'), rtl)
    writeFileSync(join(dir, 'tb.sv'), testbench)
    const vvp = join(dir, 'sim.vvp')
    execFileSync('iverilog', ['-g2012', '-s', 'tb', '-o', vvp, join(dir, 'tb.sv'), join(dir, 'dut.sv')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const out = execFileSync('vvp', ['-n', vvp], { encoding: 'utf8', maxBuffer: 64 << 20 })
    return parseIcarus(out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
