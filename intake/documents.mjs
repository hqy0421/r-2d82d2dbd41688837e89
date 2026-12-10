import {
  checksum, day, digest, id, indexed, InputError, list, oneOf, readJson,
  readLocal, record, relativeName, stableOrder, string, unique
} from './fields.mjs';
import { CHANNELS, GRANT_USE_CHOICES, normalizeRelation, normalizeUse } from './recipe.mjs';

function options(values, choices, name) {
  const parsed = list(values, name, 1).map(value => oneOf(value, name, choices));
  return unique(parsed, name).sort(stableOrder);
}

function useOptions(values, name) {
  const parsed = list(values, name, 1).map(value => normalizeUse(oneOf(value, name, GRANT_USE_CHOICES)));
  return unique(parsed, name).sort(stableOrder);
}

const CHAIN_FROM_FIELDS = [
  'chainFrom', 'adaptationGrant', 'adaptGrant', 'derivationGrant', 'upstreamGrant',
  'upstreamGrantId', 'parentGrant', 'basedOnGrant', 'sourceGrant', 'derivedFrom',
  'derivesFrom', 'requires', 'upstream', 'chain', 'parent', 'source', 'upstreamMaterial'
];
const GRANT_ROLE_FIELDS = ['role', 'grantRole', 'kind', 'relation'];

function optionalId(row, fields, field) {
  for (const key of fields) {
    if (Object.hasOwn(row, key) && row[key] !== null && row[key] !== undefined) {
      return id(row[key], field + '.' + key);
    }
  }
  return null;
}

// Grant-level chain markers may appear under several conventions. Only
// string identifiers are accepted here; structured chain arrays are parsed
// from the top-level derivation records instead, and free-text markers are
// ignored so a grant row never fails the whole registry load.
function optionalChainRef(row, fields, field) {
  for (const key of fields) {
    if (!Object.hasOwn(row, key) || row[key] === null || row[key] === undefined) continue;
    const value = row[key];
    if (typeof value === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)) {
      return value;
    }
  }
  return null;
}

function optionalText(row, fields, field) {
  for (const key of fields) {
    if (Object.hasOwn(row, key) && row[key] !== null && row[key] !== undefined) {
      return string(row[key], field + '.' + key);
    }
  }
  return null;
}

async function documentRecord(root, row) {
  record(row, 'document');
  const key = id(row.id, 'document.id');
  const file = relativeName(row.file, key + '.file');
  const expected = checksum(row.sha256, key + '.sha256');
  let actual = null;
  let content = '';
  let original = null;
  let problem = null;
  try {
    original = await readLocal(root, file);
    actual = digest(original);
    content = new TextDecoder('utf-8', { fatal: true }).decode(original).trim();
    if (actual !== expected) problem = 'document-changed';
    else if (!content) problem = 'document-empty';
  } catch (error) {
    if (error.code === 'ENOENT') problem = 'document-missing';
    else if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') problem = 'document-encoding';
    else throw error;
  }
  return { id: key, file, expected, actual, content, original, problem };
}

function grantRecord(row) {
  record(row, 'grant');
  const key = id(row.id, 'grant.id');
  const from = day(row.from, key + '.from');
  const until = day(row.until, key + '.until');
  if (until < from) {
    throw new InputError(key, 'grant ends before its first day');
  }
  const chainFrom = optionalChainRef(row, CHAIN_FROM_FIELDS, key);
  const roleRaw = optionalText(row, GRANT_ROLE_FIELDS, key);
  const role = roleRaw ? normalizeRelation(roleRaw, key + '.role') : null;
  return {
    id: key,
    material: id(row.material, key + '.material'),
    sourceDigest: checksum(row.sourceDigest, key + '.sourceDigest'),
    document: id(row.document, key + '.document'),
    credit: string(row.credit, key + '.credit'),
    channels: options(row.channels, CHANNELS, key + '.channels'),
    uses: useOptions(row.uses, key + '.uses'),
    from,
    until,
    // Optional link to the upstream authority this grant's work derives from
    // (a grant id in grant-chain collections, or a material id).
    chainFrom,
    role
  };
}

const DERIVATION_KEYS = [
  'derivations', 'chains', 'lineage', 'derivationChain', 'provenance', 'translations'
];
const DERIVATION_CHILD_FIELDS = [
  'material', 'child', 'childMaterial', 'translation', 'target', 'derivative', 'terminal'
];
const DERIVATION_PARENT_FIELDS = [
  'from', 'parent', 'parentMaterial', 'source', 'sourceMaterial', 'original',
  'base', 'basedOn', 'derivedFrom'
];
const DERIVATION_GRANT_FIELDS = ['grant', 'adaptationGrant', 'grantId', 'license', 'authority'];
const DERIVATION_DOCUMENT_FIELDS = ['document', 'documentId'];
const DERIVATION_INLINE_FIELDS = ['links', 'levels', 'chain', 'steps'];

