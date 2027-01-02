// Importer for the Equibase program sold through FanDuel: "Speed Figure Analysis" summary
// tables followed by full past performances. Takes pdftotext -layout output.
import type { Horse, Race, Work } from './types'
import { furlongs, parseDate, readCalls, runningStyle, titleCase, type Line, type ParseResult } from './parsePp'

export const isEquibase = (text: string) => /Speed Figure Analysis for /.test(text)

const DATE = '\\d{2}[A-Z][a-z]{2}\\d{2}'
const DIGITS = 'µ¶¸¹º»¼½¾¿' // the program's font stores small digits 0-9 as these characters

// Turn the font's special characters into ordinary text.
const plain = (l: string) => l
  .replace(/¨µ/g, 'hd').replace(/¨©/g, 'nk').replace(/«¬/g, 'ns')
  .replace(/1ÄÀ/g, '1 1/16').replace(/1ÇÀ/g, '1m70')
  .replace(/[µ¶¸¹º»¼½¾¿]/g, c => String(DIGITS.indexOf(c)))
  .replace(/¡/g, '½').replace(/¢/g, '¾').replace(/£/g, '¼')
  .replace(/\x06/g, '½').replace(/[\x00-\x05\x07\x08\x0b\x0e-\x1f]/g, ' ')

const PAST = new RegExp(`^\\s*(${DATE})\\s+\\*?([A-Za-z]{2,4}?)\\d{0,2}\\s+[a-z]{2,3}\\s+(.+?)\\s+(?:\\d+|--)\\s+(?::\\d\\d|--)(.*?)\\s(\\d{1,3}|--)\\s+(\\d{1,3}|--)\\s+\\d{1,2}\\s+((?:\\d{1,2}(?:[½¼¾]|hd|nk|ns|\\d)*\\*?\\s*|[½¼¾]\\s*){2,6})[A-Z][^\\d]*?\\s+\\d{3}\\S*\\s+([A-Za-z]*)\\s*\\*?\\d*\\.\\d+.*?(\\d{1,2})\\s*$`)

function pastLine(l: string): Line | null {
  const m = l.match(PAST)
  if (!m) return null
  const [, date, track, rawDist, mid, , spdRaw, callText, eqRaw, field] = m
  const dist = rawDist.replace(/^o\s*/, '').trim().replace(/^(\*?[2-9]½?)$/, '$1f')
  const calls = readCalls(callText.replace(/\*/g, '').trim().split(/\s+/), +field)
  const cls = mid.match(/\b(Stk|Msw|Mcl|Clm|Aoc|Alw|Moc|SOC|Str|Shp|Roc|Hcp)\b.*$/)?.[0].trim().slice(0, 26) ?? ''
  const eq = ['L', 'b', 'f'].filter(c => eqRaw.includes(c)).join('')
  return { date, track, dist, distRaw: dist, cls, clsRaw: cls, rr: null, spd: spdRaw === '--' ? null : +spdRaw,
    fin: calls.length ? calls[calls.length - 1].pos : null, eq, calls }
}

interface Row { pgm: number; name: string; rating: number | null; jockey: string; trainer: string }
const ROW = /^\s*(\d{1,2})\s+\d{1,2}\s+\(\s*\d+%\)\s+(.+?)\s+(NA|\d+)(?:\s+(?:NA|\d+)){6}\s+(.+?)\s+\/\s+(.+?)\s+\d+%/

// One entry per race from the summary tables at the front.
function summaryRaces(text: string) {
  const parts = text.split(/Post Time:/)
  return parts.slice(0, -1).map((head, i) => {
    const info = head.match(/((?:\d+ )?\d(?:\/\d+)? (?:Furlongs|Miles?))\.\s+[A-Z]/)
    const rows: Row[] = []
    for (const l of parts[i + 1].split('\n')) {
      const m = l.match(ROW)
      if (m) rows.push({ pgm: +m[1], name: m[2].trim(), rating: m[3] === 'NA' || m[3] === '0' ? null : +m[3], jockey: m[4].trim(), trainer: m[5].trim() })
      else if (rows.length && /Furlongs|Miles?\./.test(l)) break
    }
    return { dist: info?.[1] ?? '', cr: +(head.match(/(?:\s{5,}|Race Rating\s+)(\d{2,3})\s*$/m)?.[1] ?? 0),
      purse: head.match(/Purse:\s+\$([\d,]+)/)?.[1] ?? null, rows }
  })
}

