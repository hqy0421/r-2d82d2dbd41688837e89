import { stableOrder } from '../intake/fields.mjs';
import { checkGrant } from './match.mjs';

// A translation (or other adaptation) is a derivative material. Distributing
// the terminal work requires EVERY link of its provenance chain to be backed
// by a valid adaptation instrument:
//
//   root original  <-adaptation grant--  level 1 translation
//                  <-adaptation grant--  level 2 translation (compiled)
//
// The compiled terminal material additionally keeps its ordinary distribution
// grant (the terminal translation licence resolved by match.mjs). The chain
// engine walks the declared derivation graph outside the compiled closure
// (the original need not appear in the edition) and verifies each level
// against its own pinned revision, channel, dates and instrument bytes.

export const ADAPTATION_RELATIONS = new Set(['translation', 'adaptation', 'derivative']);

export function isAdaptationGrant(grant) {
  return grant.uses.includes('adapt') ||
    (grant.role !== null && ADAPTATION_RELATIONS.has(grant.role));
}

function mergeEdge(table, spec) {
  const existing = table.get(spec.child);
  if (!existing) {
    table.set(spec.child, { ...spec, sources: [spec.source] });
    return;
  }
  const merged = {
    child: spec.child,
    parent: spec.parent ?? existing.parent,
    relation: spec.relation || existing.relation || 'translation',
    grant: spec.grant ?? existing.grant ?? null,
    document: spec.document ?? existing.document ?? null,
    source: spec.source,
    sources: [...new Set([...(existing.sources ?? [existing.source]), spec.source])]
  };
  table.set(spec.child, merged);
}

// Collect every declared derivation edge, keyed by the child (derivative)
// material. Several collection conventions are merged: material records in
// package.json, explicit derivation records in rights.json, and chain links
// carried on grants.
export function buildEdgeMap(catalog, registry) {
  const edges = new Map();
  for (const material of catalog.materials.values()) {
    if (material.derivedFrom) {
      mergeEdge(edges, {
        child: material.id,
        parent: material.derivedFrom,
        relation: material.derivationRelation ?? 'translation',
        grant: null,
        document: null,
        source: 'material'
      });
    }
  }
  for (const spec of registry.derivations ?? []) {
    mergeEdge(edges, {
      child: spec.child,
      parent: spec.parent,
      relation: spec.relation ?? 'translation',
      grant: spec.grant ?? null,
      document: spec.document ?? null,
      source: spec.source ?? 'derivation'
    });
  }
  for (const grant of registry.grants.values()) {
    if (!grant.chainFrom) continue;
    const ref = grant.chainFrom;
    if (registry.grants.has(ref)) {
      const upstream = registry.grants.get(ref);
      mergeEdge(edges, {
        child: grant.material,
        parent: upstream.material,
        relation: grant.role && ADAPTATION_RELATIONS.has(grant.role) ? grant.role : 'translation',
        grant: ref,
        document: upstream.document,
        source: 'grant-chain'
      });
    } else if (catalog.materials.has(ref)) {
      mergeEdge(edges, {
        child: grant.material,
        parent: ref,
        relation: grant.role && ADAPTATION_RELATIONS.has(grant.role) ? grant.role : 'translation',
        grant: null,
        document: null,
        source: 'grant-marker'
      });
    }
  }
  return edges;
}

function licenseEvidence(grant, doc, parentMaterial) {
  return {
    grant: grant.id,
    document: grant.document,
    documentDigest: doc?.actual ?? null,
    documentExpected: doc?.expected ?? null,
    sourceDigest: grant.sourceDigest,
    materialDigest: parentMaterial.sha256,
    credit: grant.credit,
    channels: grant.channels,
    uses: grant.uses,
    role: grant.role ?? (grant.uses.includes('adapt') ? 'adaptation' : null),
    from: grant.from,
    until: grant.until
  };
}

function consideredView(checked) {
  return checked.map(item => ({ id: item.id, document: item.document, reasons: item.reasons }));
}

