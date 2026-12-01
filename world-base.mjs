// The base world: a fine-grained, seeded, synthetic campaign. Round 5
// (world.mjs) starts from this world and reshapes it into the testimony
// model.
// - Every thing in the world is a cluster: an anchor plus its items, as many
//   as its resolution calls for (a handful for an extra, thousands for what
//   the player characters keep coming back to).
// - Every item in a cluster has a "part_of" edge to its anchor, and distance
//   is counted in things, not in edges.
// - Facts seen by few people have visible_to = 'present': whoever has an
//   interaction tied to them can see them (inferred from who was there); the
//   GM sees everything.
// - Every session adds hundreds of items, mostly to the busy things; every 5
//   sessions the GM prepares an adventure.
//
// No AI calls: the same seed gives the same world. Texts are short because
// embedding models charge per token.

import { prng, makeSpace, THEMES } from './vectors.mjs'

export const PC_NAMES = ['Leo', 'Ada', 'Bruno', 'Clara', 'Dario']
const FIRST_NAMES = ['Marta', 'Ettore', 'Lucia', 'Ottavio', 'Nora', 'Silvio', 'Irene', 'Gaspare', 'Teresa', 'Ugo', 'Bice', 'Raoul',
  'Elvira', 'Fausto', 'Greta', 'Livio', 'Matilde', 'Pietro', 'Rosa', 'Tullio', 'Vera', 'Aldo', 'Celeste', 'Enea', 'Furio',
  'Ida', 'Lando', 'Mirta', 'Nino', 'Olga']
const SURNAMES = ['Ferri', 'Galli', 'Moretti', 'Serra', 'Bassi', 'Conti', 'Rizzo', 'Fabbri', 'Marini', 'Testa', 'Valli',
  'Neri', 'Orlandi', 'Pace', 'Russo', 'Sala', 'Bruni', 'Caputo', 'Donati', 'Gentile', 'Lombardi', 'Mancini', 'Ricci',
  'Sartori', 'Vitale', 'Zanetti', 'Barbieri', 'Costa', 'Ferrara', 'Greco', 'Leone', 'Monti', 'Parisi', 'Rossetti', 'Silvestri',
  'Tosi', 'Villa', 'Bellini', 'Colombo', 'De Santis']
// The world is set on the Tuscan coast: place names stay Italian, and each
// one carries its kind in English.
const PLACES = [['Lago', 'lake'], ['Molo', 'pier'], ['Darsena', 'dock'], ['Magazzino', 'warehouse'], ['Cripta', 'crypt'],
  ['Teatro', 'theater'], ['Locanda', 'inn'], ['Archivio', 'archive'], ['Fonderia', 'foundry'], ['Chiesa', 'church'],
  ['Ospedale', 'hospital'], ['Mercato', 'market'], ['Faro', 'lighthouse'], ['Villa', 'villa'], ['Cantiere', 'shipyard'],
  ['Biblioteca', 'library'], ['Bosco', 'woods'], ['Cava', 'quarry'], ['Mulino', 'mill'], ['Stazione', 'station']]
const ADJECTIVES = ['Nero', 'Vecchio', 'Alto', 'Grande', 'Nuovo', 'Rosso', 'Muto', 'Freddo', 'Storto', 'Lungo', 'Basso', 'Chiuso']
const OBJECTS = ['key', 'diary', 'pistol', 'locket', 'map', 'letter', 'ring', 'ledger', 'photograph', 'compass',
  'lantern', 'knife', 'watch', 'painting', 'statuette']
const LOOKS = {
  place: ['the shore is muddy', 'there is fog in the morning', 'a door has been bricked up', 'it smells of tar', 'the floor gives way',
    'you can hear bells', 'a window is broken', 'there is a stray dog', 'the walls are damp', 'a staircase goes down',
    'someone wrote on the wall', 'the light never reaches it', 'there is a sunken boat', 'the water is black', 'a hollow tree'],
  npc: ['has a scar', 'speaks softly', 'drinks too much', 'owes money', 'is afraid of the dark', 'wears a ring',
    'limps', 'lies a lot', 'prays at night', 'smokes a pipe', 'has a brother far away', 'hates the harbor'],
  object: ['is scratched', 'has an engraving', 'is heavy', 'smells of smoke', 'has been repaired', 'has a false bottom'],
  group: ['meets at night', 'is in debt', 'is hunting a traitor', 'runs the harbor', 'has a new boss'],
  pc: ['has a recurring nightmare', 'keeps a diary', 'has an old debt', 'is looking for a sister'],
  adventure: ['a clue leads here', 'someone is hiding here', 'something is going to happen here'],
}
// When or how: keeps texts different from each other, as in a real world.
const WHEN = ['at night', 'at dawn', 'in winter', 'after the rain', 'at noon', 'in the wind', 'in silence',
  'from far away', 'up close', 'for a moment', 'again', 'for the first time', 'at sunset', 'with a fever', 'in a hurry']
