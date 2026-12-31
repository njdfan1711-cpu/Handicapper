/**
 * Client-side Equibase / TVG past-performance PDF parser.
 * Ports tools/parse_pp.py + tools/score.py feature logic so uploaded PDFs
 * become CardData the rest of the app can score and simulate.
 */
import type { CardData, Horse, PP, Race, Style, Work } from './types'

// ─── PDF text extraction (pdf.js from CDN, no npm dep) ───────────────────────

type PdfjsLib = {
  getDocument: (src: { data: ArrayBuffer }) => { promise: Promise<{
    numPages: number
    getPage: (n: number) => Promise<{
      getTextContent: () => Promise<{ items: Array<{ str: string; transform: number[] }> }>
    }>
  }> }
  GlobalWorkerOptions: { workerSrc: string }
}

let pdfjsPromise: Promise<PdfjsLib> | null = null

async function loadPdfjs(): Promise<PdfjsLib> {
  if (!pdfjsPromise) {
    pdfjsPromise = import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/+esm').then((m: any) => {
      const lib = (m.default ?? m) as PdfjsLib
      lib.GlobalWorkerOptions.workerSrc =
        'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs'
      return lib
    })
  }
  return pdfjsPromise
}

/** Extract page text preserving rough reading order (top→bottom, left→right). */
export async function extractPdfText(file: File | ArrayBuffer): Promise<string> {
  const buf = file instanceof File ? await file.arrayBuffer() : file
  const pdfjs = await loadPdfjs()
  const doc = await pdfjs.getDocument({ data: buf }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    // Group by approximate Y (transform[5]), then sort X within line
    type Item = { str: string; x: number; y: number }
    const items: Item[] = content.items
      .filter((it: any) => typeof it.str === 'string' && it.str.trim())
      .map((it: any) => ({ str: it.str, x: it.transform[4], y: Math.round(it.transform[5] * 2) / 2 }))
    items.sort((a, b) => (b.y - a.y) || (a.x - b.x))
    const lines: string[] = []
    let curY = items[0]?.y
    let buf = ''
    for (const it of items) {
      if (curY !== undefined && Math.abs(it.y - curY) > 2) {
        if (buf.trim()) lines.push(buf.trim())
        buf = it.str
        curY = it.y
      } else {
        buf += (buf && !buf.endsWith(' ') && !it.str.startsWith(' ') ? ' ' : '') + it.str
      }
    }
    if (buf.trim()) lines.push(buf.trim())
    pages.push(lines.join('\n'))
  }
  return pages.join('\f')
}

// ─── Regex / helpers (from parse_pp.py) ───────────────────────────────────────

const FRAC: Record<string, string> = { '¼': '.25', '½': '.5', '¾': '.75' }

function splitFigs(tok: string): [number | null, number | null] {
  if (tok.includes(' ')) {
    const [a, b] = tok.split(/\s+/)
    return [parseInt(a, 10), parseInt(b, 10)]
  }
  const n = tok.length
  if (n === 6) return [parseInt(tok.slice(0, 3), 10), parseInt(tok.slice(3), 10)]
  if (n === 4) return [parseInt(tok.slice(0, 2), 10), parseInt(tok.slice(2), 10)]
  if (n === 5) {
    for (const k of [2, 3]) {
      const a = parseInt(tok.slice(0, k), 10)
      const b = parseInt(tok.slice(k), 10)
      if (a >= 30 && a <= 150 && b >= 30 && b <= 150) return [a, b]
    }
  }
  return [null, null]
}

const HEAD_RE =
  /^\s*(?<date>\d{1,2}[A-Z][a-z]{2}\d{2})\s*(?<rno>\d{1,2})?\s+(?<trk>[A-Za-z]{2,4}?)\s*(?<cond>ft|gd|sy|fm|wf|my|sf|hy|yl|sl|fr|gf|gs|st|gy|sd|hv)\S{0,2}\s+(?:[^\w\s:*½¼¾]\s+)?(?<dist>\*?[\d½¼¾]\S*)/i

