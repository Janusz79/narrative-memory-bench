// Round 5 of the memory benchmark: the testimony model, the world of
// world.mjs, questions Q1-Q8 for Leo, Ada and the GM, the model's writes,
// and a concurrency test.
//
// Method: arguments rotate; at least 30 measurements per question and per
// view, with the first call kept apart; median, p90 and max per view; every
// answer checked against the reference (not just the first one); recall of
// the vector indexes over many questions.
//
//   node --max-old-space-size=14000 bench.mjs <run-name> [--engines postgres,neo4j] [--runs 30] [--vectors fake] [--small]
//        [--skip-load] [--skip-concurrency] [--skip-cold] [--skip-tokens] [--only "Q8 archive, index;…"]

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { generateWorld, worldStats, testimonyText, NARRATOR } from './world.mjs'
import { withEmbeddings } from './embeddings.mjs'
import { ENGINES } from './engines.mjs'
import { countTokens, frame } from './tokens.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const resultsDir = path.join(here, 'results')
const CONTAINER = { postgres: 'memory-bench-postgres', neo4j: 'memory-bench-neo4j', oxigraph: 'memory-bench-oxigraph' }
const container = (name) => CONTAINER[name.split('-')[0]] ?? null

const option = (name, x) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : x }
const flag = (name) => process.argv.includes(`--${name}`)
const run = process.argv[2]
if (!run || run.startsWith('--')) {
  console.error('Usage: node --max-old-space-size=14000 bench.mjs <run-name> [--engines postgres,neo4j] [--runs 30] [--vectors fake] [--small] [--skip-load] [--skip-concurrency] [--skip-cold] [--skip-tokens] [--only "Q8 archive, index;…"]')
  process.exit(1)
}
const engineNames = option('engines', 'postgres,postgres-ltree,postgres-closure,postgres-history,neo4j,oxigraph').split(',')
const RUNS = Number(option('runs', 30))
const fake = option('vectors', 'voyage') === 'fake'
const small = flag('small')
const skipLoad = flag('skip-load')
// --only "Q2a duplicates, scene;Q8 archive, index": only the questions that
// start like that, with no writes, concurrency or cold start.
const only = option('only', null)?.split(';')

// ── Measuring ───────────────────────────────────────────────────────────────

function summarize(times) {
  if (!times.length) return null
  const t = [...times].sort((a, b) => a - b)
  const q = (p) => t[Math.min(t.length - 1, Math.ceil(p * t.length) - 1)]
  const r = (x) => Math.round(x * 100) / 100
  return { median: r(q(0.5)), p90: r(q(0.9)), max: r(t[t.length - 1]), samples: t.length }
}

// For each view: cases rotate until RUNS calls are reached. The first call
// of every view is kept apart.
async function measure(cases, fn, compare) {
  const perView = Map.groupBy(cases, (c) => c.view)
  const out = {}
  for (const [view, list] of perView) {
    const times = []
    let first = null
    let wrong = 0
    const details = []
    const rounds = Math.max(RUNS, list.length)
    for (let i = 0; i < rounds; i++) {
      const c = list[i % list.length]
      const t0 = process.hrtime.bigint()
      const r = await fn(c)
      const ms = Number(process.hrtime.bigint() - t0) / 1e6
      if (i === 0) first = Math.round(ms * 100) / 100
      else times.push(ms)
      if (i < list.length) {
        const e = compare(c, r)
        if (!e.ok) wrong++
        details.push(e)
      }
    }
    out[view] = { first, ...summarize(times), cases: list.length, wrong, details: details.slice(0, 5), extra: sumExtra(details) }
  }
  return out
}
function sumExtra(details) {
  const keys = ['recall', 'hit1', 'hit10', 'rows']
  const out = {}
  for (const k of keys) {
    const v = details.map((d) => d[k]).filter((x) => x != null)
    if (v.length) out[k] = Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000
  }
  return out
}

