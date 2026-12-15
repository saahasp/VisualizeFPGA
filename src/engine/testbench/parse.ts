// Phase 9: parser for the line-based testbench language (SPEC.md § Phase 9).
import type { Logic, ParseTestbenchFn, PortInfo, TbBit, TbCommand, TbError } from '../../shared/types.ts'

type TokKind = 'word' | 'op' | 'string' | 'other'
interface Token {
  kind: TokKind
  text: string
  /** 1-based column of the first character. */
  col: number
}

/** Thrown inside the parser only; caught per command and turned into a TbError. */
class TbSyntaxError extends Error {
  readonly col?: number
  constructor(message: string, col?: number) {
    super(message)
    this.col = col
  }
}

const COMMANDS = ['set', 'step', 'reset', 'check', 'expect']
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v'
const isWordChar = (c: string) => /[A-Za-z0-9_$'?-]/.test(c)

/**
 * Split one line into commands (separated by ';' outside strings), each a token list.
 * Comments ('#' or '//') run to the end of the line, except inside strings.
 */
function lexLine(line: string, lineNo: number, errors: TbError[]): Token[][] {
  const commands: Token[][] = []
  let cur: Token[] = []
  let i = 0
  while (i < line.length) {
    const c = line[i]
    if (isSpace(c)) {
      i++
    } else if (c === '#' || (c === '/' && line[i + 1] === '/')) {
      break
    } else if (c === ';') {
      commands.push(cur)
      cur = []
      i++
    } else if (c === '"') {
      const start = i
      let text = ''
      i++
      let closed = false
      while (i < line.length) {
        if (line[i] === '\\' && i + 1 < line.length) {
          text += line[i + 1]
          i += 2
        } else if (line[i] === '"') {
          closed = true
          i++
          break
        } else {
          text += line[i++]
        }
      }
      if (!closed) {
        errors.push({ line: lineNo, col: start + 1, message: 'Unterminated string (missing closing ")' })
        // Drop the whole command: it can't be parsed reliably.
        return commands.filter((t) => t.length > 0)
      }
      cur.push({ kind: 'string', text, col: start + 1 })
    } else if (c === '=' || c === '!') {
      const two = line.slice(i, i + 2)
      if (two === '==' || two === '!=') {
        cur.push({ kind: 'op', text: two, col: i + 1 })
        i += 2
      } else {
        cur.push({ kind: 'op', text: c, col: i + 1 })
        i++
      }
    } else if (isWordChar(c)) {
      const start = i
      while (i < line.length && isWordChar(line[i])) i++
      cur.push({ kind: 'word', text: line.slice(start, i), col: start + 1 })
    } else {
      const start = i
      while (i < line.length && !isSpace(line[i]) && !';#"='.includes(line[i])) i++
      if (i === start) i++
      cur.push({ kind: 'other', text: line.slice(start, i), col: start + 1 })
    }
  }
  commands.push(cur)
  return commands.filter((t) => t.length > 0)
}

const portList = (ports: readonly PortInfo[]) => ports.map((p) => p.name).join(', ') || '(none)'

/** A parsed literal before fitting it to a port: LSB-first bits plus whether its width was explicit. */
interface Literal {
  bits: TbBit[]
  /** Explicit Verilog size (e.g. 4 in 4'b1100), if any. */
  size?: number
  /** 'x' alone: all bits x at the port width. */
  allX?: boolean
  /** A negative decimal: its magnitude (two's complement at the port width). */
  negative?: bigint
}

const BASES: Record<string, { bits: number; digits: string }> = {
  b: { bits: 1, digits: '01' },
  o: { bits: 3, digits: '01234567' },
  h: { bits: 4, digits: '0123456789abcdef' },
  d: { bits: 0, digits: '0123456789' },
}

function bigToBits(v: bigint, width: number): Logic[] {
  const out: Logic[] = []
  for (let i = 0; i < width; i++) out.push(((v >> BigInt(i)) & 1n) === 1n ? 1 : 0)
  return out
}

/** Bits needed to hold a non-negative value (at least 1). */
const bitLength = (v: bigint) => Math.max(1, v.toString(2).length)

/** Digits with x/? per base digit, MSB-first string → LSB-first bits. */
function digitsToBits(digits: string, base: 'b' | 'o' | 'h', col: number, raw: string): TbBit[] {
  const { bits: per, digits: valid } = BASES[base]
  const out: TbBit[] = []
  for (let k = digits.length - 1; k >= 0; k--) {
    const d = digits[k].toLowerCase()
    if (d === 'x' || d === '?' || d === 'z') {
      for (let j = 0; j < per; j++) out.push(d === '?' ? '?' : 'x')
      continue
    }
    const n = valid.indexOf(d)
    if (n < 0) throw new TbSyntaxError(`Bad number "${raw}": '${digits[k]}' is not a base-${base} digit`, col)
    for (let j = 0; j < per; j++) out.push(((n >> j) & 1) as Logic)
  }
  return out
}

function parseLiteral(tok: Token): Literal {
  const raw = tok.text
  const col = tok.col
  const bad = (why: string) => new TbSyntaxError(`Bad number "${raw}": ${why}`, col)
  const cleanDigits = (s: string) => {
    if (s === '') throw bad('no digits')
    if (s.startsWith('_') || s.endsWith('_') || s.includes('__'))
      throw bad("'_' is only allowed between digits")
    return s.replace(/_/g, '')
  }
  if (raw === 'x' || raw === 'X') return { bits: [], allX: true }

  // Sized (or unsized) Verilog literal: [size]'[s]<base><digits>
  const v = /^(\d[\d_]*)?'([sS]?)([bBoOhHdD])(.*)$/.exec(raw)
  if (v) {
    const size = v[1] !== undefined ? Number(cleanDigits(v[1])) : undefined
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 1)) throw bad('size must be at least 1')
    const base = v[3].toLowerCase() as 'b' | 'o' | 'h' | 'd'
    const digits = cleanDigits(v[4])
    let bits: TbBit[]
    if (base === 'd') {
      if (/^[xX?]$/.test(digits)) {
        bits = Array<TbBit>(size ?? 1).fill(digits === '?' ? '?' : 'x')
        return size === undefined ? { bits: [], allX: digits !== '?' } : { bits, size }
      }
      if (!/^\d+$/.test(digits)) throw bad('decimal digits only')
      const n = BigInt(digits)
      bits = bigToBits(n, bitLength(n))
    } else {
      bits = digitsToBits(digits, base, col, raw)
    }
    if (size !== undefined) {
      if (bits.slice(size).some((b) => b !== 0)) throw bad(`does not fit in ${size} bits`)
      bits = bits.slice(0, size)
      while (bits.length < size) bits.push(0)
    }
    return { bits, size }
  }

  const neg = raw.startsWith('-')
  const body = neg ? raw.slice(1) : raw
  const pref = /^0([xXbBoO])(.*)$/.exec(body)
  if (pref) {
    if (neg) throw bad("'-' only works with decimal numbers")
    const base = pref[1].toLowerCase() === 'x' ? 'h' : (pref[1].toLowerCase() as 'b' | 'o')
    return { bits: digitsToBits(cleanDigits(pref[2]), base, col, raw) }
  }
  if (/^[\d_]+$/.test(body) && body !== '') {
    const n = BigInt(cleanDigits(body))
    if (!neg) return { bits: bigToBits(n, bitLength(n)) }
    if (n === 0n) return { bits: [0] }
    // Two's complement; width is fitted to the port later (see fitToPort).
    return { bits: [], negative: n }
  }
  throw bad("expected a decimal, 0x.., 0b.., or a Verilog literal such as 4'b1010")
}

