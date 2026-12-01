// Neo4j: Entity, Trait and Testimony nodes; ABOUT edges (to entities),
// TOUCHES (to a trait), ON, TOLD_BY, SUMMARIZES and REFERS_TO (between
// testimonies), OF (from a trait to its entity). The part_of between places
// is a trait like the others, but to walk the tree there is also a PART_OF
// edge between entities: the same fact lives in two places.
//
// Lessons from earlier rounds: WITH DISTINCT instead of RETURN DISTINCT, no
// variable-length paths outside the place tree, and
// vector.similarity.cosine returns (1 + cosine) / 2.

import { VALUED_TRAITS } from './reference.mjs'

// Two forms written separately, so that for a PC the index on the author is used.
const ACTIVE = (t, view) => (view === 'narrator'
  ? `((${t}.author = 'narrator' AND ${t}.truth_status = 'canon') OR (${t}.author <> 'narrator' AND ${t}.pov_status = 'active'))`
  : `${t}.author = $view AND ${t}.pov_status = 'active'`)
const EDGE_TYPES = { about: 'ABOUT', touches: 'TOUCHES', on: 'ON', told_by: 'TOLD_BY', summarizes: 'SUMMARIZES', refers_to: 'REFERS_TO' }
const TARGET_LABEL = { about: 'Entity', touches: 'Trait' }
const cosine = (s) => `2 * ${s} - 1`