const sorted = (x) => [...new Set(x)].sort()
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const compareSet = (expected, got) => ({ ok: same(expected, got), rows: got.length })
function compareRanking(all, got, k) {
  const threshold = (all[Math.min(k, all.length) - 1]?.score ?? 0) - 1e-3
  const good = new Map(all.filter((x) => x.score >= threshold).map((x) => [x.id, x.score]))
  const outside = got.filter((x) => !good.has(x.id)).length
  return { ok: outside === 0 && got.length === Math.min(k, all.length), outside, rows: got.length }
}
// Recall counts ties, like compareRanking: in the benchmark world many
// narrator descriptions repeat with the same vector, and a row with the
// k-th score is as good as the k-th.
const recall = (all, got, k) => {
  const n0 = Math.min(k, all.length)
  const threshold = (all[n0 - 1]?.score ?? 0) - 1e-3
  const good = new Set(all.filter((x) => x.score >= threshold).map((x) => x.id))
  const n = Math.min(n0, got.filter((x) => good.has(x.id)).length) / Math.max(1, n0)
  return { ok: n === 1, recall: n }
}

// The packages as the model would read them: one line per item. Tokens are
// counted with Anthropic's API (tokens.mjs).
// The dial: the POV's testimonies, with their entities.
function dialPackage(rows) {
  return rows.map((r) => {
    const t = IX.T.get(r.id)
    return `- (${t.source}, session ${t.session}, importance ${t.importance}) ${t.text} [${(r.entities ?? []).map(world.nameOf).join(', ')}]`
  }).join('\n')
}
// Q5 and the pyramid: testimonies by several authors, with the author first.
const testimonyLine = (id) => {
  const t = IX.T.get(id)
  return `- (${t.source}, session ${t.session}, importance ${t.importance}) ${testimonyText(world, t)}`
}
function pyramidPackage(r) {
  const name = (id) => (IX.E.has(id) ? world.nameOf(id) : id)
  return [...r.entities.map((id) => `- ${name(id)} (${IX.E.get(id).type})`),
    ...r.traits.map((id) => { const c = IX.C.get(id); return `- ${name(c.entity)}, ${c.name}: ${name(c.value)}` }),
    ...r.testimonies.map(testimonyLine)].join('\n')
}

function containerMemory(name) {
  try {
    return execFileSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(' / ')[0]
  } catch {
    return null
  }
}

// ── The world and the expected answers ──────────────────────────────────────

const t0 = Date.now()
const world = generateWorld({ small })
world.params.dim = 512
const voyage = withEmbeddings(world, { fake, testimonyText })
const stats = worldStats(world)
const IX = { E: new Map(world.entities.map((e) => [e.id, e])), C: new Map(world.traits.map((c) => [c.id, c])),
  T: new Map(world.testimonies.map((t) => [t.id, t])) }
console.log(`world: ${stats.entities} entities, ${stats.traits} traits, ${stats.testimonies} testimonies, ${stats.edges} edges (${Math.round((Date.now() - t0) / 1000)} s)`)
const Q = world.questions
const [LEO, ADA] = Q.pov
const NPC = Q.npc
const VIEWS = [LEO, ADA, NARRATOR]
const viewName = (v) => (v === NARRATOR ? 'gm' : world.nameOf(v))

const ref = await ENGINES.reference()
const rctx = await ref.open()
await ref.load(rctx, world)

