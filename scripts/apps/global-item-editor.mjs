import { FIELDS, MODULE_ID, MODULE_PATH } from "../constants.mjs";
import {
  MULTIPLE_RARITIES,
  buildUpdate,
  currencyChoices,
  defaultWeightUnit,
  extraDenomination,
  extraRarity,
  normalize,
  rarityChoices,
  readItem,
  searchEntry,
  weightUnitLabel,
} from "../item-data.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Ritardo prima di salvare mentre si digita, in millisecondi. */

const SAVE_DELAY = 500;

/**
 * Finestra di modifica globale degli oggetti del mondo.
 * I valori sono modificabili direttamente nelle righe e vengono salvati sul documento senza conferma esplicita.
 */
export class GlobalItemEditor extends HandlebarsApplicationMixin(
  ApplicationV2,
) {
  /** Istanza singleton, così il pulsante non apre finestre duplicate. */
  static #instance = null;

  /** Identifica gli update partiti da questa finestra, per distinguerli da quelli fatti altrove. */
  #token = foundry.utils.randomID();

  /** ID delle cartelle espanse dall'utente, conservati tra un render e l'altro. */
  #expanded = new Set();

  /** ID degli oggetti con la descrizione aperta, conservati tra un render e l'altro. */
  #descriptions = new Set();

  /**
   * Indice dei valori normalizzati, per ID oggetto.
   * Viene ricostruito a ogni render. */
  #index = new Map();

  /** Oggetti contenuti in altri oggetti, per ID del contenitore. */
  #contents = new Map();

  /** Timer di salvataggio in sospeso, uno per campo in modifica. */
  #saveTimers = new Map();

  /** Scritture in corso, per "idOggetto:campo": quelle sullo stesso campo vanno eseguite in ordine. */
  #writes = new Map();

  /** Campi in cui l'utente ha scritto da quando hanno il focus. */
  #dirty = new WeakSet();

  /** Stato degli editor di descrizione aperti, vedi `#buildDescriptionRow`. */
  #editors = new WeakMap();

  /** Hook registrati mentre la finestra è aperta. */
  #hooks = [];

  /** Stato corrente dei filtri, conservato tra un render e l'altro. */
  #filters = {
    name: "",
    description: "",
    rarity: "",
    weightMin: null,
    weightMax: null,
    priceMin: null,
    priceMax: null,
  };

  /** Il pannello dei filtri è aperto? */
  #filtersOpen = false;

  /** C'è un ridisegno rimandato perché l'utente stava scrivendo? */
  #renderPending = false;

  /** Ridisegno differito, per non ricostruire l'albero a ogni singolo evento. */
  #rerender = foundry.utils.debounce(() => {
    if (!this.rendered) return;

    // Ricostruire i campi mentre l'utente scrive gli toglierebbe il focus, si aspetta che esca dal campo.

    this.#renderPending = this.#isTyping;
    if (!this.#renderPending) this.render();
  }, 250);

  /** Riapplica i filtri dopo una modifica ai dati, senza riaprire le cartelle chiuse a mano. */
  #refilter = foundry.utils.debounce(() => {
    if (this.rendered) this.#applyFilters({ reveal: false });
  }, 300);

  static DEFAULT_OPTIONS = {
    id: "qie-global-item-editor",
    tag: "div",
    classes: ["qie", "qie-global-item-editor"],
    window: {
      title: "QIE.WindowTitle",
      icon: "fas fa-table-list",
      resizable: true,
    },
    position: {
      width: 1040,
      height: 720,
    },
    actions: {
      expandAll: GlobalItemEditor.#onExpandAll,
      collapseAll: GlobalItemEditor.#onCollapseAll,
      toggleFilters: GlobalItemEditor.#onToggleFilters,
      clearFilters: GlobalItemEditor.#onClearFilters,
      refresh: GlobalItemEditor.#onRefresh,
      openSheet: GlobalItemEditor.#onOpenSheet,
      toggleDescription: GlobalItemEditor.#onToggleDescription,
    },
  };

  static PARTS = {
    main: {
      template: `${MODULE_PATH}/templates/global-item-editor.hbs`,
      scrollable: [".qie-body"],
    },
  };

  /** Apre (o porta in primo piano) l'editor globale. */
  static show() {
    if (!game.user.isGM) {
      ui.notifications.warn(game.i18n.localize("QIE.Notify.GMOnly"));
      return null;
    }
    GlobalItemEditor.#instance ??= new GlobalItemEditor();
    const app = GlobalItemEditor.#instance;
    if (app.rendered) app.bringToFront();
    else app.render({ force: true });
    return app;
  }

  /*  Contesto */

  // L'albero è quello della collection, stesso ordine e stessa gerarchia della barra laterale, modalità di ordinamento dell'utente compresa.

  /** @override */
  async _prepareContext(options) {
    // Il contesto si legge dai documenti, le modifiche ancora in sospeso vanno salvate prima o il ridisegno le farebbe sparire.

    await this.#flush();
    this.#renderPending = false;

    const context = await super._prepareContext(options);
    if (!game.items.tree) game.items.initializeTree?.();

    this.#index.clear();
    this.#contents = GlobalItemEditor.#groupByContainer();
    const root = this.#buildNode(game.items.tree, 0, true);

    // L'albero di dnd5e può escludere altri oggetti (es. due contenitori uno dentro l'altro), qui devono esserci tutti.

    for (const item of game.items) {
      root.entries.push(...this.#prepareBranch(item, 0));
    }

    return Object.assign(context, {
      tree: root,
      hasItems: game.items.size > 0,
      countLabel: game.i18n.format("QIE.ItemCount", { count: game.items.size }),
      folderLabel: game.i18n.format("QIE.FolderCount", {
        count: root.folderCount,
      }),
      filtersOpen: this.#filtersOpen,
      rarities: rarityChoices(),
      currencies: currencyChoices(),
      weightUnit: weightUnitLabel(defaultWeightUnit()),
    });
  }

  /**
   * Oggetti che si trovano dentro un contenitore del mondo. dnd5e li toglie da `game.items.tree`.
   * @returns {Map<string, Item[]>}
   */
  static #groupByContainer() {
    const groups = new Map();
    for (const item of game.items) {
      const container = item._source.system?.container;
      if (!container || !game.items.has(container)) continue;
      if (!groups.has(container)) groups.set(container, []);
      groups.get(container).push(item);
    }

    const compare =
      game.items.sortingMode === "a"
        ? (a, b) => a.name.localeCompare(b.name, game.i18n.lang)
        : (a, b) => a.sort - b.sort;
    for (const group of groups.values()) group.sort(compare);
    return groups;
  }

  /**
   * Converte un nodo dell'albero della collection in un nodo di rendering.
   * @param {object} node   Nodo di `game.items.tree`.
   * @param {number} depth  Profondità di annidamento, usata per il rientro.
   * @param {boolean} isRoot
   * @returns {object}
   */
  #buildNode(node, depth = 0, isRoot = false) {
    const childDepth = isRoot ? 0 : depth + 1;
    const children = (node?.children ?? [])
      .filter((child) => child.visible !== false)
      .map((child) => this.#buildNode(child, childDepth));
    const entries = (node?.entries ?? []).flatMap((item) =>
      this.#prepareBranch(item, childDepth),
    );

    const total =
      entries.length + children.reduce((sum, child) => sum + child.total, 0);
    const folderCount =
      children.length +
      children.reduce((sum, child) => sum + child.folderCount, 0);

    if (isRoot) return { children, entries, total, folderCount };

    const folder = node.folder;
    return {
      id: folder?.id ?? null,
      name: folder?.name ?? game.i18n.localize("QIE.Uncategorized"),
      colorStyle: GlobalItemEditor.#folderColorStyle(folder),
      expanded: this.#expanded.has(folder?.id),
      depth,
      children,
      entries,
      total,
      folderCount,
    };
  }

  /**
   * Righe di un oggetto e, subito sotto e rientrato, di tutto il suo contenuto.
   * @param {Item} item
   * @param {number} depth
   * @param {boolean} contained
   * @returns {object[]}
   */
  #prepareBranch(item, depth, contained = false) {
    if (this.#index.has(item.id)) return [];
    const rows = [this.#prepareItem(item, depth, contained)];
    for (const child of this.#contents.get(item.id) ?? []) {
      rows.push(...this.#prepareBranch(child, depth + 1, true));
    }
    return rows;
  }

  /**
   * Dati di rendering di un singolo oggetto, popola anche l'indice di ricerca.
   * @param {Item} item
   * @param {number} depth
   * @param {boolean} contained  L'oggetto è mostrato sotto il proprio contenitore?
   */
  #prepareItem(item, depth, contained) {
    const data = readItem(item);
    this.#index.set(item.id, searchEntry(item, data));

    const typeLabel = CONFIG.Item?.typeLabels?.[item.type];
    return {
      ...data,
      depth,
      contained,
      typeLabel: typeLabel ? game.i18n.localize(typeLabel) : item.type,
      weightLabel: weightUnitLabel(data.weightUnits),
      extraRarity: extraRarity(data),
      extraDenomination: extraDenomination(data),
    };
  }

  /**
   * Riproduce la colorazione delle cartelle della barra laterale.
   * @param {Folder|null} folder
   * @returns {string} Dichiarazioni CSS inline (eventualmente vuote).
   */
  static #folderColorStyle(folder) {
    const color = folder?.color;
    if (!color) return "";
    const css = color.css ?? String(color);
    return `--qie-folder-color: ${css};`;
  }

  /*  Ciclo di vita */

  /** @override */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);

    // Le modifiche fatte altrove (scheda oggetto) devono riflettersi qui.
    // Gli hook scattano anche per gli oggetti di attori e compendi, che non riguardano questa finestra.

    const isWorld = (document) => !document.parent && !document.pack;

    this.#registerHook("updateItem", (item, changes, operation) => {
      if (isWorld(item)) this.#onItemUpdated(item, changes, operation);
    });
    for (const hook of ["createItem", "deleteItem"]) {
      this.#registerHook(hook, (item) => {
        if (isWorld(item)) this.#rerender();
      });
    }
    for (const hook of ["createFolder", "updateFolder", "deleteFolder"]) {
      this.#registerHook(hook, (folder) => {
        if (folder.type === "Item" && isWorld(folder)) this.#rerender();
      });
    }
  }

  /**
   * @param {string} hook
   * @param {Function} handler
   */
  #registerHook(hook, handler) {
    this.#hooks.push([hook, Hooks.on(hook, handler)]);
  }

  /** @override */
  async _preClose(options) {
    await super._preClose(options);

    // I campi sono ancora nel documento: quello che è stato appena scritto va salvato, non buttato. La chiusura non aspetta l'esito.

    this.#flush();
  }

  /** @override */
  _onClose(options) {
    super._onClose(options);
    for (const [hook, id] of this.#hooks) Hooks.off(hook, id);
    this.#hooks = [];
    for (const timer of this.#saveTimers.values()) clearTimeout(timer);
    this.#saveTimers.clear();
    if (GlobalItemEditor.#instance === this) GlobalItemEditor.#instance = null;
  }

  /*  Interazione */

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);

    // Lo stato aperto/chiuso viene registrato dal click sul summary e non dall'evento "toggle": quest'ultimo scatta anche per le aperture automatiche del filtraggio.

    for (const summary of this.element.querySelectorAll(
      ".qie-folder > .qie-details > summary",
    )) {
      summary.addEventListener("click", () => {
        const details = summary.closest(".qie-details");
        const id = summary.closest(".qie-folder")?.dataset.folderId;
        if (!id) return;
        if (details.open) this.#expanded.delete(id);
        else this.#expanded.add(id);
      });
    }

    // Lo stato del filtro si aggiorna subito, il ridisegno è ritardato, l'evento non sopravvivrebbe al debounce, il valore del campo sì.

    const applyDebounced = foundry.utils.debounce(
      () => this.#applyFilters(),
      150,
    );
    for (const input of this.element.querySelectorAll("[data-filter]")) {
      input.value = this.#filters[input.dataset.filter] ?? "";

      const handler = () => {
        this.#readFilter(input);
        applyDebounced();
      };
      input.addEventListener("input", handler);
      input.addEventListener("change", handler);
    }

    // Delega sul contenitore: un ascoltatore per campo sarebbe insostenibile con centinaia di oggetti, e non coprirebbe le righe descrizione aggiunte dopo.

    const body = this.element.querySelector(".qie-body");
    body?.addEventListener("input", (event) => {
      const field = event.target.closest?.("[data-field]");
      if (field) this.#scheduleSave(field);
    });
    body?.addEventListener("change", (event) => {
      const field = event.target.closest?.("[data-field]");
      if (!field) return;

      // Dentro l'editor di testo ci sono altri campi (es. il codice HTML): solo il "change" dell'editor stesso indica un salvataggio.

      if (field === event.target) this.#saveField(field, { commit: true });
      else this.#scheduleSave(field);
    });

    // "focusout" risale fino alla finestra, a differenza di "blur".

    const main = this.element.querySelector(".qie-main");
    main?.addEventListener("focusout", (event) => this.#onFocusOut(event));

    // La rotella su un campo numerico attivo ne cambia il valore: scorrendo l'elenco si modificherebbero (e salverebbero) pesi e prezzi.

    main?.addEventListener(
      "wheel",
      ({ target }) => {
        if (target === this.#activeElement && target.type === "number")
          target.blur();
      },
      { passive: true },
    );

    for (const id of this.#descriptions) {
      const row = this.#findRow(id);
      const item = game.items.get(id);
      if (row && item) this.#openDescription(row, item);
      else this.#descriptions.delete(id);
    }

    this.#applyFilters();
  }

  /** Elemento con il focus. In v14 la finestra può trovarsi in una finestra separata del browser. */
  get #activeElement() {
    return this.element?.ownerDocument.activeElement ?? null;
  }

  /** L'utente ha il cursore in un campo di questa finestra? */
  get #isTyping() {
    const active = this.#activeElement;
    return (
      !!active?.closest("[data-field], [data-filter]") &&
      this.element.contains(active)
    );
  }

  /**
   * Uscita da un campo: si recupera quello che era stato rimandato per non disturbare la digitazione.
   * @param {FocusEvent} event
   */
  #onFocusOut(event) {
    const field = event.target.closest?.("[data-field]");
    if (field) {
      this.#dirty.delete(field);
      const item = this.#itemOf(field);
      if (item && !this.#isBusy(field, item)) {
        this.#showValue(field, readItem(item));
      }
      this.#refilter();
    }
    if (this.#renderPending) this.#rerender();
  }

  /**
   * @param {string} id
   * @returns {HTMLElement|null}
   */
  #findRow(id) {
    return this.element?.querySelector(`.qie-item[data-item-id="${id}"]`);
  }

  /**
   * Riga della descrizione aperta sotto un oggetto, se c'è.
   * @param {HTMLElement} row
   * @returns {HTMLElement|null}
   */
  static #descriptionRowOf(row) {
    const next = row?.nextElementSibling;
    return next?.classList.contains("qie-description-row") ? next : null;
  }

  /**
   * @param {HTMLElement} field
   * @returns {Item|undefined}
   */
  #itemOf(field) {
    return game.items.get(field.closest("[data-item-id]")?.dataset.itemId);
  }

  /**
   * Il campo ha modifiche non ancora salvate?
   * @param {HTMLElement} field
   * @param {Item} item
   */
  #isBusy(field, item) {
    return (
      this.#saveTimers.has(field) ||
      this.#writes.has(`${item.id}:${field.dataset.field}`)
    );
  }

  /*  Salvataggio */

  /**
   * Salva il campo dopo una breve pausa nella digitazione.
   * @param {HTMLElement} input
   */
  #scheduleSave(input) {
    if (!input.isConnected) return;
    this.#dirty.add(input);
    clearTimeout(this.#saveTimers.get(input));
    this.#saveTimers.set(
      input,
      setTimeout(() => this.#saveField(input), SAVE_DELAY),
    );
  }

  /**
   * Salva subito tutti i campi in sospeso, e ritenta le descrizioni il cui salvataggio non era riuscito.
   * @returns {Promise} Risolta quando tutte le scritture in corso sono concluse.
   */
  #flush() {
    const editors = this.element?.querySelectorAll("prose-mirror") ?? [];
    for (const input of new Set([...this.#saveTimers.keys(), ...editors])) {
      this.#saveField(input);
    }
    return Promise.allSettled([...this.#writes.values()]);
  }

  /**
   * Mette in coda la scrittura del valore del campo sul documento.
   * @param {HTMLElement} input
   * @param {object} [options]
   * @param {boolean} [options.commit]  L'utente ha confermato il valore (invio, uscita dal campo, scelta da un menu)? Altrimenti sta ancora scrivendo, e un valore incompleto va lasciato stare.
   */
  #saveField(input, { commit = false } = {}) {
    clearTimeout(this.#saveTimers.get(input));
    this.#saveTimers.delete(input);

    const item = this.#itemOf(input);
    if (!item) return;

    const field = input.dataset.field;
    let value;
    if (field === "description") value = this.#readDescription(input);
    else {
      value = GlobalItemEditor.#parseField(input, commit);
      if (commit) {
        this.#dirty.delete(input);
        if (value === undefined) this.#showValue(input, readItem(item));
        else input.value = value;
      }
    }
    if (value === undefined) return;

    const key = `${item.id}:${field}`;
    const write = (this.#writes.get(key) ?? Promise.resolve())
      .then(() => this.#writeField(item.id, field, value))
      .finally(() => {
        if (this.#writes.get(key) === write) this.#writes.delete(key);
      });
    this.#writes.set(key, write);
  }

  /**
   * Legge un campo semplice dell'interfaccia.
   * @param {HTMLInputElement|HTMLSelectElement} input
   * @param {boolean} commit  Vedi `#saveField`.
   * @returns {string|number|undefined} `undefined` se non c'è un valore da salvare.
   */
  static #parseField(input, commit) {
    switch (input.dataset.field) {
      case "name":
        return input.value.trim() || undefined;
      case "weight":
      case "price": {
        // Con un testo non numerico ("1e", "-") il browser restituisce comunque una stringa vuota, segnalandolo in badInput.

        if (input.value === "") {
          return commit && !input.validity.badInput ? 0 : undefined;
        }
        const number = Number(input.value);
        if (!Number.isFinite(number)) return undefined;
        if (number < 0) return commit ? 0 : undefined;
        return number;
      }
      case "denomination":
        return input.value || undefined;
      case "rarity":
        return input.value === MULTIPLE_RARITIES ? undefined : input.value;
      default:
        return undefined;
    }
  }

  /**
   * Scrive un valore sul documento e ne segnala l'esito.
   * @param {string} id
   * @param {string} field
   * @param {string|number} value
   */
  async #writeField(id, field, value) {
    const item = game.items.get(id);
    if (!item) return;
    const isSaved = () => readItem(item)[field] === value;
    if (isSaved()) return;

    let saved = false;
    try {
      const result = await item.update(buildUpdate(item, field, value), {
        [MODULE_ID]: this.#token,
      });

      // Se un altro modulo o la validazione bloccano la modifica non c'è un errore, ma l'update non restituisce il documento.

      saved = !!result || isSaved();
    } catch (error) {
      console.error(`${MODULE_ID} | salvataggio non riuscito`, error);
    }

    const row = this.#findRow(id);
    const element =
      field === "description"
        ? GlobalItemEditor.#descriptionRowOf(row)?.querySelector("prose-mirror")
        : row?.querySelector(`[data-field="${field}"]`);

    if (saved) {
      if (element) GlobalItemEditor.#flash(element, "qie-saved");
      return;
    }

    ui.notifications.error(
      game.i18n.format("QIE.Notify.SaveFailed", {
        name: item._source.name,
      }),
    );
    if (!element) return;
    GlobalItemEditor.#flash(element, "qie-save-error");

    // Il testo della descrizione resta nell'editor per poter riprovare, gli altri campi tornano al valore salvato se nel frattempo l'utente non ha scritto altro.

    if (field === "description") {
      const state = this.#editors.get(element);
      if (state) state.failed = true;
    } else if (GlobalItemEditor.#parseField(element, false) === value) {
      this.#showValue(element, readItem(item));
    }
  }

  /**
   * Segnale visivo temporaneo sull'esito del salvataggio.
   * @param {HTMLElement} element
   * @param {string} cssClass
   */
  static #flash(element, cssClass) {
    element.classList.remove("qie-saved", "qie-save-error");
    element.classList.add(cssClass);
    setTimeout(() => element.classList.remove(cssClass), 900);
  }

  /*  Sincronizzazione */

  /**
   * Riallinea la riga di un oggetto modificato.
   * Il nome non provoca un ridisegno, con l'ordinamento alfabetico la riga cambierebbe posizione a metà digitazione.
   * L'ordine si aggiorna con il pulsante Ricarica o alla riapertura della finestra.
   * @param {Item} item
   * @param {object} changes
   * @param {object} operation  Opzioni dell'update, con il contrassegno di `#writeField` se è partito da qui.
   */
  #onItemUpdated(item, changes, operation) {
    if (!this.rendered) return;

    const moved =
      "folder" in changes ||
      "sort" in changes ||
      foundry.utils.hasProperty(changes, "system.container");
    if (moved) this.#rerender();

    const row = this.#findRow(item.id);
    if (!row) return;

    const data = readItem(item);
    this.#index.set(item.id, searchEntry(item, data));

    for (const field of row.querySelectorAll("[data-field]")) {
      // Il campo su cui l'utente sta scrivendo non va sovrascritto sotto le dita.

      const typing =
        field === this.#activeElement && this.#dirty.has(field);
      if (!typing && !this.#saveTimers.has(field)) this.#showValue(field, data);
    }

    const unit = row.querySelector(".qie-weight-unit");
    if (unit) unit.textContent = weightUnitLabel(data.weightUnits);

    const img = row.querySelector(".qie-item-img");
    if (img && img.getAttribute("src") !== data.img) img.src = data.img;

    this.#syncDescription(row, item, operation?.[MODULE_ID] === this.#token);
    this.#refilter();
  }

  /**
   * Mostra in un campo il valore salvato nel documento.
   * @param {HTMLElement} field
   * @param {object} data  Risultato di `readItem`.
   */
  #showValue(field, data) {
    const name = field.dataset.field;
    if (name === "description") return;
    const value = data[name] ?? "";

    if (field.tagName === "SELECT") {
      const extra =
        name === "rarity" ? extraRarity(data) : extraDenomination(data);
      field.querySelector(".qie-extra-option")?.remove();
      if (extra) {
        const option = document.createElement("option");
        option.classList.add("qie-extra-option");
        option.value = extra.value;
        option.textContent = extra.label;
        field.prepend(option);
      }
    }
    field.value = value;
  }

  /*  Filtri */

  /**
   * Aggiorna lo stato dei filtri leggendo il campo indicato.
   * @param {HTMLInputElement|HTMLSelectElement} input
   */
  #readFilter(input) {
    const key = input.dataset.filter;
    if (!(key in this.#filters)) return;

    if (input.type === "number") {
      const number = Number(input.value);
      this.#filters[key] =
        input.value === "" || !Number.isFinite(number) ? null : number;
    } else {
      this.#filters[key] = input.value;
    }
  }

  /**
   * Un oggetto supera i filtri correnti?
   * @param {object} data  Voce dell'indice.
   * @returns {boolean}
   */
  #matches(data) {
    const filters = this.#filters;
    if (!data) return false;

    if (filters.name && !data.name.includes(normalize(filters.name)))
      return false;
    if (
      filters.description &&
      !data.description.includes(normalize(filters.description))
    )
      return false;

    if (filters.rarity === "__none__") {
      if (data.rarities.length) return false;
    } else if (filters.rarity && !data.rarities.includes(filters.rarity))
      return false;

    // Il valore mancante va escluso a monte, un confronto diretto lo tratterebbe come zero (null >= 0 è true) facendo passare oggetti senza peso o prezzo.

    if (
      !GlobalItemEditor.#inRange(
        data.weight,
        filters.weightMin,
        filters.weightMax,
      )
    )
      return false;
    if (
      !GlobalItemEditor.#inRange(data.price, filters.priceMin, filters.priceMax)
    )
      return false;

    return true;
  }

  /**
   * Verifica un intervallo numerico opzionale.
   * @param {number|null} value  Valore dell'oggetto, `null` se assente.
   * @param {number|null} min
   * @param {number|null} max
   * @returns {boolean}
   */
  static #inRange(value, min, max) {
    if (min === null && max === null) return true;
    if (value === null || value === undefined) return false;
    if (min !== null && value < min) return false;
    if (max !== null && value > max) return false;
    return true;
  }

  /**
   * Nasconde le righe che non superano i filtri e le cartelle rimaste vuote.
   * Durante il filtraggio le cartelle con risultati vengono aperte in automatico, azzerando i filtri si torna allo stato scelto dall'utente.
   * @param {object} [options]
   * @param {boolean} [options.reveal]  Aprire le cartelle con risultati?
   */
  #applyFilters({ reveal = true } = {}) {
    if (!this.element) return;
    const isSet = ([, value]) => value !== "" && value !== null;
    const active = Object.entries(this.#filters).filter(isSet);
    const filtering = active.length > 0;
    const focused = this.#activeElement;
    let visible = 0;

    for (const row of this.element.querySelectorAll(".qie-item")) {
      const description = GlobalItemEditor.#descriptionRowOf(row);

      // La riga su cui si sta lavorando resta visibile anche se la modifica la esclude dai filtri, verrà nascosta quando l'utente ne esce.

      const matched =
        !filtering ||
        row.contains(focused) ||
        !!description?.contains(focused) ||
        this.#matches(this.#index.get(row.dataset.itemId));
      row.classList.toggle("qie-hidden", !matched);

      // La riga della descrizione è una sorella della riga oggetto, va nascosta con lei.

      description?.classList.toggle("qie-hidden", !matched);
      if (matched) visible++;
    }

    for (const folder of this.element.querySelectorAll(".qie-folder")) {
      const details = folder.querySelector(":scope > .qie-details");
      if (!filtering) {
        folder.classList.remove("qie-hidden");
        if (details) details.open = this.#expanded.has(folder.dataset.folderId);
        continue;
      }
      const hasMatch = !!folder.querySelector(".qie-item:not(.qie-hidden)");
      folder.classList.toggle("qie-hidden", !hasMatch);
      if (details && hasMatch && reveal) details.open = true;
    }

    const empty = this.element.querySelector(".qie-no-results");
    if (empty) empty.classList.toggle("qie-hidden", visible > 0 || !filtering);

    const counter = this.element.querySelector(".qie-result-count");
    if (counter) {
      counter.textContent = filtering
        ? game.i18n.format("QIE.Results", { visible, total: this.#index.size })
        : "";
    }

    // Con il pannello chiuso i suoi filtri non si vedono, il pulsante segnala che ce ne sono.

    this.element
      .querySelector('[data-action="toggleFilters"]')
      ?.classList.toggle(
        "qie-filtering",
        active.some(([key]) => key !== "name"),
      );
  }

  /*  Azioni */

  /** Apre tutte le cartelle. */
  static #onExpandAll() {
    this.#setAllOpen(true);
  }

  /** Chiude tutte le cartelle. */
  static #onCollapseAll() {
    this.#setAllOpen(false);
  }

  /** Ricostruisce l'albero, riallineando ordine e contenuti. */
  static #onRefresh() {
    this.render();
  }

  /** Mostra o nasconde il pannello dei filtri. */
  static #onToggleFilters(event, target) {
    this.#filtersOpen = !this.#filtersOpen;
    this.element
      .querySelector(".qie-filters")
      ?.toggleAttribute("hidden", !this.#filtersOpen);
    target.classList.toggle("active", this.#filtersOpen);
  }

  /** Azzera tutti i filtri e la ricerca. */
  static #onClearFilters() {
    for (const key of Object.keys(this.#filters)) {
      this.#filters[key] =
        key.endsWith("Min") || key.endsWith("Max") ? null : "";
    }
    for (const input of this.element.querySelectorAll("[data-filter]"))
      input.value = "";
    this.#applyFilters();
  }

  /** Apre la scheda completa dell'oggetto. */
  static #onOpenSheet(event, target) {
    this.#itemOf(target)?.sheet?.render(true);
  }

  /** Mostra o nasconde l'editor di descrizione sotto la riga. */
  static #onToggleDescription(event, target) {
    const row = target.closest(".qie-item");
    const item = this.#itemOf(row);
    if (!item) return;

    const existing = GlobalItemEditor.#descriptionRowOf(row);
    if (!existing) {
      this.#descriptions.add(item.id);
      this.#openDescription(row, item);
      return;
    }

    const editor = existing.querySelector("prose-mirror");
    this.#saveField(editor);
    this.#descriptions.delete(item.id);
    existing.remove();
    target.classList.remove("active");
  }

  /*  Descrizione */

  /**
   * Apre l'editor di descrizione sotto la riga, sostituendo quello eventualmente presente.
   * @param {HTMLElement} row
   * @param {Item} item
   * @returns {HTMLElement} L'editor creato.
   */
  #openDescription(row, item) {
    GlobalItemEditor.#descriptionRowOf(row)?.remove();
    const description = this.#buildDescriptionRow(item);
    description.classList.toggle(
      "qie-hidden",
      row.classList.contains("qie-hidden"),
    );
    row.after(description);
    row
      .querySelector('[data-action="toggleDescription"]')
      ?.classList.add("active");
    return description.querySelector("prose-mirror");
  }

  /**
   * Riga espansa con l'editor di testo ricco della descrizione.
   * @param {Item} item
   * @returns {HTMLLIElement}
   */
  #buildDescriptionRow(item) {
    const source = readItem(item).description;
    const editor = foundry.applications.elements.HTMLProseMirrorElement.create({
      name: FIELDS.description,
      value: source,
      toggled: false,
      collaborate: false,
      documentUUID: item.uuid,
    });
    editor.dataset.field = "description";

    // source:  testo del documento da cui è partito l'editor, per riconoscere le modifiche fatte altrove.
    // known:   ultimo testo dell'editor mandato in salvataggio. ProseMirror riscrive l'HTML a modo suo, confrontarlo con quello del documento segnalerebbe differenze anche senza modifiche.
    // touched: l'utente è intervenuto nell'editor?
    // failed:  l'ultimo salvataggio non è riuscito, va ritentato anche se il testo non cambia.
    // saving:  è in corso la conferma richiesta da `#readDescription`.

    const state = {
      source,
      known: null,
      touched: false,
      failed: false,
      saving: false,
    };
    this.#editors.set(editor, state);

    for (const type of [
      "pointerdown",
      "keydown",
      "beforeinput",
      "paste",
      "drop",
    ]) {
      editor.addEventListener(
        type,
        () => {
          if (state.touched) return;
          state.touched = true;
          state.known = editor.value;
        },
        { capture: true },
      );
    }

    // Grassetto, elenchi, invio e gli altri comandi non generano eventi "input": l'unico segnale comune a tutte le modifiche è il cambiamento del contenuto.

    new MutationObserver((records) => {
      if (state.touched && records.some(GlobalItemEditor.#isContentChange))
        this.#scheduleSave(editor);
    }).observe(editor, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });

    const row = document.createElement("li");
    row.classList.add("qie-node", "qie-description-row");
    row.dataset.itemId = item.id;
    row.append(editor);
    return row;
  }

  /**
   * La mutazione riguarda il testo, e non la barra dei menu o lo stato dell'area editabile?
   * @param {MutationRecord} record
   * @returns {boolean}
   */
  static #isContentChange({ type, target }) {
    const element = target.closest ? target : target.parentElement;
    const area = element?.closest(".ProseMirror");
    return !!area && !(type === "attributes" && area === target);
  }

  /**
   * Testo dell'editor, se è cambiato dall'ultimo salvataggio.
   * @param {HTMLElement} editor
   * @returns {string|undefined}
   */
  #readDescription(editor) {
    const state = this.#editors.get(editor);
    if (!state?.touched || !editor.isConnected) return undefined;
    let value = editor.value;

    // Se l'editor ha modifiche che non compaiono nel valore, vanno prima confermate (save è pubblico solo da Foundry v14).

    if (value === state.known && !state.saving && editor.isDirty?.()) {
      state.saving = true;
      editor.save?.();
      state.saving = false;
      value = editor.value;
    }
    if (value === state.known && !state.failed) return undefined;
    state.known = value;
    state.failed = false;
    return value;
  }

  /**
   * Riallinea l'editor di descrizione aperto dopo una modifica al documento.
   * @param {HTMLElement} row
   * @param {Item} item
   * @param {boolean} own  La modifica è partita da questa finestra?
   */
  #syncDescription(row, item, own) {
    const editor =
      GlobalItemEditor.#descriptionRowOf(row)?.querySelector("prose-mirror");
    const state = this.#editors.get(editor);
    const source = readItem(item).description;
    if (!state || source === state.source) return;
    state.source = source;
    if (own || source === state.known) return;

    // Testo cambiato altrove. Se qui c'è del testo non ancora salvato non lo si butta: verrà salvato sopra l'altro, ma l'utente deve saperlo.

    if (state.failed || this.#isBusy(editor, item)) {
      ui.notifications.warn(
        game.i18n.format("QIE.Notify.DescriptionConflict", {
          name: item._source.name,
        }),
      );
      return;
    }

    const focused = editor.contains(this.#activeElement);
    const replacement = this.#openDescription(row, item);
    if (focused) {
      replacement.addEventListener(
        "open",
        () => replacement.querySelector(".ProseMirror")?.focus(),
        { once: true },
      );
    }
  }

  /**
   * @param {boolean} open
   */
  #setAllOpen(open) {
    this.#expanded.clear();
    for (const folder of this.element.querySelectorAll(".qie-folder")) {
      const details = folder.querySelector(":scope > .qie-details");
      if (details) details.open = open;
      if (open && folder.dataset.folderId)
        this.#expanded.add(folder.dataset.folderId);
    }
  }
}