function chunks(arr, n) {
  const out = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

const testimonyNode = (t) => ({ ...t, vector: t.vector ? Array.from(t.vector) : null })
const entityNode = (e) => ({ id: e.id, type: e.type, subtype: e.subtype ?? null, name: e.name, truth_status: e.truth_status, visible_to: e.visible_to,
  created_by: e.created_by ?? null, session: e.session ?? null, description: e.description ?? null, vector: e.vector ? Array.from(e.vector) : null })
const edgeCypher = (type) => `UNWIND $r AS r MATCH (t:Testimony {id: r.src}), (x:${TARGET_LABEL[type] ?? 'Testimony'} {id: r.dst}) CREATE (t)-[:${EDGE_TYPES[type]}]->(x)`

export default {
  name: 'neo4j',
  description: 'Neo4j 2026.10 Community, heap 1 GB, page cache 2 GB',

  async open() {
    const { default: neo4j } = await import('neo4j-driver')
    const driver = neo4j.driver(process.env.BENCH_NEO4J_URL ?? 'bolt://localhost:56687', neo4j.auth.none(), { disableLosslessIntegers: true })
    const info = await driver.getServerInfo()
    const q = async (cypher, params = {}) => {
      const session = driver.session()
      try {
        return (await session.run(cypher, params)).records.map((r) => r.toObject())
      } finally {
        await session.close()
      }
    }
    const tx = async (statements) => {
      const session = driver.session()
      try {
        await session.executeWrite(async (t) => { for (const [c, p] of statements) await t.run(c, p) })
      } finally {
        await session.close()
      }
    }
    return { neo4j, driver, q, tx, version: info.agent }
  },

  async load(ctx, world) {
    await ctx.q('MATCH (n) CALL (n) { DETACH DELETE n } IN TRANSACTIONS OF 10000 ROWS')
    for (const l of ['Entity', 'Trait', 'Testimony']) {
      await ctx.q(`CREATE CONSTRAINT ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) REQUIRE n.id IS UNIQUE`)
    }
    await ctx.q('CREATE INDEX testimony_author IF NOT EXISTS FOR (t:Testimony) ON (t.author, t.pov_status)')
    await ctx.q('CREATE INDEX trait_name IF NOT EXISTS FOR (c:Trait) ON (c.name, c.value)')
    await ctx.q('CREATE INDEX entity_subtype IF NOT EXISTS FOR (e:Entity) ON (e.subtype)')
    for (const b of chunks(world.entities.map(entityNode), 1000)) await ctx.q('UNWIND $r AS r CREATE (n:Entity) SET n = r', { r: b })
    for (const b of chunks(world.traits, 5000)) {
      await ctx.q(`UNWIND $r AS r MATCH (e:Entity {id: r.entity}) CREATE (c:Trait) SET c = r CREATE (c)-[:OF]->(e)`, { r: b })
    }
    await ctx.q(`MATCH (c:Trait {name: 'part_of', status: 'canon'})-[:OF]->(e), (p:Entity {id: c.value}) CREATE (e)-[:PART_OF]->(p)`)
    for (const b of chunks(world.testimonies.map(testimonyNode), 1000)) await ctx.q('UNWIND $r AS r CREATE (n:Testimony) SET n = r', { r: b })
    for (const [type, edges] of Map.groupBy(world.edges, (a) => a.type)) {
      for (const b of chunks(edges, 10000)) await ctx.q(edgeCypher(type), { r: b })
    }
    await ctx.q('CALL db.awaitIndexes(3600)')
  },

  async indexes(ctx, world) {
    const dim = world.params.dim ?? 512
    for (const [name, label] of [['entities_vector', 'Entity'], ['testimonies_vector', 'Testimony']]) {
      await ctx.q(`CREATE VECTOR INDEX ${name} IF NOT EXISTS FOR (n:${label}) ON n.vector
        OPTIONS {indexConfig: {\`vector.dimensions\`: ${dim}, \`vector.similarity_function\`: 'cosine'}}`)
    }
    await ctx.q('CALL db.awaitIndexes(3600)')
  },

  // Q1.
  async knows(ctx, pov) {
    const [r] = await ctx.q(`MATCH (t:Testimony) WHERE t.author = $pov AND t.pov_status = 'active'
      WITH collect(t) AS ts
      RETURN [x IN ts | x.id] AS t,
        COLLECT { UNWIND ts AS x MATCH (x)-[:ABOUT]->(e) RETURN DISTINCT e.id } AS e,
        COLLECT { UNWIND ts AS x MATCH (x)-[:TOUCHES]->(c) WHERE c.visible_to <> 'gm' RETURN DISTINCT c.id } AS c`, { pov })
    return { testimonies: r.t, entities: r.e, traits: r.c }
  },

  // In a single MATCH Cypher never goes through the same relationship
  // twice: (place)-[:PART_OF]->(z)<-[:PART_OF]-(p) would leave out the place
  // itself. That's why the zone and its places are in two MATCHes.
  async duplicates(ctx, vector, k, scene) {
    const filter = scene ? `WHERE e.id IN COLLECT {
        MATCH (:Entity {id: $place})-[:PART_OF]->(z) MATCH (z)<-[:PART_OF]-(p) RETURN p.id AS id
        UNION MATCH (p:Entity) WHERE p.id IN $present RETURN p.id AS id
        UNION MATCH (:Entity {id: $place})-[:PART_OF]->(z) MATCH (z)<-[:PART_OF]-(p)
          MATCH (c:Trait {name: 'current_place', status: 'canon', value: p.id})-[:OF]->(x)
          WHERE c.valid_to IS NULL RETURN x.id AS id
      }` : ''
    return ctx.q(`MATCH (e:Entity) ${filter}
      WITH e WHERE e.vector IS NOT NULL
      RETURN e.id AS id, ${cosine('vector.similarity.cosine(e.vector, $q)')} AS score ORDER BY score DESC, id LIMIT $k`,
    { q: Array.from(vector), k: ctx.neo4j.int(k), place: scene?.place ?? null, present: scene?.present ?? [] })
  },

  async duplicatesIndex(ctx, vector, k) {
    return ctx.q(`CALL db.index.vector.queryNodes('entities_vector', $k, $q) YIELD node, score
      RETURN node.id AS id, ${cosine('score')} AS score ORDER BY score DESC, id`, { q: Array.from(vector), k: ctx.neo4j.int(k) })
  },

  async similarMemory(ctx, pov, vector, k) {
    return ctx.q(`MATCH (t:Testimony) WHERE t.author = $pov AND t.pov_status = 'active'
      RETURN t.id AS id, ${cosine('vector.similarity.cosine(t.vector, $q)')} AS score ORDER BY score DESC, id LIMIT $k`,
    { pov, q: Array.from(vector), k: ctx.neo4j.int(k) })
  },

  // Q3: variable-length paths only on the place tree.
  async lakes(ctx, view, territory) {
    const known = view === 'narrator' ? '' : `AND EXISTS { MATCH (t:Testimony)-[:ABOUT]->(l) WHERE t.author = $view AND t.pov_status = 'active' }`
    return (await ctx.q(`MATCH (:Entity {id: $territory})<-[:PART_OF*1..]-(l:Entity) WHERE l.subtype = 'lake' ${known}
      RETURN DISTINCT l.id AS id`, { view, territory })).map((r) => r.id)
  },

  // The query is built per level: each step only adds its own part.
  async pyramid(ctx, view, place, level) {
    const gm = view === 'narrator'
    // For a PC start from their testimonies (the author index), for the GM from the place.
    const onPlace = gm
      ? `COLLECT { MATCH (t:Testimony)-[:ABOUT]->(l) WHERE ${ACTIVE('t', view)} RETURN t }`
      : `COLLECT { MATCH (t:Testimony) WHERE ${ACTIVE('t', view)} AND EXISTS { (t)-[:ABOUT]->(l) } RETURN t }`
    const parts = [`[e IN e0 | e.id] AS e`]
    if (level >= 1) {
      parts.push(`COLLECT {
        UNWIND e0 AS e MATCH (c:Trait)-[:OF]->(e) WHERE c.status = 'canon' AND c.valid_to IS NULL
        ${gm ? '' : `AND c.visible_to <> 'gm' AND EXISTS { MATCH (x:Testimony)-[:TOUCHES]->(c) WHERE x.author = $view AND x.pov_status = 'active' }`}
        RETURN c.id } AS c`)
    }
    if (level >= 2) {
      parts.push(`COLLECT {
        UNWIND onplace AS t WITH t WHERE ${level >= 3 ? 'true' : 't.importance >= 7'} RETURN t.id AS id
        ${level >= 4 ? `UNION UNWIND onplace AS t MATCH (t)-[:SUMMARIZES]->(o) RETURN o.id AS id
        UNION UNWIND e0 AS e MATCH (x:Testimony)-[:ABOUT]->(e) WHERE e.type = 'person' AND x.kind = 'relation' AND ${ACTIVE('x', view)}
          RETURN x.id AS id` : ''}
      } AS t`)
    }
    const [r] = await ctx.q(`MATCH (l:Entity {id: $place})
      WITH l, ${onPlace} AS onplace
      WITH l, onplace, COLLECT {
          UNWIND onplace AS t MATCH (t)-[:ABOUT]->(e) RETURN e
          UNION RETURN l AS e
          ${gm ? `UNION MATCH (c:Trait {name: 'current_place', status: 'canon', value: $place})-[:OF]->(e) WHERE c.valid_to IS NULL RETURN e` : ''}
        } AS e0
      RETURN ${parts.join(', ')}`, { view, place })
    return { entities: r.e, traits: r.c ?? [], testimonies: r.t ?? [] }
  },

  async aboutSomeone(ctx, view, someone) {
    if (view !== 'narrator') {
      return (await ctx.q(`MATCH (t:Testimony)-[:ABOUT]->(:Entity {id: $someone})
        WHERE t.author = $view AND t.pov_status = 'active'
          AND EXISTS { MATCH (t)-[:ABOUT]->(p:Entity) WHERE p.type = 'person' AND p.id <> $someone }
        RETURN t.id AS id`, { view, someone })).map((r) => r.id)
    }
    return (await ctx.q(`MATCH (t:Testimony)-[:ABOUT]->(:Entity {id: $someone}) WHERE ${ACTIVE('t', view)}
      WITH t ORDER BY t.importance DESC, t.session DESC, t.id
      WITH t.author AS author, collect(t.id)[0..3] AS top
      UNWIND top AS id RETURN id`, { view, someone })).map((r) => r.id)
  },

  async dial(ctx, pov, n) {
    return ctx.q(`MATCH (t:Testimony) WHERE t.author = $pov AND t.pov_status = 'active'
      WITH t, toFloat(t.importance) AS i, toFloat(t.session) AS s
      WITH collect({t: t, i: i, s: s}) AS cs, min(i) AS i0, max(i) AS i1, min(s) AS s0, max(s) AS s1
      UNWIND cs AS c
      WITH c.t AS t, CASE WHEN i1 > i0 THEN (c.i - i0) / (i1 - i0) ELSE 0.0 END + CASE WHEN s1 > s0 THEN (c.s - s0) / (s1 - s0) ELSE 0.0 END AS score
      ORDER BY score DESC, t.id LIMIT $n
      RETURN t.id AS id, score, COLLECT { MATCH (t)-[:ABOUT]->(e) RETURN e.id } AS entities
      ORDER BY score DESC, id`, { pov, n: ctx.neo4j.int(n) })
  },

  async spider(ctx) {
    return (await ctx.q(`CALL () {
        MATCH (c:Trait)-[:OF]->(e) WHERE c.status = 'canon' AND c.name IN $names
        RETURN c.id AS id, e.id AS e, c.name AS n, c.value AS v, c.valid_from AS vf, c.valid_to AS vt
        UNION ALL
        MATCH (t:Testimony)-[:ABOUT]->(e) WHERE t.author = 'narrator' AND t.truth_status = 'canon' AND t.attribute IS NOT NULL
        RETURN t.id AS id, e.id AS e, t.attribute AS n, t.value AS v, t.valid_from AS vf, t.valid_to AS vt
      }
      WITH e, n, collect({id: id, v: v, vf: vf, vt: vt}) AS vs WHERE size(vs) > 1
      UNWIND vs AS x UNWIND vs AS y
      WITH x, y WHERE x.id < y.id AND x.v <> y.v AND x.vf < coalesce(y.vt, 2147483647) AND y.vf < coalesce(x.vt, 2147483647)
      RETURN x.id AS a, y.id AS b`, { names: VALUED_TRAITS })).map((r) => [r.a, r.b])
  },

  async archive(ctx, vector, k) {
    return ctx.q(`MATCH (t:Testimony) WHERE t.author = 'narrator' AND t.truth_status = 'canon'
      RETURN t.id AS id, ${cosine('vector.similarity.cosine(t.vector, $q)')} AS score ORDER BY score DESC, id LIMIT $k`,
    { q: Array.from(vector), k: ctx.neo4j.int(k) })
  },

  // Q8 with the index: the `candidates` most similar of all testimonies,
  // then the filter on the narrator. It's the analogue of ef_search.
  async archiveIndex(ctx, vector, k, candidates) {
    return ctx.q(`CALL db.index.vector.queryNodes('testimonies_vector', $c, $q) YIELD node, score
      WITH node, score WHERE node.author = 'narrator' AND node.truth_status = 'canon'
      RETURN node.id AS id, ${cosine('score')} AS score ORDER BY score DESC, id LIMIT $k`,
    { q: Array.from(vector), k: ctx.neo4j.int(k), c: ctx.neo4j.int(candidates) })
  },

  // ── Writes ───────────────────────────────────────────────────────────────

  async writeSession(ctx, session) {
    const st = []
    if (session.entities.length) st.push(['UNWIND $r AS r CREATE (n:Entity) SET n = r', { r: session.entities.map(entityNode) }])
    for (const b of chunks(session.testimonies.map(testimonyNode), 500)) st.push(['UNWIND $r AS r CREATE (n:Testimony) SET n = r', { r: b }])
    for (const [type, edges] of Map.groupBy(session.edges, (a) => a.type)) st.push([edgeCypher(type), { r: edges }])
    await ctx.tx(st)
  },

  async confirm(ctx, { testimonies, edges, versions }) {
    const st = [['UNWIND $r AS r CREATE (n:Testimony) SET n = r', { r: testimonies.map(testimonyNode) }]]
    for (const [type, list] of Map.groupBy(edges, (a) => a.type)) st.push([edgeCypher(type), { r: list }])
    st.push([`UNWIND $v AS v MATCH (c:Trait {id: v.old})-[:OF]->(e)
      SET c.status = 'invalidated', c.reason = 'changed by the narrator'
      CREATE (n:Trait) SET n = v.next, n.status = 'canon', n.visible_to = 'everyone', n.replaces = v.old
      CREATE (n)-[:OF]->(e)`, { v: versions.map((x) => ({ old: x.old, next: { ...x.next, valid_to: null } })) }])
    await ctx.tx(st)
  },

  async summarize(ctx, { summaries, edges, withdrawn }) {
    await ctx.tx([
      [`MATCH (t:Testimony) WHERE t.id IN $ids SET t.pov_status = 'withdrawn', t.reason = 'summarized'`, { ids: withdrawn }],
      ['UNWIND $r AS r CREATE (n:Testimony) SET n = r', { r: summaries.map(testimonyNode) }],
      ...[...Map.groupBy(edges, (a) => a.type)].map(([type, list]) => [edgeCypher(type), { r: list }]),
    ])
  },

  async cleanup(ctx, { testimonies, entities, traits, restore, reactivate }) {
    await ctx.tx([
      ['MATCH (n:Testimony) WHERE n.id IN $ids DETACH DELETE n', { ids: testimonies }],
      ['MATCH (n:Entity) WHERE n.id IN $ids DETACH DELETE n', { ids: entities }],
      ['MATCH (n:Trait) WHERE n.id IN $ids DETACH DELETE n', { ids: traits }],
      [`UNWIND $r AS r MATCH (c:Trait {id: r.id}) SET c.status = r.status, c.reason = r.reason`, { r: restore.map((c) => ({ id: c.id, status: c.status, reason: c.reason ?? null })) }],
      [`MATCH (t:Testimony) WHERE t.id IN $ids SET t.pov_status = 'active', t.reason = null`, { ids: reactivate }],
    ])
  },

  async close(ctx) {
    await ctx.driver.close()
  },
}
