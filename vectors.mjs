// FAKE vectors for the synthetic world. These are not real embeddings: each
// item gets one or two "themes", and its vector is the sum of the theme
// centroids plus noise, normalized. So "most similar" still means something
// (same theme), and the engines do the same work they would do with real
// vectors of the same size. Search quality can't be measured with these.
//
// Round 5 itself uses real embeddings (embeddings.mjs) or, with
// --vectors fake, one hashed random vector per text. These theme vectors are
// still used by the base world generator, and they keep its random sequence
// (and therefore the world) identical from run to run.

export const THEMES = [
  'port', 'smuggling', 'cult', 'family', 'money', 'politics', 'illness', 'sea',
  'church', 'factory', 'theater', 'war', 'love', 'betrayal', 'dreams', 'archive',
]

// Seeded pseudo-random generator (mulberry32): same seed, same world.
export function prng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6D2B79F5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gauss(rnd) {
  const u = rnd() || 1e-12
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd())
}

function normalize(v) {
  let n = 0
  for (const x of v) n += x * x
  n = Math.sqrt(n) || 1
  // Four decimals are enough and keep loading light.
  return v.map((x) => Math.round((x / n) * 1e4) / 1e4)
}

export function makeSpace(dim, rnd) {
  const centroids = THEMES.map(() => normalize(Array.from({ length: dim }, () => gauss(rnd))))
  // weights: the first theme counts more; noise: how far it drifts from the theme.
  return function vector(themes, weights = [1, 0.5], noise = 0.8) {
    const v = new Array(dim).fill(0)
    themes.forEach((t, i) => {
      const c = centroids[THEMES.indexOf(t)]
      const w = weights[i] ?? 0.3
      for (let k = 0; k < dim; k++) v[k] += c[k] * w
    })
    // The noise has norm ~noise; the centroids have norm 1.
    for (let k = 0; k < dim; k++) v[k] += gauss(rnd) * noise / Math.sqrt(dim)
    return normalize(v)
  }
}

export function cosine(a, b) {
  let p = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { p += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return p / (Math.sqrt(na) * Math.sqrt(nb))
}
