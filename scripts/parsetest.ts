// Compares the parser with the two built-in cards.
// npx esbuild scripts/parsetest.ts --bundle --platform=node --outfile=/tmp/pt.cjs && node /tmp/pt.cjs derby.txt bc.txt
import { readFileSync } from 'fs'
import { parsePP } from '../src/lib/parsePp'
import data from '../src/data/cards.json'

process.argv.slice(2).forEach((file, c) => {
  const { card, warnings } = parsePP(readFileSync(file, 'utf8'))
  const ref = (data as any).cards[c]
  const tally: Record<string, [number, number, string[]]> = {}
  const cmp = (k: string, a: unknown, b: unknown, who: string) => {
    const t = (tally[k] ??= [0, 0, []]); t[1]++
    const same = typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.011 : JSON.stringify(a) === JSON.stringify(b)
    if (same) t[0]++; else if (t[2].length < 3) t[2].push(`${who}: got ${JSON.stringify(a)?.slice(0, 90)} want ${JSON.stringify(b)?.slice(0, 90)}`)
  }
  console.log('==', ref.id, 'races', card.races.length, '/', ref.races.length)
  ref.races.forEach((r: any, i: number) => {
    const g: any = card.races[i]; if (!g) return
    for (const k of ['title', 'grade', 'distSurface', 'distF', 'surface', 'cr', 'par', 'purse']) cmp('race.' + k, g[k], r[k], 'R' + r.n)
    cmp('fieldSize', g.horses.length, r.horses.length, 'R' + r.n)
    for (const h of r.horses) {
      const x: any = g.horses.find((y: any) => y.pp === h.pp)
      cmp('found', !!x, true, `R${r.n} ${h.name}`); if (!x) continue
      for (const k of ['name', 'ml', 'jockey', 'jWin', 'trainer', 'tWin', 'sire', 'age', 'sex', 'weight', 'workoutsRel', 'lowConf', 'style', 'earlyLen', 'lateGain', 'paceRuns', 'works']) cmp(k, x[k], h[k], `R${r.n} ${h.name}`)
      for (const k of Object.keys(h.features)) cmp('f.' + k, x.features[k], h.features[k], `R${r.n} ${h.name}`)
      cmp('pp.count', x.pps.length, h.pps.length, `R${r.n} ${h.name}`)
      h.pps.forEach((p: any, j: number) => { for (const k of Object.keys(p)) cmp('pp.' + k, x.pps[j]?.[k], p[k], `R${r.n} ${h.name} #${j}`) })
    }
  })
  for (const [k, [ok, n, ex]] of Object.entries(tally)) if (ok < n) console.log(k, `${ok}/${n}`, ex.join(' | '))
  console.log('warnings', warnings.length, warnings.slice(0, 8))
})