function horseFrom(block: string[], row: Row, cr: number, raceDay: number) {
  const head = block.slice(0, 9).join('\n')
  const ml = head.match(/(?<=^|\s)(\d{1,2})-(\d)(?=\s)/m)
  // "( starts-1st-2nd-3rd ) win%" appears once for the trainer and once for the jockey
  const recs = [...head.matchAll(/\(\s*\d+-\d+-\d+-\d+\s*\)\s*(\d+)%/g)]
  const isTrainer = (r: RegExpMatchArray) => /Trainer:[^\n(]*$/.test(head.slice(0, r.index))
  const tr = recs.find(isTrainer), jk = recs.find(r => !isTrainer(r))
  const jWin = jk ? +jk[1] : null, tWin = tr ? +tr[1] : null
  const bio = block.join('\n').match(/\.([cfghrm])\.(\d{1,2})\s+(.+?)\s+(?:\(\$|- )/)

  const parsed: Line[] = []
  let missed = 0
  for (const l of block) {
    if (!new RegExp(`^\\s*${DATE}`).test(l)) continue
    const p = pastLine(l)
    if (p) parsed.push(p); else missed++
  }
  const works: Work[] = [...block.join('\n').matchAll(/(\d{1,2}) ([A-Z][a-z]{2}) (\d{2}) ([A-Za-z]{2,4}) (?:\S+ )?(\d)(?:F|M)\s*(?:[a-z]{2}) ?:?([\d:.]+) (?:Breezing|Handily)(?: [a-z])? (\d+)\/(\d+)/g)]
    .map(w => ({ date: w[1] + w[2] + w[3], trk: w[4], f: +w[5], time: w[6], rank: +w[7], of: +w[8] }))

  const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
  const figs = parsed.filter(p => p.spd).slice(0, 5).map(p => p.spd!)
  const top2 = figs.slice(0, 4).sort((a, b) => b - a).slice(0, 2)
  const speed = top2.length ? avg(top2) + (figs.length > 1 ? 0.25 * (figs[0] - figs[Math.min(2, figs.length - 1)]) : 0) : null
  const routes = parsed.filter(p => /^\*?1(m|¼|½|⅛| |$)/.test(p.dist))
  const distance = parsed.length ? (routes.length / parsed.length) * 10 + (routes.length ? Math.max(0, ...routes.map(p => p.spd ?? 0)) / 10 : 0) : null
  const lastEq = parsed[0]?.eq ?? ''
  const equipment = (lastEq.includes('f') ? -1 : 0) + (lastEq.includes('b') ? -0.2 : 0) + (head.includes('(FTG)') ? 0.6 : 0)
  const recent = works.filter(w => { const d = parseDate(w.date); return d !== null && (raceDay - d) / 864e5 <= 35 })
  const features = {
    speed, class: row.rating === null ? null : row.rating - cr, distance,
    connections: jWin || tWin ? (jWin || 12) * 0.4 + (tWin || 12) * 0.6 : null, equipment,
    workouts: works.length ? Math.min(recent.length, 5) + 1.5 * Math.min(recent.filter(w => w.rank === 1).length, 2) : null,
  }
  const lowConf: string[] = (['speed', 'class', 'connections', 'workouts'] as const).filter(k => features[k] === null)
  const n = parsed.length
  if (n < 4) lowConf.push('<4 lines')

  const horse: Horse = {
    pp: row.pgm, name: row.name, ml: ml ? `${ml[1]}/${ml[2]}` : null, jockey: row.jockey, jWin, trainer: row.trainer, tWin,
    sire: bio?.[3] ?? null, age: bio ? +bio[2] : null, sex: bio?.[1] ?? null,
    weight: Number(head.match(/(?:\(L1?\)(?:\(FTG\))?\s+|^\s+)(1[0-3]\d)\b/m)?.[1]) || null,
    features, workoutsRel: n <= 2 ? 1 : n <= 5 ? 0.5 : 0.25, lowConf, ...runningStyle(parsed),
    pps: parsed.slice(0, 6).map(({ date, track, dist, cls, rr, spd, fin, eq }) => ({ date, track, dist, cls, rr, spd, fin, eq })),
    works: works.slice(0, 4),
  }
  return { horse, missed }
}

export function parseEquibase(text: string): ParseResult {
  const warnings: string[] = []
  const track = titleCase(text.match(/Speed Figure Analysis for (.+?)(?:\s{2,}|\n)/)![1].trim())
  const d = text.match(/(\w+day), (January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (\d{4})/)
  if (!d) throw new Error('No race date found in this PDF.')
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(d[2].slice(0, 3))
  const raceDay = Date.UTC(+d[4], month, +d[3])

  const start = text.indexOf('APPROX. POST:')
  if (start < 0) throw new Error('This PDF has only the speed figure summary. The full past performances are needed too.')
  const summaries = summaryRaces(text.slice(0, start))
  const programs = text.slice(start).split('MEET LEADERS')[0].split('APPROX. POST:').slice(1)

  const races: Race[] = programs.map((body, k) => {
    const n = k + 1
    const s = summaries[k]
    const lines = body.split('\n').map(plain)
    const owners = lines.flatMap((l, i) => (/\bOwner:/.test(l) ? [Math.max(0, i - 2)] : []))
    if (!s || owners.length !== s.rows.length)
      warnings.push(`Race ${n}: summary lists ${s?.rows.length ?? 0} horses but ${owners.length} were found. Check this race.`)
    let missed = 0
    const horses = (s?.rows ?? []).slice(0, owners.length).map((row, h) => {
      const r = horseFrom(lines.slice(Math.max(0, owners[h]), owners[h + 1] ?? lines.length), row, s.cr, raceDay)
      missed += r.missed
      return r.horse
    })
    if (missed) warnings.push(`Race ${n}: ${missed} past race line(s) could not be read.`)
    const noMl = horses.filter(h => !h.ml).length
    if (noMl) warnings.push(`Race ${n}: ${noMl} horse(s) with no morning line.`)
    const turf = /\(Turf\)/.test(body.slice(0, 3000))
    const title = titleCase(body.match(/\n\s*((?:[A-Z][A-Z ]+?)(?:\$[\d,]+)?)\s*\n\s*Purse/)?.[1].trim() ?? `Race ${n}`)
    return { n, title, grade: null, distSurface: (s?.dist ?? '') + (turf ? ' (Turf)' : ''), distF: furlongs(s?.dist ?? ''),
      surface: turf ? 'turf' : 'dirt', cr: s?.cr ?? 0, par: '', purse: s?.purse ?? null, scratched: [], horses } as Race
  }).filter(r => r.horses.length)

  const date = `${d[1]}, ${d[2]} ${+d[3]}, ${d[4]}`
  const id = `up-${track.toLowerCase().replace(/[^a-z]+/g, '-')}-${new Date(raceDay).toISOString().slice(0, 10)}`
  return { card: { id, meta: { track, date, source: 'Equibase program' }, races }, warnings }
}
