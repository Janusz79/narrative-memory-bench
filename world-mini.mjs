// A tiny hand-written world, with the right answers also worked out by hand.
// It checks the reference and the engines against a modeling mistake, not
// just against each other.

const v = (...x) => Float32Array.from(x)

export function miniWorld() {
  const e = (id, type, name, extra = {}) => ({ id, type, name, subtype: null, truth_status: 'canon', visible_to: 'everyone', created_by: 'genesis',
    session: 0, created_at: '2026-01-05T00:00:00.000Z', description: name, vector: v(0, 0, 0, 1), ...extra })
  const entities = [
    e('z1', 'territory', 'Territory 1', { path: 'z1' }),
    e('z1a', 'zone', 'Zone 1A', { parent: 'z1', path: 'z1.z1a' }),
    e('z1b', 'zone', 'Zone 1B', { parent: 'z1', path: 'z1.z1b' }),
    e('gL1', 'place', 'Lago Nero', { subtype: 'lake', parent: 'z1a', path: 'z1.z1a.gL1', vector: v(1, 0, 0, 0) }),
    e('gL2', 'place', 'Lago Muto', { subtype: 'lake', parent: 'z1b', path: 'z1.z1b.gL2', vector: v(0.9, 0, 0.1, 0) }),
    e('gL3', 'place', 'Molo Vecchio', { subtype: 'pier', parent: 'z1a', path: 'z1.z1a.gL3', vector: v(0, 1, 0, 0) }),
    e('gP1', 'person', 'Leo', { subtype: 'pc', pc: true, vector: v(0, 0, 1, 0) }),
    e('gP2', 'person', 'Marta', { subtype: 'npc', vector: v(0, 0.2, 1, 0) }),
    e('gP3', 'person', 'Ettore', { subtype: 'npc', vector: v(0.1, 0.9, 0, 0) }),
    e('gO1', 'object', 'lantern', { subtype: 'lantern' }),
  ]
  const c = (id, entity, name, value, extra = {}) => ({ id, entity, name, value, valid_from: 0, valid_to: null, status: 'canon',
    visible_to: 'everyone', session: 0, version: 1, replaces: null, ...extra })
  const traits = [
    c('cZa', 'z1a', 'part_of', 'z1'), c('cZb', 'z1b', 'part_of', 'z1'),
    c('cL1', 'gL1', 'part_of', 'z1a'), c('cL2', 'gL2', 'part_of', 'z1b'), c('cL3', 'gL3', 'part_of', 'z1a'),
    c('c1', 'gL1', 'appearance', 'Lago Nero: the shore is muddy.'),
    c('c2', 'gL1', 'appearance', 'Lago Nero: there is a crypt underneath.', { visible_to: 'gm' }),
    c('c3', 'gP2', 'current_place', 'gL1'),
    c('c4', 'gP2', 'vital_status', 'alive'),
    c('c5', 'gP2', 'vital_status', 'dead', { valid_from: 5 }),
    c('c6', 'gO1', 'owner', 'gP3', { status: 'invalidated' }),
  ]
  const t = (id, author, source, kind, text, extra = {}) => ({ id, author, source, kind, text,
    pov_status: author === 'narrator' ? null : 'active', reason: null, truth_status: author === 'narrator' ? 'canon' : null,
    visible_to: 'everyone', created_by: 'table', created_at: '2026-02-01T00:00:00.000Z', session: 3, scene: null, importance: 5,
    attribute: null, value: null, valid_from: null, valid_to: null, vector: v(0, 0, 0, 1), ...extra })
  const testimonies = [
    t('t01', 'gP1', 'seen', 'event', 'Leo examines the shore.', { importance: 8, session: 3, vector: v(1, 0, 0, 0) }),
    t('t02', 'gP1', 'seen', 'description', 'Leo notices a light.', { importance: 5, session: 4, vector: v(0.8, 0.6, 0, 0) }),
    t('t03', 'gP1', 'told', 'memory', 'Marta told him Ettore is at the pier.', { importance: 6, session: 5, vector: v(0, 1, 0, 0) }),
    t('t04', 'gP1', 'seen', 'memory', 'Something old at the lake.', { importance: 2, session: 1, pov_status: 'withdrawn', reason: 'summarized' }),
    t('t05', 'gP2', 'seen', 'event', 'Marta sees Ettore at the pier.', { importance: 7, session: 5 }),
    t('t06', 'narrator', 'genesis', 'description', 'Lago Nero is deep.', { importance: 9, session: 0, vector: v(0.95, 0.05, 0, 0) }),
    t('t07', 'narrator', 'gm', 'relation', 'Marta hates Ettore.', { importance: 7, session: 2 }),
    t('t08', 'narrator', 'gm', 'description', 'Marta lives at the pier.', { attribute: 'current_place', value: 'gL3', valid_from: 2 }),
    t('t09', 'gP1', 'inferred', 'summary', 'Leo briefly remembers the lake.', { importance: 2, session: 1, vector: v(0, 0, 1, 0) }),
    t('t10', 'gP2', 'seen', 'description', 'Marta swears she is dead.', { attribute: 'vital_status', value: 'dead', valid_from: 1 }),
    t('t11', 'narrator', 'confirmed', 'confirmation', 'Marta sees Ettore at the pier.', { truth_status: 'proposed' }),
    t('t12', 'gP1', 'seen', 'presence', 'Leo was at Lago Nero with Marta.', { importance: 3, session: 4, vector: v(0, 0, 0, 1) }),
    t('t13', 'gP1', 'seen', 'memory', 'Lago Muto at night.', { pov_status: 'withdrawn', reason: 'faded' }),
  ]
  const a = (src, dst, type) => ({ src, dst, type })
  const edges = [
    a('t01', 'gL1', 'about'), a('t01', 'c1', 'touches'),
    a('t02', 'gL1', 'about'), a('t02', 'c2', 'touches'),
    a('t03', 'gL3', 'about'), a('t03', 'gP3', 'about'), a('t03', 'gP2', 'about'), a('t03', 't05', 'told_by'),
    a('t04', 'gL1', 'about'),
    a('t05', 'gL3', 'about'), a('t05', 'gP3', 'about'),
    a('t06', 'gL1', 'about'),
    a('t07', 'gP2', 'about'), a('t07', 'gP3', 'about'),
    a('t08', 'gP2', 'about'),
    a('t09', 'gL1', 'about'), a('t09', 't04', 'summarizes'),
    a('t10', 'gP2', 'about'),
    a('t11', 'gL3', 'about'), a('t11', 't05', 'refers_to'),
    a('t12', 'gL1', 'about'), a('t12', 'gP2', 'about'),
    a('t13', 'gL2', 'about'),
  ]
  return { params: { dim: 4, small: true }, entities, traits, testimonies, edges, tools: [], toolLinks: [],
    fresh: { entities: [], traits: [], testimonies: [], edges: [] } }
}