const FIG_RE =
  /\s(?<figs>\d{2,3}\s\d{1,3}|\d{4,6})\s+(?<post>\d{1,2})\s+(?<start>\d{1,2})\s+(?<calls>(?:[\d½¼¾hdnkso]+\s+){3,10}?)(?<jock>[A-Z][A-Za-z'.\- 0-9]*?)\s+(?<wt>[A-Za-z]?\d{3}[A-Za-z]*)(?=\s)(?:\s+(?<odds>\*?\d+\.\d+))?/

const FOREIGN_RE =
  /\s(?<figs>\d{2,3}\s\d{1,3}|\d{4,6})(?:\s+Timeform:\s*\d+)?\s+(?<fin>\d+[½¼¾]?(?:hd|nk|ns)?[½¼¾]?)\s+(?<jock>[A-Z][A-Za-z'.\- ]*?)\s+(?<wt>[A-Za-z]?\d{3}[A-Za-z]*)(?=\s)(?:\s+(?<odds>\*?\d+\.\d+))?/

const CLASS_TOK = /(Stk|Msw|Mcl|Clm|Aoc|Alw|Moc|Soc|Oc|Md)/i

function isWorkout(l: string) {
  return /\s[BH]g?\s+\d+\/\d+/.test(l) && !/\d{2,3}\s?\d{2,3}\s+\d{1,2}\s+\d{1,2}\s/.test(l)
}
function isNote(l: string) {
  return /\s-\s+[A-Za-z-]+\s*(?:\||$)/.test(l.replace(/\s{2,}/g, ' | ')) && !/\d{2,3}\s?\d{1,3}/.test(l)
}
function isRaceCandidate(l: string) {
  return (
    /^\s*\d{1,2}[A-Z][a-z]{2}\d{2}/.test(l) &&
    !isWorkout(l) &&
    !isNote(l) &&
    /\s\d{2,3}\s?\d{1,3}\s/.test(l) &&
    CLASS_TOK.test(l)
  )
}

function norm(n: string) {
  return n.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z]/g, '')
}

function chartNames(chart: string | null): string[] {
  if (!chart) return []
  const out: string[] = []
  const re = /([A-Za-z'.\-]+?)(\d+[½¼¾]?|[½¼¾]|hd|nk|ns)(?=[A-Z]|$)/g
  let m
  while ((m = re.exec(chart))) out.push(norm(m[1]))
  return out
}

function decodeFinish(
  tok: string | null | undefined,
  name: string | undefined,
  chart: string | null
): [number | null, string | null] {
  const names = chartNames(chart)
  const nn = norm(name || '')
  for (let i = 0; i < names.length; i++) {
    const c = names[i]
    if (c.length >= 4 && nn && (nn.startsWith(c.slice(0, 8)) || c.startsWith(nn.slice(0, 8))))
      return [i + 1, 'chart']
  }
  const m = (tok || '').match(/^(\d+)(.*)/)
  if (!m) return [null, null]
  const digits = m[1]
  const rest = m[2]
  const cands: number[] = []
  for (let k = 1; k <= digits.length; k++) {
    const pos = parseInt(digits.slice(0, k), 10)
    const mar = digits.slice(k) + rest
    if (pos >= 4 && pos <= 20 && mar && !mar.startsWith('0')) cands.push(pos)
  }
  return cands.length === 1 ? [cands[0], 'token'] : [null, null]
}

function fixJam(s: string) {
  return s.replace(/(\d+)\/(\d+)(?=[A-Z][a-z]{2}\d{2})/g, (_m, rank, D) => {
    const day = D.length >= 4 && +D.slice(-2) >= 1 && +D.slice(-2) <= 31 ? D.slice(-2) : D.slice(-1)
    const field = D.slice(0, -day.length)
    return `${rank}/${field} ${day}`
  })
}

type RawEq = {
  lasix: boolean
  prefix_B: boolean
  blinkers: boolean
  front_wraps: boolean
  aluminum_pads: boolean
  hood: boolean
  visor: boolean
  no_whip: boolean
}

type RawPp = {
  date: string
  track: string
  cond: string
  dist_raw: string
  cls: string
  rr: number | null
  spd: number | null
  kind: string
  jockey: string
  wt: number
  eq: RawEq
  post?: number
  start?: number
  calls_raw?: string[]
  fin_raw?: string
  chart_raw?: string | null
  finish?: number | null
  odds?: string
}

function parsePpLine(l: string): RawPp | null {
  const h = l.match(HEAD_RE)
  if (!h || !h.groups) return null
  let f = l.match(FIG_RE)
  let kind = 'dom'
  if (!f) {
    f = l.match(FOREIGN_RE)
    kind = 'intl'
  }
  if (!f || !f.groups) return null
  const [a, b] = splitFigs(f.groups.figs)
  const cls = l.slice(h[0].length, f.index!).trim()
  const wt = f.groups.wt
  const mm = wt.match(/([A-Za-z]*)(\d{3})([A-Za-z]*)/)
  const pre = mm?.[1] ?? ''
  const suf = mm?.[3] ?? ''
  const d: RawPp = {
    date: h.groups.date,
    track: h.groups.trk,
    cond: h.groups.cond,
    dist_raw: h.groups.dist,
    cls: cls.slice(-80),
    rr: a,
    spd: b,
    kind,
    jockey: f.groups.jock.trim(),
    wt: parseInt(wt.replace(/\D/g, ''), 10),
    eq: {
      lasix: pre.includes('L'),
      prefix_B: pre.includes('B'),
      blinkers: suf.includes('b'),
      front_wraps: suf.includes('f'),
      aluminum_pads: suf.includes('a'),
      hood: suf.includes('h'),
      visor: suf.includes('v'),
      no_whip: suf.includes('n'),
    },
    odds: f.groups.odds,
  }
  if (kind === 'dom' && f.groups.post) {
    d.post = parseInt(f.groups.post, 10)
    d.start = parseInt(f.groups.start, 10)
    d.calls_raw = (f.groups.calls || '').trim().split(/\s+/)
  } else if (f.groups.fin) {
    d.fin_raw = f.groups.fin
  }
  const tail = l.slice(f.index! + f[0].length)
  const chartM = tail.match(/(?:\s-?\d+)?\s+([A-Z][A-Za-z']*(?:[\d½¼¾]|hd|nk|ns)[A-Za-z0-9½¼¾']*)/)
  d.chart_raw = chartM ? chartM[1].slice(0, 80) : null
  return d
}

type RawHorse = {
  pp?: number
  name?: string
  pgm?: number
  ml?: string | null
  age?: number | null
  sex?: string | null
  weight?: number | null
  jockey?: string | null
  j_win?: number | null
  j_starts?: number | null
  j_itm?: number | null
  trainer?: string | null
  t_win?: number | null
  t_starts?: number | null
  t_itm?: number | null
  sire?: string | null
  dam?: string | null
  pps: RawPp[]
  works: Array<{ date: string; f: number; trk: string; time: string; kind: string; rank: number; of: number }>
}

const SKIP_NAME = /^(Sire|Dam|Br|Own|Jock|Tr|PP|Lifetime|Claimed|Previously|POST|PURSE|Trk|GULFSTREAM|CHURCHILL|KEENELAND|SARATOGA)/i

function parseHorse(lines: string[]): RawHorse {
  const h: RawHorse = { pps: [], works: [] }
  const blob = lines.join('\n')

  let m =
    blob.match(
      /PP-(\d+)\s+Jock:\s+(.+?)\s+\(St~(\d+)~W~(\d+)%~P~(\d+)%~S~(\d+)%~~ITM~(\d+)%~ROI~([+-]?\d+)%\)/
    )
  if (m) {
    h.pp = +m[1]
    h.jockey = m[2].trim()
    h.j_starts = +m[3]
    h.j_win = +m[4]
    h.j_itm = +m[7]
  }
  const mj = blob.match(/PP-(\d+)\s+Jock:\s+(.+?)\s+\(no starts\)/)
  if (mj) {
    h.pp = +mj[1]
    h.jockey = mj[2].trim()
    h.j_starts = 0
  }
  // Bare PP-N if jockey line was split oddly
  if (h.pp == null) {
    const ppOnly = blob.match(/\bPP-(\d+)\b/)
    if (ppOnly) h.pp = +ppOnly[1]
  }

  const m0 = blob.match(/Tr:\s+(.+?)\s+\(no starts\)/)
  if (m0) {
    h.trainer = m0[1].replace(/\s+/g, ' ').trim()
    h.t_starts = 0
  }
  m = blob.match(
    /Tr:\s+(.+?)\s+\(St~(\d+)~W~(\d+)%~P~(\d+)%~S~(\d+)%~~ITM~(\d+)%~ROI~([+-]?\d+)%\)/
  )
  if (m) {
    h.trainer = m[1].replace(/\s+/g, ' ').trim()
    h.t_starts = +m[2]
    h.t_win = +m[3]
    h.t_itm = +m[6]
  }

  // Name: "1 La Reine Guerriere   $12,500" or "5 Riyah Al Nil  $12,500"
  const nameRes = [
    /^\s*(\d{1,2})\s+([A-Z][A-Za-z'.\-()][A-Za-z'.\-() ]{1,40}?)\s+\$[\d,]+/,
    /^\s*(\d{1,2})\s+[øÔÖ•]?\s*([A-Z][A-Za-z'.\-()][A-Za-z'.\-() ]{1,40}?)(?:\s{2,}|$)/,
    /(?:^|\s)(\d{1,2})\s+([A-Z][A-Za-z'.\- ]{2,35}?)(?:\s{2,}|\s+\$|\s+Lifetime)/,
  ]
  for (const l of lines.slice(0, 12)) {
    for (const re of nameRes) {
      const nm = l.match(re)
      if (nm && !SKIP_NAME.test(nm[2].trim())) {
        h.name = nm[2].replace(/\s+/g, ' ').trim()
        h.pgm = +nm[1]
        break
      }
    }
    if (h.name) break
  }

  m = blob.match(/Sire:\s+(.+?)(?:\s+\(\$|\s{2,})/)
  h.sire = m ? m[1].trim() : null
  if (h.sire && /Lifetime Record/i.test(h.sire)) h.sire = h.sire.replace(/\s*Lifetime Record.*/i, '').trim() || null

  // ML sits on the trainer line: "12/1  Tr: ..." or "9/5 Tr: ..."
  m =
    blob.match(/(\d+\/\d+|\d+\/1)\s+Tr:/) ||
    blob.match(/^\s*(\d+\/\d+|\*?\d+(?:\.\d+)?\/1)\s+Tr:/m) ||
    blob.match(/\b(\d+\/\d+)\s+(?:Tr:|ML)/)
  h.ml = m ? m[1] : null

  // Weight / sex / age: "L119 B f 3" or "122 B g 3" or "L115 Gr/ro g 3"
  m =
    blob.match(/\bL?(\d{3})\s+(?:[A-Za-z/]{1,8}\s+)?([cfghrm])\s+(\d)\b/i) ||
    blob.match(/\bL?(\d{3})\s+([cfghrm])\s+(\d)\b/i)
  if (m) {
    h.weight = +m[1]
    h.sex = m[2].toLowerCase()
    h.age = +m[3]
  }

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    let d = parsePpLine(l)
    if (!d && isRaceCandidate(l)) {
      for (const extra of [1, 2]) {
        if (i + extra < lines.length) {
          d = parsePpLine(
            l.trimEnd() +
              '  ' +
              lines
                .slice(i + 1, i + 1 + extra)
                .map((x) => x.trim())
                .join(' ')
          )
          if (d) break
        }
      }
    }
    if (d) {
      const callTok = d.fin_raw || (d.calls_raw ? d.calls_raw[d.calls_raw.length - 1] : null)
      const [fp] = decodeFinish(callTok, h.name, d.chart_raw ?? null)
      d.finish = fp
      h.pps.push(d)
    }
  }

  const workRe =
    /(\d{1,2}[A-Z][a-z]{2}\d{2})\s+(\d)f\s+\S*\s*(?:ft|gd|sy|wf|fm|my|sf)\s+(\w+)\s+(:?\d?:?\d{2}\.?\d?)\s+([BH]g?)\s+(\d+)\/(\d+)/gi
  const fixed = fixJam(blob)
  let wm
  while ((wm = workRe.exec(fixed))) {
    h.works.push({
      date: wm[1],
      f: +wm[2],
      trk: wm[3],
      time: wm[4],
      kind: wm[5],
      rank: +wm[6],
      of: +wm[7],
    })
  }
  return h
}

function splitRaces(txt: string): string[] {
  const pages = txt.split('\f')
  const starts: number[] = []
  for (let i = 0; i < pages.length; i++) {
    if (/CR:\s+\d+\s+\(Par of/.test(pages[i])) starts.push(i)
  }
  if (starts.length === 0) {
    for (let i = 0; i < pages.length; i++) {
      if (/POST\s+[•·]/.test(pages[i]) && /PURSE\s+\$/.test(pages[i])) starts.push(i)
    }
  }
  // Fallback: big race number at top of page next to track name
  if (starts.length === 0) {
    for (let i = 0; i < pages.length; i++) {
      if (/^\s*\d{1,2}\s+[A-Z][A-Z ]+(?:PARK|DOWNS)/m.test(pages[i])) starts.push(i)
    }
  }
  const bounds = [...starts, pages.length]
  return starts.map((s, k) => pages.slice(s, bounds[k + 1]).join('\n'))
}

type RawRace = {
  dist_surface: string | null
  cr: number
  par: string
  purse: string | null
  horses: RawHorse[]
}

/** Prefer the richer of two parses for the same program number. */
function richerHorse(a: RawHorse, b: RawHorse): RawHorse {
  const score = (h: RawHorse) =>
    (h.name && !/^Horse\s+\d+$/i.test(h.name) ? 8 : 0) +
    (h.jockey ? 4 : 0) +
    (h.trainer ? 4 : 0) +
    (h.ml ? 2 : 0) +
    (h.sire ? 1 : 0) +
    h.pps.length * 3 +
    h.works.length
  return score(a) >= score(b) ? a : b
}

function parseRace(body: string): RawRace {
  const r: RawRace = { dist_surface: null, cr: 0, par: '', purse: null, horses: [] }
  let m = body.match(/POST\s+[•·]\s+(.+?)\s{2,}/)
  if (!m) m = body.match(/POST\s+[•·]\s+([^\n]+)/)
  r.dist_surface = m ? m[1].trim() : null
  m = body.match(/CR:\s+(\d+)\s+\(Par of ([\d:.]+)\)/)
  if (m) {
    r.cr = +m[1]
    r.par = m[2]
  }
  m = body.match(/PURSE\s+\$([\d,]+)/)
  r.purse = m ? m[1] : null

  const lines = body.split('\n')

  // Primary anchors: every PP-N line (stable across Equibase layouts)
  const ppIdx: { line: number; pp: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    const pm = lines[i].match(/\bPP-(\d+)\b/)
    if (pm) ppIdx.push({ line: i, pp: +pm[1] })
  }

  const rawHorses: RawHorse[] = []

  if (ppIdx.length > 0) {
    for (let k = 0; k < ppIdx.length; k++) {
      const ppLine = ppIdx[k].line
      // Walk back a few lines to include name / weight / sire header
      let start = ppLine
      for (let j = ppLine; j >= Math.max(0, ppLine - 10); j--) {
        const l = lines[j]
        if (
          /^\s*\d{1,2}\s+[A-Z][A-Za-z'.\-]/.test(l) ||
          /\bL?\d{3}\s+.*\b[cfghrm]\s+\d\b/i.test(l) ||
          /\bSire:\s+/.test(l)
        ) {
          start = j
          // keep walking for name line just above weight/sire
          for (let j2 = j; j2 >= Math.max(0, j - 3); j2--) {
            if (/^\s*\d{1,2}\s+[A-Z][A-Za-z'.\-]/.test(lines[j2])) {
              start = j2
              break
            }
          }
          break
        }
      }
      // End at next PP block (or end of race), but not before this PP's own content
      const nextPp = k + 1 < ppIdx.length ? ppIdx[k + 1].line : lines.length
      // Next block's header may start a few lines before its PP
      let end = nextPp
      if (k + 1 < ppIdx.length) {
        for (let j = nextPp; j >= Math.max(ppLine + 1, nextPp - 10); j--) {
          if (
            /^\s*\d{1,2}\s+[A-Z][A-Za-z'.\-]/.test(lines[j]) ||
            /\bL?\d{3}\s+.*\b[cfghrm]\s+\d\b/i.test(lines[j])
          ) {
            end = j
            break
          }
        }
      }
      if (end <= start) end = nextPp
      const horse = parseHorse(lines.slice(start, end))
      if (horse.pp == null) horse.pp = ppIdx[k].pp
      rawHorses.push(horse)
    }
  } else {
    // Fallback: weight/sex/Sire headers when PP- lines are missing
    const idx: number[] = []
    for (let i = 0; i < lines.length; i++) {
      if (/\bL?\d{3}\s+.*\b[cfghrm]\s+\d\b/i.test(lines[i]) && /Sire:/i.test(lines[i])) {
        let start = i
        for (let j = i; j >= Math.max(0, i - 4); j--) {
          if (/^\s*\d{1,2}\s+[A-Z][A-Za-z]/.test(lines[j])) {
            start = j
            break
          }
        }
        if (!idx.length || start - idx[idx.length - 1] > 3) idx.push(start)
      }
    }
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k]
      const j = k + 1 < idx.length ? idx[k + 1] : lines.length
      rawHorses.push(parseHorse(lines.slice(i, j)))
    }
  }

  // Dedupe by program number — keep the richest parse
  const byPp = new Map<number, RawHorse>()
  for (const h of rawHorses) {
    const pp = h.pp ?? h.pgm
    if (pp == null) continue
    h.pp = pp
    const prev = byPp.get(pp)
    byPp.set(pp, prev ? richerHorse(prev, h) : h)
  }

  r.horses = [...byPp.values()].sort((a, b) => (a.pp ?? 0) - (b.pp ?? 0))
  r.horses.forEach((h, i) => {
    if (h.pp == null) h.pp = h.pgm ?? i + 1
    if (!h.name) h.name = `Horse ${h.pp}`
  })
  return r
}

// ─── Feature scoring (from score.py) ─────────────────────────────────────────

const EQUIP_PTS = { front_wraps_last_start: -1.0, blinkers_last_start: 0.0, lasix_last_start: 0.2 }
const ROUTE_TOKENS = ['1¼', '1⅛', '1 1/8', '1 3/16', '1 1/16', '1½', '1 1/2', '1Ê', '1Ã', '1Â', '1Ä', '1¼', '1⅛']

function mean(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function parseRaceDate(txt: string): Date | null {
  // "THURSDAY, DECEMBER 31, 2026" or similar
  const m = txt.match(
    /(?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),?\s+([A-Z]+)\s+(\d{1,2}),?\s+(\d{4})/i
  )
  if (m) return new Date(`${m[1]} ${m[2]}, ${m[3]}`)
  const m2 = txt.match(/(\d{1,2}[A-Z][a-z]{2}\d{2})/)
  if (m2) {
    const d = m2[1]
    const day = parseInt(d, 10)
    const mon = d.replace(/^\d+/, '').slice(0, 3)
    const yr = 2000 + parseInt(d.slice(-2), 10)
    return new Date(`${mon} ${day}, ${yr}`)
  }
  return null
}

function daysBetween(a: Date, b: Date) {
  return Math.round((a.getTime() - b.getTime()) / 86400000)
}

function parseWorkDate(s: string, raceDate: Date | null): Date | null {
  try {
    const day = parseInt(s, 10)
    const mon = s.replace(/^\d+/, '').slice(0, 3)
    const yr = 2000 + parseInt(s.slice(-2), 10)
    const d = new Date(`${mon} ${day}, ${yr}`)
    if (raceDate && d > raceDate) d.setFullYear(d.getFullYear() - 1)
    return d
  } catch {
    return null
  }
}

function eqStr(eq: RawEq): string {
  const out: string[] = []
  if (eq.lasix) out.push('L')
  if (eq.prefix_B) out.push('B')
  if (eq.blinkers) out.push('b')
  if (eq.front_wraps) out.push('f')
  if (eq.aluminum_pads) out.push('a')
  if (eq.hood) out.push('h')
  if (eq.visor) out.push('v')
  if (eq.no_whip) out.push('n')
  return out.join('')
}

const CT = 'Stk|Msw|Mcl|Clm|Aoc|Alw|Moc|Soc|Oc|Md'
function cleanCls(t: string): string {
  const re = new RegExp(`(\\d)([×x]?)\\s*[^\\sA-Za-z0-9:]?\\s*(${CT})(\\S*)((?:\\s+\\S*K\\S*)?)((?:\\s+G\\d)?)`, 'gi')
  let last: RegExpExecArray | null = null
  let m
  while ((m = re.exec(t))) last = m
  if (!last) return ''
  const age = last[1] + (last[2] ? '+' : '')
  return `${age} ${last[3]}${last[4]} ${last[5].trim()} ${last[6].trim()}`.replace(/\s+/g, ' ').trim().slice(0, 26)
}

function fixDist(d: string | null): string {
  if (!d) return ''
  let s = d
  const FR: Record<string, string> = { 'Ê': '1⅛', 'Â': '1 1/16', 'Ã': '1 3/16', 'Ä': '1½' }
  for (const [g, v] of Object.entries(FR)) {
    if (s.startsWith('1' + g)) s = v + s.slice(2)
    else s = s.replace('1' + g, v).replace(g, v)
  }
  return s
}

function distToFurlongs(distSurface: string): { distF: number; surface: 'turf' | 'dirt' } {
  const lower = distSurface.toLowerCase()
  const surface: 'turf' | 'dirt' = /turf|fm|gd.*turf/.test(lower) ? 'turf' : 'dirt'
  // "6 Furlongs", "6½ Furlongs", "1 Mile", "1 1/16 Miles"
  let distF = 6
  const fM = distSurface.match(/([\d½¼¾⅛]+)\s*Furlongs?/i)
  if (fM) {
    let t = fM[1]
    for (const [k, v] of Object.entries(FRAC)) t = t.replace(k, v)
    distF = parseFloat(t) || 6
  } else {
    const mile = distSurface.match(/([\d\s⅛¼½¾]+)\s*Miles?/i)
    if (mile) {
      let t = mile[1].trim()
      t = t.replace('⅛', '.125').replace('¼', '.25').replace('½', '.5').replace('¾', '.75').replace(/\s+/g, '')
      // "1 1/16" style
      const mixed = t.match(/^(\d+)(?:(\.\d+)|(?:\/(\d+)))?$/)
      if (mixed) {
        const whole = +mixed[1]
        if (mixed[2]) distF = whole * 8 + parseFloat(mixed[2]) * 8
        else if (mixed[3]) distF = whole * 8 + (1 / +mixed[3]) * 8
        else distF = whole * 8
      } else if (t.includes('/')) {
        // "11/16" after stripping space from "1 1/16"
        const parts = t.match(/(\d+)\/(\d+)/)
        if (parts) distF = 8 + (8 * +parts[1]) / +parts[2]
      } else distF = parseFloat(t) * 8 || 8
    }
  }
  // Clamp sanity
  if (distF < 2 || distF > 20) distF = 6
  return { distF: Math.round(distF * 10) / 10, surface }
}

function callLen(tok: string): number | null {
  // "1½", "2", "hd", "nk", "ns", "½1", "3¼"
  if (!tok) return null
  const t = tok.toLowerCase()
  if (t === 'hd' || t === 'nk' || t === 'ns' || t === 'no') return 0.1
  let s = t.replace('¼', '.25').replace('½', '.5').replace('¾', '.75')
  // "½1" means 0.5 then position 1 — take leading margin part
  const m = s.match(/^(\d*\.?\d+)/)
  if (m) return parseFloat(m[1])
  return null
}

/** Approximate running style from early call lengths when available. */
function computeStyle(pps: RawPp[]): { style: Style | null; earlyLen: number | null; lateGain: number | null; paceRuns: number } {
  const early: number[] = []
  const late: number[] = []
  for (const p of pps.slice(0, 5)) {
    if (!p.calls_raw || p.calls_raw.length < 2) continue
    // calls: start positions / lengths at successive points; format varies.
    // Typical: post start call1 call2 call3 call4 finish
    // We use first length-like token after start as early, last as finish margin proxy.
    const lens = p.calls_raw.map(callLen).filter((x): x is number => x != null)
    if (lens.length >= 2) {
      early.push(lens[0])
      // late gain: early - finish (positive = closing)
      late.push(lens[0] - lens[lens.length - 1])
    }
  }
  if (early.length === 0) {
    // Fallback from finish positions only: frequent early finishes → E, late → S
    const fins = pps.map((p) => p.finish).filter((x): x is number => x != null).slice(0, 4)
    if (fins.length < 2) return { style: null, earlyLen: null, lateGain: null, paceRuns: 0 }
    const avg = mean(fins)
    const style: Style = avg <= 2.5 ? 'E' : avg <= 4 ? 'E/P' : avg <= 6 ? 'P' : 'S'
    return { style, earlyLen: avg, lateGain: 0, paceRuns: fins.length }
  }
  const avgE = mean(early)
  const avgL = mean(late)
  let style: Style
  if (avgE <= 1.2) style = 'E'
  else if (avgE <= 2.5) style = 'E/P'
  else if (avgE <= 4.5) style = 'P'
  else style = 'S'
  return { style, earlyLen: Math.round(avgE * 10) / 10, lateGain: Math.round(avgL * 100) / 100, paceRuns: early.length }
}

function rawFeatures(h: RawHorse, race: RawRace, raceDate: Date | null) {
  const pps = h.pps.filter((p) => p.spd != null).slice(0, 5)
  const spds = pps.map((p) => p.spd!).filter((s) => s > 0)
  const f: Record<string, number | null> = {}
  const top2 = [...spds.slice(0, 4)].sort((a, b) => b - a).slice(0, 2)
  if (top2.length) {
    const trend = spds.length > 1 ? spds[0] - spds[Math.min(2, spds.length - 1)] : 0
    f.speed = mean(top2) + 0.25 * trend
  } else f.speed = null

  const rrs = pps.slice(0, 3).map((p) => p.rr).filter((x): x is number => x != null)
  const g1 = h.pps.filter((p) => /G1/i.test(p.cls || '')).length
  f.class = rrs.length ? mean(rrs) - race.cr + 0.5 * Math.min(g1, 4) : null

  const route = h.pps.filter((p) => ROUTE_TOKENS.some((t) => p.dist_raw.replace(/^\*/, '').startsWith(t)) || /1\s*[¼½¾⅛]|Mile/i.test(p.dist_raw))
  if (h.pps.length) {
    const routeSpd = route.map((p) => p.spd).filter((x): x is number => x != null && x > 0)
    f.distance = (route.length / Math.max(1, h.pps.length)) * 10 + (routeSpd.length ? Math.max(...routeSpd) / 10 : 0)
  } else f.distance = null

  const jw = h.j_win
  const tw = h.t_win
  f.connections = jw != null || tw != null ? (jw ?? 12) * 0.4 + (tw ?? 12) * 0.6 : null

  let e = 0
  const last = h.pps[0]
  if (last) {
    if (last.eq.front_wraps) e += EQUIP_PTS.front_wraps_last_start
    if (last.eq.lasix) e += EQUIP_PTS.lasix_last_start
    if (last.eq.blinkers) e += EQUIP_PTS.blinkers_last_start
  }
  f.equipment = e

  const usBased = h.t_win != null
  const wk = h.works.filter((w) => {
    if (!raceDate) return true
    const d = parseWorkDate(w.date, raceDate)
    return d ? daysBetween(raceDate, d) <= 35 : true
  })
  const bul = wk.filter((w) => w.rank === 1).length
  f.workouts = h.works.length && usBased ? Math.min(wk.length, 5) + 1.5 * Math.min(bul, 2) : null

  const n = h.pps.length
  const workoutsRel = n <= 2 ? 1 : n <= 5 ? 0.5 : 0.25
  const lowConf: string[] = []
  for (const k of ['speed', 'class', 'connections', 'workouts'] as const) {
    if (f[k] == null) lowConf.push(k)
  }
  if (h.pps.length < 4) lowConf.push('<4 lines')

  return { features: f, workoutsRel, lowConf }
}

function toUiHorse(h: RawHorse, race: RawRace, raceDate: Date | null): Horse {
  const { features, workoutsRel, lowConf } = rawFeatures(h, race, raceDate)
  const styleInfo = computeStyle(h.pps)
  const pps: PP[] = h.pps.slice(0, 6).map((p) => ({
    date: p.date,
    track: p.track,
    dist: fixDist(p.dist_raw.replace(/^\*/, '')),
    cls: cleanCls(p.cls),
    rr: p.rr,
    spd: p.spd,
    fin: p.finish ?? null,
    eq: eqStr(p.eq),
  }))
  const works: Work[] = h.works.slice(0, 4).map((w) => ({
    date: w.date,
    f: w.f,
    trk: w.trk,
    time: w.time,
    rank: w.rank,
    of: w.of,
  }))
  return {
    pp: h.pp ?? 0,
    name: h.name ?? 'Unknown',
    ml: h.ml ?? null,
    age: h.age ?? null,
    sex: h.sex ?? null,
    weight: h.weight ?? null,
    jockey: h.jockey ?? null,
    jWin: h.j_win ?? null,
    trainer: h.trainer ?? null,
    tWin: h.t_win ?? null,
    sire: h.sire ?? null,
    features: {
      speed: features.speed,
      class: features.class,
      distance: features.distance,
      connections: features.connections,
      equipment: features.equipment,
      workouts: features.workouts,
    },
    workoutsRel,
    lowConf,
    style: styleInfo.style,
    earlyLen: styleInfo.earlyLen,
    lateGain: styleInfo.lateGain,
    paceRuns: styleInfo.paceRuns,
    pps,
    works,
  }
}

function extractTitle(body: string, n: number): { title: string; grade: string | null } {
  let title = `Race ${n}`
  let grade: string | null = null
  const t = body.match(/•\s+([A-Za-z0-9'&.\- ]+?)\s{2,}/)
  if (t) title = t[1].trim()
  const nm = body.match(/Trk Rcrd: \([\d:.]+\)\s+(.+?)\s+-\s+Grade\s+(\d)/)
  if (nm) {
    title = nm[1]
      .replace(/^(Prevagen|Maker's Mark|Cygames|FanDuel|Longines)\s+/, '')
      .replace(' Presented by PDJF', '')
      .trim()
    grade = 'G' + nm[2]
  }
  // Claiming / maiden patterns already in POST line title-ish
  if (/Maiden Claiming/i.test(body) && title.startsWith('Race')) title = 'Maiden Claiming'
  else if (/Optional Claiming/i.test(body) && title.startsWith('Race')) title = 'Optional Claiming'
  else if (/Maiden Special/i.test(body) && title.startsWith('Race')) title = 'Maiden Special'
  return { title, grade }
}

function detectScratches(body: string, horses: Horse[]): number[] {
  const scratched: number[] = []
  // Also-Eligible / Scratched notes
  if (/Also-Eligible|Also Eligible/i.test(body)) {
    // Mark horses whose recent note includes Also-Eligible as scratched by default
    for (const h of horses) {
      // Heuristic: AE often listed at end; leave empty unless explicit
    }
  }
  // "AE" or "SCR" near program numbers is unreliable from text; start with empty
  return scratched
}

function metaFromText(txt: string): { track: string; date: string } {
  const head = txt.slice(0, 800)
  let track = 'Unknown Track'
  let date = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
  const m = head.match(
    /([A-Z][A-Za-z ]+(?:PARK|DOWNS|MEADOWS|COURSE|FIELD)?)\s*[-–]\s*((?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),?\s+[A-Z]+ \d{1,2},?\s+\d{4})/i
  )
  if (m) {
    track = m[1].replace(/\s+/g, ' ').trim()
    date = m[2].replace(/\s+/g, ' ').trim()
    // Title-case date weekday/month
    date = date.replace(/\b[A-Z]+\b/g, (w) => w[0] + w.slice(1).toLowerCase())
  }
  return { track, date }
}

/** Parse full PP PDF text into a CardData object. */
export function parsePpText(txt: string, opts?: { id?: string; sourceName?: string }): CardData {
  const bodies = splitRaces(txt)
  if (bodies.length === 0) throw new Error('No races found. Is this a TVG/Equibase past-performances PDF?')
  const raceDate = parseRaceDate(txt)
  const meta = metaFromText(txt)
  const races: Race[] = bodies.map((body, i) => {
    const raw = parseRace(body)
    const { title, grade } = extractTitle(body, i + 1)
    const distSurface = fixDist(raw.dist_surface) || '6 Furlongs - Dirt'
    const { distF, surface } = distToFurlongs(distSurface)
    const horses = raw.horses.map((h) => toUiHorse(h, raw, raceDate))
    // Drop empty placeholder horses
    const filtered = horses.filter((h) => h.name && h.name !== 'Unknown')
    return {
      n: i + 1,
      title,
      grade,
      distSurface,
      distF,
      surface,
      cr: raw.cr || 60,
      par: raw.par || '',
      purse: raw.purse,
      scratched: detectScratches(body, filtered),
      horses: filtered.length ? filtered : horses,
    }
  })

  const id =
    opts?.id ||
    `${meta.track.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${meta.date.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`

  return {
    id,
    meta: {
      track: meta.track,
      date: meta.date,
      source: opts?.sourceName ? `Uploaded: ${opts.sourceName}` : 'Uploaded past performances',
    },
    races,
  }
}

export async function parsePpPdf(file: File): Promise<CardData> {
  const text = await extractPdfText(file)
  return parsePpText(text, { sourceName: file.name })
}
