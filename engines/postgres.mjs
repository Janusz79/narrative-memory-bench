// Postgres: the testimony model in four tables (entities, traits,
// testimonies, edges), with pgvector for the vectors. The variants:
// - the place tree: a recursive query on part_of, `ltree` on the path, or a
//   closure table;
// - history: every version as rows of the same table, or a table of current
//   traits plus a history table.
// JIT is off from the start (it misled the planner in an earlier round), in
// the container configuration (docker-compose.yml).

import { VALUED_TRAITS } from './reference.mjs'

const vectorSql = (v) => `[${Array.from(v).join(',')}]`

// The active testimonies of a view: for the GM all of them (the narrator's
// when canon), for a PC only their own. Two forms written separately, so
// that for a PC the index on the author is used.
const ACTIVE = (t, view, param) => (view === 'narrator'
  ? `(${param}::text is not null and ((${t}.author = 'narrator' and ${t}.truth_status = 'canon') or (${t}.author <> 'narrator' and ${t}.pov_status = 'active')))`
  : `(${t}.author = ${param} and ${t}.pov_status = 'active')`)

function chunks(arr, n) {
  const out = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

const TESTIMONY_INSERT = `insert into testimonies select id, author, source, kind, text, pov_status, reason, truth_status, visible_to, created_by,
  created_at::timestamptz, session::int, scene::int, importance::int, attribute, value, valid_from::int, valid_to::int, vector::vector
  from jsonb_to_recordset($1::jsonb) as t(id text, author text, source text, kind text, text text, pov_status text, reason text,
  truth_status text, visible_to text, created_by text, created_at text, session text, scene text, importance text, attribute text,
  value text, valid_from text, valid_to text, vector text)`
const ENTITY_INSERT = `insert into entities select id, type, subtype, name, truth_status, visible_to, created_by, created_at::timestamptz,
  session::int, description, path::ltree, vector::vector from jsonb_to_recordset($1::jsonb) as t(id text, type text,
  subtype text, name text, truth_status text, visible_to text, created_by text, created_at text, session text, description text,
  path text, vector text)`
const EDGE_INSERT = 'insert into edges select * from jsonb_to_recordset($1::jsonb) as t(src text, dst text, type text)'
export { TESTIMONY_INSERT, ENTITY_INSERT, vectorSql }

export function createPostgres({ tree = 'recursive', history = 'rows' } = {}) {
  const name = `postgres(${tree},${history})`
  // With the history table the current traits stand alone; past versions
  // are read from the history table too.
  const ALL = history === 'history'
    ? '(select * from traits union all select * from traits_history)'
    : 'traits'
  const NOW = history === 'history' ? 'traits' : `(select * from traits where status = 'canon' and valid_to is null)`

  function subtree(root) {
    if (tree === 'ltree') return `(select id from entities where path <@ (select path from entities where id = ${root}) and id <> ${root})`
    if (tree === 'closure') return `(select descendant as id from place_closure where ancestor = ${root})`
    return `(with recursive below(id) as (
        select ${root}::text
        union
        select c.entity from ${NOW} c join below s on c.value = s.id where c.name = 'part_of'
      ) select id from below where id <> ${root})`
  }

  return {
    name,
    description: `Postgres + pgvector, tree ${tree}, history ${history}`,

    // One schema for the hand-written mini world and one for the big one.
    async open({ mini } = {}) {
      const { default: pg } = await import('pg')
      const schema = mini ? 'mini' : 'round5'
      const pool = new pg.Pool({ connectionString: process.env.BENCH_PG_URL ?? 'postgres://bench@localhost:56432/bench',
        max: Number(process.env.BENCH_PG_POOL ?? 4), options: `-c search_path=${schema},public` })
      await pool.query(`create schema if not exists ${schema};
        create extension if not exists vector schema public; create extension if not exists ltree schema public;`)
      const [{ version }] = (await pool.query('select version()')).rows
      return {
        version: version.split(' ').slice(0, 2).join(' '),
        q: async (sql, p) => (await pool.query(sql, p)).rows,
        tx: async (fn) => {
          const cl = await pool.connect()
          try {
            await cl.query('begin')
            const r = await fn(async (sql, p) => (await cl.query(sql, p)).rows)
            await cl.query('commit')
            return r
          } catch (e) {
            await cl.query('rollback')
            throw e
          } finally {
            cl.release()
          }
        },
        end: () => pool.end(),
      }
    },

    async load(ctx, world) {
      const dim = world.params.dim ?? 512
      await ctx.q(`drop table if exists edges, testimonies, traits, traits_history, place_closure, entities cascade`)
      await ctx.q(`
        create table entities (id text primary key, type text not null, subtype text, name text not null, truth_status text not null,
          visible_to text not null, created_by text, created_at timestamptz, session int, description text, path ltree, vector vector(${dim}));
        create table traits (id text primary key, entity text not null, name text not null, value text, valid_from int,
          valid_to int, status text not null, visible_to text not null, session int, version int, replaces text, reason text);
        create table traits_history (like traits including all);
        create table testimonies (id text primary key, author text not null, source text, kind text, text text, pov_status text,
          reason text, truth_status text, visible_to text, created_by text, created_at timestamptz, session int, scene int, importance int,
          attribute text, value text, valid_from int, valid_to int, vector vector(${dim}));
        create table edges (src text not null, dst text not null, type text not null);
        create table place_closure (ancestor text not null, descendant text not null, depth int not null);
      `)
      const insert = async (table, rows, columns, types, n = 500) => {
        for (const chunk of chunks(rows, n)) {
          await ctx.q(`insert into ${table} select ${columns.map((c, i) => (types[i] ? `${c}::${types[i]}` : c)).join(', ')}
            from jsonb_to_recordset($1::jsonb) as t(${columns.map((c) => `${c} text`).join(', ')})`, [JSON.stringify(chunk)])
        }
      }
      await insert('entities', world.entities.map((e) => ({ ...e, vector: e.vector ? vectorSql(e.vector) : null })),
        ['id', 'type', 'subtype', 'name', 'truth_status', 'visible_to', 'created_by', 'created_at', 'session', 'description', 'path', 'vector'],
        [null, null, null, null, null, null, null, 'timestamptz', 'int', null, 'ltree', 'vector'])
      const TRAIT_COLUMNS = ['id', 'entity', 'name', 'value', 'valid_from', 'valid_to', 'status', 'visible_to', 'session', 'version', 'replaces', 'reason']
      const TRAIT_TYPES = [null, null, null, null, 'int', 'int', null, null, 'int', 'int', null, null]
      const current = (c) => c.status === 'canon' && c.valid_to == null
      await insert('traits', history === 'history' ? world.traits.filter(current) : world.traits, TRAIT_COLUMNS, TRAIT_TYPES, 2000)
      if (history === 'history') await insert('traits_history', world.traits.filter((c) => !current(c)), TRAIT_COLUMNS, TRAIT_TYPES, 2000)
      await insert('testimonies', world.testimonies.map((t) => ({ ...t, vector: t.vector ? vectorSql(t.vector) : null })),
        ['id', 'author', 'source', 'kind', 'text', 'pov_status', 'reason', 'truth_status', 'visible_to', 'created_by', 'created_at', 'session',
          'scene', 'importance', 'attribute', 'value', 'valid_from', 'valid_to', 'vector'],
        [null, null, null, null, null, null, null, null, null, null, 'timestamptz', 'int', 'int', 'int', null, null, 'int', 'int', 'vector'], 400)
      await insert('edges', world.edges, ['src', 'dst', 'type'], [null, null, null], 5000)
      // The closure table: every place with all its ancestors.
      const parent = new Map(world.entities.filter((e) => e.parent).map((e) => [e.id, e.parent]))
      const closure = []
      for (const [child] of parent) {
        let p = parent.get(child), d = 1
        while (p) { closure.push({ ancestor: p, descendant: child, depth: d++ }); p = parent.get(p) }
      }
      await insert('place_closure', closure, ['ancestor', 'descendant', 'depth'], [null, null, 'int'], 5000)
      await ctx.q(`
        create index edges_src on edges (src, type);
        create index edges_dst on edges (dst, type);
        create index testimonies_author on testimonies (author, pov_status);
        create index traits_entity on traits (entity);
        create index traits_value on traits (name, value);
        create index traits_history_entity on traits_history (entity);
        create index entities_path on entities using gist (path);
        create index closure_ancestor on place_closure (ancestor);
        analyze;
      `)
    },

    // The HNSW indexes: on entities (duplicates) and on the narrator's canon
    // testimonies (the lore archive), a partial index.
    async indexes(ctx) {
      await ctx.q(`set maintenance_work_mem = '512MB';
        create index if not exists entities_hnsw on entities using hnsw (vector vector_cosine_ops);
        create index if not exists narrator_hnsw on testimonies using hnsw (vector vector_cosine_ops)
          where author = 'narrator' and truth_status = 'canon';`)
    },

    // Q1.
    async knows(ctx, pov) {
      const rows = await ctx.q(`with t1 as (select id from testimonies where author = $1 and pov_status = 'active')
        select 't' as k, id from t1
        union all select distinct 'e', a.dst from edges a join t1 on a.src = t1.id where a.type = 'about'
        union all select distinct 'c', a.dst from edges a join t1 on a.src = t1.id join ${ALL} c on c.id = a.dst
          where a.type = 'touches' and c.visible_to <> 'gm'`, [pov])
      const of = (k) => rows.filter((r) => r.k === k).map((r) => r.id)
      return { testimonies: of('t'), entities: of('e'), traits: of('c') }
    },

    // Q2a, exact: ordering by score doesn't use the index.
    async duplicates(ctx, vector, k, scene) {
      // The scene: the places in the zone of its place, the people present, whoever is there.
      const zone = `(select id from entities, (select subpath(path, 0, nlevel(path) - 1) as z from entities where id = $4) x
          where path <@ x.z and nlevel(path) = nlevel(x.z) + 1)`
      const where = scene ? `where id in (
          select id from entities where id = any($3) or id in ${zone}
          union select c.entity from ${NOW} c where c.name = 'current_place' and c.value in ${zone})` : ''
      return (await ctx.q(`select id, 1 - (vector <=> $1::vector) as score from entities ${where}
        order by score desc, id limit $2`, scene ? [vectorSql(vector), k, scene.present, scene.place] : [vectorSql(vector), k]))
        .map((r) => ({ id: r.id, score: Number(r.score) }))
    },

    // Q2a with the HNSW index on entities (approximate).
    async duplicatesIndex(ctx, vector, k) {
      return (await ctx.q(`select id, 1 - (vector <=> $1::vector) as score from entities order by vector <=> $1::vector limit $2`,
        [vectorSql(vector), k])).map((r) => ({ id: r.id, score: Number(r.score) }))
    },

    // Q2b: only within the POV's own stream.
    async similarMemory(ctx, pov, vector, k) {
      return (await ctx.q(`select id, 1 - (vector <=> $2::vector) as score from testimonies
        where author = $1 and pov_status = 'active' order by score desc, id limit $3`, [pov, vectorSql(vector), k]))
        .map((r) => ({ id: r.id, score: Number(r.score) }))
    },

    // Q3.
    async lakes(ctx, view, territory) {
      const known = view === 'narrator' ? 'and $1::text is not null' : `and e.id in (select a.dst from edges a join testimonies t on t.id = a.src
        where t.author = $1 and t.pov_status = 'active' and a.type = 'about')`
      return (await ctx.q(`select e.id from entities e where e.subtype = 'lake' and e.id in ${subtree('$2')} ${known}`,
        [view, territory])).map((r) => r.id)
    },

    // Q4: one level at a time, each one with the ones above it.
    async pyramid(ctx, view, place, level) {
      const gm = view === 'narrator'
      const rows = await ctx.q(`with onplace as (
          select t.id, t.importance, t.kind from testimonies t join edges a on a.src = t.id and a.type = 'about' and a.dst = $2
          where ${ACTIVE('t', view, '$1')}
        ), e0 as (
          select $2::text as id
          union select a.dst from onplace join edges a on a.src = onplace.id and a.type = 'about'
          ${gm ? `union select c.entity from ${NOW} c where c.name = 'current_place' and c.value = $2` : ''}
        ), c1 as (
          select c.id from ${NOW} c join e0 on c.entity = e0.id
          where $3 >= 1 ${gm ? '' : `and c.visible_to <> 'gm' and c.id in (select a.dst from edges a join testimonies t on t.id = a.src
            where t.author = $1 and t.pov_status = 'active' and a.type = 'touches')`}
        ), t2 as (
          select id from onplace where $3 >= 3 or ($3 >= 2 and importance >= 7)
          union select a.dst from onplace join edges a on a.src = onplace.id and a.type = 'summarizes' where $3 >= 4
          union select t.id from testimonies t join edges a on a.src = t.id and a.type = 'about'
            join e0 on e0.id = a.dst join entities e on e.id = e0.id and e.type = 'person'
            where $3 >= 4 and t.kind = 'relation' and ${ACTIVE('t', view, '$1')}
        )
        select 'e' as k, id from e0 union all select 'c', id from c1 union all select 't', id from t2`, [view, place, level])
      const of = (k) => rows.filter((r) => r.k === k).map((r) => r.id)
      return { entities: of('e'), traits: of('c'), testimonies: of('t') }
    },

    // Q5.
    async aboutSomeone(ctx, view, someone) {
      if (view !== 'narrator') {
        return (await ctx.q(`select t.id from testimonies t join edges a on a.src = t.id and a.type = 'about' and a.dst = $2
          where t.author = $1 and t.pov_status = 'active' and exists (select 1 from edges b join entities e on e.id = b.dst
            where b.src = t.id and b.type = 'about' and b.dst <> $2 and e.type = 'person')`, [view, someone])).map((r) => r.id)
      }
      return (await ctx.q(`select id from (
          select t.id, row_number() over (partition by t.author order by t.importance desc, t.session desc, t.id) as r
          from testimonies t join edges a on a.src = t.id and a.type = 'about' and a.dst = $2 where ${ACTIVE('t', view, '$1')}
        ) x where r <= 3`, [view, someone])).map((r) => r.id)
    },

    // Q6: importance and recency with equal weights.
    async dial(ctx, pov, n) {
      return (await ctx.q(`with cand as (
          select id, importance::float8 as i, session::float8 as s from testimonies where author = $1 and pov_status = 'active'
        ), lim as (select min(i) i0, max(i) i1, min(s) s0, max(s) s1 from cand),
        picked as (
          select id, coalesce((i - i0) / nullif(i1 - i0, 0), 0) + coalesce((s - s0) / nullif(s1 - s0, 0), 0) as score
          from cand, lim order by score desc, id limit $2
        )
        select s.id, s.score, coalesce(array_agg(a.dst) filter (where a.dst is not null), '{}') as entities
        from picked s left join edges a on a.src = s.id and a.type = 'about'
        group by s.id, s.score order by s.score desc, s.id`, [pov, n]))
        .map((r) => ({ id: r.id, score: Number(r.score), entities: r.entities }))
    },

    // Q7: only the sacred POV.
    async spider(ctx) {
      return (await ctx.q(`with claims as (
          select id, entity as e, name as n, value as v, valid_from as vf, valid_to as vt from ${ALL} c
          where status = 'canon' and name = any($1)
          union all
          select t.id, (select a.dst from edges a where a.src = t.id and a.type = 'about' limit 1), t.attribute, t.value, t.valid_from, t.valid_to
          from testimonies t where t.author = 'narrator' and t.truth_status = 'canon' and t.attribute is not null
        )
        select x.id as a, y.id as b from claims x join claims y on x.e = y.e and x.n = y.n and x.id < y.id
        where x.v <> y.v and x.vf < coalesce(y.vt, 2147483647) and y.vf < coalesce(x.vt, 2147483647)`, [VALUED_TRAITS]))
        .map((r) => [r.a, r.b])
    },

    // Q8, exact.
    async archive(ctx, vector, k) {
      return (await ctx.q(`select id, 1 - (vector <=> $1::vector) as score from testimonies
        where author = 'narrator' and truth_status = 'canon' order by score desc, id limit $2`, [vectorSql(vector), k]))
        .map((r) => ({ id: r.id, score: Number(r.score) }))
    },

    // Q8 with the partial HNSW index, at different ef_search values.
    async archiveIndex(ctx, vector, k, efSearch) {
      return ctx.tx(async (q) => {
        await q(`set local hnsw.ef_search = ${Number(efSearch)}`)
        return (await q(`select id, 1 - (vector <=> $1::vector) as score from testimonies
          where author = 'narrator' and truth_status = 'canon' order by vector <=> $1::vector limit $2`, [vectorSql(vector), k]))
          .map((r) => ({ id: r.id, score: Number(r.score) }))
      })
    },

    // ── Writes ───────────────────────────────────────────────────────────

    // W1: the end-of-session block, in one transaction.
    async writeSession(ctx, session) {
      await ctx.tx(async (q) => {
        if (session.entities.length) {
          await q(ENTITY_INSERT, [JSON.stringify(session.entities.map((e) => ({ ...e, vector: vectorSql(e.vector) })))])
        }
        for (const chunk of chunks(session.testimonies, 400)) {
          await q(TESTIMONY_INSERT, [JSON.stringify(chunk.map((t) => ({ ...t, vector: vectorSql(t.vector) })))])
        }
        for (const chunk of chunks(session.edges, 5000)) {
          await q(EDGE_INSERT, [JSON.stringify(chunk)])
        }
      })
    },

    // W2: confirmation into the sacred POV: narrator testimonies that refer
    // back to the originals, and traits that get a new version.
    async confirm(ctx, { testimonies, edges, versions }) {
      await ctx.tx(async (q) => {
        await q(TESTIMONY_INSERT, [JSON.stringify(testimonies.map((t) => ({ ...t, vector: vectorSql(t.vector) })))])
        await q(EDGE_INSERT, [JSON.stringify(edges)])
        for (const { old, next } of versions) {
          if (history === 'history') {
            await q(`insert into traits_history select id, entity, name, value, valid_from, valid_to, 'invalidated', visible_to,
              session, version, replaces, 'changed by the narrator' from traits where id = $1`, [old])
            await q('delete from traits where id = $1', [old])
          } else {
            await q(`update traits set status = 'invalidated', reason = 'changed by the narrator' where id = $1`, [old])
          }
          await q(`insert into traits values ($1, $2, $3, $4, $5, $6, 'canon', 'everyone', $7, $8, $9, null)`,
            [next.id, next.entity, next.name, next.value, next.valid_from, null, next.session, next.version, old])
        }
      })
    },

    // W3: a round of summaries.
    async summarize(ctx, { summaries, edges, withdrawn }) {
      await ctx.tx(async (q) => {
        await q(`update testimonies set pov_status = 'withdrawn', reason = 'summarized' where id = any($1)`, [withdrawn])
        await q(TESTIMONY_INSERT, [JSON.stringify(summaries.map((t) => ({ ...t, vector: vectorSql(t.vector) })))])
        await q(EDGE_INSERT, [JSON.stringify(edges)])
      })
    },

    // Back to the world as it was: removes what the writes added.
    async cleanup(ctx, { testimonies, entities, traits, restore, reactivate }) {
      await ctx.tx(async (q) => {
        await q('delete from edges where src = any($1)', [testimonies])
        await q('delete from testimonies where id = any($1)', [testimonies])
        await q('delete from entities where id = any($1)', [entities])
        await q('delete from traits where id = any($1)', [traits])
        for (const c of restore) {
          await q('delete from traits_history where id = $1', [c.id])
          await q('delete from traits where id = $1', [c.id])
          await q(`insert into traits values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [c.id, c.entity, c.name, c.value, c.valid_from, c.valid_to, c.status, c.visible_to, c.session, c.version, c.replaces, c.reason ?? null])
        }
        await q(`update testimonies set pov_status = 'active', reason = null where id = any($1)`, [reactivate])
      })
    },

    async sizes(ctx) {
      const [r] = await ctx.q(`select pg_total_relation_size('testimonies') t, pg_total_relation_size('edges') a,
        pg_total_relation_size('traits') + pg_total_relation_size('traits_history') c, pg_total_relation_size('entities') e,
        pg_database_size(current_database()) db`)
      return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(Number(v) / 1e6)]))
    },

    async close(ctx) {
      await ctx.end()
    },
  }
}
