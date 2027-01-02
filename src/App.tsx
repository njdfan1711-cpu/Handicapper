import { useEffect, useMemo, useRef, useState } from 'react'
import raw from './data/cards.json'
import type { CardData, CardsFile, Factor, Race, Weights } from './lib/types'
import { FACTORS, FACTOR_LABEL, scoreRace, consensus, ability, topCombos, type Scored } from './lib/score'
import { STYLE_NAME, scenarioText } from './lib/pace'
import { CLOTH } from './lib/cloth'
import { parsePpPdf } from './lib/parsePp'
import SimPanel from './SimPanel'
import { simulateMany, toSimHorses } from './lib/sim'

const bundled = raw as unknown as CardsFile
const STORE = 'handicapper.settings.v1'
const SCR = 'handicapper.scratches.v2'
const UPLOADED = 'handicapper.uploaded.v2'
const ML_DEFAULT = 0.6

function Cloth({ n }: { n: number }) {
  const [bg, fg] = CLOTH[n] ?? ['#888', '#fff']
  return <span className="cloth" style={{ background: bg, color: fg }}>{n}</span>
}

const MODES = [
  { key: 'win', label: 'Win', k: 1 },
  { key: 'exacta', label: 'Exacta', k: 2 },
  { key: 'trifecta', label: 'Trifecta', k: 3 },
  { key: 'superfecta', label: 'Superfecta', k: 4 },
] as const

function shortName(r: Race) {
  if (r.title.startsWith("Breeders' Cup ")) return r.title.replace("Breeders' Cup ", '').replace('Filly & Mare', 'F&M')
  if (r.title.startsWith('Optional Claiming')) return 'Opt Clm'
  if (r.title.startsWith('Maiden Claiming')) return 'Md Clm'
  if (r.title.startsWith('Maiden Special')) return 'MSW'
  return r.title.replace(' Special', '').replace(/ S\.$/, '').replace('Churchill Distaff Turf Mile', 'Distaff Turf Mile').replace('Derby City Distaff', 'Distaff')
}
function meta(r: Race) {
  const [dist, , age] = r.distSurface.split(' - ')
  const ageText = (age ?? '').replace('Ages ', '').replace('Age ', '').replace('×', '+')
  return { dist, surf: r.surface === 'turf' ? 'Turf' : 'Dirt', age: ageText ? `${ageText}yo` : '' }
}
const pct = (p: number) => (p * 100 >= 10 ? (p * 100).toFixed(0) : (p * 100).toFixed(1)) + '%'
const modelOdds = (p: number) => { const o = (1 - p) / p; return (o < 10 ? o.toFixed(1) : o.toFixed(0)) + '-1' }
const styleClass = (s: string | null) => (s ? 's-' + s.replace('/', '') : 's-none')

