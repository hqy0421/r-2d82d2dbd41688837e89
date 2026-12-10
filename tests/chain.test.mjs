import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile
} from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { digest } from '../intake/fields.mjs';
import { buildWorkspace } from '../desk/workspace.mjs';
import { listen } from '../desk/http.mjs';
import { decodeTar, encodeTar } from '../delivery/tar.mjs';
import { Hold } from '../delivery/issue.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const EXAMPLE = path.join(ROOT, 'examples', 'translation');
const REQ = { entry: 'translated-letters', channel: 'public', date: '2026-12-08' };
const ALIAS_REQ = { entry: 'e', channel: 'public', date: '2026-12-08' };

let scratch;
let happy;
let happyPacket;

before(async () => {
  await mkdir(path.join(ROOT, '.bundle'), { recursive: true });
  scratch = await mkdtemp(path.join(ROOT, '.bundle', 'chain-'));
  happy = await buildWorkspace({
    collection: EXAMPLE,
    storage: path.join(scratch, 'happy-storage')
  });
  happyPacket = await happy.issue(REQ);
});

after(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

async function alterJson(file, edit) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  await edit(data);
  await writeFile(file, JSON.stringify(data, null, 2) + '\n');
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + '\n');
}

async function writeText(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

async function fileDigest(...parts) {
  return digest(await readFile(path.join(...parts)));
}

// Copy the shipped translation-chain fixture into an isolated case directory
// and build a workspace against the copy, so mutations never touch the
// reference example.
async function exampleCase(name, mutate) {
  const root = path.join(scratch, name);
  await cp(EXAMPLE, root, { recursive: true });
  if (mutate) await mutate(root);
  const desk = await buildWorkspace({
    collection: root,
    storage: path.join(scratch, name + '-storage')
  });
  return { root, desk };
}

function chainByMaterial(audit) {
  return new Map(audit.chains.map(chain => [chain.material, chain]));
}

test('shipped example audits three complete chains: shared one-level and two-level', async () => {
  const audit = await happy.audit(REQ);
  assert.equal(audit.allowed, true, JSON.stringify(audit.failures, null, 2));
  assert.equal(audit.chains.length, 3);
  const chains = chainByMaterial(audit);
  assert.deepEqual([...chains.keys()].sort(), ['reading-zh-lit', 'welcome-fr', 'welcome-zh']);

  const zh = chains.get('welcome-zh');
  assert.equal(zh.complete, true);
  assert.equal(zh.cyclic, false);
  assert.deepEqual(zh.path, ['welcome', 'welcome-zh']);
  assert.equal(zh.links.length, 1);
  const zhLink = zh.links[0];
  assert.equal(zhLink.child, 'welcome-zh');
  assert.equal(zhLink.parent, 'welcome');
  assert.equal(zhLink.relation, 'translation');
  assert.equal(zhLink.verified, true);
  assert.equal(zhLink.grant, 'welcome-adapt-2026');
  assert.equal(zhLink.document, 'studio-translation-charter');
  assert.equal(
    zhLink.license.documentDigest,
    await fileDigest(EXAMPLE, 'instruments', 'studio-translation-charter.txt')
  );
  assert.equal(
    zhLink.license.sourceDigest,
    await fileDigest(EXAMPLE, 'packs', 'letters', 'welcome.txt')
  );

  const fr = chains.get('welcome-fr');
  assert.equal(fr.links[0].grant, 'welcome-adapt-2026');
  assert.equal(fr.links[0].document, 'studio-translation-charter');
  assert.equal(fr.links[0].verified, true);

  const lit = chains.get('reading-zh-lit');
  assert.deepEqual(lit.path, ['reading', 'reading-zh', 'reading-zh-lit']);
  assert.deepEqual(
    lit.links.map(link => [link.child, link.parent, link.relation, link.grant, link.document, link.verified]),
    [
      ['reading-zh', 'reading', 'translation', 'reading-zh-adapt-2026', 'reading-adaptation', true],
      ['reading-zh-lit', 'reading-zh', 'adaptation', 'reading-zh-lit-adapt-2026', 'zh-lit-adaptation', true]
    ]
  );
  assert.equal(lit.terminal.grant, 'reading-zh-lit-2026');
  assert.equal(lit.terminal.document, 'reading-zh-lit-letter');

  const decisions = new Map(audit.materials.map(row => [row.material, row]));
  assert.equal(decisions.get('welcome-zh').certificate.grant, 'welcome-zh-2026');
  assert.equal(decisions.get('welcome-fr').certificate.grant, 'welcome-fr-2026');
  assert.equal(decisions.get('reading-zh-lit').certificate.grant, 'reading-zh-lit-2026');

  // The shared original instrument is evaluated for both derivative terminals.
  const charter = audit.instruments.find(row => row.document === 'studio-translation-charter');
  assert.ok(charter);
  assert.deepEqual(charter.selected.sort(), ['welcome-fr', 'welcome-zh']);
});

test('issue packs the shared original instrument once and writes separate derivation records', async () => {
  const members = decodeTar(happyPacket.bytes);
  const slip = JSON.parse(members.get('distribution.json').toString('utf8'));
  assert.equal(slip.format, 'bundle-rights/consignment-1');
  assert.equal(slip.chains.length, 3);
  assert.deepEqual(slip.derivationChains, slip.chains);
  assert.equal(slip.documents.length, 6);

  const charterRecords = slip.documents.filter(doc => doc.document === 'studio-translation-charter');
  assert.equal(charterRecords.length, 1, 'shared original instrument has exactly one slip record');
  assert.equal(
    [...members.keys()].filter(name => name.startsWith('instruments/')).length,
    6
  );
  assert.ok(members.has('instruments/studio-translation-charter.txt'));
  assert.deepEqual(
    members.get('instruments/studio-translation-charter.txt'),
    await readFile(path.join(EXAMPLE, 'instruments', 'studio-translation-charter.txt'))
  );

  for (const doc of slip.documents) {
    assert.equal(digest(members.get(doc.file)), doc.sha256, doc.document + ' member digest');
  }
  // Every chain level carries packet-local, independently checkable evidence
  // and its instrument bytes are actually in the archive.
  for (const chain of slip.chains) {
    for (const link of chain.links) {
      assert.equal(link.verified, true);
      assert.ok(link.grant && link.document);
      assert.equal(
        digest(members.get('instruments/' + link.document + '.txt')),
        link.license.documentDigest,
        chain.material + ' link ' + link.parent + '->' + link.child
      );
      assert.match(link.license.sourceDigest, /^[0-9a-f]{64}$/);
    }
  }

  const credits = members.get('CREDITS.txt').toString('utf8');
  assert.match(credits, /welcome-zh is a translation of welcome/);
  assert.match(credits, /welcome-fr is a translation of welcome/);
  assert.match(credits, /reading-zh is a translation of reading/);
  assert.match(credits, /reading-zh-lit is an adaptation of reading-zh/);
  assert.match(credits, /Authorization chain \(original source to issued work\): reading -> reading-zh -> reading-zh-lit/);
  assert.equal((credits.match(/^Instrument studio-translation-charter$/gm) ?? []).length, 1);
  assert.ok(credits.includes('Derivation: welcome-zh is a translation of welcome'));

  // Re-issuing the same authority produces byte-identical archive bytes.
  assert.deepEqual((await happy.issue(REQ)).bytes, happyPacket.bytes);
});

test('recipient inspect and receive validate the full chain and restore identical bytes', async () => {
  const inspected = await happy.inspect(happyPacket.bytes, REQ);
  assert.equal(inspected.accepted, true);
  assert.deepEqual(inspected.problems, []);
  assert.equal(inspected.chains.length, 3);
  for (const chain of inspected.chains) assert.equal(chain.complete, true);

  const target = path.join(scratch, 'received-happy');
  const result = await happy.receive(happyPacket.bytes, REQ, target);
  assert.equal(result.accepted, true);
  assert.equal(result.start, path.join(target, 'site', 'entries', 'translated-letters.html'));
  for (const [name, bytes] of decodeTar(happyPacket.bytes)) {
    assert.deepEqual(await readFile(path.join(target, name)), bytes, 'restored ' + name);
  }
  await assert.rejects(
    happy.receive(happyPacket.bytes, REQ, target),
    /already exists/
  );
});

test('missing adaptation grant blocks both translations even though their terminal grants are valid', async () => {
  const { desk } = await exampleCase('missing-adapt-grant', root =>
    alterJson(path.join(root, 'rights.json'), data => {
      data.grants = data.grants.filter(grant => grant.id !== 'welcome-adapt-2026');
    })
  );
  const audit = await desk.audit(REQ);
  assert.equal(audit.allowed, false);
  assert.ok(audit.failures.some(f => f.code === 'adaptation-missing' && f.material === 'welcome-zh'));
  assert.ok(audit.failures.some(f => f.code === 'adaptation-missing' && f.material === 'welcome-fr'));

  const decisions = new Map(audit.materials.map(row => [row.material, row]));
  // The terminal translation licences are still present and valid...
  assert.equal(decisions.get('welcome-zh').certificate.grant, 'welcome-zh-2026');
  assert.equal(decisions.get('welcome-fr').certificate.grant, 'welcome-fr-2026');
  // ...but the chains are incomplete.
  for (const material of ['welcome-zh', 'welcome-fr']) {
    const chain = decisions.get(material).chain;
    assert.equal(chain.complete, false);
    assert.deepEqual(chain.reasons, ['adaptation-missing']);
    assert.equal(chain.links[0].verified, false);
    assert.equal(chain.links[0].grant, null);
  }

  const hold = await desk.issue(REQ).then(() => null, error => error);
  assert.ok(hold instanceof Hold);
  assert.equal(hold.status, 409);
  assert.ok(hold.failures.some(f => f.code === 'adaptation-missing' && f.material === 'welcome-zh'));
  assert.ok(hold.failures.some(f => f.code === 'adaptation-missing' && f.material === 'welcome-fr'));

  const plan = await desk.plan(REQ);
  assert.ok(plan.actions.some(
    action => action.code === 'adaptation-missing' &&
      (action.material === 'welcome-zh' || action.material === 'welcome-fr')
  ));
});

test('modified or missing shared adaptation instrument blocks every derivative', async () => {
  const tampered = await exampleCase('tampered-charter', async root => {
    const file = path.join(root, 'instruments', 'studio-translation-charter.txt');
    await writeFile(file, (await readFile(file, 'utf8')) + '\nTAMPERED AFTER REGISTRATION\n');
  });
  const tamperedAudit = await tampered.desk.audit(REQ);
  assert.equal(tamperedAudit.allowed, false);
  assert.ok(tamperedAudit.failures.some(f => f.code === 'document-changed' && f.material === 'welcome-zh'));
  assert.ok(tamperedAudit.failures.some(f => f.code === 'document-changed' && f.material === 'welcome-fr'));
  const coverage = tamperedAudit.instruments.find(row => row.document === 'studio-translation-charter');
  assert.equal(coverage.problem, 'document-changed');
  const zhRow = tamperedAudit.materials.find(row => row.material === 'welcome-zh');
  assert.ok(zhRow.chain.links[0].reasons.includes('document-changed'));
  await assert.rejects(tampered.desk.issue(REQ), Hold);

  const missing = await exampleCase('missing-charter', root =>
    unlink(path.join(root, 'instruments', 'studio-translation-charter.txt'))
  );
  const missingAudit = await missing.desk.audit(REQ);
  assert.equal(missingAudit.allowed, false);
  assert.ok(missingAudit.failures.some(f => f.code === 'document-missing' && f.material === 'welcome-zh'));
  assert.ok(missingAudit.failures.some(f => f.code === 'document-missing' && f.material === 'welcome-fr'));
  await assert.rejects(missing.desk.issue(REQ), Hold);
});

test('a break at the middle level keeps the first link verified but blocks the terminal work', async () => {
  const { desk } = await exampleCase('middle-break', root =>
    alterJson(path.join(root, 'rights.json'), data => {
      data.grants = data.grants.filter(grant => grant.id !== 'reading-zh-lit-adapt-2026');
    })
  );
  const audit = await desk.audit(REQ);
  assert.equal(audit.allowed, false);
  const lit = audit.materials.find(row => row.material === 'reading-zh-lit');
  assert.equal(lit.allowed, false);
  assert.equal(lit.certificate.grant, 'reading-zh-lit-2026');
  assert.equal(lit.chain.complete, false);
  assert.equal(lit.chain.links.length, 2);
  assert.equal(lit.chain.links[0].verified, true);
  assert.equal(lit.chain.links[0].grant, 'reading-zh-adapt-2026');
  assert.equal(lit.chain.links[1].verified, false);
  assert.deepEqual(lit.chain.links[1].reasons, ['adaptation-missing']);
  assert.ok(lit.chain.reasons.includes('adaptation-missing'));
  assert.ok(audit.failures.some(f => f.code === 'adaptation-missing' && f.material === 'reading-zh-lit'));
  // The independent one-level welcome chains are still fully licensed.
  assert.equal(audit.materials.find(row => row.material === 'welcome-zh').allowed, true);
  assert.equal(audit.materials.find(row => row.material === 'welcome-fr').allowed, true);
  await assert.rejects(desk.issue(REQ), Hold);
});

test('chain levels enforce revision pins, channel scope and inclusive dates', async () => {
  const pinned = await exampleCase('pin-break', async root => {
    await writeFile(
      path.join(root, 'packs', 'letters', 'welcome.txt'),
      (await readFile(path.join(root, 'packs', 'letters', 'welcome.txt'), 'utf8')) + 'Revised original.\n'
    );
  });
  const pinnedAudit = await pinned.desk.audit(REQ);
  const pinnedZh = pinnedAudit.materials.find(row => row.material === 'welcome-zh');
  assert.equal(pinnedZh.chain.complete, false);
  assert.ok(pinnedZh.chain.links[0].reasons.includes('grant-edition'));
  assert.ok(pinnedAudit.failures.some(f => f.code === 'grant-edition' && f.material === 'welcome-zh'));

  const channeled = await exampleCase('channel-break', root =>
    alterJson(path.join(root, 'rights.json'), data => {
      data.grants.find(grant => grant.id === 'welcome-adapt-2026').channels = ['proof'];
    })
  );
  const publicAudit = await channeled.desk.audit(REQ);
  const publicZh = publicAudit.materials.find(row => row.material === 'welcome-zh');
  assert.ok(publicZh.chain.links[0].reasons.includes('channel'));
  assert.equal(publicAudit.allowed, false);
  const proofAudit = await channeled.desk.audit({ ...REQ, channel: 'proof' });
  assert.equal(proofAudit.allowed, true, JSON.stringify(proofAudit.failures));

  const dated = await exampleCase('date-break', root =>
    alterJson(path.join(root, 'rights.json'), data => {
      data.grants.find(grant => grant.id === 'welcome-adapt-2026').until = '2026-11-01';
    })
  );
  const expiredAudit = await dated.desk.audit(REQ);
  const expiredZh = expiredAudit.materials.find(row => row.material === 'welcome-zh');
  assert.ok(expiredZh.chain.links[0].reasons.includes('expired'));
  assert.equal(expiredAudit.allowed, false);
  const boundaryAudit = await dated.desk.audit({ ...REQ, date: '2026-11-01' });
  assert.equal(boundaryAudit.allowed, true, JSON.stringify(boundaryAudit.failures));
  const startBoundary = await dated.desk.audit({ ...REQ, date: '2026-01-01' });
  assert.equal(startBoundary.allowed, true, JSON.stringify(startBoundary.failures));
});

test('receipt re-audits current authority and rejects a chain that lapsed after issue', async () => {
  const stale = await exampleCase('stale-authority', root =>
    alterJson(path.join(root, 'rights.json'), data => {
      data.grants.find(grant => grant.id === 'welcome-adapt-2026').until = '2026-11-01';
    })
  );
  const result = await stale.desk.inspect(happyPacket.bytes, REQ);
  assert.equal(result.accepted, false);
  assert.ok(result.problems.some(
    problem => problem.code === 'current-hold' && problem.subject === 'welcome-zh' && problem.detail === 'expired'
  ));
  assert.ok(result.problems.some(
    problem => problem.code === 'current-hold' && problem.subject === 'welcome-fr' && problem.detail === 'expired'
  ));
});

test('receipt rejects tampered chain instruments, missing members and altered chain records', async () => {
  // Tamper an instrument byte inside the archive.
  const tamperedMembers = decodeTar(happyPacket.bytes);
  const charterFile = 'instruments/studio-translation-charter.txt';
  tamperedMembers.set(charterFile, Buffer.concat([tamperedMembers.get(charterFile), Buffer.from('x')]));
  const tampered = await happy.inspect(encodeTar(tamperedMembers), REQ);
  assert.equal(tampered.accepted, false);
  assert.ok(tampered.problems.some(p => p.code === 'member-differs' && p.subject === charterFile));

  // Drop a chain instrument member entirely.
  const missingMembers = decodeTar(happyPacket.bytes);
  const middleInstrument = 'instruments/zh-lit-adaptation.txt';
  missingMembers.delete(middleInstrument);
  const missing = await happy.inspect(encodeTar(missingMembers), REQ);
  assert.equal(missing.accepted, false);
  assert.ok(missing.problems.some(p => p.code === 'member-missing' && p.subject === middleInstrument));

  // Rewrite a structured chain record in the slip.
  const recordMembers = decodeTar(happyPacket.bytes);
  const slip = JSON.parse(recordMembers.get('distribution.json').toString('utf8'));
  const welcomeChain = slip.chains.find(chain => chain.material === 'welcome-zh');
  welcomeChain.complete = false;
  welcomeChain.reasons = ['adaptation-missing'];
  recordMembers.set('distribution.json', Buffer.from(JSON.stringify(slip, null, 2) + '\n'));
  const altered = await happy.inspect(encodeTar(recordMembers), REQ);
  assert.equal(altered.accepted, false);
  assert.ok(altered.problems.some(p => p.code === 'chain-record' && p.subject === 'welcome-zh'),
    JSON.stringify(altered.problems, null, 2));
});

test('circular and unknown derivation links are held instead of trusted', async () => {
  const cyclic = await exampleCase('cycle-link', root =>
    alterJson(path.join(root, 'packs', 'letters', 'package.json'), pkg => {
      pkg.materials.find(material => material.id === 'welcome').derivedFrom = 'welcome-zh';
    })
  );
  const cyclicAudit = await cyclic.desk.audit(REQ);
  const cyclicZh = cyclicAudit.materials.find(row => row.material === 'welcome-zh');
  assert.equal(cyclicZh.chain.cyclic, true);
  assert.equal(cyclicZh.chain.complete, false);
  assert.ok(cyclicZh.chain.reasons.includes('derivation-cycle'));
  assert.ok(cyclicAudit.failures.some(f => f.code === 'derivation-cycle' && f.material === 'welcome-zh'));
  await assert.rejects(cyclic.desk.issue(REQ), Hold);

  const unknown = await exampleCase('unknown-parent', root =>
    alterJson(path.join(root, 'packs', 'letters', 'package.json'), pkg => {
      pkg.materials.find(material => material.id === 'welcome-zh').derivedFrom = 'ghost-original';
    })
  );
  const unknownAudit = await unknown.desk.audit(REQ);
  const unknownZh = unknownAudit.materials.find(row => row.material === 'welcome-zh');
  assert.equal(unknownZh.chain.complete, false);
  assert.ok(unknownZh.chain.reasons.includes('derivation-unknown'));
  assert.ok(unknownAudit.failures.some(f => f.code === 'derivation-unknown' && f.material === 'welcome-zh'));
});

test('alternate schema conventions load and verify the same chain', async () => {
  // Variant A: alias derivation fields on materials and alias use tokens.
  const a = path.join(scratch, 'alias-a');
  await writeJson(path.join(a, 'collection.json'), {
    title: 'Alias A',
    packages: ['packs/p'],
    selection: { entry: 'e', channel: 'public', date: '2026-12-08' }
  });
  await writeJson(path.join(a, 'exhibit.json'), {
    title: 'Alias A',
    entries: [{ id: 'e', title: 'Alias entry', card: 'c' }],
    cards: [{ id: 'c', title: 'Alias card', paragraphs: ['t2'], plates: [], inline: [], details: [] }]
  });
  await writeJson(path.join(a, 'packs', 'p', 'package.json'), {
    id: 'p', title: 'Alias pack', edition: 'alias-1',
    materials: [
      { id: 'src', title: 'Source original', creator: 'Studio', type: 'prose', file: 'src.txt' },
      { id: 't1', title: 'First translation', creator: 'Chen', type: 'prose', file: 't1.txt', derivesFrom: 'src' },
      { id: 't2', title: 'Second translation', creator: 'Su', type: 'prose', file: 't2.txt', basedOn: 't1', relation: 'translation' }
    ]
  });
  await writeText(path.join(a, 'packs', 'p', 'src.txt'), 'Original studio source letter.\n');
  await writeText(path.join(a, 'packs', 'p', 't1.txt'), 'First alias translation.\n');
  await writeText(path.join(a, 'packs', 'p', 't2.txt'), 'Second alias translation.\n');
  await writeText(path.join(a, 'instruments', 'd-a1.txt'), 'Alias adaptation instrument one.\n');
  await writeText(path.join(a, 'instruments', 'd-a2.txt'), 'Alias adaptation instrument two.\n');
  await writeText(path.join(a, 'instruments', 'd-t2.txt'), 'Alias terminal instrument.\n');
  const [srcSha, t1Sha, t2Sha, dA1Sha, dA2Sha, dT2Sha] = await Promise.all([
    fileDigest(a, 'packs', 'p', 'src.txt'),
    fileDigest(a, 'packs', 'p', 't1.txt'),
    fileDigest(a, 'packs', 'p', 't2.txt'),
    fileDigest(a, 'instruments', 'd-a1.txt'),
    fileDigest(a, 'instruments', 'd-a2.txt'),
    fileDigest(a, 'instruments', 'd-t2.txt')
  ]);
  await writeJson(path.join(a, 'rights.json'), {
    documents: [
      { id: 'd-a1', file: 'instruments/d-a1.txt', sha256: dA1Sha },
      { id: 'd-a2', file: 'instruments/d-a2.txt', sha256: dA2Sha },
      { id: 'd-t2', file: 'instruments/d-t2.txt', sha256: dT2Sha }
    ],
    grants: [
      { id: 'g-a1', material: 'src', sourceDigest: srcSha, document: 'd-a1', credit: 'Alias A1', channels: ['public'], uses: ['translate'], from: '2026-01-01', until: '2026-12-31' },
      { id: 'g-a2', material: 't1', sourceDigest: t1Sha, document: 'd-a2', credit: 'Alias A2', channels: ['public'], uses: ['translation'], from: '2026-01-01', until: '2026-12-31' },
      { id: 'g-t2', material: 't2', sourceDigest: t2Sha, document: 'd-t2', credit: 'Alias terminal', channels: ['public'], uses: ['embed'], from: '2026-01-01', until: '2026-12-31' }
    ]
  });
  const deskA = await buildWorkspace({ collection: a, storage: path.join(scratch, 'alias-a-storage') });
  const reportA = await deskA.audit(ALIAS_REQ);
  assert.equal(reportA.allowed, true, JSON.stringify(reportA.failures, null, 2));
  const rowA = reportA.materials.find(row => row.material === 't2');
  assert.equal(rowA.chain.complete, true);
  assert.deepEqual(rowA.chain.path, ['src', 't1', 't2']);
  assert.deepEqual(rowA.chain.links.map(link => link.grant), ['g-a1', 'g-a2']);
  assert.deepEqual(rowA.chain.links.map(link => link.verified), [true, true]);

  // Variant B: chain declared only in rights.json ("chains" with child/from),
  // and the terminal grant markers its upstream grant via chainFrom.
  const b = path.join(scratch, 'alias-b');
  await writeJson(path.join(b, 'collection.json'), {
    title: 'Alias B',
    packages: ['packs/p'],
    selection: { entry: 'e', channel: 'public', date: '2026-12-08' }
  });
  await writeJson(path.join(b, 'exhibit.json'), {
    title: 'Alias B',
    entries: [{ id: 'e', title: 'Alias entry B', card: 'c' }],
    cards: [{ id: 'c', title: 'Alias card B', paragraphs: ['z'], plates: [], inline: [], details: [] }]
  });
  await writeJson(path.join(b, 'packs', 'p', 'package.json'), {
    id: 'p', title: 'Alias pack B', edition: 'alias-b-1',
    materials: [
      { id: 'o', title: 'Original O', creator: 'Studio', type: 'prose', file: 'o.txt' },
      { id: 'z', title: 'Translation Z', creator: 'Zed', type: 'prose', file: 'z.txt' }
    ]
  });
  await writeText(path.join(b, 'packs', 'p', 'o.txt'), 'Original O text.\n');
  await writeText(path.join(b, 'packs', 'p', 'z.txt'), 'Translation Z text.\n');
  await writeText(path.join(b, 'instruments', 'd-o.txt'), 'Original adaptation instrument.\n');
  await writeText(path.join(b, 'instruments', 'd-z.txt'), 'Terminal translation instrument.\n');
  const [oSha, zSha, dOSha, dZSha] = await Promise.all([
    fileDigest(b, 'packs', 'p', 'o.txt'),
    fileDigest(b, 'packs', 'p', 'z.txt'),
    fileDigest(b, 'instruments', 'd-o.txt'),
    fileDigest(b, 'instruments', 'd-z.txt')
  ]);
  await writeJson(path.join(b, 'rights.json'), {
    documents: [
      { id: 'd-o', file: 'instruments/d-o.txt', sha256: dOSha },
      { id: 'd-z', file: 'instruments/d-z.txt', sha256: dZSha }
    ],
    grants: [
      { id: 'g-o', material: 'o', sourceDigest: oSha, document: 'd-o', credit: 'O adaptation', channels: ['proof', 'gallery', 'public'], uses: ['adapt'], from: '2026-01-01', until: '2026-12-31' },
      { id: 'g-z', material: 'z', sourceDigest: zSha, document: 'd-z', credit: 'Z terminal', channels: ['public'], uses: ['embed'], from: '2026-01-01', until: '2026-12-31', chainFrom: 'g-o' }
    ],
    chains: [
      { id: 'chain-z', child: 'z', from: 'o', grant: 'g-o', document: 'd-o', relation: 'translation' }
    ]
  });
  const deskB = await buildWorkspace({ collection: b, storage: path.join(scratch, 'alias-b-storage') });
  const reportB = await deskB.audit(ALIAS_REQ);
  assert.equal(reportB.allowed, true, JSON.stringify(reportB.failures, null, 2));
  const rowB = reportB.materials.find(row => row.material === 'z');
  assert.equal(rowB.chain.complete, true);
  assert.deepEqual(rowB.chain.path, ['o', 'z']);
  assert.equal(rowB.chain.links[0].grant, 'g-o');
  assert.deepEqual(rowB.chain.links[0].sources.sort(), ['derivation', 'grant-chain']);

  // Variant C: the adaptation grant is registered on the derivative material
  // but pinned to the parent's exact revision; the engine finds it by digest.
  const c = path.join(scratch, 'alias-c');
  await writeJson(path.join(c, 'collection.json'), {
    title: 'Alias C',
    packages: ['packs/p'],
    selection: { entry: 'e', channel: 'public', date: '2026-12-08' }
  });
  await writeJson(path.join(c, 'exhibit.json'), {
    title: 'Alias C',
    entries: [{ id: 'e', title: 'Alias entry C', card: 'c' }],
    cards: [{ id: 'c', title: 'Alias card C', paragraphs: ['q'], plates: [], inline: [], details: [] }]
  });
  await writeJson(path.join(c, 'packs', 'p', 'package.json'), {
    id: 'p', title: 'Alias pack C', edition: 'alias-c-1',
    materials: [
      { id: 'p', title: 'Parent work', creator: 'Studio', type: 'prose', file: 'p.txt' },
      { id: 'q', title: 'Child work', creator: 'Q', type: 'prose', file: 'q.txt', translationOf: 'p' }
    ]
  });
  await writeText(path.join(c, 'packs', 'p', 'p.txt'), 'Parent revision bytes.\n');
  await writeText(path.join(c, 'packs', 'p', 'q.txt'), 'Child revision bytes.\n');
  await writeText(path.join(c, 'instruments', 'd-p.txt'), 'Adaptation deed pinned to parent.\n');
  await writeText(path.join(c, 'instruments', 'd-q.txt'), 'Child terminal deed.\n');
  const [pSha, qSha, dPSha, dQSha] = await Promise.all([
    fileDigest(c, 'packs', 'p', 'p.txt'),
    fileDigest(c, 'packs', 'p', 'q.txt'),
    fileDigest(c, 'instruments', 'd-p.txt'),
    fileDigest(c, 'instruments', 'd-q.txt')
  ]);
  await writeJson(path.join(c, 'rights.json'), {
    documents: [
      { id: 'd-p', file: 'instruments/d-p.txt', sha256: dPSha },
      { id: 'd-q', file: 'instruments/d-q.txt', sha256: dQSha }
    ],
    grants: [
      { id: 'g-p-adapt', material: 'q', sourceDigest: pSha, document: 'd-p', credit: 'Cross-registered adaptation', channels: ['public'], uses: ['adapt'], from: '2026-01-01', until: '2026-12-31' },
      { id: 'g-q-term', material: 'q', sourceDigest: qSha, document: 'd-q', credit: 'Child terminal', channels: ['public'], uses: ['embed'], from: '2026-01-01', until: '2026-12-31' }
    ]
  });
  const deskC = await buildWorkspace({ collection: c, storage: path.join(scratch, 'alias-c-storage') });
  const reportC = await deskC.audit(ALIAS_REQ);
  assert.equal(reportC.allowed, true, JSON.stringify(reportC.failures, null, 2));
  const rowC = reportC.materials.find(row => row.material === 'q');
  assert.equal(rowC.chain.complete, true);
  assert.deepEqual(rowC.chain.path, ['p', 'q']);
  assert.equal(rowC.chain.links[0].grant, 'g-p-adapt');
  assert.equal(rowC.chain.links[0].document, 'd-p');
});

test('HTTP audit and issue enforce the chain over the API and happy receive carries chains', async () => {
  const blocked = await exampleCase('http-blocked', root =>
    alterJson(path.join(root, 'rights.json'), data => {
      data.grants = data.grants.filter(grant => grant.id !== 'welcome-adapt-2026');
    })
  );
  const blockedApp = await listen(blocked.desk);
  try {
    const auditResponse = await fetch(blockedApp.url + '/api/audit?' + new URLSearchParams(REQ));
    const auditJson = await auditResponse.json();
    assert.equal(auditJson.allowed, false);
    assert.ok(auditJson.failures.some(f => f.code === 'adaptation-missing'));

    const issueResponse = await fetch(blockedApp.url + '/api/issue?' + new URLSearchParams(REQ), { method: 'POST' });
    assert.equal(issueResponse.status, 409);
    const issueBody = await issueResponse.json();
    assert.ok(issueBody.failures.some(f => f.code === 'adaptation-missing'));
  } finally {
    await blockedApp.close();
  }

  const happyApp = await listen(happy);
  try {
    const issueResponse = await fetch(happyApp.url + '/api/issue?' + new URLSearchParams(REQ), { method: 'POST' });
    assert.equal(issueResponse.status, 200);
    const bytes = Buffer.from(await issueResponse.arrayBuffer());
    const receiveResponse = await fetch(happyApp.url + '/api/receive?' + new URLSearchParams(REQ), {
      method: 'POST',
      body: bytes
    });
    assert.equal(receiveResponse.status, 200);
    const receiveJson = await receiveResponse.json();
    assert.equal(receiveJson.accepted, true);
    assert.equal(receiveJson.chains.length, 3);
  } finally {
    await happyApp.close();
  }
});

test('CLI audit exits 2 and CLI issue reports chain hold without writing a packet', async () => {
  const cliRoot = path.join(scratch, 'cli-hold');
  await cp(EXAMPLE, cliRoot, { recursive: true });
  await alterJson(path.join(cliRoot, 'rights.json'), data => {
    data.grants = data.grants.filter(grant => grant.id !== 'welcome-adapt-2026');
  });
  const cli = path.join(ROOT, 'desk', 'cli.mjs');
  const storage = path.join(scratch, 'cli-storage');
  const baseArgs = [
    cli, 'audit',
    '--collection', cliRoot, '--storage', storage,
    '--entry', REQ.entry, '--channel', REQ.channel, '--date', REQ.date
  ];
  const auditRun = spawnSync(process.execPath, baseArgs, { encoding: 'utf8', timeout: 120000 });
  assert.equal(auditRun.status, 2, auditRun.stderr);
  const auditOut = JSON.parse(auditRun.stdout);
  assert.equal(auditOut.allowed, false);
  assert.ok(auditOut.failures.some(f => f.code === 'adaptation-missing' && f.material === 'welcome-zh'));

  const output = path.join(scratch, 'cli-hold.tar');
  const issueRun = spawnSync(process.execPath, [
    cli, 'issue',
    '--collection', cliRoot, '--storage', storage,
    '--entry', REQ.entry, '--channel', REQ.channel, '--date', REQ.date,
    '--output', output
  ], { encoding: 'utf8', timeout: 120000 });
  assert.equal(issueRun.status, 2);
  assert.match(issueRun.stderr, /adaptation-missing/);
  assert.equal(existsSync(output), false);
});
