// Oxigraph: the RDF family. Every testimony lives in the named graph of its
// author, which is RDF's natural way to express a POV; entities and traits
// live in the narrator's graph. The place tree is walked with SPARQL
// property paths (m:partOf+). Oxigraph has no vectors: vector questions take
// their candidates from SPARQL and rank them in pgvector, in the same
// Postgres as the benchmark (the round5 schema, which must be loaded first).
//
// The server is the oxigraph/oxigraph container (docker-compose.yml), with
// its SPARQL HTTP endpoint.

import { TESTIMONY_INSERT, ENTITY_INSERT, vectorSql } from './postgres.mjs'

const M = 'http://example.org/memory-bench/'
const iri = (type, id) => `<${M}${type}/${encodeURIComponent(id)}>`
const authorIri = (id) => (id === 'narrator' ? `<${M}narrator>` : iri('e', id))
const graph = (author) => `<${M}g/${encodeURIComponent(author)}>`
const lit = (x) => `"${String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
const int = (x) => `"${Math.trunc(x)}"^^<http://www.w3.org/2001/XMLSchema#integer>`
const idOf = (v) => decodeURIComponent(v.value.slice(v.value.lastIndexOf('/') + 1))
const PREFIX = `PREFIX m: <${M}>`
// N-Quads has no `a` shortcut like Turtle and SPARQL.
const TYPE = '<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>'
const EDGES = { about: 'about', touches: 'touches', on: 'on', told_by: 'toldBy', summarizes: 'summarizes', refers_to: 'refersTo' }
const TARGET = { about: 'e', touches: 'c' }

// The active testimonies of a view. For a PC their own graph is enough; for
// the GM every graph is searched. `inner` is what is asked of the testimony
// (the edges live in the author's graph), and it goes in the same GRAPH
// block as the status: Oxigraph doesn't reorder blocks, and with the status
// alone in front it scans every testimony in the world (1.5 s against
// 20-30 ms for the same question).
const ACTIVE = (t, view, inner = '', n = '') => (view === 'narrator'
  ? `GRAPH ?g${n} { ${inner || `${t} a m:Testimony .`} OPTIONAL { ${t} m:povStatus ?sp${n} } OPTIONAL { ${t} m:truthStatus ?sv${n} } }
     FILTER (?sp${n} = "active" || ?sv${n} = "canon")`
  : `GRAPH ${graph(view)} { ${t} m:povStatus "active" . ${inner} }`)

// Vectors of new things go into pgvector: the same rows the Postgres engine
// writes, without edges and traits, which live in Oxigraph.
async function vectorsInto(ctx, testimonies, entities) {
  if (entities.length) {
    await ctx.pg(ENTITY_INSERT, [JSON.stringify(entities.map((e) => ({ ...e, vector: vectorSql(e.vector) })))])
  }
  for (let i = 0; i < testimonies.length; i += 400) {
    await ctx.pg(TESTIMONY_INSERT, [JSON.stringify(testimonies.slice(i, i + 400).map((t) => ({ ...t, vector: vectorSql(t.vector) })))])
  }
}

