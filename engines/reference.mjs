// The reference: the questions on the testimony model, in plain JavaScript.
// Every engine's answers are checked against these.
//
// A character's POV: their active testimonies (from any source, "told"
// included), the entities those testimonies point to, and the traits they
// touch. Of a secret trait a character only knows what their own testimony
// says, so secret traits stay out. The GM sees everything. The truth is the
// "sacred POV": the narrator's canon testimonies and the canon traits.
//
// Every question takes a view: the id of a person, or 'narrator'.

import { cosine } from '../vectors.mjs'

export const NARRATOR = 'narrator'
export const VALUED_TRAITS = ['vital_status', 'current_place', 'condition', 'owner']

export function active(t) {
  return t.author === NARRATOR ? t.truth_status === 'canon' : t.pov_status === 'active'
}

function indexes(ctx) {
  if (ctx.ix) return ctx.ix
  const ix = { about: new Map(), aboutThing: new Map(), touches: new Map(), summarizes: new Map(), traitsOf: new Map(), inside: new Map() }
  const put = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v) }
  for (const a of ctx.edges) {
    if (a.type === 'about') { put(ix.about, a.src, a.dst); put(ix.aboutThing, a.dst, a.src) }
    if (a.type === 'touches') put(ix.touches, a.src, a.dst)
    if (a.type === 'summarizes') put(ix.summarizes, a.src, a.dst)
  }
  for (const c of ctx.C.values()) {
    put(ix.traitsOf, c.entity, c)
    if (c.name === 'part_of' && c.status === 'canon') put(ix.inside, c.value, c.entity)
  }
  return (ctx.ix = ix)
}

// The testimonies of a view: for a PC their active ones, for the GM all the
// active ones (including the narrator's canon ones).
function testimoniesOf(ctx, view) {
  const all = [...ctx.T.values()].filter(active)
  return view === NARRATOR ? all : all.filter((t) => t.author === view)
}

function below(ctx, root) {
  const ix = indexes(ctx)
  const out = []
  const stack = [root]
  while (stack.length) for (const f of ix.inside.get(stack.pop()) ?? []) { out.push(f); stack.push(f) }
  return out
}

export function rank(cand, values, k) {
  const v = cand.map((x) => ({ id: x.id, x: values(x) }))
  const lim = v.length ? v[0].x.map((_, j) => v.reduce(([lo, hi], r) => [Math.min(lo, r.x[j]), Math.max(hi, r.x[j])], [Infinity, -Infinity])) : []
  return v.map((r) => ({
    id: r.id,
    score: r.x.reduce((s, x, j) => s + (lim[j][1] > lim[j][0] ? (x - lim[j][0]) / (lim[j][1] - lim[j][0]) : 0), 0),
  })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, k)
}

const mostSimilar = (cand, vector, k) => cand.map((x) => ({ id: x.id, score: cosine(x.vector, vector) }))
  .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, k)

