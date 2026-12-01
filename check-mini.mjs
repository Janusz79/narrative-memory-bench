// The check on the tiny hand-written world (world-mini.mjs): every engine
// must give the hand-written answers.
//
//   node check-mini.mjs [reference,postgres,neo4j,oxigraph]

import { miniWorld, MINI_EXPECTED as A } from './world-mini.mjs'
import { ENGINES } from './engines.mjs'

const names = (process.argv[2] ?? 'reference').split(',')
const sorted = (x) => [...x].sort()
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
let errors = 0
function check(what, got, expected) {
  const ok = same(got, expected)
  if (!ok) errors++
  console.log(`  ${ok ? '✓' : '✗'} ${what}${ok ? '' : `: got ${JSON.stringify(sorted(got))}, expected ${JSON.stringify(sorted(expected))}`}`)
}
function checkOrder(what, got, expected) {
  const ok = JSON.stringify(got) === JSON.stringify(expected)
  if (!ok) errors++
  console.log(`  ${ok ? '✓' : '✗'} ${what} (in order)${ok ? '' : `: ${JSON.stringify(got)}`}`)
}

for (const name of names) {
  console.log(`▸ ${name}`)
  const engine = await ENGINES[name]()
  const ctx = await engine.open({ mini: true })
  await engine.load(ctx, miniWorld())
  const s = await engine.knows(ctx, 'gP1')
  check('knows: testimonies', s.testimonies, A.knows.testimonies)
  check('knows: entities', s.entities, A.knows.entities)
  check('knows: traits', s.traits, A.knows.traits)
  for (const view of ['narrator', 'gP1']) {
    check(`lakes ${view}`, await engine.lakes(ctx, view, 'z1'), A.lakes[view])
    for (let l = 0; l <= 4; l++) {
      const p = await engine.pyramid(ctx, view, 'gL1', l)
      for (const k of ['entities', 'traits', 'testimonies']) check(`pyramid ${view} P${l} ${k}`, p[k], A.pyramid[view][l][k])
    }
    check(`about someone ${view}`, await engine.aboutSomeone(ctx, view, 'gP3'), A.aboutSomeone[view])
  }
  checkOrder('dial', (await engine.dial(ctx, 'gP1', 150)).map((x) => x.id), A.dial)
  check('spider', (await engine.spider(ctx)).map((x) => [...x].sort().join('|')), A.spider.map((x) => x.join('|')))
  checkOrder('similar memory', (await engine.similarMemory(ctx, 'gP1', Float32Array.from([1, 0.1, 0, 0]), 2)).map((x) => x.id), A.similarMemory)
  const scene = { place: 'gL1', present: ['gP1'] }
  check('duplicates in the scene', (await engine.duplicates(ctx, Float32Array.from([1, 0, 0, 0]), 10, scene)).map((x) => x.id), A.duplicatesScene)
  await engine.close(ctx)
}
console.log(errors ? `\n${errors} wrong answers` : '\nAll correct.')
process.exit(errors ? 1 : 0)