function quadsOf(world) {
  const q = []
  const N = graph('narrator')
  for (const e of world.entities) {
    const s = iri('e', e.id)
    q.push(`${s} ${TYPE} <${M}Entity> ${N} .`, `${s} <${M}type> ${lit(e.type)} ${N} .`, `${s} <${M}name> ${lit(e.name)} ${N} .`)
    if (e.subtype) q.push(`${s} <${M}subtype> ${lit(e.subtype)} ${N} .`)
    if (e.parent) q.push(`${s} <${M}partOf> ${iri('e', e.parent)} ${N} .`)
  }
  for (const c of world.traits) {
    const s = iri('c', c.id)
    q.push(`${s} ${TYPE} <${M}Trait> ${N} .`, `${s} <${M}of> ${iri('e', c.entity)} ${N} .`, `${s} <${M}name> ${lit(c.name)} ${N} .`,
      `${s} <${M}value> ${lit(c.value)} ${N} .`, `${s} <${M}status> ${lit(c.status)} ${N} .`, `${s} <${M}visibleTo> ${lit(c.visible_to)} ${N} .`,
      `${s} <${M}validFrom> ${int(c.valid_from ?? 0)} ${N} .`)
    if (c.valid_to != null) q.push(`${s} <${M}validTo> ${int(c.valid_to)} ${N} .`)
  }
  const authorOf = new Map(world.testimonies.map((t) => [t.id, t.author]))
  for (const t of world.testimonies) {
    const s = iri('t', t.id)
    const G = graph(t.author)
    q.push(`${s} ${TYPE} <${M}Testimony> ${G} .`, `${s} <${M}author> ${authorIri(t.author)} ${G} .`, `${s} <${M}type> ${lit(t.kind)} ${G} .`,
      `${s} <${M}source> ${lit(t.source)} ${G} .`, `${s} <${M}importance> ${int(t.importance)} ${G} .`, `${s} <${M}session> ${int(t.session)} ${G} .`)
    if (t.pov_status) q.push(`${s} <${M}povStatus> ${lit(t.pov_status)} ${G} .`)
    if (t.truth_status) q.push(`${s} <${M}truthStatus> ${lit(t.truth_status)} ${G} .`)
    if (t.attribute) {
      q.push(`${s} <${M}attribute> ${lit(t.attribute)} ${G} .`, `${s} <${M}value> ${lit(t.value)} ${G} .`, `${s} <${M}validFrom> ${int(t.valid_from ?? 0)} ${G} .`)
      if (t.valid_to != null) q.push(`${s} <${M}validTo> ${int(t.valid_to)} ${G} .`)
    }
  }
  for (const a of world.edges) {
    q.push(`${iri('t', a.src)} <${M}${EDGES[a.type]}> ${iri(TARGET[a.type] ?? 't', a.dst)} ${graph(authorOf.get(a.src) ?? 'narrator')} .`)
  }
  return q
}