export default {
  name: 'reference',

  async open() {
    return {}
  },

  async load(ctx, world) {
    ctx.E = new Map(world.entities.map((e) => [e.id, e]))
    ctx.C = new Map(world.traits.map((c) => [c.id, c]))
    ctx.T = new Map(world.testimonies.map((t) => [t.id, t]))
    ctx.edges = world.edges
    ctx.ix = null
  },

  // Q1. What a PC knows.
  async knows(ctx, pov) {
    const ix = indexes(ctx)
    const T1 = testimoniesOf(ctx, pov)
    const E1 = new Set(), C1 = new Set()
    for (const t of T1) {
      for (const e of ix.about.get(t.id) ?? []) E1.add(e)
      for (const c of ix.touches.get(t.id) ?? []) if (ctx.C.get(c)?.visible_to !== 'gm') C1.add(c)
    }
    return { testimonies: T1.map((t) => t.id), entities: [...E1], traits: [...C1] }
  },

  // Q2a. Who a new text refers to: the 10 most similar entities, from the
  // narrator's view. With `scene`, only the scene's place, the places in its
  // zone, the people present and whoever is in those places.
  async duplicates(ctx, vector, k, scene) {
    let cand = [...ctx.E.values()].filter((e) => e.vector)
    if (scene) {
      const zone = ctx.E.get(scene.place)?.parent
      const places = new Set(zone ? below(ctx, zone) : [scene.place])
      const here = new Set([...places, ...scene.present])
      for (const c of ctx.C.values()) if (c.name === 'current_place' && c.status === 'canon' && c.valid_to == null && places.has(c.value)) here.add(c.entity)
      cand = cand.filter((e) => here.has(e.id))
    }
    return mostSimilar(cand, vector, k)
  },

  // Q2b. The similar memory: only within the POV's own stream.
  async similarMemory(ctx, pov, vector, k) {
    return mostSimilar(testimoniesOf(ctx, pov), vector, k)
  },

  // Q3. How many lakes in territory X: for the GM all of them, for a PC the
  // ones they have a testimony about.
  async lakes(ctx, view, territory) {
    const lakes = below(ctx, territory).filter((id) => ctx.E.get(id).subtype === 'lake')
    if (view === NARRATOR) return lakes
    const known = new Set((await this.knows(ctx, view)).entities)
    return lakes.filter((id) => known.has(id))
  },

  // Q4. The pyramid on a place, from P0 to P4.
  async pyramid(ctx, view, place, level) {
    const ix = indexes(ctx)
    const T = testimoniesOf(ctx, view)
    const onPlace = T.filter((t) => (ix.about.get(t.id) ?? []).includes(place))
    // P0: the place and the entities the view connects to it; for the GM
    // also whoever is there now (a trait).
    const E0 = new Set([place])
    for (const t of onPlace) for (const e of ix.about.get(t.id)) E0.add(e)
    if (view === NARRATOR) {
      for (const c of ctx.C.values()) if (c.name === 'current_place' && c.status === 'canon' && c.valid_to == null && c.value === place) E0.add(c.entity)
    }
    const out = { entities: [...E0], traits: [], testimonies: [] }
    if (level < 1) return out
    // P1: the current canon traits; for a PC only the ones they touch, and
    // not secret ones.
    const touches = view === NARRATOR ? null : new Set(T.flatMap((t) => ix.touches.get(t.id) ?? []))
    for (const e of E0) {
      for (const c of ix.traitsOf.get(e) ?? []) {
        if (c.status !== 'canon' || c.valid_to != null) continue
        if (touches && (!touches.has(c.id) || c.visible_to === 'gm')) continue
        out.traits.push(c.id)
      }
    }
    if (level < 2) return out
    // P2: the important testimonies about the place; P3: all of them.
    out.testimonies = onPlace.filter((t) => level >= 3 || t.importance >= 7).map((t) => t.id)
    if (level < 4) return out
    // P4: the originals behind the summaries, and the relations about the people in P0.
    const withdrawn = new Set()
    for (const id of out.testimonies) for (const o of ix.summarizes.get(id) ?? []) withdrawn.add(o)
    const people = new Set(out.entities.filter((e) => ctx.E.get(e).type === 'person'))
    const relations = T.filter((t) => t.kind === 'relation' && (ix.about.get(t.id) ?? []).some((e) => people.has(e))).map((t) => t.id)
    out.testimonies = [...new Set([...out.testimonies, ...withdrawn, ...relations])]
    return out
  },

  // Q5. "How many people are angry with So-and-so": the package to hand to
  // the model. For the GM the 3 most important and most recent testimonies
  // of each author about them; for a PC their own ones about them that also
  // involve another person.
  async aboutSomeone(ctx, view, someone) {
    const ix = indexes(ctx)
    const about = testimoniesOf(ctx, view).filter((t) => (ix.about.get(t.id) ?? []).includes(someone))
    if (view !== NARRATOR) {
      return about.filter((t) => ix.about.get(t.id).some((e) => e !== someone && ctx.E.get(e)?.type === 'person')).map((t) => t.id)
    }
    const byAuthor = Map.groupBy(about, (t) => t.author)
    return [...byAuthor.values()].flatMap((list) => list.sort((a, b) => b.importance - a.importance || b.session - a.session
      || a.id.localeCompare(b.id)).slice(0, 3)).map((t) => t.id)
  },

  // Q6. The dial: the character's n active testimonies, ranked by
  // importance and recency with equal weights, with their entities.
  async dial(ctx, pov, n) {
    const ix = indexes(ctx)
    return rank(testimoniesOf(ctx, pov), (t) => [t.importance, t.session], n)
      .map((x) => ({ ...x, entities: ix.about.get(x.id) ?? [] }))
  },

  // Q7. The spider: contradictions inside the sacred POV, i.e. between canon
  // traits and the narrator's canon testimonies that carry a value, on the
  // same entity. Witnesses against each other, or against the narrator,
  // stay out.
  async spider(ctx) {
    const ix = indexes(ctx)
    const claims = []
    for (const c of ctx.C.values()) {
      if (c.status === 'canon' && VALUED_TRAITS.includes(c.name)) claims.push({ id: c.id, e: c.entity, n: c.name, v: c.value, from: c.valid_from, to: c.valid_to })
    }
    for (const t of ctx.T.values()) {
      if (t.author === NARRATOR && t.truth_status === 'canon' && t.attribute) {
        claims.push({ id: t.id, e: (ix.about.get(t.id) ?? [])[0], n: t.attribute, v: t.value, from: t.valid_from, to: t.valid_to })
      }
    }
    const END = Number.MAX_SAFE_INTEGER
    const pairs = []
    for (const group of Map.groupBy(claims, (x) => `${x.e}|${x.n}`).values()) {
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const a = group[i], b = group[j]
          if (a.v !== b.v && a.from < (b.to ?? END) && b.from < (a.to ?? END)) pairs.push([a.id, b.id].sort())
        }
      }
    }
    return pairs
  },

  // Q8. The GM's lore archive: the 10 most similar among the narrator's
  // canon testimonies.
  async archive(ctx, vector, k) {
    return mostSimilar([...ctx.T.values()].filter((t) => t.author === NARRATOR && t.truth_status === 'canon'), vector, k)
  },

  async close() {},
}
