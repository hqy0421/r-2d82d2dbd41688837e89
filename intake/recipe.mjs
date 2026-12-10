import {
  day, id, indexed, InputError, list, lookup, oneOf, readJson,
  record, string, unique
} from './fields.mjs';

export const CHANNELS = ['proof', 'gallery', 'public'];
export const USES = ['embed', 'copy'];
// A derivation edge (translation, adaptation) is authorized by an adaptation
// grant. 'adapt' is the canonical token; historical/alternative spellings are
// accepted at intake and normalized to it.
export const ADAPT_USE = 'adapt';
export const GRANT_USE_CHOICES = [...USES, ADAPT_USE, 'adaptation', 'translate', 'translation', 'derivative'];
const USE_ALIASES = {
  adaptation: ADAPT_USE,
  adaption: ADAPT_USE,
  translate: ADAPT_USE,
  translation: ADAPT_USE,
  translated: ADAPT_USE,
  derivative: ADAPT_USE,
  derived: ADAPT_USE
};

export function normalizeUse(value) {
  return USE_ALIASES[value] ?? value;
}

export const RELATIONS = ['translation', 'adaptation', 'derivative', 'original'];
const RELATION_ALIASES = {
  translate: 'translation',
  translated: 'translation',
  translation: 'translation',
  adapt: 'adaptation',
  adapted: 'adaptation',
  adaptation: 'adaptation',
  derivative: 'derivative',
  derived: 'derivative',
  original: 'original',
  source: 'original'
};

export function normalizeRelation(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InputError(field, 'expected a derivation relation');
  }
  const key = value.trim().toLowerCase();
  const relation = RELATION_ALIASES[key] ?? key;
  if (!RELATIONS.includes(relation)) {
    throw new InputError(field, 'expected one of ' + RELATIONS.join(', '));
  }
  return relation;
}

function references(values, field) {
  return unique(list(values, field).map(v => id(v, field)), field);
}

function cardRecord(raw, catalog) {
  record(raw, 'cards');
  const key = id(raw.id, 'card.id');
  const paragraphs = references(raw.paragraphs, key + '.paragraphs');
  const plates = references(raw.plates, key + '.plates');
  for (const ref of paragraphs) {
    const material = catalog.getMaterial(ref, key);
    if (material.type === 'illustration') {
      throw new InputError(key, 'a paragraph must refer to text');
    }
  }
  for (const ref of plates) {
    const material = catalog.getMaterial(ref, key);
    if (material.type !== 'illustration') {
      throw new InputError(key, 'a plate must refer to an illustration');
    }
  }
  const inline = references(raw.inline, key + '.inline');
  const details = references(raw.details, key + '.details');
  unique([...inline, ...details], key + '.links');
  return {
    id: key,
    title: string(raw.title, key + '.title'),
    paragraphs,
    plates,
    inline,
    details
  };
}

function ensureInlineTerminates(cards) {
  const complete = new Set();
  const checking = new Set();
  function visit(key) {
    if (complete.has(key)) return;
    if (checking.has(key)) {
      throw new InputError(key, 'recursive inline rendering');
    }
    checking.add(key);
    for (const child of cards.get(key).inline) visit(child);
    checking.delete(key);
    complete.add(key);
  }
  for (const key of cards.keys()) visit(key);
}

export function parseRecipe(data, catalog) {
  record(data, 'recipe');
  const cards = indexed(
    list(data.cards, 'cards', 1).map(row => cardRecord(row, catalog)), 'cards'
  );
  for (const card of cards.values()) {
    for (const ref of [...card.inline, ...card.details]) lookup(cards, ref, card.id);
  }
  ensureInlineTerminates(cards);
  const entries = indexed(list(data.entries, 'entries', 1).map(row => {
    record(row, 'entry');
    lookup(cards, row.card, 'entry.card');
    return {
      id: id(row.id, 'entry.id'),
      title: string(row.title, 'entry.title'),
      card: row.card
    };
  }), 'entries');
  return { title: string(data.title, 'recipe.title'), cards, entries };
}

export function selection(data, entries) {
  record(data, 'request');
  const entry = lookup(entries, data.entry, 'entry');
  return {
    entry: entry.id,
    channel: oneOf(data.channel, 'channel', CHANNELS),
    date: day(data.date, 'date')
  };
}

export async function loadRecipe(root, catalog) {
  return parseRecipe(await readJson(root, 'exhibit.json'), catalog);
}
