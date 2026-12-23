// Lettura, normalizzazione e scrittura dei dati dnd5e usati dall'editor.

import { FIELDS } from "./constants.mjs";

/** Valore fittizio del menu per gli oggetti con più rarità (dnd5e >= 6). */
export const MULTIPLE_RARITIES = "__multiple__";

/** Tag che non separano le parole: "<b>S</b>pada" deve restare "Spada". */
const INLINE_TAGS =
  /<\/?(?:a|abbr|b|code|del|em|font|i|ins|mark|s|small|span|strong|sub|sup|u)\b[^>]*>/gi;

/**
 * Minuscolo e senza accenti, così "rarità" trova anche "rarita".
 * @param {string} value
 * @returns {string}
 */
export function normalize(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

/**
 * Testo semplice a partire da una descrizione HTML.
 * @param {string} html
 * @returns {string}
 */
export function stripHtml(html) {
  if (!html) return "";
  let text = String(html).replace(INLINE_TAGS, "").replace(/<[^>]*>/g, " ");

  // Le entità (&egrave;, &nbsp;, ...) le decodifica il browser: il contenuto di una textarea è solo testo, non viene mai interpretato come HTML.

  if (text.includes("&")) {
    const decoder = document.createElement("textarea");
    decoder.innerHTML = text;
    text = decoder.value;
  }
  return text.replace(/\s+/g, " ").trim();
}

/**
 * @param {*} value
 * @returns {number|null} `null` se il valore manca o non è un numero.
 */
function toNumberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Toglie l'errore di virgola mobile delle conversioni (0.7 / 0.1 = 6.999...), che falserebbe il confronto con i limiti dei filtri.
 * @param {number} value
 * @returns {number}
 */
function round(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Converte un prezzo in monete d'oro, per poter confrontare valute diverse.
 * In dnd5e `conversion` è quante monete di quel taglio valgono 1 mo.
 * @param {number|string|null} value
 * @param {string} [denomination="gp"]
 * @returns {number|null}
 */
export function priceToGold(value, denomination = "gp") {
  const amount = toNumberOrNull(value);
  if (amount === null) return null;
  const conversion = CONFIG.DND5E?.currencies?.[denomination]?.conversion;
  return Number.isFinite(conversion) && conversion > 0
    ? round(amount / conversion)
    : amount;
}

/**
 * Unità di peso predefinita del mondo, secondo l'impostazione metrica di dnd5e.
 * @returns {string}
 */
export function defaultWeightUnit() {
  return globalThis.dnd5e?.utils?.defaultUnits?.("weight") ?? "lb";
}

/**
 * Abbreviazione dell'unità di peso (lb, kg, ...).
 * @param {string} units
 * @returns {string}
 */
export function weightUnitLabel(units) {
  const abbr = CONFIG.DND5E?.weightUnits?.[units]?.abbreviation;
  return abbr ? game.i18n.localize(abbr) : (units ?? "");
}

/**
 * Converte un peso nell'unità predefinita del mondo, per poter confrontare oggetti in lb e in kg.
 * @param {number|null} value
 * @param {string} units
 * @returns {number|null}
 */
export function weightToDefault(value, units) {
  if (value === null) return null;
  const config = CONFIG.DND5E?.weightUnits ?? {};
  const from = config[units]?.conversion;
  const to = config[defaultWeightUnit()]?.conversion;
  return from > 0 && to > 0 ? round((value * from) / to) : value;
}

/**
 * Valori dell'oggetto rilevanti per l'editor, `null` per i campi assenti dal suo schema.
 *
 * Si leggono i dati salvati (`_source`) e non quelli preparati, perché dnd5e in preparazione li altera:
 * - il nome di un oggetto non identificato diventa quello fittizio;
 * - dalla 6.1 il peso viene convertito nell'unità del mondo.
 * Riscriverli nel documento sovrascriverebbe i valori veri.
 * @param {Item} item
 */
export function readItem(item) {
  const source = item._source;
  const system = source.system ?? {};

  // dnd5e >= 6 salva un insieme in `rarities`, prima era una stringa in `rarity`.

  const hasRarities = "rarities" in system;
  const rarities = hasRarities
    ? Array.from(system.rarities ?? [])
    : [system.rarity].filter(Boolean);

  return {
    id: item.id,
    img: item.img,
    name: source.name,
    container: system.container ?? null,

    rarities,
    rarity: rarities.length > 1 ? MULTIPLE_RARITIES : (rarities[0] ?? ""),
    weight: toNumberOrNull(system.weight?.value),
    weightUnits: system.weight?.units ?? "",
    price: toNumberOrNull(system.price?.value),
    denomination: system.price?.denomination ?? "",
    description: system.description?.value ?? "",

    // Un oggetto senza il campo nel proprio schema (una magia, un privilegio) non deve esporre un controllo che genererebbe un update non valido.

    canRarity: hasRarities || "rarity" in system,
    canWeight: "weight" in system,
    canPrice: "price" in system,
    canDescription: "description" in system,
  };
}

/**
 * Traduce il valore di un campo dell'editor in un update per il documento.
 * @param {Item} item
 * @param {string} field
 * @param {string|number} value
 * @returns {object}
 */
export function buildUpdate(item, field, value) {
  if (field === "rarity" && "rarities" in (item._source.system ?? {})) {
    return { [FIELDS.rarities]: value ? [value] : [] };
  }
  return { [FIELDS[field]]: value };
}

/**
 * Voce dell'indice di ricerca di un oggetto.
 * @param {Item} item
 * @param {object} data  Risultato di `readItem`.
 */
export function searchEntry(item, data) {
  return {
    // Un oggetto non identificato si trova sia col nome vero sia con quello mostrato nella barra laterale.

    name: normalize(
      item.name === data.name ? data.name : `${data.name}\n${item.name}`,
    ),
    description: normalize(stripHtml(data.description)),
    rarities: data.rarities,
    weight: weightToDefault(data.weight, data.weightUnits),
    price: priceToGold(data.price, data.denomination),
  };
}

/**
 * Elenco delle rarità disponibili per i menu a tendina.
 * @returns {{value: string, label: string}[]}
 */
export function rarityChoices() {
  const config = CONFIG.DND5E?.itemRarity ?? {};
  return Object.entries(config).map(([value, label]) => ({
    value,
    label: game.i18n.localize(label),
  }));
}

/**
 * Voce aggiuntiva del menu rarità, per un valore che non è tra quelli standard.
 * Senza, il menu apparirebbe vuoto come se l'oggetto non avesse rarità.
 * @param {object} data  Risultato di `readItem`.
 * @returns {{value: string, label: string}|null}
 */
export function extraRarity(data) {
  const config = CONFIG.DND5E?.itemRarity ?? {};
  if (data.rarities.length < 2 && (!data.rarity || data.rarity in config))
    return null;
  const labels = data.rarities.map((key) =>
    config[key] ? game.i18n.localize(config[key]) : key,
  );
  return { value: data.rarity, label: labels.join(" / ") };
}

/**
 * Elenco delle valute disponibili per i menu a tendina.
 * @returns {{value: string, label: string}[]}
 */
export function currencyChoices() {
  const config = CONFIG.DND5E?.currencies ?? {};
  return Object.entries(config).map(([value, { abbreviation }]) => ({
    value,
    label: abbreviation ? game.i18n.localize(abbreviation) : value,
  }));
}

/**
 * Voce aggiuntiva del menu valuta, per una valuta non più configurata.
 * @param {object} data  Risultato di `readItem`.
 * @returns {{value: string, label: string}|null}
 */
export function extraDenomination(data) {
  const { denomination } = data;
  if (denomination in (CONFIG.DND5E?.currencies ?? {})) return null;
  return { value: denomination, label: denomination };
}