const cases = {
  knows: [LEO, ADA].map((view) => ({ view })),
  duplicates: Q.duplicates.map((d) => ({ view: NARRATOR, ...d })),
  duplicatesScene: Q.duplicates.filter((d) => d.scene != null).map((d) => ({ view: NARRATOR, ...d, scene: world.scenes[d.scene] })),
  memory: Q.memory.flatMap((x) => x.perPov.map((y) => ({ view: y.pov, vector: y.vector }))),
  lakes: VIEWS.flatMap((view) => Q.territories.map((territory) => ({ view, territory }))),
  pyramid: [0, 1, 2, 3, 4].flatMap((level) => VIEWS.flatMap((view) => Q.places.map((place) => ({ view: `${view}|P${level}`, v: view, place, level })))),
  aboutSomeone: [LEO, NARRATOR].flatMap((view) => Q.people.map((someone) => ({ view, someone }))),
  dial: [LEO, ADA, NPC].map((view) => ({ view })),
  spider: [{ view: NARRATOR }],
  archive: Q.archive.map((a) => ({ view: NARRATOR, vector: a.vector })),
}
console.log('expected answers…')
const expected = new Map()
const key = (q, c) => `${q}|${c.view}|${c.territory ?? c.place ?? c.someone ?? c.text ?? ''}|${c.level ?? ''}|${cases[q].indexOf(c)}`
for (const c of cases.knows) expected.set(key('knows', c), await ref.knows(rctx, c.view))
for (const c of cases.duplicates) expected.set(key('duplicates', c), await ref.duplicates(rctx, c.vector, Infinity))
for (const c of cases.duplicatesScene) expected.set(key('duplicatesScene', c), await ref.duplicates(rctx, c.vector, Infinity, c.scene))
for (const c of cases.memory) expected.set(key('memory', c), await ref.similarMemory(rctx, c.view, c.vector, Infinity))
for (const c of cases.lakes) expected.set(key('lakes', c), await ref.lakes(rctx, c.view, c.territory))
for (const c of cases.pyramid) expected.set(key('pyramid', c), await ref.pyramid(rctx, c.v, c.place, c.level))
for (const c of cases.aboutSomeone) expected.set(key('aboutSomeone', c), await ref.aboutSomeone(rctx, c.view, c.someone))
for (const c of cases.dial) expected.set(key('dial', c), await ref.dial(rctx, c.view, Infinity))
expected.set(key('spider', cases.spider[0]), (await ref.spider(rctx)).map((x) => x.join('|')))
for (const c of cases.archive) expected.set(key('archive', c), await ref.archive(rctx, c.vector, Infinity))
const X = (q, c) => expected.get(key(q, c))

// The size of what comes back, from the reference.
const sizes = {
  knows: Object.fromEntries(cases.knows.map((c) => { const r = X('knows', c); return [viewName(c.view), { testimonies: r.testimonies.length, entities: r.entities.length, traits: r.traits.length }] })),
  lakes: Object.fromEntries(VIEWS.map((v) => [viewName(v), cases.lakes.filter((c) => c.view === v).map((c) => X('lakes', c).length)])),
  pyramid: Object.fromEntries(VIEWS.map((v) => [viewName(v), [0, 1, 2, 3, 4].map((l) => {
    const rs = cases.pyramid.filter((c) => c.v === v && c.level === l).map((c) => X('pyramid', c))
    const mean = (f) => Math.round(rs.reduce((s, r) => s + f(r), 0) / rs.length)
    return { entities: mean((r) => r.entities.length), traits: mean((r) => r.traits.length), testimonies: mean((r) => r.testimonies.length) }
  })])),
  aboutSomeone: Object.fromEntries([LEO, NARRATOR].map((v) => [viewName(v), Math.round(cases.aboutSomeone.filter((c) => c.view === v).reduce((s, c) => s + X('aboutSomeone', c).length, 0) / Q.people.length)])),
  dial: Object.fromEntries(cases.dial.map((c) => {
    const all = X('dial', c)
    return [viewName(c.view), { active: all.length, picked: Math.min(150, all.length), characters: dialPackage(all.slice(0, 150)).length }]
  })),
  spider: { found: X('spider', cases.spider[0]).length, planted: world.planted.narratorAgainst.length + world.planted.traits.contradictions.length },
}
console.log(`expected: ${JSON.stringify(sizes)}`)

// The packages' tokens: the dial at 50, 150 and 300 rows, the pyramid from
// P0 to P4 on the first 5 places, Q5 on every person. For each group the
// mean and the max, per model; the message frame is separate.
if (!flag('skip-tokens')) {
  const packages = [
    ...cases.dial.flatMap((c) => [50, 150, 300].map((n) => ({ q: 'dial', view: viewName(c.view), n, text: dialPackage(X('dial', c).slice(0, n)) }))),
    ...cases.pyramid.filter((c) => Q.places.indexOf(c.place) < 5).map((c) => ({ q: 'pyramid', view: viewName(c.v), n: `P${c.level}`, text: pyramidPackage(X('pyramid', c)) })),
    ...cases.aboutSomeone.map((c) => ({ q: 'aboutSomeone', view: viewName(c.view), n: 'top', text: X('aboutSomeone', c).map(testimonyLine).join('\n') })),
  ]
  const full = packages.filter((p) => p.text)
  const { tokens, errors } = await countTokens(full.map((p) => p.text))
  for (const [model, n] of Object.entries(tokens)) full.forEach((p, i) => { p[model] = n[i] })
  const models = Object.keys(tokens)
  const mean = (v) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null)
  sizes.tokens = { frame: await frame(), errors }
  for (const [k, group] of Map.groupBy(packages, (p) => `${p.q}|${p.view}|${p.n}`)) {
    const [q, view, n] = k.split('|')
    const cell = ((sizes.tokens[q] ??= {})[view] ??= {})
    cell[n] = { cases: group.length, characters: mean(group.map((p) => p.text.length)),
      ...Object.fromEntries(models.map((m) => {
        const v = group.map((p) => (p.text ? p[m] : 0)).filter((x) => x != null)
        return [m, { mean: mean(v), max: v.length ? Math.max(...v) : null }]
      })) }
  }
  console.log(`tokens: ${JSON.stringify(sizes.tokens)}`)
}