// The right answers, reasoned out by hand.
export const MINI_EXPECTED = {
  // Leo's active testimonies (t04 is summarized, t13 has faded), the entities
  // they point to, the traits they touch; c2 is secret.
  knows: { testimonies: ['t01', 't02', 't03', 't09', 't12'], entities: ['gL1', 'gL3', 'gP3', 'gP2'], traits: ['c1'] },
  lakes: { narrator: ['gL1', 'gL2'], gP1: ['gL1'] },
  pyramid: {
    gP1: [
      { entities: ['gL1', 'gP2'], traits: [], testimonies: [] },
      { entities: ['gL1', 'gP2'], traits: ['c1'], testimonies: [] },
      { entities: ['gL1', 'gP2'], traits: ['c1'], testimonies: ['t01'] },
      { entities: ['gL1', 'gP2'], traits: ['c1'], testimonies: ['t01', 't02', 't09', 't12'] },
      { entities: ['gL1', 'gP2'], traits: ['c1'], testimonies: ['t01', 't02', 't09', 't12', 't04'] },
    ],
    narrator: [
      { entities: ['gL1', 'gP2'], traits: [], testimonies: [] },
      { entities: ['gL1', 'gP2'], traits: ['cL1', 'c1', 'c2', 'c3', 'c4', 'c5'], testimonies: [] },
      { entities: ['gL1', 'gP2'], traits: ['cL1', 'c1', 'c2', 'c3', 'c4', 'c5'], testimonies: ['t01', 't06'] },
      { entities: ['gL1', 'gP2'], traits: ['cL1', 'c1', 'c2', 'c3', 'c4', 'c5'], testimonies: ['t01', 't02', 't06', 't09', 't12'] },
      { entities: ['gL1', 'gP2'], traits: ['cL1', 'c1', 'c2', 'c3', 'c4', 'c5'], testimonies: ['t01', 't02', 't06', 't09', 't12', 't04', 't07'] },
    ],
  },
  aboutSomeone: { narrator: ['t03', 't05', 't07'], gP1: ['t03'] },
  dial: ['t03', 't01', 't02', 't12', 't09'],
  spider: [['c3', 't08'], ['c4', 'c5']],
  similarMemory: ['t01', 't02'],
  // Duplicates in a scene at Lago Nero with Leo: the places in zone 1A (the
  // lake itself and the pier), Leo, and Marta who is at the lake (c3).
  duplicatesScene: ['gL1', 'gL3', 'gP1', 'gP2'],
}