/** Fit a literal to a port's width; throws when it does not fit. */
function fitToPort(lit: Literal, port: PortInfo, tok: Token): TbBit[] {
  const w = port.width
  if (lit.allX) return Array<TbBit>(w).fill('x')
  if (lit.negative !== undefined) {
    const min = 1n << BigInt(w - 1)
    if (lit.negative > min)
      throw new TbSyntaxError(
        `Value ${tok.text} is too wide for ${port.name} (${w} bit${w === 1 ? '' : 's'}; smallest is -${min})`,
        tok.col,
      )
    return bigToBits((1n << BigInt(w)) - lit.negative, w)
  }
  if (lit.size !== undefined && lit.size > w)
    throw new TbSyntaxError(
      `Value ${tok.text} is too wide for ${port.name} (${lit.size} bits, port has ${w})`,
      tok.col,
    )
  if (lit.bits.slice(w).some((b) => b !== 0))
    throw new TbSyntaxError(
      `Value ${tok.text} is too wide for ${port.name} (${w} bit${w === 1 ? '' : 's'})`,
      tok.col,
    )
  const bits = lit.bits.slice(0, w)
  while (bits.length < w) bits.push(0)
  return bits
}

class Cursor {
  i = 0
  readonly toks: Token[]
  /** Column just past the last token, for "missing …" errors. */
  readonly endCol: number
  constructor(toks: Token[], endCol: number) {
    this.toks = toks
    this.endCol = endCol
  }
  peek(): Token | undefined {
    return this.toks[this.i]
  }
  next(): Token | undefined {
    return this.toks[this.i++]
  }
  get col() {
    return this.peek()?.col ?? this.endCol
  }
  end(what: string) {
    const t = this.peek()
    if (t)
      throw new TbSyntaxError(
        `Unexpected "${t.kind === 'string' ? `"${t.text}"` : t.text}" after ${what}`,
        t.col,
      )
  }
}