export default {
  name: 'oxigraph',
  description: 'Oxigraph 0.5.13 (RDF, SPARQL), one named graph per author; vectors in pgvector',

  async open({ mini } = {}) {
    const base = process.env.BENCH_OXIGRAPH_URL ?? 'http://localhost:56878'
    const sparql = async (query) => {
      const r = await fetch(`${base}/query`, { method: 'POST', headers: { 'Content-Type': 'application/sparql-query', Accept: 'application/sparql-results+json' }, body: `${PREFIX}\n${query}` })
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
      return (await r.json()).results.bindings
    }
    const update = async (u) => {
      const r = await fetch(`${base}/update`, { method: 'POST', headers: { 'Content-Type': 'application/sparql-update' }, body: `${PREFIX}\n${u}` })
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
    }
    const upload = async (nquads) => {
      const r = await fetch(`${base}/store`, { method: 'POST', headers: { 'Content-Type': 'application/n-quads' }, body: nquads })
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
    }
    // The vectors: the round5 schema of the benchmark's Postgres.
    const { default: pg } = await import('pg')
    const pool = new pg.Pool({ connectionString: process.env.BENCH_PG_URL ?? 'postgres://bench@localhost:56432/bench', max: 4,
      options: `-c search_path=${mini ? 'mini' : 'round5'},public` })
    return { sparql, update, upload, pg: async (sql, p) => (await pool.query(sql, p)).rows, end: () => pool.end(), version: 'Oxigraph 0.5.13' }
  },

  async load(ctx, world) {
    await ctx.update('DROP ALL')
    const quads = quadsOf(world)
    for (let i = 0; i < quads.length; i += 200000) await ctx.upload(quads.slice(i, i + 200000).join('\n'))
    ctx.quads = quads.length
  },

  async knows(ctx, pov) {
    const G = graph(pov)
    const [t, e, c] = await Promise.all([
      ctx.sparql(`SELECT ?t WHERE { GRAPH ${G} { ?t m:povStatus "active" } }`),
      ctx.sparql(`SELECT DISTINCT ?e WHERE { GRAPH ${G} { ?t m:povStatus "active" ; m:about ?e } }`),
      ctx.sparql(`SELECT DISTINCT ?c WHERE { GRAPH ${G} { ?t m:povStatus "active" ; m:touches ?c } GRAPH ${graph('narrator')} { ?c m:visibleTo ?cv } FILTER (?cv != "gm") }`),
    ])
    return { testimonies: t.map((r) => idOf(r.t)), entities: e.map((r) => idOf(r.e)), traits: c.map((r) => idOf(r.c)) }
  },

  // Vector questions: candidates from SPARQL, ranking from pgvector.
  async duplicates(ctx, vector, k, scene) {
    let where = ''
    let p = [vectorSql(vector), k]
    if (scene) {
      // Without GRAPH the query would only see the default graph, which is empty.
      const r = await ctx.sparql(`SELECT DISTINCT ?x WHERE { GRAPH ${graph('narrator')} {
        { ${iri('e', scene.place)} m:partOf ?z . ?x m:partOf ?z }
        UNION { ?l m:partOf ?z . ${iri('e', scene.place)} m:partOf ?z . ?c m:name "current_place" ; m:status "canon" ; m:value ?v ; m:of ?x .
                FILTER NOT EXISTS { ?c m:validTo ?qa } FILTER (STR(?v) = REPLACE(STR(?l), "^.*/", "")) }
      } }`)
      const ids = [...new Set([...r.map((x) => idOf(x.x)), ...scene.present])]
      where = 'where id = any($3)'
      p = [...p, ids]
    }
    return (await ctx.pg(`select id, 1 - (vector <=> $1::vector) as score from entities ${where} order by score desc, id limit $2`, p))
      .map((r) => ({ id: r.id, score: Number(r.score) }))
  },

  async similarMemory(ctx, pov, vector, k) {
    const ids = (await ctx.sparql(`SELECT ?t WHERE { GRAPH ${graph(pov)} { ?t m:povStatus "active" } }`)).map((r) => idOf(r.t))
    return (await ctx.pg(`select id, 1 - (vector <=> $1::vector) as score from testimonies where id = any($3)
      order by score desc, id limit $2`, [vectorSql(vector), k, ids])).map((r) => ({ id: r.id, score: Number(r.score) }))
  },

  async lakes(ctx, view, territory) {
    const known = view === 'narrator' ? '' : `GRAPH ${graph(view)} { ?t m:povStatus "active" ; m:about ?l }`
    return (await ctx.sparql(`SELECT DISTINCT ?l WHERE { GRAPH ${graph('narrator')} { ?l m:partOf+ ${iri('e', territory)} ; m:subtype "lake" } ${known} }`))
      .map((r) => idOf(r.l))
  },

  async pyramid(ctx, view, place, level) {
    const L = iri('e', place)
    const gm = view === 'narrator'
    const onPlace = `{ SELECT DISTINCT ?t ?imp WHERE { ${ACTIVE('?t', view, `?t m:about ${L} ; m:importance ?imp .`)} } }`
    const e0 = await ctx.sparql(`SELECT DISTINCT ?e WHERE {
      { BIND(${L} AS ?e) }
      UNION { ${onPlace} GRAPH ?g2 { ?t m:about ?e } }
      ${gm ? `UNION { GRAPH ${graph('narrator')} { ?c m:name "current_place" ; m:status "canon" ; m:value ${lit(place)} ; m:of ?e . FILTER NOT EXISTS { ?c m:validTo ?qa } } }` : ''}
    }`)
    const E0 = e0.map((r) => idOf(r.e))
    const out = { entities: E0, traits: [], testimonies: [] }
    if (level >= 1) {
      const values = E0.map((e) => iri('e', e)).join(' ')
      // VALUES inside the GRAPH block, and for a PC what they touch first:
      // outside the block Oxigraph scans every trait (24 s against 0.1 s for
      // the GM, 7.8 s against 0.1 s for Leo).
      out.traits = (await ctx.sparql(`SELECT DISTINCT ?c WHERE {
        ${gm ? '' : `GRAPH ${graph(view)} { ?x m:touches ?c ; m:povStatus "active" }`}
        GRAPH ${graph('narrator')} { VALUES ?e { ${values} } ?c m:of ?e ; m:status "canon" ; m:visibleTo ?cv . FILTER NOT EXISTS { ?c m:validTo ?qa } }
        ${gm ? '' : 'FILTER (?cv != "gm")'}
      }`)).map((r) => idOf(r.c))
    }
    if (level >= 2) {
      const ts = (await ctx.sparql(`SELECT DISTINCT ?t WHERE { ${onPlace} ${level >= 3 ? '' : 'FILTER (?imp >= 7)'} }`)).map((r) => idOf(r.t))
      let extra = []
      if (level >= 4) {
        const values = E0.map((e) => iri('e', e)).join(' ')
        extra = (await ctx.sparql(`SELECT DISTINCT ?x WHERE {
          { ${onPlace} GRAPH ?g3 { ?t m:summarizes ?x } }
          UNION { GRAPH ${graph('narrator')} { VALUES ?e { ${values} } ?e m:type "person" }
                  ${ACTIVE('?x', view, '?x m:type "relation" ; m:about ?e .', '2')} }
        }`)).map((r) => idOf(r.x))
      }
      out.testimonies = [...new Set([...ts, ...extra])]
    }
    return out
  },

  async aboutSomeone(ctx, view, someone) {
    const T = iri('e', someone)
    if (view !== 'narrator') {
      // The person as FILTER EXISTS: with two GRAPH blocks in a row Oxigraph
      // takes 92 s, this way 26 ms.
      return (await ctx.sparql(`SELECT DISTINCT ?t WHERE { GRAPH ${graph(view)} { ?t m:about ${T} ; m:povStatus "active" ; m:about ?p }
        FILTER (?p != ${T}) FILTER EXISTS { GRAPH ${graph('narrator')} { ?p m:type "person" } } }`)).map((r) => idOf(r.t))
    }
    // SPARQL has no window functions: fetch them all, and Node picks the top 3 per author.
    const rows = await ctx.sparql(`SELECT ?t ?a ?imp ?s WHERE { ${ACTIVE('?t', view, `?t m:about ${T} ; m:author ?a ; m:importance ?imp ; m:session ?s .`)} }`)
    const per = Map.groupBy(rows.map((r) => ({ id: idOf(r.t), a: r.a.value, imp: Number(r.imp.value), s: Number(r.s.value) })), (x) => x.a)
    return [...per.values()].flatMap((l) => l.sort((x, y) => y.imp - x.imp || y.s - x.s || x.id.localeCompare(y.id)).slice(0, 3).map((x) => x.id))
  },

  // Node does the 0-1 normalization: SPARQL would need two subqueries for
  // the minimums and maximums.
  async dial(ctx, pov, n) {
    const rows = await ctx.sparql(`SELECT ?t ?imp ?s (GROUP_CONCAT(?e; separator=" ") AS ?es) WHERE {
      GRAPH ${graph(pov)} { ?t m:povStatus "active" ; m:importance ?imp ; m:session ?s . OPTIONAL { ?t m:about ?e } } } GROUP BY ?t ?imp ?s`)
    const c = rows.map((r) => ({ id: idOf(r.t), i: Number(r.imp.value), s: Number(r.s.value), es: r.es?.value ? r.es.value.split(' ').map((x) => decodeURIComponent(x.slice(x.lastIndexOf('/') + 1))) : [] }))
    const lim = (f) => [Math.min(...c.map(f)), Math.max(...c.map(f))]
    const [i0, i1] = lim((x) => x.i), [s0, s1] = lim((x) => x.s)
    const norm = (x, a, b) => (b > a ? (x - a) / (b - a) : 0)
    return c.map((x) => ({ id: x.id, score: norm(x.i, i0, i1) + norm(x.s, s0, s1), entities: x.es }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, n)
  },

  // The narrator's traits and testimonies together, with alternative paths
  // (name|attribute, of|about), in a single GRAPH block. Node builds the
  // pairs, as with Q5's top 3: joining the claims with themselves in SPARQL
  // took 175 s (with two UNIONs it didn't finish in 5 minutes); reading them
  // takes 0.5 s.
  async spider(ctx) {
    const names = ['vital_status', 'current_place', 'condition', 'owner'].map(lit).join(' ')
    const rows = await ctx.sparql(`SELECT ?x ?n ?e ?v ?vf ?vt WHERE { GRAPH ${graph('narrator')} { VALUES ?n { ${names} }
      ?x (m:name|m:attribute) ?n ; (m:status|m:truthStatus) "canon" ; m:value ?v ; (m:of|m:about) ?e ; m:validFrom ?vf . OPTIONAL { ?x m:validTo ?vt } } }`)
    const END = Number.MAX_SAFE_INTEGER
    const claims = rows.map((r) => ({ id: idOf(r.x), k: `${r.e.value}|${r.n.value}`, v: r.v.value, from: Number(r.vf.value), to: r.vt ? Number(r.vt.value) : END }))
    const pairs = []
    for (const group of Map.groupBy(claims, (x) => x.k).values()) {
      for (const x of group) {
        for (const y of group) if (x.id < y.id && x.v !== y.v && x.from < y.to && y.from < x.to) pairs.push([x.id, y.id])
      }
    }
    return pairs
  },

  async archive(ctx, vector, k) {
    const ids = (await ctx.sparql(`SELECT ?t WHERE { GRAPH ${graph('narrator')} { ?t m:truthStatus "canon" } }`)).map((r) => idOf(r.t))
    return (await ctx.pg(`select id, 1 - (vector <=> $1::vector) as score from testimonies where id = any($3)
      order by score desc, id limit $2`, [vectorSql(vector), k, ids])).map((r) => ({ id: r.id, score: Number(r.score) }))
  },

  // After a restart Oxigraph reopens its store before answering.
  async ready(ctx) {
    await ctx.sparql('SELECT * WHERE {} LIMIT 1')
  },

  // Writes: triples into Oxigraph (N-Quads for new things, SPARQL UPDATE for
  // versions and withdrawals), vectors into pgvector, in the same tables the
  // vector questions read.
  async writeSession(ctx, session) {
    await ctx.upload(quadsOf({ entities: session.entities, traits: [], testimonies: session.testimonies, edges: session.edges }).join('\n'))
    await vectorsInto(ctx, session.testimonies, session.entities)
  },

  async confirm(ctx, { testimonies, edges, versions }) {
    await ctx.upload(quadsOf({ entities: [], traits: versions.map((v) => v.next), testimonies, edges }).join('\n'))
    await ctx.update(`DELETE { GRAPH ${graph('narrator')} { ?c m:status "canon" } } INSERT { GRAPH ${graph('narrator')} { ?c m:status "invalidated" } }
      WHERE { VALUES ?c { ${versions.map((v) => iri('c', v.old)).join(' ')} } GRAPH ${graph('narrator')} { ?c m:status "canon" } }`)
    await vectorsInto(ctx, testimonies, [])
  },

  async summarize(ctx, { summaries, edges, withdrawn }) {
    await ctx.update(`DELETE { GRAPH ?g { ?t m:povStatus "active" } } INSERT { GRAPH ?g { ?t m:povStatus "withdrawn" ; m:reason "summarized" } }
      WHERE { VALUES ?t { ${withdrawn.map((id) => iri('t', id)).join(' ')} } GRAPH ?g { ?t m:povStatus "active" } }`)
    await ctx.upload(quadsOf({ entities: [], traits: [], testimonies: summaries, edges }).join('\n'))
    await vectorsInto(ctx, summaries, [])
  },

  async cleanup(ctx, { testimonies, entities, traits, restore, reactivate }) {
    const gone = [...testimonies.map((id) => iri('t', id)), ...entities.map((id) => iri('e', id)),
      ...[...traits, ...restore.map((c) => c.id)].map((id) => iri('c', id))]
    await ctx.update(`DELETE { GRAPH ?g { ?s ?p ?o } } WHERE { VALUES ?s { ${gone.join(' ')} } GRAPH ?g { ?s ?p ?o } }`)
    if (restore.length) await ctx.upload(quadsOf({ entities: [], traits: restore, testimonies: [], edges: [] }).join('\n'))
    await ctx.update(`DELETE { GRAPH ?g { ?t m:povStatus "withdrawn" ; m:reason ?mo } } INSERT { GRAPH ?g { ?t m:povStatus "active" } }
      WHERE { VALUES ?t { ${reactivate.map((id) => iri('t', id)).join(' ')} } GRAPH ?g { ?t m:povStatus "withdrawn" ; m:reason ?mo } }`)
    await ctx.pg('delete from testimonies where id = any($1)', [testimonies])
    await ctx.pg('delete from entities where id = any($1)', [entities])
  },

  async close(ctx) {
    await ctx.end()
  },
}
