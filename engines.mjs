// The engines: the JavaScript reference, Postgres in four variants, Neo4j,
// and Oxigraph with its vectors in pgvector. Postgres variants that share
// the same data (`data`) don't reload, and only measure the questions where
// they differ (`only`).
const pg = (tree, history, only) => () => import('./engines/postgres.mjs')
  .then((m) => Object.assign(m.createPostgres({ tree, history }), { data: `postgres-${history}`, only }))

export const ENGINES = {
  reference: () => import('./engines/reference.mjs').then((m) => m.default),
  postgres: pg('recursive', 'rows'),
  'postgres-ltree': pg('ltree', 'rows', ['Q3 lakes']),
  'postgres-closure': pg('closure', 'rows', ['Q3 lakes']),
  'postgres-history': pg('recursive', 'history', ['Q1 knows', 'Q4 pyramid', 'Q7 spider', 'writes']),
  neo4j: () => import('./engines/neo4j.mjs').then((m) => m.default),
  oxigraph: () => import('./engines/oxigraph.mjs').then((m) => m.default),
}
