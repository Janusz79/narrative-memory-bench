// Token counts with Anthropic's count_tokens API. Counting is free, with a
// per-minute request limit; every text is counted once per model and kept in
// an on-disk cache.
//
// The key is read from ANTHROPIC_API_KEY and never printed. Run with
// --skip-tokens if you don't have one.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import Anthropic from '@anthropic-ai/sdk'

const here = path.dirname(fileURLToPath(import.meta.url))
// The models of the original run. Override with BENCH_TOKEN_MODELS=a,b,c.
export const TOKEN_MODELS = (process.env.BENCH_TOKEN_MODELS ?? 'claude-opus-4-8,claude-sonnet-5-5,claude-haiku-5-5').split(',')

function apiKey() {
  const k = process.env.ANTHROPIC_API_KEY
  if (!k) throw new Error('ANTHROPIC_API_KEY is not set (or run with --skip-tokens)')
  return k
}

const hash = (t) => crypto.createHash('sha1').update(t).digest('hex')

// The tokens of every text, per model: { model: [n, …] }, in the same order
// as the texts. A text the API rejects (too long, for example) stays null
// and is not cached. Every count includes the message frame: measure it
// separately with frame().
export async function countTokens(texts, { models = TOKEN_MODELS, concurrency = 8 } = {}) {
  const client = new Anthropic({ apiKey: apiKey(), maxRetries: 6 })
  const out = {}
  const errors = []
  for (const model of models) {
    const file = path.join(here, '.cache', `tokens-${model}.json`)
    const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
    const todo = [...new Map(texts.map((t) => [hash(t), t])).entries()].filter(([h]) => cache[h] == null)
    let i = 0
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (i < todo.length) {
        const [h, t] = todo[i++]
        try {
          const r = await client.messages.countTokens({ model, messages: [{ role: 'user', content: t }] })
          cache[h] = r.input_tokens
        } catch (e) {
          errors.push({ model, characters: t.length, error: e.message.slice(0, 200) })
        }
      }
    }))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(cache))
    out[model] = texts.map((t) => cache[hash(t)] ?? null)
  }
  return { tokens: out, errors }
}

// The frame: the tokens of a one-character message, per model.
export async function frame(options) {
  const { tokens } = await countTokens(['.'], options)
  return Object.fromEntries(Object.entries(tokens).map(([m, [n]]) => [m, n]))
}
