// Turns the layout text of a TVG/Equibase past-performance PDF into a card.
// Port of tools/parse_pp.py, plus the scoring features and running style.
import { isEquibase, parseEquibase } from './parseEquibase'
import type { CardData, Horse, PP, Race, Style, Work } from './types'

export interface ParseResult { card: CardData; warnings: string[] }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DATE = '\\d{1,2}[A-Z][a-z]{2}\\d{2}'
const HEAD_RE = new RegExp(`^\\s*[•·]?\\s*(${DATE})\\s*(\\d{1,2})?\\s+([A-Za-z]{2,4}?)\\s*(ft|gd|sy|fm|wf|my|sf|hy|yl|sl|fr|gf|gs|st|gy|sd|hv)\\S{0,2}\\s+(?:[^\\w\\s:*½¼¾]\\s+)?(\\*?[\\d½¼¾]\\S*)`)
const FIGS = '\\s(\\d{2,3}\\s\\d{1,3}|\\d{4,6})'
const WT = '\\s+([A-Za-z]?\\d{3}[A-Za-z]*)(?=\\s)(?:\\s+(\\*?\\d+\\.\\d+))?'
const DOM_RE = new RegExp(`${FIGS}\\s+(\\d{1,2})\\s+(\\d{1,2})\\s+((?:[\\d½¼¾hdnkso]+\\s+){3,10}?)([A-Z][A-Za-z'.\\- 0-9]*?)${WT}`)
const INTL_RE = new RegExp(`${FIGS}(?:\\s+Timeform:\\s*\\d+)?\\s+(\\d+[½¼¾]?(?:hd|nk|ns)?[½¼¾]?)\\s+([A-Z][A-Za-z'.\\- ]*?)${WT}`)
const CLASS_TOK = /(Stk|Msw|Mcl|Clm|Aoc|Alw|Moc|Soc|Oc|OC|Md)/
const FRAC: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75 }
const GLYPH: Record<string, string> = { 'Ê': '⅛', 'Â': ' 1/16', 'Ã': ' 3/16' }

const fixDist = (d: string) => d.replace(/^\*/, '').replace(/[ÊÂÃ]/g, g => GLYPH[g])

function splitFigs(tok: string): [number | null, number | null] {
  const parts = tok.trim().split(/\s+/)
  if (parts.length === 2) return [+parts[0], +parts[1]]
  const t = parts[0]
  if (t.length === 6) return [+t.slice(0, 3), +t.slice(3)]
  if (t.length === 4) return [+t.slice(0, 2), +t.slice(2)]
  if (t.length === 5) for (const k of [2, 3]) {
    const a = +t.slice(0, k), b = +t.slice(k)
    if (a >= 30 && a <= 150 && b >= 30 && b <= 150) return [a, b]
  }
  return [null, null]
}

function margin(s: string): number | null {
  if (s === '') return null
  if (s === 'hd') return 0.1
  if (s === 'nk') return 0.25
  if (s === 'ns' || s === 'no') return 0.05
  const m = s.match(/^(\d*)([½¼¾]?)(?:hd|nk|ns)?$/)
  if (!m) return null
  return Number(m[1] || 0) + (FRAC[m[2]] ?? 0)
}

// A running-line call is position and lengths run together, e.g. 52½ = 5th, 2½ lengths.
export interface Call { pos: number; len: number }
export function readCalls(tokens: string[], field: number): Call[] {
  const out: Call[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const digits = t.match(/^\d+/)?.[0]
    if (!digits) continue
    let pos = 0, rest = ''
    for (let k = Math.min(2, digits.length); k >= 1; k--) {
      const p = +t.slice(0, k), r = t.slice(k)
      if (p >= 1 && p <= field && !/^0\d/.test(r)) { pos = p; rest = r; break }
    }
    if (!pos) continue
    // the margin is sometimes a separate token: "2 hd"
    if (rest === '' && i + 1 < tokens.length && /^(hd|nk|ns|[½¼¾])$/.test(tokens[i + 1])) rest = tokens[++i]
    out.push({ pos, len: margin(rest) ?? 0 })
  }
  return out
}

const norm = (n: string) => n.replace(/\([^)]*\)/g, '').toLowerCase().replace(/[^a-z]/g, '')