// The writes: the new session (W1), the confirmation with a few traits
// changing version (W2), a round of Leo's summaries (W3). The vectors of the
// new testimonies are the originals': for the cost of a write what matters
// is the size, not the value.
function writes() {
  const session = world.fresh
  const confirmations = session.testimonies.filter((t) => t.author !== NARRATOR).filter((_, i) => i % 2 === 0)
    .map((t, i) => ({ ...t, id: `tw${String(i).padStart(5, '0')}`, author: NARRATOR, source: 'confirmed', kind: 'confirmation', pov_status: null, truth_status: 'canon' }))
  const current = world.traits.filter((c) => c.status === 'canon' && c.valid_to == null && ['vital_status', 'condition'].includes(c.name)).slice(0, 10)
  const versions = current.map((c, i) => ({ old: c.id, next: { ...c, id: `cw${String(i).padStart(5, '0')}`, value: `${c.value} (changed)`, version: c.version + 1, session: world.params.sessions + 1 } }))
  const old = world.testimonies.filter((t) => t.author === LEO && t.pov_status === 'active' && t.importance <= 4).slice(0, 30)
  const summaries = Array.from({ length: Math.floor(old.length / 6) }, (_, i) => ({ ...old[i * 6], id: `tr${i}`, kind: 'summary', source: 'inferred', text: `Leo briefly remembers six things (${i}).` }))
  return {
    session,
    confirm: { testimonies: confirmations, edges: confirmations.map((t, i) => ({ src: t.id, dst: session.testimonies.filter((x) => x.author !== NARRATOR).filter((_, j) => j % 2 === 0)[i].id, type: 'refers_to' })), versions },
    summaries: { summaries, withdrawn: old.map((t) => t.id), edges: summaries.flatMap((r, i) => old.slice(i * 6, i * 6 + 6).map((t) => ({ src: r.id, dst: t.id, type: 'summarizes' }))) },
    cleanup: {
      testimonies: [...session.testimonies, ...confirmations, ...summaries].map((t) => t.id),
      entities: session.entities.map((e) => e.id),
      traits: versions.map((v) => v.next.id),
      restore: current,
      reactivate: old.map((t) => t.id),
    },
  }
}
const W = writes()

// ── The engines ─────────────────────────────────────────────────────────────

const out = { run, at: new Date().toISOString(), params: { ...world.params, runs: RUNS, vectors: fake ? 'fake' : 'voyage-4-nano' },
  stats, voyage, sizes, engines: {} }

