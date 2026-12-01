// The round 5 world: the testimony model. It starts from the fine-grained
// base world of world-base.mjs, unchanged, and reshapes it with its own
// random generator and a different seed:
// - entities: people, places, objects, plus territories and zones; no
//   groups; adventures move out of the world and become tools;
// - traits: separate rows with versions, owned by the narrator, including
//   the part_of between places;
// - testimonies: each one has an author, who is either an entity or the
//   narrator, a source, an active/withdrawn status with a reason, and the
//   session and scene as technical data;
// - "I was there" presence, "told by" memories, confirmations (a narrator
//   testimony that points back to the original), and summaries;
// - the edges: about (to entities), touches (to a trait), on (to another
//   testimony), told_by, summarizes, refers_to.
// The proportions (how many genesis details become traits, how many "told"
// sources, the summary thresholds) are choices of the benchmark.

import { prng } from './vectors.mjs'
import { generateBaseWorld } from './world-base.mjs'

export const NARRATOR = 'narrator'

export function generateWorld({ small = false, seed = 55 } = {}) {
  const g = small ? generateBaseWorld({ scale: 0.05, sessions: 10, perSession: 200 }) : generateBaseWorld()
  const rnd = prng(seed)
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  const chance = (p) => rnd() < p
  const S = g.params.sessions

  const byId = new Map(g.items.map((m) => [m.id, m]))
  for (const m of g.newSession.items) byId.set(m.id, m)
  const outgoing = new Map()
  for (const r of [...g.roles, ...g.newSession.roles]) {
    if (!outgoing.has(r.src)) outgoing.set(r.src, [])
    outgoing.get(r.src).push(r)
  }
  const edgesOf = (id, role) => (outgoing.get(id) ?? []).filter((r) => r.role === role).map((r) => r.dst)
  const baseName = (id) => byId.get(id).content.name ?? byId.get(id).content.text

  // The scene of every item born during play.
  const sceneOf = new Map()
  g.scenes.forEach((sc, i) => {
    for (let k = sc.from; k < sc.to; k++) {
      const m = k < g.oldCount ? g.items[k] : g.newSession.items[k - g.oldCount]
      if (m) sceneOf.set(m.id, i)
    }
  })

  const out = { entities: [], traits: [], testimonies: [], edges: [], tools: [], toolLinks: [] }
  const fresh = { entities: [], traits: [], testimonies: [], edges: [] }
  const entity = new Map() // id → entity
  const nameOf = (id) => (id === NARRATOR ? 'The narrator' : entity.get(id)?.name ?? baseName(id))
  let nT = 0
  let nC = 0
  const tId = () => 't' + String(++nT).padStart(7, '0')
  const cId = () => 'c' + String(++nC).padStart(7, '0')
  const when = (session) => new Date(Date.UTC(2026, 0, 5) + session * 7 * 864e5).toISOString()
  const where = (session) => (session > S ? fresh : out)

  // ── Entities ─────────────────────────────────────────────────────────────

  const TERRITORIES = 5
  for (let t = 1; t <= TERRITORIES; t++) {
    const id = `z${t}`
    entity.set(id, { id, type: 'territory', subtype: null, name: `Territory ${t}`, truth_status: 'canon', visible_to: 'everyone',
      created_by: 'genesis', session: 0, path: id })
    for (const z of ['a', 'b', 'c', 'd']) {
      const zid = `z${t}${z}`
      entity.set(zid, { id: zid, type: 'zone', subtype: null, name: `Zone ${t}${z.toUpperCase()}`, truth_status: 'canon',
        visible_to: 'everyone', created_by: 'genesis', session: 0, path: `${id}.${zid}`, parent: id })
    }
  }
  const adventures = new Set(g.adventures)
  let placeN = 0
  for (const m of [...g.items, ...g.newSession.items]) {
    const type = m.content.type
    const base = { id: m.id, name: m.content.name, truth_status: m.status === 'invalidated' ? 'canon' : m.status, visible_to: m.visible_to === 'gm' ? 'gm' : 'everyone',
      created_by: m.created_by, session: m.content.session }
    if (type === 'pc' || type === 'npc') entity.set(m.id, { ...base, type: 'person', subtype: type, pc: type === 'pc', truth_status: type === 'pc' ? 'canon' : base.truth_status })
    else if (type === 'object') entity.set(m.id, { ...base, type: 'object', subtype: m.content.name.split(' ')[0] })
    else if (type === 'place') {
      // The territory from the district number in the name; the zone from the order.
      const n = Number(m.content.name.match(/ (\d+)$/)?.[1]) || 1 + Math.floor(rnd() * TERRITORIES)
      const zone = `z${Math.min(n, TERRITORIES)}${'abcd'[placeN++ % 4]}`
      entity.set(m.id, { ...base, type: 'place', subtype: m.content.kind, parent: zone,
        path: `${entity.get(zone).path}.${m.id}` })
    }
  }
  for (const e of entity.values()) {
    e.created_at = when(e.session ?? 0)
    ;(e.session > S ? fresh : out).entities.push(e)
  }
  const people = [...entity.values()].filter((e) => e.type === 'person')
  const pcs = g.pcs

  // The part_of between places is a narrator trait.
  for (const e of entity.values()) {
    if (!e.parent) continue
    where(e.session).traits.push({ id: cId(), entity: e.id, name: 'part_of', value: e.parent, valid_from: 0, valid_to: null,
      status: 'canon', visible_to: 'everyone', session: e.session ?? 0, version: 1, replaces: null })
  }

  // ── Traits from the attributes, with versions ────────────────────────────

  const traitOf = new Map() // id of the source item → id of the trait
  const perEntity = new Map()
  for (const m of g.items) {
    if (m.content.type !== 'attribute') continue
    const e = edgesOf(m.id, 'part_of')[0]
    if (!entity.has(e)) continue
    const k = `${e}|${m.content.attribute}`
    if (!perEntity.has(k)) perEntity.set(k, [])
    perEntity.get(k).push(m)
  }
  for (const list of perEntity.values()) {
    list.sort((a, b) => a.content.valid_from - b.content.valid_from || a.id.localeCompare(b.id))
    let previous = null
    list.forEach((m, i) => {
      const c = {
        id: cId(), entity: edgesOf(m.id, 'part_of')[0], name: m.content.attribute, value: m.content.value,
        valid_from: m.content.valid_from, valid_to: m.content.valid_to, status: m.status, visible_to: m.visible_to === 'gm' ? 'gm' : 'everyone',
        session: m.content.session, version: i + 1, replaces: previous, reason: m.content.reason ?? null,
      }
      out.traits.push(c)
      traitOf.set(m.id, c.id)
      previous = c.id
    })
  }

  // ── Testimonies ──────────────────────────────────────────────────────────

  const testimonyOf = new Map() // id of the source item → id of the testimony
  const perThing = new Map() // entity → [testimonies], for "told by"
  function testimony(t, about, session) {
    const x = {
      id: tId(), author: t.author, source: t.source, kind: t.kind, text: t.text,
      pov_status: t.author === NARRATOR ? null : 'active', reason: null,
      truth_status: t.author === NARRATOR ? (t.truth_status ?? 'canon') : null,
      visible_to: t.visible_to ?? 'everyone', created_by: t.created_by ?? 'table', created_at: when(session), session,
      scene: t.scene ?? null, importance: t.importance ?? 5,
      attribute: t.attribute ?? null, value: t.value ?? null, valid_from: t.valid_from ?? null, valid_to: t.valid_to ?? null,
    }
    const d = where(session)
    d.testimonies.push(x)
    for (const e of new Set(about)) {
      if (!entity.has(e)) continue
      d.edges.push({ src: x.id, dst: e, type: 'about' })
      if (!perThing.has(e)) perThing.set(e, [])
      perThing.get(e).push(x)
    }
    return x
  }
  const edge = (session, src, dst, type) => where(session).edges.push({ src, dst, type })

  // Genesis details: three in ten become traits of the entity, the others
  // narrator testimonies.
  const noticed = new Map() // detail seen by one person → the interaction that notices it
  for (const m of [...g.items, ...g.newSession.items]) {
    if (m.content.type === 'interaction' && m.visible_to === 'present' && m.content.text.includes(' notices something at ')) {
      noticed.set(edgesOf(m.id, 'on')[0], m)
    }
  }
  const sessionOf = (m) => m.content.session
  for (const m of [...g.items, ...g.newSession.items]) {
    if (m.content.type !== 'detail') continue
    const thing = edgesOf(m.id, 'part_of')[0]
    if (!entity.has(thing)) continue // details of groups are dropped
    const others = edgesOf(m.id, 'touches').filter((x) => entity.has(x))
    const adv = edgesOf(m.id, 'adventure').find((x) => adventures.has(x))
    const s = sessionOf(m)
    if (s === 0 && !adv && chance(0.3)) {
      const c = { id: cId(), entity: thing, name: 'appearance', value: m.content.text, valid_from: 0, valid_to: null, status: 'canon',
        visible_to: m.visible_to === 'gm' ? 'gm' : 'everyone', session: 0, version: 1, replaces: null }
      out.traits.push(c)
      traitOf.set(m.id, c.id)
      continue
    }
    if (noticed.has(m.id)) continue // becomes the testimony of whoever noticed it, below
    const sc = sceneOf.get(m.id)
    const fromTheTable = sc != null && g.scenes[sc].created_by === 'table'
    if (fromTheTable) {
      // Said at the table: the testimony of one of the people present.
      const author = pick(g.scenes[sc].present.filter((p) => entity.has(p)))
      const t = testimony({ author, source: 'seen', kind: 'description', text: m.content.text, scene: sc, importance: m.content.importance },
        [thing, ...others], s)
      testimonyOf.set(m.id, t.id)
      // The GM's confirmation: a narrator testimony that refers back to the
      // original. In the last two sessions it is still a proposal.
      if (chance(0.5)) {
        const n = testimony({ author: NARRATOR, source: 'confirmed', kind: 'confirmation', text: m.content.text, scene: sc,
          created_by: 'gm', truth_status: s > S - 2 ? 'proposed' : 'canon', importance: m.content.importance }, [thing, ...others], s)
        edge(s, n.id, t.id, 'refers_to')
      }
    } else {
      const t = testimony({ author: NARRATOR, source: s === 0 ? 'genesis' : 'gm', kind: 'description', text: m.content.text,
        visible_to: m.visible_to === 'gm' ? 'gm' : 'everyone', created_by: m.created_by, scene: sc ?? null, importance: m.content.importance },
      [thing, ...others], s)
      testimonyOf.set(m.id, t.id)
      if (adv) out.toolLinks.push({ tool: adv, testimony: t.id })
    }
  }

  // Relations between entities: half by the narrator, half by one of the two.
  for (const m of g.items) {
    if (m.content.type !== 'relation') continue
    const members = edgesOf(m.id, 'part_of').filter((x) => entity.has(x))
    if (members.length < 2) continue // the ones with a group are dropped
    const person = members.find((x) => entity.get(x).type === 'person')
    const byNarrator = !person || chance(0.5)
    const t = testimony({ author: byNarrator ? NARRATOR : person, source: byNarrator ? 'genesis' : 'seen', kind: 'relation',
      text: m.content.text, created_by: m.created_by, importance: m.content.importance, truth_status: m.status === 'proposed' ? 'proposed' : 'canon' },
    members, sessionOf(m))
    testimonyOf.set(m.id, t.id)
  }

  // Interactions: the testimony of whoever acts.
  function target(t, on) {
    if (!on) return
    if (traitOf.has(on)) edge(t.session, t.id, traitOf.get(on), 'touches')
    else if (testimonyOf.has(on)) edge(t.session, t.id, testimonyOf.get(on), 'on')
  }
  const interactions = []
  for (const m of [...g.items, ...g.newSession.items]) {
    if (m.content.type !== 'interaction') continue
    const author = edgesOf(m.id, 'participant')[0]
    if (!entity.has(author)) continue
    const thing = edgesOf(m.id, 'part_of')[0]
    const others = edgesOf(m.id, 'touches').filter((x) => entity.has(x))
    const on = edgesOf(m.id, 'on')[0]
    const sc = sceneOf.get(m.id)
    if (noticed.get(on) === m) {
      // A true fact seen by one person: their testimony says what they noticed.
      const d = byId.get(on)
      const t = testimony({ author, source: 'seen', kind: 'description', text: `${baseName(author)} notices: ${d.content.text}`, scene: sc,
        importance: d.content.importance }, [thing, ...others], sessionOf(m))
      testimonyOf.set(m.id, t.id)
      testimonyOf.set(on, t.id)
      continue
    }
    interactions.push([m, author, thing, others, on, sc])
  }
  for (const [m, author, thing, others, on, sc] of interactions) {
    const t = testimony({ author, source: 'seen', kind: 'event', text: m.content.text, scene: sc, importance: m.content.importance },
      [thing, ...others], sessionOf(m))
    testimonyOf.set(m.id, t.id)
    target(t, on)
  }

  // Memories: testimonies of their author, with a source.
  const memories = []
  for (const m of [...g.items, ...g.newSession.items]) {
    if (m.content.type !== 'memory') continue
    const author = m.owner
    if (!entity.has(author)) continue
    const s = sessionOf(m)
    const r = rnd()
    const source = s === 0 ? 'backstory' : r < 0.75 ? 'seen' : r < 0.85 ? 'told' : r < 0.93 ? 'inferred' : r < 0.97 ? 'confused' : 'implanted'
    memories.push([m, author, source, s])
  }
  for (const [m, author, source0, s] of memories) {
    const thing = edgesOf(m.id, 'part_of')[0]
    let source = source0
    // "Told": points to the testimony of whoever told it.
    let teller = null
    if (source === 'told') {
      const others = (perThing.get(thing) ?? []).filter((x) => x.author !== author && x.author !== NARRATOR && x.session <= s)
      teller = others.length ? pick(others) : null
      if (!teller) source = 'seen'
    }
    const t = testimony({ author, source, kind: 'memory', text: m.content.text, scene: sceneOf.get(m.id) ?? null,
      importance: m.content.importance }, [thing], s)
    testimonyOf.set(m.id, t.id)
    if (teller) edge(s, t.id, teller.id, 'told_by')
    target(t, edgesOf(m.id, 'on')[0])
  }

  // Presence: in every scene, everyone present testifies "I was there".
  g.scenes.forEach((sc, i) => {
    const present = sc.present.filter((p) => entity.has(p))
    for (const p of present) {
      const others = present.filter((x) => x !== p)
      testimony({ author: p, source: 'seen', kind: 'presence', scene: i, importance: 3,
        text: `${nameOf(p)} was at ${nameOf(sc.place)} with ${others.map(nameOf).join(', ')}.` }, [sc.place, ...others], sc.session)
    }
  })

  // Adventures: tools outside the world.
  for (const a of g.adventures) {
    const m = byId.get(a)
    out.tools.push({ id: a, type: 'adventure', name: m.content.name, session: m.content.session, entered: m.content.session <= S / 2 })
  }

  // Contradictions for the spider. To find: the narrator against a trait,
  // and trait against trait (already planted in the base world). NOT to
  // report: a witness against the narrator, and two witnesses against each
  // other.
  const current = out.traits.filter((c) => c.status === 'canon' && c.name !== 'part_of' && c.name !== 'appearance' && c.valid_to == null)
  const otherValue = (c) => {
    const same = out.traits.filter((x) => x.name === c.name && x.value !== c.value)
    return same.length ? pick(same).value : `${c.value} (not)`
  }
  const planted = { narratorAgainst: [], witnessAgainst: [], witnessesBetween: [] }
  for (let i = 0; i < (small ? 20 : 100); i++) {
    const c = pick(current)
    const t = testimony({ author: NARRATOR, source: 'gm', kind: 'description', text: `${nameOf(c.entity)}: ${c.name} is something else.`,
      created_by: 'gm', attribute: c.name, value: otherValue(c), valid_from: c.valid_from + 1, valid_to: null, importance: 6 }, [c.entity], 50)
    planted.narratorAgainst.push([c.id, t.id])
  }
  for (let i = 0; i < (small ? 40 : 200); i++) {
    const c = pick(current)
    const author = pick(people).id
    testimony({ author, source: 'seen', kind: 'description', text: `${nameOf(author)} swears that ${nameOf(c.entity)} is not like that.`,
      attribute: c.name, value: otherValue(c), valid_from: c.valid_from + 1, valid_to: null, importance: 5 }, [c.entity], 40)
    planted.witnessAgainst.push(c.id)
  }
  for (let i = 0; i < (small ? 20 : 100); i++) {
    const c = pick(current)
    const [a, b] = [pick(people).id, pick(people).id]
    for (const [author, value] of [[a, c.value], [b, otherValue(c)]]) {
      testimony({ author, source: 'seen', kind: 'description', text: `${nameOf(author)} talks about ${nameOf(c.entity)}.`,
        attribute: c.name, value, valid_from: 10, valid_to: null, importance: 4 }, [c.entity], 45)
    }
    planted.witnessesBetween.push(c.id)
  }

  // Memories that fade, and summaries: for each PC, old testimonies (before
  // the last 20 sessions) of low importance (up to 4) are summarized per
  // session and entity.
  const aboutOf = new Map()
  for (const a of out.edges) if (a.type === 'about') { if (!aboutOf.has(a.src)) aboutOf.set(a.src, []); aboutOf.get(a.src).push(a.dst) }
  for (const p of pcs) {
    const theirs = out.testimonies.filter((t) => t.author === p)
    for (const t of theirs) if (t.kind === 'memory' && chance(0.02)) { t.pov_status = 'withdrawn'; t.reason = 'faded' }
    const groups = new Map()
    for (const t of theirs) {
      const thing = aboutOf.get(t.id)?.[0]
      if (!thing || t.pov_status !== 'active' || t.session >= S - 20 || t.importance > 4 || t.kind === 'presence') continue
      const k = `${t.session}|${thing}`
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k).push(t)
    }
    for (const [k, list] of groups) {
      if (list.length < 3) continue
      const [s, thing] = k.split('|')
      const r = testimony({ author: p, source: 'inferred', kind: 'summary', importance: Math.max(...list.map((t) => t.importance)),
        text: `${nameOf(p)} briefly remembers ${list.length} things about ${nameOf(thing)}, from session ${s}.` }, [thing], Number(s))
      for (const t of list) {
        t.pov_status = 'withdrawn'
        t.reason = 'summarized'
        out.edges.push({ src: r.id, dst: t.id, type: 'summarizes' })
      }
    }
  }

  // ── Entity descriptions, for duplicates (Q2a) ────────────────────────────

  const traitsOf = new Map()
  for (const c of out.traits) {
    if (!traitsOf.has(c.entity)) traitsOf.set(c.entity, [])
    traitsOf.get(c.entity).push(c)
  }
  for (const e of [...out.entities, ...fresh.entities]) {
    const looks = (traitsOf.get(e.id) ?? []).filter((c) => c.name === 'appearance' && c.visible_to === 'everyone').slice(0, 2)
      .map((c) => c.value.split(': ').slice(1).join(': '))
    e.description = `${e.name}, ${e.subtype ?? e.type}${looks.length ? `: ${looks.join('; ')}` : '.'}`
  }

  // The duplicates to look for: a new text about an entity that already
  // exists, said in other words. The right answer is that entity.
  const withLooks = out.entities.filter((e) => (traitsOf.get(e.id) ?? []).some((c) => c.name === 'appearance' && c.visible_to === 'everyone'))
  const duplicates = Array.from({ length: small ? 20 : 100 }, () => {
    const e = pick(withLooks)
    const look = pick(traitsOf.get(e.id).filter((c) => c.name === 'appearance' && c.visible_to === 'everyone')).value.split(': ')[1]
    const first = e.name.split(' ')[0]
    const text = e.type === 'person' ? `At the table they talk about someone called ${first}: ${look}`
      : e.type === 'place' ? `Back to a place, a ${e.subtype} called ${e.name.split(' ').slice(0, -1).join(' ')}: ${look}`
        : `An object turns up, ${e.name}: ${look}`
    // The scene where it comes up: the entity's place, or where it was present.
    const sc = g.scenes.findIndex((x) => x.place === e.id || x.present.includes(e.id))
    return { text, expected: e.id, scene: sc >= 0 ? sc : null }
  })

  // ── The questions ────────────────────────────────────────────────────────

  const countOf = new Map()
  for (const t of out.testimonies) if (t.author !== NARRATOR) countOf.set(t.author, (countOf.get(t.author) ?? 0) + 1)
  const busyNpcs = [...countOf.entries()].filter(([id]) => !entity.get(id).pc).sort((a, b) => b[1] - a[1]).map(([id]) => id)
  const busyPlaces = [...new Set(g.scenes.map((s) => s.place))].slice(0, 20)
  const lakes = out.entities.filter((e) => e.subtype === 'lake').map((e) => e.id)
  const themes = ['a sunken boat', 'an unpaid debt', 'singing in the night', 'a missing letter', 'a strange fever',
    'an accident at the foundry', 'a family quarrel', 'a hidden register', 'a light on the water', 'a betrayal',
    'a recurring dream', 'a bricked-up door', 'a stray dog', 'the smell of tar', 'an old photograph',
    'a bloody knife', 'morning fog', 'a dark lighthouse', 'a scar', 'a lost ring']
  const questions = {
    pov: [...pcs.slice(0, 2), NARRATOR],
    npc: busyNpcs[0],
    // Q2b: the similar memory, with texts said by whoever is searching.
    memory: themes.map((t) => ({ theme: t, perPov: [...pcs.slice(0, 2), busyNpcs[0]].map((p) => ({ pov: p, text: `${nameOf(p)}: ${t}` })) })),
    // Q8: the GM's lore archive.
    archive: themes.flatMap((t) => [`The narrator: ${t}.`, `What is known about ${t}?`]).slice(0, small ? 10 : 40).map((text) => ({ text })),
    duplicates,
    territories: Array.from({ length: TERRITORIES }, (_, i) => `z${i + 1}`),
    places: [...busyPlaces.slice(0, 10), ...lakes.slice(0, 10)],
    people: busyNpcs.slice(0, 10),
  }

  return {
    params: { seed, sessions: S, small },
    ...out,
    fresh,
    planted: { ...planted, traits: g.planted },
    questions,
    scenes: g.scenes.map((x) => ({ session: x.session, place: x.place, present: x.present })),
    nameOf,
  }
}

// The text a vector is computed from: the content and also the author.
export const testimonyText = (world, t) => `${world.nameOf(t.author)}: ${t.text}`

export function worldStats(m) {
  const count = (arr, f) => arr.reduce((acc, x) => { const k = f(x); acc[k] = (acc[k] ?? 0) + 1; return acc }, {})
  return {
    entities: m.entities.length,
    entitiesByType: count(m.entities, (e) => e.type),
    traits: m.traits.length,
    traitsByName: count(m.traits, (c) => c.name),
    testimonies: m.testimonies.length,
    byKind: count(m.testimonies, (t) => t.kind),
    bySource: count(m.testimonies, (t) => t.source),
    byNarrator: m.testimonies.filter((t) => t.author === NARRATOR).length,
    byPovStatus: count(m.testimonies.filter((t) => t.author !== NARRATOR), (t) => `${t.pov_status}${t.reason ? `/${t.reason}` : ''}`),
    edges: m.edges.length,
    byEdge: count(m.edges, (a) => a.type),
    tools: m.tools.length,
    fresh: { entities: m.fresh.entities.length, testimonies: m.fresh.testimonies.length, edges: m.fresh.edges.length },
  }
}
