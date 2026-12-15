# narrative-memory-bench

**An AI game master's memory, built three times: in Postgres, Neo4j and Oxigraph.**

*[Leggi in italiano](README.it.md)*

I'm building TellMaster, a tool for tabletop role-playing groups where an AI helps the game master. To be useful, the AI needs a memory, and not just any memory. A player character should only know what they've seen, heard or been told. The GM sees everything. And the "truth" of the world is a separate thing again.

That kind of memory looks like a graph, so I assumed I'd need a graph database. Before choosing, I built the same memory model in several databases and asked all of them the same questions on the same synthetic campaign. This repo is round 5 of that benchmark, the one the decision was based on.

**Short version:** Postgres won. It was the fastest, or close to it, on almost every question, and by far on vector search. Neo4j was faster when it had to walk paths. Oxigraph gets fast only when you write each query by hand in the right order. Every engine had at least one bug that only showed up when its answers were checked against a plain JavaScript reference.

## The model

The world is made of **entities** (people, places, objects, zones, territories), **traits** (versioned facts about an entity: where someone lives, whether they're alive, who owns an object) and **testimonies**.

A testimony is something someone saw, did, remembers or was told. Every testimony has an author, who is either a character or the narrator. It also has a source (seen, told, inferred, confused, implanted…), an importance, a session and a status. Edges link testimonies to the entities they're about, to the traits they touch, and to other testimonies (told by, summarizes, refers to).

- **A character's point of view** is their own active testimonies, plus whatever those testimonies point to. Secret traits stay out.
- **The GM's view** is everything.
- **The truth** is the narrator's confirmed testimonies plus the canon traits.

## The world

The world is synthetic and seeded: no AI calls, and the same seed always gives the same world. It's a 100-session campaign set on the Tuscan coast. There are five player characters (Leo, Ada, Bruno, Clara, Dario), about 1,450 NPCs, 2,100 places, 600 objects and an adventure every five sessions. The generator also plants contradictions for the spider to find, and others it must *not* report.

| | Full world | `--small` |
|---|---:|---:|
| Entities | 4,214 | 281 |
| Traits | 60,681 | 5,272 |
| Testimonies | 213,467 | 13,758 |
| Edges | 321,669 | 19,574 |

What Leo knows comes to 7,363 testimonies, 884 entities and 585 traits: 3% of the testimonies and 21% of the entities.

## The questions

| | Question | Views |
|---|---|---|
| Q1 | What does this character know: active testimonies, the entities they point to, the non-secret traits they touch | Leo, Ada |
| Q2a | Duplicates: the 10 entities most similar to a new text, seen from the narrator. Also restricted to the current scene, and with an HNSW index | GM |
| Q2b | Similar memory: the 10 most similar testimonies, only inside this character's own stream | Leo, Ada, an NPC |
| Q3 | How many lakes in this territory (a walk down the place tree) | Leo, Ada, GM |
| Q4 | The "pyramid" on a place, from P0 (who's there) to P4 (everything, summaries unpacked) | Leo, Ada, GM |
| Q5 | "Who's angry with So-and-so": the package to hand to the model | Leo, GM |
| Q6 | The dial: the 150 most important and most recent testimonies, with their entities | Leo, Ada, an NPC |
| Q7 | The spider: contradictions inside the truth | GM |
| Q8 | The GM's lore archive: the 10 most similar narrator testimonies, exact and with HNSW | GM |
| W1 | Write a session: 1,725 rows in one transaction | |
| W2 | Confirm into the truth: 250 narrator testimonies, 10 traits get a new version | |
| W3 | A round of summaries: 5 summaries, 30 testimonies withdrawn | |

**Method:**
- At least 30 calls per question and per view, with rotating arguments. The first call is kept apart; then median, p90 and max.
- Every answer is compared with the JavaScript reference (`engines/reference.mjs`). The reference itself is checked against a tiny hand-written world with hand-written answers (`world-mini.mjs`).
- Each container gets 4 GB of memory.
- Concurrency: 8 clients for 15 seconds, alone and while a session is being written.
- Cold start: restart the container, then time the first and second call.
- Token counts come from Anthropic's `count_tokens` API.

## Results

Measured on 25 October 2026, on a Windows desktop with Docker Desktop. Postgres 18 + pgvector 0.8.7, Neo4j 2026.10 Community, Oxigraph 0.5.13. Times are medians, in milliseconds. **Every answer matched the reference**; the only exceptions are the approximate vector indexes, where the table shows recall.

| Question | Postgres | Neo4j | Oxigraph |
|---|---:|---:|---:|
| Q1 what Leo knows | 54 | **28** | 69 |
| Q2a duplicates, exact | **11** | 140 | 12 |
| Q2a duplicates in the scene | **4.1** | 58 | 649 |
| Q2a with the index (recall) | **1.4 (1.00)** | 50 (0.99) | — |
| Q2b Leo's similar memory | **24** | 203 | 89 |
| Q3 lakes, Leo / GM | 5.4 / 3.0 (with `ltree` 3.4 / 0.8) | 6.5 / 4.4 | 6.3 / 6.9 |
| Q4 Leo's pyramid, P1 / P4 | **11** / 58 | 13 / **32** | 106 / 196 |
| Q4 GM's pyramid, P0 / P1 / P4 | 9.3 / 20 / 94 | **7.7 / 13 / 25** | 112 / 227 / 1,802 |
| Q5 about someone, Leo / GM | **3.5 / 3.9** | 3.8 / 7.5 | 4.7 / 35 |
| Q6 Leo's dial | **8.4** | 18 | 253 |
| Q7 spider | **30** | 191 | 444 |
| Q8 archive, exact | **150** | 3,095 | 863 |
| Q8 with the index (recall) | **4.6–6.6 (0.77–0.93)** | 55–66 (0.32–0.93) | — |

| | Postgres | Neo4j | Oxigraph |
|---|---|---|---|
| Load | 77 s, plus 38 s for indexes | 110 s | 51 s, plus vectors in Postgres |
| Container memory, loaded | 1.17 GiB | 2.9–3.0 GiB | 1.6–2.2 GiB, plus Postgres for vectors |
| W1, one session (1,725 rows) | **274 ms** | 574 ms | 451 ms |
| W2, confirmation (260 rows) | 420 ms | **245 ms** | 715 ms (p90 6.3 s) |
| W3, summaries (35 rows) | 57 ms | 84 ms | **20 ms** |
| 8 clients: median / p90, answers per second | 67 / 116 ms, **116/s** | 34 / 318 ms, 68/s | 131 / 251 ms, 59/s |
| Cold start, Q1 first → second call | 101 → 59 ms | 4,215 → 61 ms | 113 → 96 ms, after ~70 s to become ready |

Postgres ran in four variants. The place tree was walked with a recursive query, with `ltree` or with a closure table. History was kept either as rows in one table or as a current table plus a history table. `ltree` and the closure table made Q3 2-4 times faster, but every variant stayed under 6 ms. The two ways of keeping history made no difference worth mentioning.

## What I learned

1. **Postgres came first, or nearly first, almost everywhere, and by a wide margin on vectors.** Exact Q8 took 150 ms in Postgres, 3.1 s in Neo4j and 0.9 s in Oxigraph. Neo4j wins where you walk paths: Q1 in 28 ms against 54, the GM's pyramid at P4 in 25 against 94. But every graph question stays under 100 ms in both.
2. **A point of view built from a character's own testimonies stays small.** Everything Leo knows is 7,363 testimonies. His pyramid costs under 200 ms in every engine and fits in under 7,500 tokens.
3. **The hard part is the model, not the database.** From P1 up, the GM's pyramid comes to 200-380 thousand tokens: the 86 entities of a single place drag about 4,400 appearance traits along with them. That doesn't fit in a prompt with any engine. It needs a filter or another way to climb, and that's a design problem.
4. **Oxigraph doesn't reorder query blocks.** Put the `GRAPH { … }` block that says "active testimony" before the one that says "about place X" and it scans all 213,000 testimonies: 1.5 s instead of 20 ms for the same answer. Rewriting the queries took the GM's pyramid from 24.7 s to 227 ms, and Leo's Q5 from 31 s to 4.7 ms. The spider didn't finish in 5 minutes until SPARQL just read the claims and Node built the pairs (444 ms). After a restart, Oxigraph accepts connections about 70 s before it actually answers.
5. **HNSW recall on the archive is low** (0.77-0.93 in Postgres, 0.32-0.93 in Neo4j). Many narrator descriptions repeat word for word, so many vectors are identical, and that probably hurts the index graph. With 140,000 vectors, exact search at 150 ms is usable.
6. **Writes aren't a problem.** A whole session costs 0.3-0.6 s in all three engines.
7. **Check every engine against a reference.** The hand-written world passed, but the big world still found five defects:
   - In a single `MATCH`, Cypher never goes through the same relationship twice. So `(place)-[:PART_OF]->(zone)<-[:PART_OF]-(p)` left out the place itself. This was wrong in 7 cases out of 16.
   - One SPARQL query was missing `GRAPH` and only saw the empty default graph. Wrong in 16 cases out of 16.
   - Recall was underestimated: an index row with the same score as the 10th row counts as the 10th.
   - The Oxigraph cold start needed to wait for a real answer, not just a connection.
   - The Oxigraph engine had no write path at all.

   Earlier rounds (not included here) also tried TypeDB and SurrealDB. TypeDB lost data silently, twice; the Neo4j planner was off by a factor of ten on one query; SurrealDB returned arrays of arrays. Both were dropped before round 5.

**The decision:** Postgres only, with `ltree` for places, one table for history, and exact vector search for as long as it's fast enough.

## Run it yourself

You need Node 22 or newer and Docker.

```bash
npm install
docker compose up -d

# 1. The engines against the hand-written world
node check-mini.mjs reference,postgres,neo4j,oxigraph

# 2. A quick run: small world, fake vectors, no API key needed
npm run smoke

# 3. The full round (real embeddings and token counts)
python -m venv .venv && .venv/bin/pip install -r requirements.txt   # Windows: .venv\Scripts\pip
export ANTHROPIC_API_KEY=...        # or add --skip-tokens
npm run bench -- round-5
```

Reports go to `results/<run>.md` and `.json`.

- The full world needs about 14 GB of RAM for Node.
- The first full run computes the embeddings with voyage-4-nano on CPU, which takes about two hours. After that they're cached in `.cache/`.
- `--vectors fake` gives each text a random vector derived from its hash. That's enough to check the queries, not the search quality.

Options: `--engines postgres,neo4j`, `--runs 30`, `--small`, `--vectors fake`, `--skip-load`, `--skip-tokens`, `--skip-concurrency`, `--skip-cold`, `--only "Q8 archive"`.

## Files

| | |
|---|---|
| `world-base.mjs` | The seeded base campaign: clusters, sessions, scenes, adventures, planted contradictions |
| `world.mjs` | Reshapes it into the testimony model and builds the questions |
| `world-mini.mjs`, `check-mini.mjs` | The hand-written world and its check |
| `engines/reference.mjs` | Every question in plain JavaScript: the ground truth |
| `engines/postgres.mjs` | Postgres + pgvector, in four variants (see `engines.mjs`) |
| `engines/neo4j.mjs` | Neo4j, Cypher |
| `engines/oxigraph.mjs` | Oxigraph, SPARQL, one named graph per author; vectors in pgvector |
| `bench.mjs` | Runs everything: measurements, checks, writes, concurrency, cold start, tokens |
| `embeddings.mjs`, `embed.py` | voyage-4-nano embeddings, cached per text |
| `tokens.mjs` | Token counts through Anthropic's `count_tokens` |

## Limits

- **The texts are synthetic**, so search quality isn't really measured. The right duplicate was in the top 10 in 82% of cases, and in 94% within the scene. With real text that could change completely.
- **The cold start is only half-cold.** Docker Desktop doesn't empty the virtual machine's cache.
- **Concurrency means 8 clients** running on the same machine as the database.
- **Token counts cover only the packages**, without the prompt's instructions or the answer.
- **Language.** The original run used the same generator with Italian text. In this version the world's prose is in English (names stay Italian). The world's shape is identical: same counts, same answers. Numbers that depend on the text, like embedding search and token counts, would shift a little.
- **What isn't included:** the tests on many worlds in one database (one table vs. a partition per world, and row-level security).

## License

MIT. See [LICENSE](LICENSE).

---

Davide Simoncini, Italian-American developer based in Tuscany. [vcloudz.it](https://vcloudz.it) · [LinkedIn](https://www.linkedin.com/in/davide-simoncini-92a8397)