function finishFrom(tok: string | undefined, name: string, chart: string | null): number | null {
  const nn = norm(name)
  if (chart) {
    const names = [...chart.matchAll(/([A-Za-z'.\-]+?)(\d+[½¼¾]?|[½¼¾]|hd|nk|ns)(?=[A-Z]|$)/g)].map(m => norm(m[1]))
    const i = names.findIndex(c => c.length >= 4 && nn && (nn.startsWith(c.slice(0, 8)) || c.startsWith(nn.slice(0, 8))))
    if (i >= 0) return i + 1
  }
  const m = (tok ?? '').match(/^(\d+)(.*)$/)
  if (!m) return null
  const cands: number[] = []
  for (let k = 1; k <= m[1].length; k++) {
    const pos = +m[1].slice(0, k), mar = m[1].slice(k) + m[2]
    if (pos >= 4 && pos <= 20 && mar && !mar.startsWith('0')) cands.push(pos)
  }
  return cands.length === 1 ? cands[0] : null
}

export interface Line extends PP { distRaw: string; clsRaw: string; calls: Call[] }

function cleanClass(t: string): string {
  const ms = [...t.matchAll(/(\d)([×x]?)\s*[^\sA-Za-z0-9:]?\s*(Stk|Msw|Mcl|Clm|Aoc|Alw|Moc|Soc|Oc|OC|Md)(\S*)((?:\s+\S*K\S*)?)((?:\s+G\d)?)/g)]
  const m = ms[ms.length - 1]
  if (!m) return ''
  return `${m[1]}${m[2] ? '+' : ''} ${m[3]}${m[4]} ${m[5].trim()} ${m[6].trim()}`.replace(/\s+/g, ' ').trim().slice(0, 26)
}

function parseLine(l: string, name: string): Line | null {
  const h = l.match(HEAD_RE)
  if (!h) return null
  let f = l.match(DOM_RE)
  const dom = !!f
  if (!f) f = l.match(INTL_RE)
  if (!f) {
    // last call run into the jockey's name: "57¾Concepcion A"
    const spaced = l.replace(/([\d¼½¾])(?=[A-Z][a-z]+(?: [A-Z][a-z]+)* [A-Z]\b)/g, '$1 ')
    return spaced === l ? null : parseLine(spaced, name)
  }
  const [rr, spd] = splitFigs(f[1])
  const at = f.index!
  const clsRaw = l.slice(h[0].length, at).trim()
  const wt = dom ? f[6] : f[4]
  const eqm = wt.match(/^([A-Za-z]*)\d{3}([A-Za-z]*)/)
  const pre = eqm?.[1] ?? '', suf = eqm?.[2] ?? ''
  const eq = (pre.includes('L') ? 'L' : '') + (pre.includes('B') ? 'B' : '') + ['b', 'f', 'a', 'h', 'v', 'n'].filter(c => suf.includes(c)).join('')
  const tail = l.slice(at + f[0].length)
  const chart = tail.match(/(?:\s-?\d+)?\s+([A-Z][A-Za-z']*(?:[\d½¼¾]|hd|nk|ns)[A-Za-z0-9½¼¾']*)/)?.[1]?.slice(0, 80) ?? null
  const field = Math.max(Number(l.match(/(\d{1,2})\s*$/)?.[1] ?? 0), dom ? +f[3] : 0) || 20
  const tokens = dom ? f[4].trim().split(/\s+/) : []
  const calls = readCalls(tokens, field)
  const fin = finishFrom(dom ? tokens[tokens.length - 1] : f[2], name, chart) ?? (calls.length ? calls[calls.length - 1].pos : null)
  return { date: h[1], track: h[3], distRaw: h[5], dist: fixDist(h[5]), clsRaw, cls: cleanClass(clsRaw), rr, spd, fin, eq, calls }
}

const isWorkout = (l: string) => /\s[BH]g?\s+\d+\/\d+/.test(l) && !/\d{2,3}\s?\d{2,3}\s+\d{1,2}\s+\d{1,2}\s/.test(l)
const isRaceCandidate = (l: string) =>
  new RegExp(`^\\s*${DATE}`).test(l) && !isWorkout(l) && /\s\d{2,3}\s?\d{1,3}\s/.test(l) && CLASS_TOK.test(l)

// Workout rank/field digits can run into the next date: "34/14722Aug26".
// program number, a space, then the name (workout and race lines have no space after the day)
const NAME_RE = /^\s*(\d{1,2})(?:\s+[^\sA-Za-z0-9#]?|[^\sA-Za-z0-9#])\s*([A-Z#][A-Za-z0-9'.\-() #]*?)(?:\s{2,}|$)/

// Where the horse block around a "Dam:" line begins.
function blockStart(lines: string[], dam: number): number {
  let name = -1
  for (let i = dam; i >= Math.max(0, dam - 6); i--) if (NAME_RE.test(lines[i])) { name = i; break }
  // on some pages the name sits below the Dam line
  if (name < 0) for (let i = dam + 1; i <= Math.min(lines.length - 1, dam + 3); i++) if (NAME_RE.test(lines[i])) return Math.max(0, dam - 2)
  if (name < 0) return Math.max(0, dam - 3)
  let start = name
  for (let i = name - 1; i >= Math.max(0, name - 3); i--) if (/Sire:|Lifetime|Record/.test(lines[i])) start = i
  return start
}

const unjam = (s: string) => s.replace(/(\d+)\/(\d+)(?=[A-Z][a-z]{2}\d{2})/g, (_, rank, d: string) => {
  const two = +d.slice(-2)
  const n = d.length >= 4 && two >= 1 && two <= 31 ? 2 : 1
  return `${rank}/${d.slice(0, -n)} ${d.slice(-n)}`
})

const STYLE_RUNS = 4
export function runningStyle(lines: Line[]): { style: Style | null; earlyLen: number | null; lateGain: number | null; paceRuns: number } {
  const runs = lines.filter(p => p.calls.length >= 2).slice(0, STYLE_RUNS)
  if (!runs.length) return { style: null, earlyLen: null, lateGain: null, paceRuns: 0 }
  const behind = (c: Call) => (c.pos === 1 ? -c.len : Math.min(c.len, 25))
  // newest race counts most: 4, 3, 2, 1
  const avg = (v: number[]) => v.reduce((a, b, i) => a + b * (STYLE_RUNS - i), 0) / v.reduce((a, _, i) => a + STYLE_RUNS - i, 0)
  const early = avg(runs.map(p => behind(p.calls[0])))
  const gain = avg(runs.map(p => behind(p.calls[0]) - behind(p.calls[p.calls.length - 1])))
  const style: Style = early <= 1 ? 'E' : early <= 3 ? 'E/P' : early <= 6.5 ? 'P' : 'S'
  const r2 = (x: number) => Math.round(x * 100) / 100
  return { style, earlyLen: r2(early), lateGain: r2(gain), paceRuns: runs.length }
}

export function parseDate(s: string): number | null {
  const m = s.match(/^(\d{1,2})([A-Z][a-z]{2})(\d{2})$/)
  if (!m || MONTHS.indexOf(m[2]) < 0) return null
  return Date.UTC(2000 + +m[3], MONTHS.indexOf(m[2]), +m[1])
}

function parseHorse(lines: string[], cr: number, raceDay: number) {
  const blob = lines.join('\n')
  let name = '', pgm = 0
  for (const l of lines.slice(0, 8)) {
    const m = l.match(NAME_RE)
    if (m) { pgm = +m[1]; name = m[2].replace(/\s+(Off\d+|1st Time.*|2nd Time.*)$/, '').trim(); break }
  }
  const stats = '\\(St~(\\d+)~W~(\\d+)%~P~(\\d+)%~S~(\\d+)%~~ITM~(\\d+)%~ROI~[+-]?\\d+%\\)'
  const j = blob.match(new RegExp(`PP-(\\d+)\\s+Jock:\\s+(.+?)\\s+(?:${stats}|\\(no starts\\))`))
  const t = blob.match(new RegExp(`Tr:\\s+(.+?)\\s+(?:${stats}|\\(no starts\\))`))
  const jWin = j?.[4] !== undefined ? +j[4] : null
  const tWin = t?.[3] !== undefined ? +t[3] : null
  const ml = blob.match(/(\d+\/\d+)\s+Tr:/)?.[1] ?? null
  const bio = blob.match(/\b[A-Za-z]?(\d{3})\s+(?:[A-Za-z/]{1,6}\s+){0,2}?([cfghrm])\s+(\d{1,2})\b/)
  const sireM = blob.match(/Sire:[ \t]+(.+?)(?:[ \t]+\(\$|[ \t]{2,}|\n)/)?.[1]?.trim()
  const sire = sireM && !sireM.startsWith('Lifetime') ? sireM : null

  const parsed: Line[] = []
  let missed = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    let d = parseLine(l, name)
    if (!d && isRaceCandidate(l)) {
      for (const extra of [1, 2]) {
        if (i + extra >= lines.length) break
        d = parseLine(l.trimEnd() + '  ' + lines.slice(i + 1, i + 1 + extra).map(x => x.trim()).join(' '), name)
        if (d) break
      }
      if (!d) missed++
    }
    if (d) parsed.push(d)
  }

  const works: Work[] = [...unjam(blob).matchAll(new RegExp(`(${DATE})\\s+(\\d)f\\s+\\S*\\s*(?:ft|gd|sy|wf|fm|my|sf)\\s+(\\w+)\\s+(:?\\d?:?\\d{2}\\.?\\d?)\\s+[BH]g?\\s+(\\d+)\\/(\\d+)`, 'g'))]
    .map(w => ({ date: w[1], f: +w[2], trk: w[3], time: w[4], rank: +w[5], of: +w[6] }))

  // scoring features (see tools/score.py)
  const figs = parsed.filter(p => p.spd !== null).slice(0, 5).map(p => p.spd!).filter(s => s > 0)
  const top2 = figs.slice(0, 4).sort((a, b) => b - a).slice(0, 2)
  const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
  const speed = top2.length ? avg(top2) + (figs.length > 1 ? 0.25 * (figs[0] - figs[Math.min(2, figs.length - 1)]) : 0) : null
  const rrs = parsed.filter(p => p.spd !== null).slice(0, 3).map(p => p.rr).filter((x): x is number => !!x)
  const g1 = parsed.filter(p => p.clsRaw.includes('G1')).length
  const cls = rrs.length ? avg(rrs) - cr + 0.5 * Math.min(g1, 4) : null
  const route = parsed.filter(p => /^(1¼|1Ê|1Ã|1Â|1½|1Ä)/.test(p.distRaw.replace(/^\*/, '')))
  const distance = parsed.length
    ? (route.length / parsed.length) * 10 + (route.length ? Math.max(0, ...route.map(p => p.spd ?? 0)) / 10 : 0) : null
  const connections = jWin || tWin ? (jWin || 12) * 0.4 + (tWin || 12) * 0.6 : null
  const lastEq = parsed[0]?.eq ?? ''
  const gelded = blob.match(/Reported as Gelding\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  const lastRun = parsed[0] ? parseDate(parsed[0].date) : null
  const firstGelding = !!gelded && (lastRun === null || Date.UTC(+gelded[3], +gelded[1] - 1, +gelded[2]) > lastRun)
  const equipment = (lastEq.includes('f') ? -1 : 0) + (lastEq.includes('b') ? -0.2 : 0) + (firstGelding ? 0.6 : 0)
  const recent = works.filter(w => { const d = parseDate(w.date); return d !== null && (raceDay - d) / 864e5 <= 35 })
  const workouts = works.length && tWin !== null ? Math.min(recent.length, 5) + 1.5 * Math.min(recent.filter(w => w.rank === 1).length, 2) : null
  const n = parsed.length
  const features = { speed, class: cls, distance, connections, equipment, workouts }
  const lowConf: string[] = (['speed', 'class', 'connections', 'workouts'] as const).filter(k => features[k] === null)
  if (n < 4) lowConf.push('<4 lines')

  const horse: Horse = {
    pp: j ? +j[1] : pgm, name, ml, jockey: j?.[2].trim() ?? null, jWin, trainer: t?.[1].replace(/\s+/g, ' ').trim() ?? null, tWin, sire,
    age: bio ? +bio[3] : null, sex: bio?.[2] ?? null, weight: bio ? +bio[1] : null,
    features, workoutsRel: n <= 2 ? 1 : n <= 5 ? 0.5 : 0.25, lowConf, ...runningStyle(parsed),
    pps: parsed.slice(0, 6).map(({ date, track, dist, cls, rr, spd, fin, eq }) => ({ date, track, dist, cls, rr, spd, fin, eq })),
    works: works.slice(0, 4),
  }
  return { horse, missed }
}

export function furlongs(dist: string): number {
  const m = dist.match(/^([\d]+)?\s*([½¼¾⅛]|\d+\/\d+)?\s*(Mile|Furlong)/)
  if (!m) return 8
  const part = m[2] ? (m[2].includes('/') ? +m[2].split('/')[0] / +m[2].split('/')[1] : ({ ...FRAC, '⅛': 0.125 } as Record<string, number>)[m[2]]) : 0
  return (Number(m[1] || 0) + part) * (m[3] === 'Mile' ? 8 : 1)
}

export const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())

export function parsePP(text: string): ParseResult {
  if (isEquibase(text)) return parseEquibase(text)
  const warnings: string[] = []
  const header = text.match(/([A-Z][A-Z .']+?) - (?:MON|TUES|WEDNES|THURS|FRI|SATUR|SUN)DAY, ([A-Z]+) (\d{1,2}), (\d{4})/)
  if (!header) throw new Error('This does not look like a TVG/Equibase past-performance PDF (no track and date heading found).')
  const track = titleCase(header[1].trim())
  const month = MONTHS.findIndex(m => header[2].startsWith(m.toUpperCase()))
  const raceDay = Date.UTC(+header[4], month, +header[3])
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(raceDay).getUTCDay()]
  const date = `${weekday}, ${titleCase(header[2])} ${+header[3]}, ${header[4]}`

  const pages = text.split('\f')
  const starts = pages.map((p, i) => (/CR:\s+\d+\s+\(Par of/.test(p) ? i : -1)).filter(i => i >= 0)
  if (!starts.length) throw new Error('No races found in this PDF.')

  const races: Race[] = starts.map((s, k) => {
    const body = pages.slice(s, starts[k + 1] ?? pages.length).join('\n')
    const n = k + 1
    const raw = body.match(/POST\s+•\s+(.+?)(?:\s{2,}|\n)/)?.[1]?.trim() ?? ''
    const distSurface = fixDist(raw)
    const crm = body.match(/CR:\s+(\d+)\s+\(Par of ([\d:.]+)\)/)!
    let title = body.match(/•\s+(.+?)\s{2,}/)?.[1]?.trim() ?? `Race ${n}`
    let grade: string | null = null
    const nm = body.match(/Trk Rcrd: \([\d:.]+\)\s+(.+?)\s+-\s+Grade\s+(\d)/)
    if (nm) {
      title = nm[1].replace(/^(Prevagen|Maker's Mark|Cygames|FanDuel|Longines|Twin Spires)\s+/, '')
      grade = 'G' + nm[2]
    }
    const lines = body.split('\n')
    // every horse has exactly one "Dam:" line, a few lines below the top of its block
    const idx = lines.map((l, i) => (/\bDam:/.test(l) ? blockStart(lines, i) : -1)).filter(i => i >= 0)
    let missed = 0
    title = title.replace(/\s+[Pp]resented [Bb]y .*$/, '')
    const horses = idx.map((i, h) => {
      const r = parseHorse(lines.slice(i, idx[h + 1] ?? lines.length), +crm[1], raceDay)
      missed += r.missed
      return r.horse
    })
    const bad = horses.filter(h => !h.name || !h.pp)
    if (!horses.length) warnings.push(`Race ${n}: no horses found.`)
    if (bad.length) warnings.push(`Race ${n}: ${bad.length} horse(s) with no name or number were left out.`)
    if (missed) warnings.push(`Race ${n}: ${missed} past race line(s) could not be read.`)
    const noMl = horses.filter(h => h.name && !h.ml).length
    if (noMl) warnings.push(`Race ${n}: ${noMl} horse(s) with no morning line.`)
    return {
      n, title, grade, distSurface, distF: furlongs(distSurface), surface: /turf/i.test(distSurface) ? 'turf' : 'dirt',
      cr: +crm[1], par: crm[2], purse: body.match(/PURSE\s+\$([\d,]+)/)?.[1] ?? null, scratched: [],
      horses: horses.filter(h => h.name && h.pp),
    } as Race
  }).filter(r => r.horses.length)

  const id = `up-${track.toLowerCase().replace(/[^a-z]+/g, '-')}-${new Date(raceDay).toISOString().slice(0, 10)}`
  return { card: { id, meta: { track, date, source: 'TVG/Equibase past performances' }, races }, warnings }
}

// Text extraction: the parser depends on pdftotext's column layout, so the real
// pdftotext runs in a worker (Public/Pdftotext).
function extractPdfText(buf: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(`${import.meta.env.BASE_URL}Pdftotext/worker.js`)
    const timer = setTimeout(() => done(() => reject(new Error('Reading the PDF took too long.'))), 60000)
    const done = (fn: () => void) => { clearTimeout(timer); worker.terminate(); fn() }
    worker.onmessage = e => done(() => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.text)))
    worker.onerror = e => done(() => reject(new Error(e.message || 'The PDF reader failed to start.')))
    worker.postMessage(buf, [buf])
  })
}

export async function parsePpPdf(file: File): Promise<ParseResult> {
  const result = parsePP(await extractPdfText(await file.arrayBuffer()))
  result.card.meta.source = `Uploaded: ${file.name}`
  return result
}