const ACTIONS = ['examines', 'talks to the people at', 'looks for something at', 'waits at', 'runs from', 'goes back to', 'sketches',
  'hears voices at', 'digs at', 'photographs']
const RELATIONS = ['knows', 'hates', 'protects', 'works for', 'is related to', 'owes money to']
const CONDITIONS = ['intact', 'flooded', 'burned', 'closed', 'abandoned']
// One new text per theme, for the questions of the base world.
const PHRASES = {
  port: 'A ship with no flag docks at night.', smuggling: 'Crates unloaded in secret.',
  cult: 'Chanting in an unknown language.', family: 'An old family quarrel.', money: 'An unpaid debt.',
  politics: 'A law that makes the harbor angry.', illness: 'A strange fever in town.', sea: 'The sea gives back a body.',
  church: 'The priest is hiding a register.', factory: 'An accident at the foundry.', theater: 'A scream from the stage.',
  war: 'A veteran tells of a battle.', love: 'A love letter sent to the wrong person.', betrayal: 'Someone is selling secrets.',
  dreams: 'Three people have the same dream.', archive: 'A file goes missing.',
}
const SESSIONS = 100
const TODAY = 3650

export function generateBaseWorld({ seed = 11, dim = 512, sessions = SESSIONS, perSession = 800, scale = 1 } = {}) {
  const rnd = prng(seed)
  const vector = makeSpace(dim, rnd)
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  const between = (a, b) => a + Math.floor(rnd() * (b - a + 1))
  const chance = (p) => rnd() < p
  const some = (arr, k) => {
    const out = new Set()
    while (out.size < Math.min(k, arr.length)) out.add(arr[Math.floor(rnd() * arr.length)])
    return [...out]
  }

  const items = []
  const roles = []
  const byId = new Map()
  const themesOf = new Map()
  const cluster = new Map() // anchor → [members]
  const scenes = [] // for world.mjs: where, who was there, which items (from/to indexes)

  const recorded = (session) => new Date(Date.UTC(2026, 0, 5) + session * 7 * 864e5 + items.length * 100).toISOString()
  function item(genus, content, themes, core = {}) {
    const id = 'g' + String(items.length + 1).padStart(7, '0')
    const session = core.session ?? 0
    const m = {
      id,
      genus,
      owner: core.owner ?? 'world',
      visible_to: core.visible_to ?? 'everyone',
      created_by: core.created_by ?? 'genesis',
      created_at: recorded(session),
      status: core.status ?? 'canon',
      content: { ...content, session, importance: content.importance ?? between(1, 10) },
      vector: Float32Array.from(vector(themes)),
    }
    items.push(m)
    byId.set(id, m)
    themesOf.set(id, themes)
    return id
  }
  const link = (src, dst, role) => roles.push({ src, dst, role })
  function inCluster(id, anchorId) {
    link(id, anchorId, 'part_of')
    cluster.get(anchorId).push(id)
  }
  function anchor(genus, type, name, themes, core = {}, extra = {}) {
    const id = item(genus, { type, name, text: `${name}.`, ...extra }, themes, core)
    cluster.set(id, [])
    return id
  }
  const nameOf = (id) => byId.get(id).content.name ?? byId.get(id).content.text
  const themeOf = (id) => themesOf.get(id)[0]
  const typeOf = (id) => byId.get(id).content.type

  // ── The things: one anchor each ──────────────────────────────────────────

  const pcs = PC_NAMES.map((n) => anchor('anchor', 'pc', n, some(THEMES, 2), { created_by: 'activation' }))
  for (const p of pcs) byId.get(p).content.birth = { ambition: between(1, 10), fears: pick(THEMES), ties: between(1, 10) }
  const groups = Array.from({ length: 40 * scale }, (_, i) =>
    anchor('anchor', 'group', `the ${SURNAMES[i % SURNAMES.length]} ${['League', 'Guild', 'Brotherhood', 'Family'][i % 4]}`, some(THEMES, 2)))
  const npcs = Array.from({ length: 1200 * scale }, (_, i) =>
    anchor('anchor', 'npc', `${FIRST_NAMES[i % FIRST_NAMES.length]} ${SURNAMES[Math.floor(i / FIRST_NAMES.length) % SURNAMES.length]}`, some(THEMES, 2),
      { visible_to: chance(0.05) ? 'gm' : 'everyone' }))
  const places = Array.from({ length: 1200 * scale }, (_, i) => {
    const [place, kind] = PLACES[i % PLACES.length]
    return anchor('fact', 'place', `${place} ${ADJECTIVES[Math.floor(i / PLACES.length) % ADJECTIVES.length]} ${Math.floor(i / 240) + 1}`,
      some(THEMES, 2), {}, { kind })
  })
  const objects = Array.from({ length: 600 * scale }, (_, i) =>
    anchor('fact', 'object', `${OBJECTS[i % OBJECTS.length]} no. ${i + 1}`, some(THEMES, 1)))
  const allThings = [...pcs, ...groups, ...npcs, ...places, ...objects]
  const characters = [...pcs, ...npcs]

  // Starting resolution: almost all extras, a few central things. The things
  // the player characters keep visiting are the high-resolution ones.
  const howManyBusy = (n) => Math.max(2, Math.round(n * scale))
  const busy = new Set([...some(places, howManyBusy(90)), ...some(npcs, howManyBusy(70)),
    ...some(objects, howManyBusy(20)), ...some(groups, howManyBusy(10)), ...pcs])
  function clusterSize(c) {
    if (pcs.includes(c)) return between(300, 600)
    if (busy.has(c)) return chance(0.25) ? between(800, 2000) : between(150, 600)
    return chance(0.17) ? between(20, 150) : between(2, 12)
  }

  function detail(c, core = {}) {
    const t = typeOf(c)
    const d = item('fact', { type: 'detail', text: `${nameOf(c)}: ${pick(LOOKS[t] ?? LOOKS.place)}, ${pick(WHEN)}.` },
      [themeOf(c), pick(THEMES)], core)
    inCluster(d, c)
    // One detail in eight touches another thing: a bridge between clusters.
    if (chance(0.12)) link(d, pick(chance(0.5) ? characters : places), 'touches')
    return d
  }

  // ── Genesis and the past: the starting clusters ──────────────────────────

  for (const c of allThings) {
    const n = clusterSize(c)
    for (let i = 0; i < n; i++) detail(c, { visible_to: chance(0.05) ? 'gm' : 'everyone' })
  }

  // Relations between things: the relation belongs to both clusters.
  function relation(a, b, core = {}) {
    const r = item('relation', { type: 'relation', text: `${nameOf(a)} ${pick(RELATIONS)} ${nameOf(b)}.` },
      [themeOf(a), themeOf(b)], core)
    inCluster(r, a)
    inCluster(r, b)
    return r
  }
  for (const p of npcs) {
    for (let i = 0; i < (busy.has(p) ? 8 : 1); i++) relation(p, pick(chance(0.2) ? groups : characters))
    if (chance(0.5)) relation(p, pick(places))
  }
  for (const p of pcs) for (const c of some([...busy].filter((x) => !pcs.includes(x)), 25)) relation(p, c)

  // Facts about a subject with in-world time, for the spider.
  const histories = []
  function attribute(c, att, value, from, to, core = {}) {
    const f = item('fact', {
      type: 'attribute', attribute: att, value, valid_from: from, valid_to: to,
      text: `${nameOf(c)}: ${att} ${byId.has(value) ? nameOf(value) : value}.`,
    }, [themeOf(c)], core)
    inCluster(f, c)
    return f
  }
  function history(c, att, values) {
    const cuts = [...new Set(values.slice(1).map(() => between(1, TODAY - 1)))].sort((x, y) => x - y)
    const vs = values.slice(0, cuts.length + 1)
    histories.push({ c, att, facts: vs.map((v, i) => {
      const from = i === 0 ? 0 : cuts[i - 1]
      const to = i === vs.length - 1 ? null : cuts[i]
      return { id: attribute(c, att, v, from, to), from, to, value: v }
    }) })
  }
  for (const p of npcs) {
    history(p, 'vital_status', chance(0.1) ? ['alive', 'dead'] : ['alive'])
    history(p, 'current_place', some(places, between(1, 3)))
  }
  for (const l of places) history(l, 'condition', chance(0.3) ? ['intact', pick(CONDITIONS.slice(1))] : ['intact'])
  for (const o of objects) history(o, 'owner', some(characters, between(1, 2)))

  // The player characters' backstory memories: details of the things they visit.
  function memory(p, on, c, core = {}) {
    const r = item('memory', { type: 'memory', text: `${nameOf(p)} remembers: ${byId.get(on).content.text}` },
      [themeOf(on), themeOf(p)], { owner: p, visible_to: 'owner', created_by: 'pov', ...core })
    link(r, p, 'remembered_by')
    link(r, on, 'on')
    inCluster(r, c)
    return r
  }
  const pcThings = [...busy].filter((x) => !pcs.includes(x))
  for (const p of pcs) {
    for (let i = 0; i < 150; i++) {
      const c = pick(pcThings)
      if (cluster.get(c).length) memory(p, pick(cluster.get(c)), c)
    }
  }

  // ── Sessions: scenes, interactions, new details, memories ────────────────

  // Where the game is played: almost always the busy places, sometimes a new one.
  const playedAt = [...busy].filter((x) => typeOf(x) === 'place')
  function scene(s, perScene) {
    const c = chance(0.85) ? pick(playedAt) : pick(places)
    const present = [...some(pcs, between(3, 5)), ...some(chance(0.7) ? [...busy].filter((x) => typeOf(x) === 'npc') : npcs, between(1, 3))]
    const atTheTable = s > sessions - 2
    const core = { session: s, created_by: chance(0.6) ? 'table' : 'gm', status: atTheTable ? 'proposed' : 'canon' }
    // The scene is recorded without touching the random generator (for
    // world.mjs): the world stays identical.
    const sc = { session: s, place: c, present, created_by: core.created_by, from: items.length }
    scenes.push(sc)
    let done = 0
    while (done < perScene) {
      const who = pick(present)
      const r = rnd()
      if (r < 0.35) {
        // An interaction with a detail already in the cluster.
        const members = cluster.get(c)
        const on = members.length ? pick(members) : null
        const i = item('fact', { type: 'interaction', text: `${nameOf(who)} ${pick(ACTIONS)} ${nameOf(c)} ${pick(WHEN)}.` },
          [themeOf(c), themeOf(who)], { ...core, visible_to: chance(0.3) ? 'present' : 'everyone' })
        inCluster(i, c)
        link(i, who, 'participant')
        if (on) link(i, on, 'on')
        if (chance(0.15)) link(i, pick(characters), 'touches')
        done++
      } else if (r < 0.6) {
        // A new detail, born at the table, seen by everyone.
        detail(c, core)
        done++
      } else if (r < 0.75) {
        // A true fact seen by one person only: whoever has the interaction sees it.
        const d = detail(c, { ...core, visible_to: 'present' })
        const i = item('fact', { type: 'interaction', text: `${nameOf(who)} notices something at ${nameOf(c)} ${pick(WHEN)}.` },
          [themeOf(c), themeOf(who)], { ...core, visible_to: 'present' })
        inCluster(i, c)
        link(i, who, 'participant')
        link(i, d, 'on')
        done += 2
      } else if (pcs.includes(who)) {
        // The player character remembers something from the scene.
        const members = cluster.get(c)
        if (members.length) memory(who, pick(members), c, { session: s })
        done++
      } else {
        // An NPC remembers.
        const members = cluster.get(c)
        if (members.length) memory(who, pick(members), c, { session: s })
        done++
      }
    }
    // Sometimes a scene brings a new extra into play.
    if (chance(0.3)) {
      const newcomer = anchor('anchor', 'npc', `${pick(FIRST_NAMES)} ${pick(SURNAMES)} (s.${s})`, [themeOf(c), pick(THEMES)], core)
      characters.push(newcomer)
      for (let k = 0; k < between(2, 8); k++) detail(newcomer, core)
      relation(newcomer, c, core)
    }
    sc.to = items.length
  }

  // The GM's adventures: an anchor that stays outside the world, and canon
  // items that only the GM sees until they come into play. The GM's research
  // creates new things.
  const adventures = []
  function adventure(s) {
    const a = anchor('anchor', 'adventure', `Adventure ${adventures.length + 1}`, some(THEMES, 2),
      { session: s, created_by: 'gm', visible_to: 'gm' })
    adventures.push(a)
    const entered = s <= sessions / 2
    const core = { session: s, created_by: 'gm', visible_to: entered ? 'everyone' : 'gm' }
    const n = between(200, 500)
    for (let k = 0; k < n; k++) {
      if (chance(0.15)) {
        // The GM's research: "how many bars are there? what are they called?" becomes lore.
        const [place, kind] = pick(PLACES)
        const created = anchor('fact', 'place', `${place} ${pick(SURNAMES)} (adv. ${adventures.length})`, [themeOf(a)], core, { kind })
        link(created, a, 'adventure')
        const d = detail(created, core)
        link(d, a, 'adventure')
        k++
      } else {
        const c = chance(0.6) ? pick(playedAt) : pick(allThings)
        const d = detail(c, core)
        link(d, a, 'adventure')
      }
    }
  }

  for (let s = 1; s <= sessions; s++) {
    const sceneCount = between(6, 10)
    for (let k = 0; k < sceneCount; k++) scene(s, Math.round(perSession / sceneCount))
    if (s % 5 === 0) adventure(s)
  }

  // Planted contradictions.
  const planted = { contradictions: [], resolved: [], proposed: [], duplicates: [] }
  const otherValue = (h, v) => {
    const domain = h.att === 'vital_status' ? ['alive', 'dead', 'missing'] : h.att === 'condition' ? CONDITIONS
      : h.att === 'current_place' ? places : characters
    let x = pick(domain)
    while (x === v) x = pick(domain)
    return x
  }
  function plant(list, core, sameValue = false) {
    for (;;) {
      const h = pick(histories)
      const f = pick(h.facts)
      const end = f.to ?? TODAY + sessions
      if (end - f.from < 2) continue
      const from = between(f.from, end - 2)
      const to = between(from + 1, end)
      const c = attribute(h.c, h.att, sameValue ? f.value : otherValue(h, f.value), from, to,
        { created_by: 'table', session: between(1, sessions), ...core })
      if (core.status === 'invalidated') byId.get(c).content.reason = `contradicts ${f.id}`
      list.push([f.id, c].sort())
      return
    }
  }
  for (let i = 0; i < 300; i++) plant(planted.contradictions, { status: 'canon' })
  for (let i = 0; i < 100; i++) plant(planted.resolved, { status: 'invalidated' })
  for (let i = 0; i < 60; i++) plant(planted.proposed, { status: 'proposed' })
  for (let i = 0; i < 60; i++) plant(planted.duplicates, { status: 'canon' }, true)

  // ── The session to write: ~500 new items, all proposed ───────────────────

  const oldCount = items.length
  const oldRoles = roles.length
  const s = sessions + 1
  for (let k = 0; k < 6; k++) scene(s, 84)
  const fresh = items.splice(oldCount)
  const freshRoles = roles.splice(oldRoles)
  for (const m of fresh) { m.status = 'proposed'; m.created_by = 'table' }
  // At the end of the session the GM confirms the proposals and invalidates a few.
  const toInvalidate = some(items.filter((m) => m.content.type === 'attribute' && m.status === 'canon').map((m) => m.id), 20)

  // ── The base world's questions: for each PC its "lake" and two new texts ─

  const canonIds = new Set(items.map((m) => m.id))
  const canonMembers = (c) => cluster.get(c).filter((id) => canonIds.has(id))
  const questions = pcs.map((p) => {
    // A PC's lake: the biggest place among the ones where it played.
    const theirs = playedAt.map((c) => [c, canonMembers(c).length]).sort((a, b) => b[1] - a[1])
    const lake = theirs[pcs.indexOf(p) % 5][0]
    const theme = themeOf(lake)
    return {
      pov: p, lake,
      lakeText: `${nameOf(lake)}: ${PHRASES[theme]}`, lakeVector: Float32Array.from(vector([theme], [1], 0.5)),
      text: PHRASES[themeOf(p)], vector: Float32Array.from(vector([themeOf(p)], [1], 0.5)),
    }
  })
  const biggest = [...cluster.entries()].map(([c, m]) => [c, m.length]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c)

  return {
    params: { seed, dim, sessions, perSession, scale },
    items, roles, pcs, questions, biggest, adventures, scenes, oldCount,
    newSession: { items: fresh, roles: freshRoles, toInvalidate },
    planted,
  }
}