function parseCommand(toks: Token[], line: number, ports: readonly PortInfo[]): TbCommand {
  const last = toks[toks.length - 1]
  const cur = new Cursor(toks, last.col + (last.kind === 'string' ? last.text.length + 2 : last.text.length))
  const head = cur.next()!
  const kw = head.kind === 'word' ? head.text : ''

  const port = (forSet: boolean): PortInfo => {
    const t = cur.next()
    if (!t || t.kind !== 'word')
      throw new TbSyntaxError(
        `Expected a port name after "${kw}" (ports: ${portList(ports)})`,
        t?.col ?? cur.endCol,
      )
    const p = ports.find((q) => q.name === t.text)
    if (!p) throw new TbSyntaxError(`Unknown port "${t.text}" (ports: ${portList(ports)})`, t.col)
    if (forSet && p.direction !== 'input') {
      const inputs = ports.filter((q) => q.direction === 'input').map((q) => q.name)
      throw new TbSyntaxError(
        `Can't set "${p.name}": it is an ${p.direction} (inputs: ${inputs.join(', ') || '(none)'})`,
        t.col,
      )
    }
    return p
  }
  const value = (p: PortInfo, inCheck: boolean): TbBit[] => {
    const t = cur.next()
    if (!t || t.kind === 'string' || t.kind === 'op')
      throw new TbSyntaxError(`Expected a value for ${p.name}`, t?.col ?? cur.endCol)
    const bits = fitToPort(parseLiteral(t), p, t)
    if (!inCheck) {
      if (bits.includes('?')) throw new TbSyntaxError(`'?' (don't care) is only allowed in checks`, t.col)
      if (bits.includes('x') && t.text.toLowerCase() !== 'x')
        throw new TbSyntaxError(`x digits are only allowed in checks (use "x" to set every bit to x)`, t.col)
    }
    return bits
  }

  switch (kw) {
    case 'set': {
      const p = port(true)
      const eq = cur.next()
      if (!eq || eq.text !== '=')
        throw new TbSyntaxError(`Expected "=" after "set ${p.name}"`, eq?.col ?? cur.endCol)
      const v = value(p, false) as Logic[]
      cur.end('the value')
      return { kind: 'set', line, port: p.name, value: v }
    }
    case 'step': {
      const t = cur.next()
      let count = 1
      if (t) {
        if (t.kind !== 'word' || !/^\d+(_\d+)*$/.test(t.text))
          throw new TbSyntaxError(`Expected a cycle count after "step", got "${t.text}"`, t.col)
        count = Number(t.text.replace(/_/g, ''))
        if (count < 1 || !Number.isSafeInteger(count))
          throw new TbSyntaxError(`Cycle count must be at least 1`, t.col)
      }
      cur.end('the cycle count')
      return { kind: 'step', line, count }
    }
    case 'reset':
      cur.end('"reset"')
      return { kind: 'reset', line }
    case 'check':
    case 'expect': {
      const p = port(false)
      const op = cur.next()
      if (!op || (op.text !== '==' && op.text !== '!='))
        throw new TbSyntaxError(
          `Expected "==" or "!=" after "${kw} ${p.name}"${op?.text === '=' ? ' (use "==" to compare)' : ''}`,
          op?.col ?? cur.endCol,
        )
      const expected = value(p, true)
      let message: string | undefined
      if (cur.peek()?.kind === 'string') message = cur.next()!.text
      cur.end(message === undefined ? 'the value' : 'the message')
      return { kind: 'check', line, port: p.name, op: op.text as '==' | '!=', expected, message }
    }
    default: {
      const lower = head.text.toLowerCase()
      const hint = COMMANDS.includes(lower) ? ` (keywords are lowercase: "${lower}")` : ''
      throw new TbSyntaxError(
        `Unknown command "${head.text}"${hint}; expected one of: set, step, reset, check, expect`,
        head.col,
      )
    }
  }
}

export const parseTestbench: ParseTestbenchFn = (text, ports) => {
  const errors: TbError[] = []
  const commands: TbCommand[] = []
  const lines = String(text ?? '').split('\n')
  lines.forEach((src, idx) => {
    const line = idx + 1
    for (const toks of lexLine(src, line, errors)) {
      try {
        commands.push(parseCommand(toks, line, ports))
      } catch (e) {
        if (!(e instanceof TbSyntaxError)) throw e
        errors.push(
          e.col === undefined ? { line, message: e.message } : { line, col: e.col, message: e.message },
        )
      }
    }
  })
  return errors.length > 0 ? { ok: false, errors } : { ok: true, commands }
}