// Verify one derivation edge child -> parent. Returns the root-to-terminal
// link record used by audits, the folio and the receipt slip.
function verifyEdge(edge, catalog, registry, request, index) {
  const childMaterial = catalog.materials.get(edge.child);
  const parentMaterial = catalog.materials.get(edge.parent);
  const link = {
    index,
    child: edge.child,
    parent: edge.parent,
    childTitle: childMaterial?.title ?? edge.child,
    parentTitle: parentMaterial?.title ?? edge.parent,
    parentCreator: parentMaterial?.creator ?? null,
    relation: edge.relation,
    source: edge.source,
    sources: edge.sources ?? [edge.source],
    grant: edge.grant ?? null,
    document: edge.document ?? null,
    verified: false,
    license: null,
    considered: [],
    reasons: []
  };
  if (!parentMaterial || parentMaterial.problem === 'source-missing') {
    link.reasons = [parentMaterial?.problem === 'source-missing' ? 'source-missing' : 'derivation-unknown'];
    return link;
  }

  let checked = [];
  if (edge.grant) {
    const pinned = registry.grants.get(edge.grant);
    if (!pinned) {
      link.reasons = ['adaptation-grant-unknown'];
      link.considered = [{
        id: edge.grant,
        document: edge.document ?? null,
        reasons: [{ code: 'adaptation-grant-unknown' }]
      }];
      return link;
    }
    // An explicitly pinned grant is the registrar's attestation of this
    // level; its revision pin, channel, dates and instrument are still fully
    // checked. The use dimension is checked against the adaptation token when
    // the grant itself carries it.
    const requestedUses = pinned.uses.includes('adapt') ? ['adapt'] : [];
    checked = [checkGrant(pinned, registry, parentMaterial, requestedUses, request)];
  } else {
    // Adaptation grants are normally registered on the parent work itself
    // (grant.material === edge.parent). Some collections pin the source
    // revision from the derivative's grant instead; a grant carrying the
    // adaptation token and pinned to the parent's exact bytes is the same
    // level authority, so include those candidates too.
    const onParent = registry.candidates(edge.parent);
    const pinnedToParent = [...registry.grants.values()].filter(
      grant => grant.material !== edge.parent && grant.sourceDigest === parentMaterial.sha256
    );
    const candidates = [...new Map(
      [...onParent, ...pinnedToParent].map(grant => [grant.id, grant])
    ).values()]
      .filter(isAdaptationGrant)
      .sort((a, b) => stableOrder(a.id, b.id));
    link.considered = consideredView(candidates.map(grant =>
      checkGrant(grant, registry, parentMaterial, grant.uses.includes('adapt') ? ['adapt'] : [], request)
    ));
    if (candidates.length === 0) {
      link.reasons = ['adaptation-missing'];
      return link;
    }
    checked = link.considered.map(item => ({
      id: item.id,
      document: item.document,
      reasons: item.reasons.map(reason => ({ code: reason.code, ...reason }))
    }));
  }

  const eligible = checked.find(item => item.reasons.length === 0);
  if (!eligible) {
    if (!link.considered.length) link.considered = consideredView(checked);
    link.reasons = [...new Set(checked.flatMap(item => item.reasons.map(reason => reason.code)))]
      .sort(stableOrder);
    return link;
  }
  const grant = registry.grants.get(eligible.id);
  const doc = registry.documents.get(grant.document);
  link.grant = grant.id;
  link.document = grant.document;
  link.license = licenseEvidence(grant, doc, parentMaterial);
  link.considered = consideredView(checked);
  link.reasons = [];
  link.verified = true;
  return link;
}

function terminalSummary(certificate) {
  if (!certificate) return null;
  return {
    grant: certificate.grant,
    document: certificate.document,
    documentDigest: certificate.documentDigest,
    sourceDigest: certificate.sourceDigest,
    credit: certificate.credit,
    channels: certificate.channels,
    uses: certificate.uses,
    from: certificate.from,
    until: certificate.until
  };
}

// Resolve the complete chain for one compiled terminal material. Returns null
// when the material declares no derivation at all (ordinary materials keep
// the baseline behaviour).
export function evaluateChain({ catalog, registry, materialId, request, certificate = null }) {
  const edges = buildEdgeMap(catalog, registry);
  if (!edges.has(materialId)) return null;

  const terminalFirst = [];
  const seen = new Set([materialId]);
  let cursor = materialId;
  let cyclic = false;
  while (edges.has(cursor)) {
    const edge = edges.get(cursor);
    if (seen.has(edge.parent)) {
      terminalFirst.push({ ...edge, cyclic: true });
      cyclic = true;
      break;
    }
    seen.add(edge.parent);
    terminalFirst.push(edge);
    cursor = edge.parent;
  }

  const rootFirst = [...terminalFirst].reverse();
  const links = rootFirst.map((edge, index) => {
    if (edge.cyclic) {
      return {
        index,
        child: edge.child,
        parent: edge.parent,
        childTitle: catalog.materials.get(edge.child)?.title ?? edge.child,
        parentTitle: catalog.materials.get(edge.parent)?.title ?? edge.parent,
        parentCreator: catalog.materials.get(edge.parent)?.creator ?? null,
        relation: edge.relation,
        source: edge.source,
        sources: edge.sources ?? [edge.source],
        grant: edge.grant ?? null,
        document: edge.document ?? null,
        verified: false,
        license: null,
        considered: [],
        reasons: ['derivation-cycle']
      };
    }
    return verifyEdge(edge, catalog, registry, request, index);
  });

  const path = [...rootFirst.map(edge => edge.parent), materialId];
  const reasons = [...new Set(links.flatMap(link => link.reasons))].sort(stableOrder);
  const complete = !cyclic && links.length > 0 && links.every(link => link.verified);
  return {
    material: materialId,
    complete,
    cyclic,
    path,
    links,
    reasons,
    terminal: terminalSummary(certificate)
  };
}

export function chainRecords(report) {
  return report.materials.map(row => row.chain).filter(Boolean);
}

// Every instrument document touched by chain links, deduplicated by document
// id. Two translations sharing one legal original therefore contribute that
// original instrument exactly once.
export function chainDocuments(chain) {
  const byDocument = new Map();
  for (const link of chain?.links ?? []) {
    if (!link.verified || !link.license) continue;
    const doc = link.license.document;
    if (!byDocument.has(doc)) {
      byDocument.set(doc, {
        document: doc,
        digest: link.license.documentDigest,
        grants: [],
        children: []
      });
    }
    const row = byDocument.get(doc);
    row.grants.push(link.grant);
    row.children.push(link.child);
  }
  return [...byDocument.values()].sort((a, b) => stableOrder(a.document, b.document));
}
