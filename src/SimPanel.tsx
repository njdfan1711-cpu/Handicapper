import { useMemo, useState } from 'react'
import type { Race } from './lib/types'
import type { Scored } from './lib/score'
import { CLOTH } from './lib/cloth'
import { BAND, PX, callsFor, loopPath, pathPoint, tStartFor } from './lib/track'
import { avgRelBehind, behindAt, type SimRun } from './lib/sim'
import { STYLE_NAME, scenarioText } from './lib/pace'

const CHIP_W = 24, CHIP_H = 19        // saddle-cloth rectangle, in track units
const LENGTHS_PER_LOG = 2.5           // finish margin implied by the gap between two win chances
const LANES = [-40, -20, 0, 20, 40]   // rail to outside
const PER_LENGTH = 22, MAX_SPREAD = 320
const fmtL = (x: number) => (x < 0.05 ? 'Leader' : `${x < 10 ? x.toFixed(1) : x.toFixed(0)} L`)

export default function SimPanel({ race, scored, runs }: { race: Race; scored: Scored[]; runs: SimRun[] }) {
  const calls = useMemo(() => callsFor(race.distF), [race.distF])
  const [callIdx, setCallIdx] = useState(() => Math.min(1, callsFor(race.distF).length - 1))
  const call = calls[Math.min(callIdx, calls.length - 1)]
  const f = call.run / race.distF
  const f1 = Math.min(0.5, Math.max(0.12, 2 / race.distF))
  // Early positions come from the pace simulation; the field then converges on the consensus finishing order.
  const early = avgRelBehind(f1, f1, runs)
  const best = Math.max(...scored.map(s => s.prob))
  const raw = scored.map((s, i) => behindAt(f, f1, early[i], LENGTHS_PER_LOG * Math.log(best / Math.max(s.prob, 1e-6))))
  const front = Math.min(...raw)
  const rel = raw.map(x => x - front)
  const tStart = tStartFor(race.distF)
  const order = scored.map((_, i) => i).sort((a, b) => rel[a] - rel[b] || scored[a].horse.pp - scored[b].horse.pp)

  // Horses are drawn on the track itself. A true length is only about 1px at this size, so gaps are
  // stretched (up to PER_LENGTH px each, less for a strung-out field) and chips are kept from overlapping.
  const placed = (() => {
    const out: { i: number; x: number; y: number }[] = []
    const spread = Math.max(...rel)
    const perLength = spread > 0 ? Math.min(PER_LENGTH, MAX_SPREAD / spread) : 0
    let prev = Infinity
    for (const i of order) {           // leader first, rail lane first
      let t = call.run === 0 ? tStart - (CHIP_W / 2 + 3) / PX : tStart + call.run - (rel[i] * perLength) / PX
      t = Math.min(t, prev)            // never draw a horse ahead of one that is beating it
      for (;;) {
        const free = LANES.map(off => pathPoint(t, off)).find(p =>
          out.every(q => Math.abs(q.x - p.x) >= CHIP_W + 1 || Math.abs(q.y - p.y) >= CHIP_H + 1))
        if (free) { out.push({ i, x: free.x, y: free.y }); break }
        t -= 2 / PX
      }
      prev = t
    }
    return out
  })()

  const turf = race.surface === 'turf'
  const w0 = pathPoint(0, -BAND / 2), w1 = pathPoint(0, BAND / 2)
  const g0 = pathPoint(tStart, -BAND / 2), g1 = pathPoint(tStart, BAND / 2)
  const poles = [{ t: 6, l: '¼' }, { t: 4, l: '½' }, { t: 2, l: '¾' }]
  const leader = order[0]

  return (
    <section className="sim" aria-label="Race simulation">
      <div className="simhead">
        <h3>Race simulation</h3>
      </div>
      <p className="scen">{scenarioText(scored.map(s => s.horse.style))}</p>

      <div className="calls" role="group" aria-label="Point in the race">
        {calls.map((c, i) => (
          <button key={c.key} className="callbtn" aria-pressed={i === callIdx} onClick={() => setCallIdx(i)}>{c.label}</button>
        ))}
      </div>

      <svg className="track" viewBox="-254 -146 508 292" role="img" aria-label={`Track map at ${call.label}`}>
        <path d={loopPath(0)} fill="none" stroke={turf ? '#D5E2D8' : '#E7DCCD'} strokeWidth={BAND} strokeLinejoin="round" />
        <path d={loopPath(-BAND / 2)} fill="#F8FAFC" stroke="#94A3B8" strokeWidth={1.5} />
        <path d={loopPath(BAND / 2)} fill="none" stroke="#94A3B8" strokeWidth={1.5} />
        {poles.map(p => { const a = pathPoint(p.t, BAND / 2), b = pathPoint(p.t, BAND / 2 + 7), c = pathPoint(p.t, BAND / 2 + 17); return (
          <g key={p.t}><line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#94A3B8" strokeWidth={1.5} /><text x={c.x} y={c.y} fontSize={10} fill="#64748B" textAnchor="middle" dy="3">{p.l}</text></g>) })}
        <line x1={g0.x} y1={g0.y} x2={g1.x} y2={g1.y} stroke="#64748B" strokeWidth={2} strokeDasharray="3 2" />
        <line x1={w0.x} y1={w0.y} x2={w1.x} y2={w1.y} stroke="#1E3A8A" strokeWidth={3} />
        <text x={pathPoint(0, BAND / 2 + 17).x} y={pathPoint(0, BAND / 2 + 17).y} fontSize={10} fill="#1E3A8A" textAnchor="middle" dy="3" fontWeight={600}>wire</text>
        <text x={0} y={-4} fontSize={12} fill="#64748B" textAnchor="middle">{call.label}</text>
        <text x={0} y={12} fontSize={10} fill="#94A3B8" textAnchor="middle">{call.run === 0 ? 'in the gate' : `${call.run % 1 === 0 ? call.run : call.run.toFixed(2)} furlongs run`}</text>
        {[...placed].reverse().map(({ i, x, y }) => {
          const h = scored[i].horse; const [bg, fg] = CLOTH[h.pp] ?? ['#888', '#fff']; const lead = i === leader && call.run > 0
          return (
            <g key={h.pp} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}>
              <rect x={-CHIP_W / 2} y={-CHIP_H / 2} width={CHIP_W} height={CHIP_H} rx={3} fill={bg} stroke={lead ? '#1E3A8A' : 'rgba(15,23,42,.55)'} strokeWidth={lead ? 2.5 : 1} />
              <text textAnchor="middle" dy="5" fontSize={14} fontWeight={700} fill={fg}>{h.pp}</text>
            </g>)
        })}
      </svg>

      <div className="simlist">
        <ol>
          {order.map((i, k) => {
            const h = scored[i].horse; const [bg, fg] = CLOTH[h.pp] ?? ['#888', '#fff']
            return (
              <li key={h.pp}>
                <span className="rk">{k + 1}</span>
                <span className="cloth sm" style={{ background: bg, color: fg }}>{h.pp}</span>
                <span className="sname2">{h.name}{h.style && <em className="sty" title={STYLE_NAME[h.style]}>{h.style}</em>}</span>
                <span className="gap">{call.run === 0 ? '' : fmtL(rel[i])}</span>
                <span className="swin">{(scored[i].prob * 100).toFixed(scored[i].prob >= 0.1 ? 0 : 1)}%</span>
              </li>)
          })}
        </ol>
        <p className="note">The last column is the consensus win chance, the same as the picks. Lengths are behind the leader at this point.</p>
      </div>
      <p className="note">Gaps on the track are stretched so the order is easy to read; true lengths are in the list. Early positions come from each horse's running tendencies and the pace matchup; the finish matches the consensus picks. It is a pace scenario on a generic one-mile oval, not a prediction of exact trips.</p>
    </section>
  )
}
