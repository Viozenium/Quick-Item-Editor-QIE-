# Quick Item Editor (QIE)

Modulo per **Foundry VTT** (v13 / v14, sistema **D&D 5e**) che aggiunge un pulsante
**"Modifica globale"** nella barra laterale degli Item e apre una finestra dedicata
per modificare in massa gli oggetti del mondo.

## Obiettivo finale

- Pulsante **Modifica globale** nella sezione *Items*.
- Finestra separata con **tutti** gli oggetti del mondo, raggruppati per cartella.
- Cartelle **a cascata** (apri/chiudi), con gli stessi nomi della sidebar
  (*Mercante di armature*, *Mercante d'arte*, ecc.).
- **Ricerca** per nome e **filtri** su titolo, peso, prezzo, descrizione, rarità.
- **Modifica inline** di titolo, peso, prezzo, descrizione e rarità.
- **Salvataggio in tempo reale**.

## Note

- Il pulsante e la finestra sono visibili solo al **Game Master**.
- Il modulo usa `ApplicationV2`, quindi non dipende dalle API deprecate rimosse in v14.

## Licenza

MIT - vedi [LICENSE](LICENSE).

## Changelog

### 0.4.3 - Correzioni su salvataggio, contenitori e compatibilità dnd5e 6

- Rarità compatibile con dnd5e 6.x, dove il campo salvato è `system.rarities`: si può assegnare a un oggetto che non ne ha, togliere, e gli oggetti con più rarità mostrano la combinazione. Resta compatibile con dnd5e 5.x.
- Peso letto e scritto nell'unità dell'oggetto, mostrata accanto al valore. Il filtro sul peso converte tutto nell'unità del mondo.
- Gli oggetti non identificati mostrano e modificano il nome vero, non quello fittizio. La ricerca li trova con entrambi.
- Gli oggetti dentro i contenitori compaiono sotto il proprio contenitore, prima mancavano dall'elenco.
- Un campo svuotato o incompleto non viene più salvato come 0 mentre si scrive, e il titolo cancellato non ricompare sotto le dita. Alla conferma il campo mostra sempre il valore salvato.
- La rotella del mouse non modifica più pesi e prezzi mentre si scorre l'elenco.
- Descrizione: salvati anche a capo, grassetto e gli altri comandi della barra, nessuna modifica persa chiudendo la riga o la finestra, avviso se il testo viene cambiato anche altrove. L'editor si apre già pronto per scrivere.
- Il segnale verde compare solo se la modifica è stata davvero salvata, e ora anche sulla descrizione.
- Con un filtro attivo la riga in modifica resta visibile finché non se ne esce, e le cartelle chiuse a mano restano chiuse.
- Gli oggetti di attori e compendi non ridisegnano più la finestra, che si aggiorna invece quando un oggetto cambia cartella. Il ridisegno aspetta che si finisca di scrivere.
- Ricerca nelle descrizioni: riconosciute le entità HTML e le parole formattate a metà.
- Intestazione delle colonne opaca, pulsante dei filtri evidenziato quando ce ne sono di attivi.

### 0.4.2 - Area di scrittura della descrizione

- L'altezza dell'editor non dipende piu dai nomi delle classi interne di prose-mirror, che cambiano tra le versioni di Foundry: cresce qualunque discendente che non sia la barra dei menu. Con il solo fix della 0.4.1 l'area di testo restava alta pochi pixel.
- L'area editabile e agganciata alla classe .ProseMirror, applicata dalla libreria stessa e quindi stabile a prescindere dai wrapper.
- Fondo con contrasto garantito sull'area editabile, cosi il testo non si confonde con il canvas di gioco che traspare dietro la finestra.

### 0.4.1 - Leggibilita dei menu a tendina e dell'editor di descrizione

- Le voci dei menu a tendina non sono piu bianche su bianco: con lo sfondo del select trasparente il browser disegnava la tendina in bianco, mentre il testo ereditava il colore chiaro del tema.
- L'area di scrittura della descrizione ha ora un'altezza minima esplicita, fuori da una scheda l'editor ProseMirror non la riceve dal contenitore e restava collassata, lasciando visibile solo la barra dei menu.

### 0.4.0 - Modifica inline e salvataggio in tempo reale

- Titolo, rarita, peso e prezzo (valore e valuta) modificabili direttamente nella riga.
- Descrizione modificabile in un editor ProseMirror espandibile sotto la riga.
- Salvataggio automatico 500 ms dopo l'ultimo tasto, immediato su invio, blur e menu a tendina.
- Riscontro visivo verde/rosso sull'esito e ripristino della riga in caso di errore.
- I controlli non compaiono sugli oggetti privi del campo nello schema (magie, privilegi).
- Sincronizzazione con le modifiche fatte altrove tramite gli hook di Foundry.
- Intestazione di colonne fissata in cima, rientro spostato sulla riga per mantenere le colonne allineate a ogni livello di annidamento.
- Pulsanti Ricarica l'elenco e Apri la scheda.

### 0.3.1 - Percorso del modulo derivato da import.meta.url

- Il nome della cartella non e piu scritto a mano, dopo la rinomina dell'id nel manifest i template venivano cercati in un percorso inesistente (ENOENT).

### 0.3.0 - Ricerca e filtri

- Campo di ricerca per titolo, normalizzato per maiuscole e accenti.
- Pannello filtri con descrizione, rarita, peso min/max e prezzo min/max.
- Prezzi convertiti in monete d'oro prima del confronto, cosi valute diverse restano confrontabili.
- Cartelle senza risultati nascoste, cartelle con risultati aperte in automatico.
- Colonne rarita, peso e prezzo nelle righe e contatore dei risultati.

### 0.2.0 - Albero cartelle a cascata

- L'albero deriva da `game.items.tree`, gerarchia, ordine e modalita di ordinamento seguono la sezione Items della barra laterale.
- Partial Handlebars ricorsivo con elementi `<details>` annidati.
- Colori delle cartelle ripresi dal documento Folder e conteggio ricorsivo degli oggetti.
- Pulsanti Espandi tutto e Comprimi tutto, stato di apertura persistente tra i render.

### 0.1.0 - Pulsante e finestra

- Manifest compatibile con Foundry v13 e v14, sistema D&D 5e.
- Pulsante Modifica globale iniettato nella barra laterale degli Item, visibile al solo GM.
- Finestra `GlobalItemEditor` basata su ApplicationV2, in istanza singola.
- Localizzazione italiano/inglese.
