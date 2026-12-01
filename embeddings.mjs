// Real embeddings with voyage-4-nano, run locally on CPU through embed.py
// and the Python environment in .venv. Vectors are cached in .cache, one row
// per text: a new text only computes itself, not the whole world. Query
// texts go through encode_query and document texts through
// encode_document, so they are two different keys.
//
// With --vectors fake, every text gets a random vector derived from its
// hash, always the same one: enough to test the queries, not the search
// quality.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const python = path.join(here, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')

const cacheKey = (genus, text) => crypto.createHash('sha1').update(`${genus}\0${text}`).digest('hex')

export function vectorsPerText({ documents = [], queries = [], dim }) {
  const dtype = process.env.BENCH_VOYAGE_DTYPE ?? 'float32'
  const dir = path.join(here, '.cache', `texts-${dim}-${dtype}`)
  fs.mkdirSync(dir, { recursive: true })
  const indexFile = path.join(dir, 'index.json')
  const vectorFile = path.join(dir, 'vectors.f32')
  const index = new Map(fs.existsSync(indexFile) ? Object.entries(JSON.parse(fs.readFileSync(indexFile, 'utf8'))) : [])
  const missing = (list, genus) => [...new Set(list)].filter((t) => !index.has(cacheKey(genus, t)))
  const newDocs = missing(documents, 'd')
  const newQueries = missing(queries, 'q')
  let timings = null
  if (newDocs.length || newQueries.length) {
    const input = path.join(dir, 'input.json')
    const output = path.join(dir, 'output.json')
    fs.writeFileSync(input, JSON.stringify({ dim, documents: newDocs, queries: newQueries, binary: true }))
    console.log(`  voyage-4-nano: ${newDocs.length} new texts and ${newQueries.length} new queries, on CPU…`)
    execFileSync(python, ['-I', path.join(here, 'embed.py'), input, output], {
      stdio: 'inherit', cwd: here, env: { ...process.env, HF_HUB_DISABLE_SYMLINKS_WARNING: '1' },
    })
    let row = fs.existsSync(vectorFile) ? fs.statSync(vectorFile).size / 4 / dim : 0
    for (const [file, list, genus] of [[`${output}.documents.f32`, newDocs, 'd'], [`${output}.queries.f32`, newQueries, 'q']]) {
      if (!list.length) continue
      fs.appendFileSync(vectorFile, fs.readFileSync(file))
      for (const t of list) index.set(cacheKey(genus, t), row++)
    }
    fs.writeFileSync(indexFile, JSON.stringify(Object.fromEntries(index)))
    timings = JSON.parse(fs.readFileSync(output, 'utf8')).timings
  }
  const b = fs.readFileSync(vectorFile)
  const all = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
  const vector = (genus, t) => { const r = index.get(cacheKey(genus, t)); return all.subarray(r * dim, (r + 1) * dim) }
  return { documents: documents.map((t) => vector('d', t)), queries: queries.map((t) => vector('q', t)), timings, new: newDocs.length + newQueries.length }
}

// The vectors of the round 5 world: testimonies (content and author),
// entity descriptions, and the question texts.
export function withEmbeddings(world, { dim = 512, fake = false, testimonyText } = {}) {
  const testimonies = [...world.testimonies, ...world.fresh.testimonies]
  const entities = [...world.entities, ...world.fresh.entities]
  const q = world.questions
  const queries = [
    ...q.memory.flatMap((x) => x.perPov.map((y) => y.text)),
    ...q.archive.map((x) => x.text),
    ...q.duplicates.map((x) => x.text),
  ]
  const documents = [...testimonies.map((t) => testimonyText(world, t)), ...entities.map((e) => e.description)]
  const r = fake ? { documents: documents.map((t) => fakeVector(t, dim)), queries: queries.map((t) => fakeVector(t, dim)), timings: null }
    : vectorsPerText({ documents, queries, dim })
  testimonies.forEach((t, i) => { t.vector = r.documents[i] })
  entities.forEach((e, i) => { e.vector = r.documents[testimonies.length + i] })
  let k = 0
  for (const x of q.memory) for (const y of x.perPov) y.vector = r.queries[k++]
  for (const x of q.archive) x.vector = r.queries[k++]
  for (const x of q.duplicates) x.vector = r.queries[k++]
  return r.timings
}

function fakeVector(text, dim) {
  let s = Number.parseInt(crypto.createHash('sha1').update(text).digest('hex').slice(0, 8), 16)
  const v = new Float32Array(dim)
  let n = 0
  for (let i = 0; i < dim; i++) {
    s = (s * 1664525 + 1013904223) >>> 0
    v[i] = s / 4294967296 - 0.5
    n += v[i] * v[i]
  }
  n = Math.sqrt(n)
  for (let i = 0; i < dim; i++) v[i] /= n
  return v
}