function idList(value, field) {
  const values = Array.isArray(value) ? value : [value];
  return unique(values.map(item => id(item, field)), field);
}

function inlineNode(node, field) {
  if (typeof node === 'string') return { material: id(node, field), grant: null, document: null, relation: null };
  record(node, field);
  return {
    material: id(node.material ?? node.id ?? node.target, field + '.material'),
    grant: optionalId(node, DERIVATION_GRANT_FIELDS, field),
    document: optionalId(node, DERIVATION_DOCUMENT_FIELDS, field),
    relation: node.relation ?? node.kind ?? null
  };
}

// A derivation declaration describes one child material and the parent work it
// derives from, optionally pinned to the adaptation grant that authorizes the
// edge. A record may name several children (two translations sharing one
// original) or an ordered inline chain of levels.
function derivationRecords(row, index) {
  const field = 'derivation[' + index + ']';
  record(row, field);
  const recordId = row.id ? id(row.id, field + '.id') : null;
  const relationRaw = optionalText(row, ['relation', 'derivationRelation', 'kind'], field);
  const relation = relationRaw ? normalizeRelation(relationRaw, field + '.relation') : 'translation';
  const grantHint = optionalId(row, DERIVATION_GRANT_FIELDS, field);
  const documentHint = optionalId(row, DERIVATION_DOCUMENT_FIELDS, field);
  const specs = [];
  for (const key of DERIVATION_INLINE_FIELDS) {
    if (!Array.isArray(row[key])) continue;
    const nodes = row[key].map((node, i) => inlineNode(node, field + '.' + key + '[' + i + ']'));
    for (let i = 0; i + 1 < nodes.length; i++) {
      specs.push({
        id: recordId,
        child: nodes[i + 1].material,
        parent: nodes[i].material,
        relation: nodes[i + 1].relation ? normalizeRelation(nodes[i + 1].relation, field + '.' + key) : relation,
        grant: nodes[i].grant ?? grantHint,
        document: nodes[i].document ?? documentHint,
        source: 'derivation-inline'
      });
    }
  }
  const childValue = DERIVATION_CHILD_FIELDS.map(key => row[key]).find(v => v !== undefined && v !== null);
  const parentValue = DERIVATION_PARENT_FIELDS.map(key => row[key]).find(v => v !== undefined && v !== null);
  if (childValue !== undefined) {
    const children = idList(childValue, field + '.material');
    const parent = parentValue === undefined ? null : id(parentValue, field + '.from');
    for (const child of children) {
      specs.push({
        id: recordId,
        child,
        parent,
        relation,
        grant: grantHint,
        document: documentHint,
        source: 'derivation'
      });
    }
  }
  if (!specs.length) {
    throw new InputError(field, 'derivation must declare a child material and a parent or chain levels');
  }
  for (const spec of specs) {
    if (!spec.parent) {
      throw new InputError(field, 'derivation for ' + spec.child + ' is missing its parent work');
    }
  }
  return specs;
}

export class Registry {
  constructor(documents, grants, derivations = []) {
    this.documents = indexed(documents, 'documents');
    this.grants = indexed(grants, 'grants');
    this.derivations = derivations;
    this.byMaterial = new Map();
    for (const grant of grants) {
      let pool = this.byMaterial.get(grant.material);
      if (!pool) {
        pool = [];
        this.byMaterial.set(grant.material, pool);
      }
      pool.push(grant);
    }
    for (const pool of this.byMaterial.values()) {
      pool.sort((a, b) => stableOrder(a.id, b.id));
    }
  }

  candidates(material) {
    return this.byMaterial.get(material) ?? [];
  }

  summary() {
    return {
      documents: this.documents.size,
      unavailable: [...this.documents.values()].filter(row => row.problem).length,
      grants: this.grants.size,
      coveredMaterials: this.byMaterial.size,
      derivations: this.derivations.length
    };
  }
}

export async function loadRegistry(root) {
  const data = record(await readJson(root, 'rights.json'), 'rights');
  const documents = await Promise.all(list(data.documents, 'documents').map(
    row => documentRecord(root, row)
  ));
  const grants = list(data.grants, 'grants').map(grantRecord);
  const derivationRows = DERIVATION_KEYS.flatMap(key =>
    list(data[key] ?? [], key, 0).map((row, index) => derivationRecords(row, key + '[' + index + ']'))
  );
  const derivations = derivationRows.flat();
  return new Registry(documents, grants, derivations);
}