let lastData = null
for (const name of engineNames) {
  console.log(`\n▸ ${name}`)
  const engine = await ENGINES[name]()
  // Variants with the same data as the previous one don't reload.
  const reload = !skipLoad && !(engine.data && engine.data === lastData)
  lastData = engine.data ?? name
  const wants = (q) => !engine.only || engine.only.includes(q)
  const r = { questions: {} }
  out.engines[name] = r
  let ctx
  try {
    ctx = await engine.open({})
    r.version = ctx.version
    if (reload) {
      const t1 = Date.now()
      await engine.load(ctx, world)
      r.load_ms = Date.now() - t1
      if (engine.indexes) {
        const t2 = Date.now()
        await engine.indexes(ctx, world)
        r.indexes_ms = Date.now() - t2
      }
    }
    if (engine.sizes) r.sizes = await engine.sizes(ctx)
    r.memory = container(name) ? containerMemory(container(name)) : null
    console.log(`  load ${r.load_ms ?? '-'} ms, indexes ${r.indexes_ms ?? '-'} ms, ${JSON.stringify(r.sizes ?? {})}, memory ${r.memory}`)
  } catch (e) {
    r.error = e.message
    console.error(`  ✗ ${e.message.slice(0, 300)}`)
    continue
  }
  async function question(q, list, fn, compare) {
    if (!wants(q.split(',')[0]) || (only && !only.some((p) => q.startsWith(p)))) return
    try {
      r.questions[q] = await measure(list, fn, compare)
      const line = Object.entries(r.questions[q]).map(([v, m]) => `${v.startsWith('g') || v === NARRATOR ? viewName(v.split('|')[0]) + (v.includes('|') ? `|${v.split('|')[1]}` : '') : v} ${m.median}/${m.p90} ms${m.wrong ? ` ✗${m.wrong}` : ''}`).join(', ')
      console.log(`  ${q}: ${line}`)
    } catch (e) {
      r.questions[q] = { error: e.message }
      console.error(`  ✗ ${q}: ${e.message.slice(0, 300)}`)
    }
  }
  await question('Q1 knows', cases.knows, (c) => engine.knows(ctx, c.view), (c, x) => {
    const a = X('knows', c)
    return { ok: same(a.testimonies, x.testimonies) && same(a.entities, x.entities) && same(a.traits, x.traits), rows: x.testimonies.length + x.entities.length + x.traits.length }
  })
  await question('Q2a duplicates', cases.duplicates, (c) => engine.duplicates(ctx, c.vector, 10), (c, x) => ({
    ...compareRanking(X('duplicates', c), x, 10), hit1: x[0]?.id === c.expected ? 1 : 0, hit10: x.some((y) => y.id === c.expected) ? 1 : 0,
  }))
  await question('Q2a duplicates, scene', cases.duplicatesScene, (c) => engine.duplicates(ctx, c.vector, 10, c.scene), (c, x) => ({
    ...compareRanking(X('duplicatesScene', c), x, 10), hit10: x.some((y) => y.id === c.expected) ? 1 : 0,
  }))
  if (engine.duplicatesIndex) {
    await question('Q2a duplicates, index', cases.duplicates, (c) => engine.duplicatesIndex(ctx, c.vector, 10), (c, x) => recall(X('duplicates', c), x, 10))
  }
  await question('Q2b similar memory', cases.memory, (c) => engine.similarMemory(ctx, c.view, c.vector, 10), (c, x) => compareRanking(X('memory', c), x, 10))
  await question('Q3 lakes', cases.lakes, (c) => engine.lakes(ctx, c.view, c.territory), (c, x) => compareSet(X('lakes', c), x))
  await question('Q4 pyramid', cases.pyramid, (c) => engine.pyramid(ctx, c.v, c.place, c.level), (c, x) => {
    const a = X('pyramid', c)
    return { ok: same(a.entities, x.entities) && same(a.traits, x.traits) && same(a.testimonies, x.testimonies),
      rows: x.entities.length + x.traits.length + x.testimonies.length }
  })
  await question('Q5 about someone', cases.aboutSomeone, (c) => engine.aboutSomeone(ctx, c.view, c.someone), (c, x) => compareSet(X('aboutSomeone', c), x))
  await question('Q6 dial', cases.dial, (c) => engine.dial(ctx, c.view, 150), (c, x) => ({
    ...compareRanking(X('dial', c), x, 150),
  }))
  await question('Q7 spider', cases.spider, () => engine.spider(ctx), (c, x) => compareSet(X('spider', c), x.map((y) => [...y].sort().join('|'))))
  await question('Q8 archive', cases.archive, (c) => engine.archive(ctx, c.vector, 10), (c, x) => compareRanking(X('archive', c), x, 10))
  if (engine.archiveIndex) {
    const steps = name.startsWith('neo4j') ? [10, 50, 200, 800] : [40, 100, 200, 400]
    for (const p of steps) {
      await question(`Q8 archive, index ${p}`, cases.archive, (c) => engine.archiveIndex(ctx, c.vector, 10, p), (c, x) => recall(X('archive', c), x, 10))
    }
  }

  // The writes, three times each, going back to the original world every time.
  if (engine.writeSession && wants('writes') && !only) {
    const times = { W1: [], W2: [], W3: [], cleanup: [] }
    try {
      // The size of one session: the sizes before and after the block.
      if (engine.sizes) {
        const d0 = await engine.sizes(ctx)
        await engine.writeSession(ctx, W.session)
        const d1 = await engine.sizes(ctx)
        await engine.cleanup(ctx, W.cleanup)
        r.sessionVolumeMB = Object.fromEntries(Object.keys(d1).map((k) => [k, d1[k] - d0[k]]))
      }
      for (let i = 0; i < 3; i++) {
        for (const [k, fn] of [['W1', () => engine.writeSession(ctx, W.session)], ['W2', () => engine.confirm(ctx, W.confirm)],
          ['W3', () => engine.summarize(ctx, W.summaries)], ['cleanup', () => engine.cleanup(ctx, W.cleanup)]]) {
          const t1 = process.hrtime.bigint()
          await fn()
          times[k].push(Number(process.hrtime.bigint() - t1) / 1e6)
        }
      }
      r.writes = Object.fromEntries(Object.entries(times).map(([k, t]) => [k, summarize(t)]))
      r.writes.count = { W1: W.session.testimonies.length + W.session.edges.length + W.session.entities.length,
        W2: W.confirm.testimonies.length + W.confirm.versions.length, W3: W.summaries.summaries.length + W.summaries.withdrawn.length }
      console.log(`  writes: ${Object.entries(r.writes).filter(([k]) => k !== 'count').map(([k, m]) => `${k} ${m.median} ms`).join(', ')}`)
      // After the cleanup the world must be the same as before.
      const after = await engine.knows(ctx, LEO)
      const before = X('knows', cases.knows[0])
      r.writes.worldUnchanged = same(before.testimonies, after.testimonies) && same(before.entities, after.entities)
    } catch (e) {
      r.writes = { error: e.message }
      console.error(`  ✗ writes: ${e.message.slice(0, 300)}`)
    }
  }

  // Concurrency: 8 clients at once for 15 seconds (Q1, Q2b, Q6 for the three
  // POVs), first on their own, then while another client writes the session (W1).
  if (!flag('skip-concurrency') && engine.writeSession && !engine.only && !only) {
    async function load(seconds, withWrite) {
      const end = Date.now() + seconds * 1000
      const times = []
      const jobs = [(i) => engine.knows(ctx, [LEO, ADA][i % 2]), (i) => engine.similarMemory(ctx, cases.memory[i % cases.memory.length].view, cases.memory[i % cases.memory.length].vector, 10),
        (i) => engine.dial(ctx, [LEO, ADA, NPC][i % 3], 150)]
      const clients = Array.from({ length: 8 }, async (_, k) => {
        let i = k
        while (Date.now() < end) {
          const t1 = process.hrtime.bigint()
          await jobs[i % 3](i)
          times.push(Number(process.hrtime.bigint() - t1) / 1e6)
          i++
        }
      })
      const write = withWrite ? (async () => { await engine.writeSession(ctx, W.session); await engine.cleanup(ctx, W.cleanup) })() : null
      await Promise.all([...clients, write].filter(Boolean))
      return { ...summarize(times), perSecond: Math.round(times.length / seconds) }
    }
    try {
      r.concurrency = { alone: await load(15, false), withWrite: await load(15, true) }
      console.log(`  concurrency: alone ${r.concurrency.alone.median}/${r.concurrency.alone.p90} ms (${r.concurrency.alone.perSecond}/s), with a write ${r.concurrency.withWrite.median}/${r.concurrency.withWrite.p90} ms`)
    } catch (e) {
      r.concurrency = { error: e.message }
      console.error(`  ✗ concurrency: ${e.message.slice(0, 300)}`)
    }
  }
  r.memoryAfter = container(name) ? containerMemory(container(name)) : null
  await engine.close(ctx).catch(() => {})

  // Cold start: restart the container, then the first call of a few
  // questions, and right after it the second. Docker Desktop doesn't empty
  // the virtual machine's cache: it's a half-cold start.
  if (!flag('skip-cold') && container(name) && !engine.only && !only) {
    try {
      execFileSync('docker', ['restart', container(name)])
      const restarted = Date.now()
      let c2
      for (let i = 0; ; i++) {
        try {
          c2 ??= await engine.open({})
          // Oxigraph accepts connections before it has reopened its store:
          // wait for a real answer.
          if (engine.ready) await engine.ready(c2)
          break
        } catch (e) {
          if (i > 150) throw e
          await new Promise((ok) => setTimeout(ok, 2000))
        }
      }
      const ready_ms = Date.now() - restarted
      const probes = [['Q1 knows', () => engine.knows(c2, LEO)], ['Q2b memory', () => engine.similarMemory(c2, LEO, cases.memory[0].vector, 10)],
        ['Q4 pyramid P3 gm', () => engine.pyramid(c2, NARRATOR, Q.places[0], 3)], ['Q6 dial', () => engine.dial(c2, LEO, 150)],
        ['Q8 archive', () => engine.archive(c2, cases.archive[0].vector, 10)]]
      r.cold = { ready_ms }
      for (const [k, fn] of probes) {
        const times = []
        for (let i = 0; i < 2; i++) {
          const t1 = process.hrtime.bigint()
          await fn()
          times.push(Math.round(Number(process.hrtime.bigint() - t1) / 1e4) / 100)
        }
        r.cold[k] = { first: times[0], second: times[1] }
      }
      console.log(`  cold: ready after ${ready_ms} ms; ${Object.entries(r.cold).filter(([k]) => k !== 'ready_ms').map(([k, v]) => `${k} ${v.first} → ${v.second} ms`).join(', ')}`)
      await engine.close(c2).catch(() => {})
    } catch (e) {
      r.cold = { error: e.message }
      console.error(`  ✗ cold: ${e.message.slice(0, 200)}`)
    }
  }
}

