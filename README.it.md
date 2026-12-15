# narrative-memory-bench

**La memoria di un master AI, costruita tre volte: in Postgres, Neo4j e Oxigraph.**

*[Read in English](README.md)*

Sto costruendo TellMaster, uno strumento per i gruppi di gioco di ruolo da tavolo in cui un'intelligenza artificiale aiuta il master. Per servire a qualcosa, l'AI deve avere una memoria, e non una qualsiasi. Un personaggio deve sapere solo quello che ha visto, sentito o che gli hanno raccontato. Il master vede tutto. E la "verità" del mondo è ancora un'altra cosa.

Una memoria così somiglia a un grafo, quindi pensavo che mi servisse un database a grafo. Prima di scegliere ho costruito lo stesso modello in più database e ho fatto a tutti le stesse domande, sulla stessa campagna sintetica. Questo repository è il giro 5 di quel banco di prova, quello su cui ho deciso.

**In breve:** ha vinto Postgres. È stato il più veloce, o quasi, su quasi tutte le domande, e di molto sulla ricerca vettoriale. Neo4j è più veloce quando c'è da camminare nel grafo. Oxigraph diventa veloce solo se ogni query si scrive a mano nell'ordine giusto. Ogni motore ha avuto almeno un errore, e si è visto solo confrontando le sue risposte con un riferimento scritto in JavaScript.

## Il modello

Il mondo è fatto di **esistenti** (persone, luoghi, oggetti, zone, territori), di **caratteristiche** (fatti con le loro versioni: dove abita qualcuno, se è vivo, di chi è un oggetto) e di **testimonianze**.

Una testimonianza è qualcosa che qualcuno ha visto, fatto, ricorda o si è sentito raccontare. Ogni testimonianza ha un autore, che è un personaggio oppure il narratore. Ha anche una fonte (visto, raccontato, dedotto, confuso, impiantato…), un'importanza, una sessione e uno stato.

- **Il punto di vista di un personaggio** sono le sue testimonianze attive, più ciò a cui puntano. Le caratteristiche segrete restano fuori.
- **Il master** vede tutto.
- **La verità** sono le testimonianze confermate del narratore più le caratteristiche vere.

## I risultati

Misurati il 25 ottobre 2026, su un PC Windows con Docker Desktop, sullo stesso mondo per tutti: 4.214 esistenti, 60.681 caratteristiche, 213.467 testimonianze e 321.669 archi. Tempi in millisecondi, mediana. **Tutte le risposte sono uguali a quelle del riferimento**, tranne quelle degli indici vettoriali, che sono approssimati per costruzione.

| Domanda | Postgres | Neo4j | Oxigraph |
|---|---:|---:|---:|
| Q1 che cosa sa Leo | 54 | **28** | 69 |
| Q2a doppioni, esatti | **11** | 140 | 12 |
| Q2b ricordo simile di Leo | **24** | 203 | 89 |
| Q4 piramide del master, P4 | 94 | **25** | 1.802 |
| Q6 manopola di Leo | **8,4** | 18 | 253 |
| Q7 spider (contraddizioni) | **30** | 191 | 444 |
| Q8 archivio, esatto | **150** | 3.095 | 863 |
| Scrivere una sessione (1.725 righe) | **274** | 574 | 451 |

La tabella completa, il metodo e i limiti sono nel [README in inglese](README.md).

## Che cosa ho imparato

1. **Postgres è primo o quasi dappertutto, e di molto sui vettori.** Neo4j vince dove si cammina, ma tutte le domande di grafo restano sotto i 100 ms in tutti e due.
2. **Il punto di vista fatto delle proprie testimonianze resta piccolo:** tutto ciò che sa Leo sono 7.363 testimonianze, e la sua piramide sta sotto i 7.500 token.
3. **Il problema vero è il modello, non il database.** La piramide del master, da P1 in su, fa 200-380 mila token, con qualunque motore.
4. **Oxigraph non riordina i blocchi della query:** lo stesso risultato costa 20 ms o 1,5 s secondo l'ordine in cui è scritta. Dopo un riavvio non risponde per circa 70 secondi.
5. **Ogni motore va controllato contro un riferimento.** Il mondo grande ha trovato cinque errori che il mondo scritto a mano non vedeva.

**La decisione:** solo Postgres, con `ltree` per i luoghi, una tabella sola per la storia e la ricerca vettoriale esatta finché basta.

## Provarlo

Servono Node 22 o più recente e Docker.

```bash
npm install
docker compose up -d
node check-mini.mjs reference,postgres,neo4j,oxigraph
npm run smoke
```

## Licenza

MIT. Vedi [LICENSE](LICENSE).

---

Davide Simoncini, sviluppatore freelance a Viareggio. [vcloudz.it](https://vcloudz.it) · [LinkedIn](https://www.linkedin.com/in/davide-simoncini-92a8397)