function loadSettings(): { weights: Weights; temp: number; mlShare: number } {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null')
    if (s && s.weights && typeof s.temp === 'number') return { weights: { ...bundled.weights, ...s.weights }, temp: s.temp, mlShare: typeof s.mlShare === 'number' ? s.mlShare : ML_DEFAULT }
  } catch { /* ignore */ }
  return { weights: bundled.weights, temp: bundled.temperature, mlShare: ML_DEFAULT }
}
function loadScratches(): Record<string, number[]> {
  try { return JSON.parse(localStorage.getItem(SCR) || '{}') || {} } catch { return {} }
}
function loadUploaded(): CardData[] {
  try {
    const list = JSON.parse(localStorage.getItem(UPLOADED) || '[]')
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

export default function App() {
  const [uploaded, setUploaded] = useState<CardData[]>(loadUploaded)
  const cards = useMemo(() => [...bundled.cards, ...uploaded], [uploaded])
  const [cardIdx, setCardIdx] = useState(() => Math.max(0, bundled.cards.length + loadUploaded().length - 1))
  const card = cards[Math.min(cardIdx, cards.length - 1)] ?? cards[0]
  const [raceIdx, setRaceIdx] = useState(() => (card?.races.length ?? 1) - 1)
  const [mode, setMode] = useState<(typeof MODES)[number]['key']>('win')
  const [openPP, setOpenPP] = useState<number | null>(null)
  const [sheet, setSheet] = useState(false)
  const [{ weights, temp, mlShare }, setSettings] = useState(loadSettings)
  const [scratches, setScratches] = useState<Record<string, number[]>>(loadScratches)
  const [uploadStatus, setUploadStatus] = useState<'idle' | 'working' | 'ok' | 'err'>('idle')
  const [uploadMsg, setUploadMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => { try { localStorage.setItem(STORE, JSON.stringify({ weights, temp, mlShare })) } catch { /* ignore */ } }, [weights, temp, mlShare])
  useEffect(() => { try { localStorage.setItem(SCR, JSON.stringify(scratches)) } catch { /* ignore */ } }, [scratches])
  useEffect(() => {
    try { localStorage.setItem(UPLOADED, JSON.stringify(uploaded)) } catch { /* ignore — quota */ }
  }, [uploaded])
  useEffect(() => { setOpenPP(null) }, [raceIdx, cardIdx])
  useEffect(() => {
    document.querySelector('.tab[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [raceIdx, cardIdx])

  const race = card.races[Math.min(raceIdx, card.races.length - 1)]
  const key = `${card.id}:${race.n}`
  const saved = scratches[key]
  const scratchedPPs = saved ?? race.scratched
  const normW = useMemo(() => {
    const sum = FACTORS.reduce((s, f) => s + (weights[f] ?? 0), 0) || 1
    return Object.fromEntries(FACTORS.map(f => [f, (weights[f] ?? 0) / sum])) as Weights
  }, [weights])
  const active = useMemo(() => race.horses.filter(h => !scratchedPPs.includes(h.pp)), [race, scratchedPPs])
  const scratchedHorses = race.horses.filter(h => scratchedPPs.includes(h.pp))
  const toggleScratch = (pp: number) => {
    setOpenPP(null)
    setScratches(s => {
      const cur = s[key] ?? race.scratched
      return { ...s, [key]: cur.includes(pp) ? cur.filter(x => x !== pp) : [...cur, pp] }
    })
  }
  const rated = useMemo(() => scoreRace(active, normW, temp), [active, normW, temp])
  const sim = useMemo(() => simulateMany(toSimHorses(rated.map(s => s.horse.earlyLen), rated.map(s => ability(s, normW)))), [rated, normW])
  const scored = useMemo(() => consensus(rated, sim.win, mlShare), [rated, sim, mlShare])
  const ranked = useMemo(() => [...scored].sort((a, b) => b.prob - a.prob), [scored])
  const m = MODES.find(x => x.key === mode)!
  const combos = useMemo(() => topCombos(scored.map(s => s.prob), m.k, m.k === 1 ? 3 : 4), [scored, m.k])
  const mm = meta(race)
  const pickCard = (i: number) => { setCardIdx(i); setRaceIdx(cards[i].races.length - 1) }

  const onUpload = async (file: File | null) => {
    if (!file) return
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      setUploadStatus('err')
      setUploadMsg('Please choose a PDF file (TVG/Equibase past performances).')
      return
    }
    setUploadStatus('working')
    setUploadMsg(`Reading ${file.name}…`)
    try {
      const { card: cardData, warnings } = await parsePpPdf(file)
      if (!cardData.races.length) throw new Error('No races parsed from this PDF.')
      const nHorses = cardData.races.reduce((s, r) => s + r.horses.length, 0)
      setUploaded(prev => {
        const without = prev.filter(c => c.id !== cardData.id)
        const next = [...without, cardData]
        // Select the newly added card (after bundled cards)
        setCardIdx(bundled.cards.length + next.length - 1)
        return next
      })
      setRaceIdx(0)
      setUploadStatus('ok')
      setUploadMsg(`Loaded ${cardData.races.length} races, ${nHorses} horses from ${cardData.meta.track}.${warnings.length ? ' Check: ' + warnings.join(' ') : ''}`)
    } catch (e: any) {
      setUploadStatus('err')
      setUploadMsg(e?.message || 'Could not parse this PDF.')
    }
  }

  const removeUploaded = (id: string) => {
    setUploaded(prev => prev.filter(c => c.id !== id))
    setCardIdx(0)
    setRaceIdx(0)
  }

  return (
    <div className="app">
      <header className="top">
        <div>
          <h1>Handicapper</h1>
          <p className="sub">{card.meta.track}, {card.meta.date}</p>
        </div>
        <div className="top-actions">
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            className="file-input"
            onChange={e => onUpload(e.target.files?.[0] ?? null)}
          />
          <button
            className="ghost"
            disabled={uploadStatus === 'working'}
            onClick={() => fileRef.current?.click()}
          >
            {uploadStatus === 'working' ? 'Parsing…' : 'Upload PDF'}
          </button>
          <button className="ghost" onClick={() => setSheet(true)}>Weights</button>
        </div>
      </header>
      {uploadMsg && (
        <div className={`upload-banner ${uploadStatus}`} role="status">
          <span>{uploadMsg}</span>
          {uploadStatus !== 'working' && (
            <button className="linkbtn" onClick={() => { setUploadMsg(''); setUploadStatus('idle') }}>Dismiss</button>
          )}
        </div>
      )}

      {cards.length > 1 && (
        <div className="cardpick" role="group" aria-label="Card">
          {cards.map((c, i) => {
            const isUp = uploaded.some(u => u.id === c.id)
            return (
              <span key={c.id} className="cardpick-item">
                <button aria-pressed={i === cardIdx} onClick={() => pickCard(i)}>
                  {c.meta.track} {c.meta.date.slice(-4)}{isUp ? ' · up' : ''}
                </button>
                {isUp && i === cardIdx && (
                  <button className="card-remove" title="Remove uploaded card" onClick={() => removeUploaded(c.id)}>×</button>
                )}
              </span>
            )
          })}
        </div>
      )}

      <nav className="tabs" aria-label="Races">
        {card.races.map((r, i) => (
          <button key={r.n} className={`tab ${r.surface}`} aria-pressed={i === raceIdx} onClick={() => setRaceIdx(i)}>
            <span className="tabnum">{r.n}</span>
            <span className="tabname">{shortName(r)}</span>
          </button>
        ))}
      </nav>

      <main>
        <section className="racehead">
          <div className="titleline">
            {race.grade && <span className="grade">{race.grade}</span>}
            <h2>{race.title}</h2>
          </div>
          <p className="facts">
            <span className={`surf ${race.surface}`}>{mm.surf}</span>
            <span>{mm.dist}</span>
            <span>{mm.age}</span>
            {race.purse && <span>${race.purse}</span>}
            <span>{active.length} runners{scratchedHorses.length > 0 ? `, ${scratchedHorses.length} scratched` : ''}</span>
          </p>
        </section>

        <section className="picks" aria-label="Model picks">
          <div className="seg" role="group" aria-label="Pick type">
            {MODES.map(x => (
              <button key={x.key} aria-pressed={mode === x.key} onClick={() => setMode(x.key)}>{x.label}</button>
            ))}
          </div>
          <ol className="combos">
            {combos.length === 0 && <li className="empty">Not enough runners left for a {m.label.toLowerCase()}.</li>}
            {combos.map((c, i) => (
              <li key={c.idx.join('-')} className={i === 0 ? 'top1' : ''}>
                <span className="chips">
                  {c.idx.map((ix, j) => (
                    <span key={ix} className="chipwrap">
                      {j > 0 && <span className="sep">over</span>}
                      <Cloth n={scored[ix].horse.pp} />
                      {m.k === 1 && <span className="cname">{scored[ix].horse.name}</span>}
                    </span>
                  ))}
                </span>
                <span className="cp">
                  <b>{pct(c.p)}</b>
                  {m.k === 1 && <i>odds {modelOdds(c.p)}</i>}
                </span>
              </li>
            ))}
          </ol>
          <p className="note">One consensus of factor ratings, pace simulation and the morning line ({Math.round(mlShare * 100)}%, change it under Weights). Exotic percentages are estimates, not odds.</p>
          <details className="help">
            <summary>How to read this</summary>
            <ul>
              <li><b>Big %</b>: this horse's chance to win, combining factor ratings, the pace simulation and the morning line. The picks, field list and track finish all use this number.</li>
              <li><b>Odds</b>: that chance as odds. 2.0-1 means about a 1 in 3 chance.</li>
              <li><b>ML and pts</b>: the morning line, then how many percentage points the model (before the morning line) is above (+) or below (−) what the morning line implies.</li>
              <li><b>Factor numbers</b>: how the horse ranks against this field on each factor. 0 is average, and a factor with no data counts as 0.</li>
              <li><b>E, E/P, P, S</b>: running style from recent races. E wants the lead, E/P sits just off it, P is mid-pack, S is a closer.</li>
              <li><b>Pace fit</b>: scores each style against this field's pace matchup. It is off by default because it has not shown an edge in testing.</li>
            </ul>
          </details>
        </section>

        {scored.length >= 2 && <SimPanel key={key} race={race} scored={scored} runs={sim.runs} />}

        <section className="field" aria-label="Field ranked by model">
          <div className="fieldhead"><span>Horse</span><span>Win % · value vs morning line</span></div>
          {ranked.map(s => <Row key={s.horse.pp} s={s} open={openPP === s.horse.pp} toggle={() => setOpenPP(openPP === s.horse.pp ? null : s.horse.pp)} max={ranked[0].prob} onScratch={() => toggleScratch(s.horse.pp)} />)}
          {scratchedHorses.length > 0 && (
            <div className="scratched">
              <div className="fieldhead"><span>Scratched{saved === undefined ? ' (official scratches and also-eligibles)' : ''}</span><button className="linkbtn" onClick={() => setScratches(s => ({ ...s, [key]: [] }))}>Restore all</button></div>
              {scratchedHorses.map(h => (
                <div key={h.pp} className="srow">
                  <Cloth n={h.pp} />
                  <span className="sname">{h.name}</span>
                  <button className="ghost small" onClick={() => toggleScratch(h.pp)}>Restore</button>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {sheet && <Sheet weights={weights} temp={temp} mlShare={mlShare} onClose={() => setSheet(false)}
        onChange={(w, t, m) => setSettings({ weights: w, temp: t, mlShare: m })}
        onReset={() => setSettings({ weights: bundled.weights, temp: bundled.temperature, mlShare: ML_DEFAULT })} />}
    </div>
  )
}

function Row({ s, open, toggle, max, onScratch }: { s: Scored; open: boolean; toggle: () => void; max: number; onScratch: () => void }) {
  const h = s.horse
  const model = s.modelProb ?? s.prob
  const edge = s.mlProb === null ? null : (model - s.mlProb) * 100
  return (
    <article className={`row ${open ? 'open' : ''}`}>
      <button className="rowbtn" aria-expanded={open} onClick={toggle}>
        <Cloth n={h.pp} />
        <span className="who">
          <span className="hname">{h.name}{h.lowConf.length > 0 && <em className="thin" title={`Thin data: ${h.lowConf.join(', ')}`}>thin data</em>}</span>
          <span className="hsub"><b className={`sty ${styleClass(h.style)}`} title={h.style ? STYLE_NAME[h.style] : 'No running style yet'}>{h.style ?? '–'}</b>{h.jockey ?? '—'} for {h.trainer ?? '—'}</span>
        </span>
        <span className="nums">
          <b>{pct(s.prob)}</b>
          <span className="ml">{h.ml ?? '—'}{edge !== null && <i className={edge >= 0 ? 'up' : 'down'}>{edge >= 0 ? '+' : '−'}{Math.abs(edge).toFixed(1)} pts</i>}</span>
        </span>
        <span className="bar" aria-hidden><span style={{ width: `${(s.prob / max) * 100}%` }} /></span>
      </button>
      {open && <Detail s={s} onScratch={onScratch} />}
    </article>
  )
}

function Detail({ s, onScratch }: { s: Scored; onScratch: () => void }) {
  const h = s.horse
  const gain = h.lateGain
  return (
    <div className="detail">
      <p className="bio">{h.age ?? ''}{h.sex ?? ''}, by {h.sire ?? 'unknown'}. {h.jWin === null && h.tWin === null ? 'No U.S. win rates for this jockey or trainer, so that factor counts as average.' : `Jockey wins ${h.jWin ?? 'n/a'}${h.jWin !== null ? '%' : ''}, trainer wins ${h.tWin ?? 'n/a'}${h.tWin !== null ? '%' : ''}.`}{h.lowConf.includes('workouts') ? ' Workouts count as average because his earlier works were not in this card.' : ''}</p>
      {h.style && h.earlyLen !== null && gain !== null
        ? <p className="bio"><b>{STYLE_NAME[h.style]}.</b> Usually {h.earlyLen <= 0 ? 'on the lead' : `${h.earlyLen.toFixed(1)} lengths off the lead`} at the first call, and {gain >= 0 ? `gains ${gain.toFixed(1)}` : `loses ${Math.abs(gain).toFixed(1)}`} lengths from there to the finish (last {h.paceRuns} races).</p>
        : <p className="bio">No running style yet: no usable pace calls in recent races.</p>}
      <p className="cap">How this horse compares with the rest of the field. 0 is average, +1 is about one step above, and the bars cap at ±2.5.</p>
      <div className="factors">
        {FACTORS.map((f: Factor) => (
          <div key={f} className="frow">
            <span>{FACTOR_LABEL[f]}</span>
            <span className="fbar"><span className={s.z[f] >= 0 ? 'pos' : 'neg'} style={{ width: `${Math.min(Math.abs(s.z[f]) / 2.5, 1) * 50}%`, [s.z[f] >= 0 ? 'left' : 'right']: '50%' }} /></span>
            <span className="fz">{s.z[f] >= 0 ? '+' : '−'}{Math.abs(s.z[f]).toFixed(1)}</span>
          </div>
        ))}
      </div>
      <div className="pptable" role="table" aria-label="Recent races">
        <div className="pprow head" role="row"><span>Date</span><span>Track, dist</span><span>Class</span><span>RR / Spd</span><span>Fin</span><span>Gear</span></div>
        {h.pps.map((p, i) => (
          <div className="pprow" role="row" key={i}>
            <span>{p.date}</span><span>{p.track} {p.dist}</span><span className="cls">{p.cls || '-'}</span>
            <span>{p.rr ?? '-'} / <b>{p.spd ?? '-'}</b></span>
            <span className={p.fin === 1 ? 'win' : ''}>{p.fin ?? '-'}</span>
            <span className={p.eq.includes('f') ? 'flag' : ''}>{p.eq || '-'}</span>
          </div>
        ))}
      </div>
      {h.works.length > 0 && <p className="works">Works: {h.works.map(w => `${w.date} ${w.f}f ${w.time} (${w.rank}/${w.of})`).join(', ')}</p>}
      <button className="scratchbtn" onClick={onScratch}>Scratch {h.name}</button>
      <p className="legend">Gear: L Lasix, B Bute, b blinkers, f front wraps, a aluminum pads, h hood, v visor, n no whip.</p>
    </div>
  )
}

function Sheet({ weights, temp, mlShare, onChange, onReset, onClose }: {
  weights: Weights; temp: number; mlShare: number; onChange: (w: Weights, t: number, m: number) => void; onReset: () => void; onClose: () => void
}) {
  const sum = FACTORS.reduce((s, f) => s + (weights[f] ?? 0), 0) || 1
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label="Model weights" onClick={e => e.stopPropagation()}>
        <div className="sheethead"><h3>Model weights</h3><button className="ghost" onClick={onClose}>Done</button></div>
        <p className="note">Weights are relative. Each slider's share of the total is shown on the right. The simulation uses these weights as each horse's ability, and handles pace itself.</p>
        {FACTORS.map(f => (
          <label key={f} className="slider">
            <span>{FACTOR_LABEL[f]}</span>
            <input type="range" min={0} max={0.6} step={0.01} value={weights[f] ?? 0} onChange={e => onChange({ ...weights, [f]: Number(e.target.value) }, temp, mlShare)} />
            <b>{Math.round(((weights[f] ?? 0) / sum) * 100)}%</b>
          </label>
        ))}
        <label className="slider">
          <span>Morning line</span>
          <input type="range" min={0} max={1} step={0.05} value={mlShare} onChange={e => onChange(weights, temp, Number(e.target.value))} />
          <b>{Math.round(mlShare * 100)}%</b>
        </label>
        <p className="note">How much the win picks lean on the morning line. 0% is the model alone (factor ratings and pace simulation).</p>
        <label className="slider">
          <span>Favorite strength</span>
          <input type="range" min={0.4} max={2} step={0.05} value={temp} onChange={e => onChange(weights, Number(e.target.value), mlShare)} />
          <b>{temp.toFixed(2)}</b>
        </label>
        <p className="note">Lower values give the top-rated horses a bigger share of the win chance.</p>
        <button className="ghost" onClick={onReset}>Reset to defaults</button>
      </div>
    </div>
  )
}