fs.mkdirSync(resultsDir, { recursive: true })
fs.writeFileSync(path.join(resultsDir, `${run}.json`), JSON.stringify(out, null, 2))
fs.writeFileSync(path.join(resultsDir, `${run}.md`), report(out))
console.log(`\nReport: results/${run}.md`)

function report(o) {
  const lines = [`# Memory benchmark, round 5 — ${o.run}`, '',
    `*Generated by \`bench.mjs\` on ${o.at.slice(0, 16).replace('T', ' ')} UTC. Vectors: ${o.params.vectors}; at least ${o.params.runs} measurements per question and per view; the first call kept apart.*`, '',
    `**The world:** ${JSON.stringify(o.stats)}`, '', `**Expected answers (sizes):** ${JSON.stringify(o.sizes)}`, '']
  for (const [name, m] of Object.entries(o.engines)) {
    lines.push(`## ${name}`, '')
    if (m.error) { lines.push(`Not run: ${m.error}`, ''); continue }
    lines.push(`Load ${m.load_ms ?? '-'} ms, indexes ${m.indexes_ms ?? '-'} ms, sizes ${JSON.stringify(m.sizes ?? {})} MB, memory ${m.memory} / ${m.memoryAfter}.`, '',
      '| Question | View | First | Median | p90 | Max | Cases | Wrong | Other |', '|---|---|---:|---:|---:|---:|---:|---:|---|')
    for (const [q, views] of Object.entries(m.questions)) {
      if (views.error) { lines.push(`| ${q} | | | | | | | | error: ${views.error.replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 80)} |`); continue }
      for (const [v, x] of Object.entries(views)) lines.push(`| ${q} | ${v} | ${x.first} | ${x.median} | ${x.p90} | ${x.max} | ${x.cases} | ${x.wrong} | ${JSON.stringify(x.extra)} |`)
    }
    if (m.writes) lines.push('', `Writes: ${JSON.stringify(m.writes)}`)
    if (m.sessionVolumeMB) lines.push('', `Size of one session, in MB: ${JSON.stringify(m.sessionVolumeMB)}`)
    if (m.concurrency) lines.push('', `Concurrency: ${JSON.stringify(m.concurrency)}`)
    if (m.cold) lines.push('', `Cold start (after restarting the container, first and second call): ${JSON.stringify(m.cold)}`)
    lines.push('')
  }
  return lines.join('\n')
}
