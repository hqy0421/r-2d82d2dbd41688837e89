# BundleRights · Paper Observatory

BundleRights is a local delivery desk for a fictional studio. It compiles an original exhibition into actual browser ES modules and copied illustrations, reconciles each required material with a synthetic distribution instrument, and issues a tar package only after a fresh audit. The recipient checks it against the current collection before restoring its files. The texts, illustrations and permission instruments are original synthetic demonstration material.

## Windows, local only

Node.js 22.12 or later. No npm dependencies or external services.

```powershell
npm ci
npm run build
npm test
npm run test:browser
npm start
```

Open the URL printed by `npm start` (normally http://127.0.0.1:4177). The browser probe starts a separate loopback service and a fresh Chrome profile automatically. On Windows, the default executable is `C:\Program Files\Google\Chrome\Application\chrome.exe`. For an alternative installed Chromium browser set `$env:BUNDLERIGHTS_BROWSER` to its executable path. The probe prints measured resource timings and can save the evidence to a chosen file with `npm run test:browser -- <filename.json>`.

## Try a real distribution

1. Open the courtyard for internal proof on 2026-12-08. Review the compiled files, materials and instruments. The Night Notes module is only loaded when its button is clicked in the studio preview, but the audit includes it and its copied moon illustration from the beginning.
2. Change the channel to Public release and audit. Both night materials are held. The download control is disabled.
3. In the all-entrance review, follow the Reading room. The public reading room can be issued on the same date. Download the distribution archive and choose the Receipt tab. Select the downloaded file and check it with the same selection. The recipient accepts the package.
4. Choose a different effective date or entrance and check the same archive in that selection. It will be held. Instruments can be inspected from the audit view.

The CLI uses the same business operations. From the repository root:

```powershell
node desk/cli.mjs audit --entry courtyard --channel proof --date 2026-12-08
node desk/cli.mjs audit --entry courtyard --channel public --date 2026-12-08
node desk/cli.mjs issue --entry reading-room --channel public --date 2026-12-08 --output reading.tar
node desk/cli.mjs inspect --entry reading-room --channel public --date 2026-12-08 --packet reading.tar
node desk/cli.mjs receive --entry reading-room --channel public --date 2026-12-08 --packet reading.tar --directory received/reading
```

Exit status 2 indicates an audit, issue or receipt on hold. The output of `receive` identifies the restored entry; serve its `site` directory using a local HTTP static server to open the ES modules. The studio preview has its own local HTTP endpoint at `/exhibit/entries/reading-room.html`. A preview is an internal copy of the collection and does not authorize distribution.

The compiler writes `.bundle/editions/<buildId>/edition.json` and `site/`. Commands accept `--collection <directory>` and `--storage <directory>`. By default they compile the sample collection and reuse the identical edition when one exists. Pass `--edition <directory>` with any audit, serve, issue, inspect or receive command to work with an already built edition. These commands re-read rights and original material without rebuilding that edition. The receipt writes to a new directory and the issue writes a new file. The `.bundle` directory, receipts and archives are generated locally.

## Collection format

`sample/collection.json` names the package directories and default selection. Each package lists materials with globally unique IDs, original file names, creators, and a material type. `sample/exhibit.json` declares cards, entry pages, inline child cards and details (deferred children). Text is embedded in module source while images are emitted as byte-identical copies. `sample/rights.json` identifies documents with exact SHA-256 digests and grants covering material revisions, allowed distribution channels, uses and inclusive dates.

The build identity covers all compiled file declarations, sizes, digests and graph edges. An audit follows an entry's complete graph, checks actual file bytes, and assesses each original material. The compiler names and accounts for copied plates separately. Issued archives contain the exact selected closure, an attribution folio, the original instrument files and a structured distribution record. Receipt compares the declared contents with the actual archive and the current authorized selection. Archives use regular ustar members.

## Translation and adaptation chains

A terminal translation licence only covers the translation itself. When a registrar registers a translation of a studio-self-produced original as a separate material, the original may never appear directly in the compiled edition (only the translation is embedded). Distribution therefore requires the **entire derivation chain**: every level from the root original to the issued work must carry its own adaptation licence, pinned to that level's exact source revision, valid for the selected channel and dates, with its instrument bytes verified. The terminal material keeps its ordinary `embed` (or `copy`) grant; the chain is checked in addition to it, outside the compiled closure, so absent originals are still verified.

Declare a derivation edge on a package material with the canonical fields:

```json
{
  "id": "welcome-zh",
  "title": "Entrance Letter · Chinese translation",
  "creator": "Mira Wen (original); Chen Lu (translation)",
  "type": "prose",
  "file": "welcome.zh.txt",
  "derivedFrom": "welcome",
  "relation": "translation"
}
```

`relation` is one of `translation`, `adaptation`, `derivative` or `original` (aliases such as `translate`/`translated`/`adapt` are normalized). The adaptation grant for a level uses the `adapt` use token (`adaptation`, `translate`, `translation` and `derivative` are accepted aliases) and is registered on the parent/source material with `sourceDigest` pinned to the parent file's SHA-256:

```json
{
  "id": "welcome-adapt-2026",
  "material": "welcome",
  "sourceDigest": "27eddec7…",
  "document": "studio-translation-charter",
  "credit": "Studio translation charter BR-TR-01 · Mira Wen",
  "channels": ["proof", "gallery", "public"],
  "uses": ["adapt"],
  "from": "2026-01-01",
  "until": "2026-12-31"
}
```

The engine (`rights/chain.mjs`) walks child → parent edges with cycle protection and verifies each link with the same scope, digest and instrument checks as terminal grants. Blocking codes include `adaptation-missing`, `adaptation-grant-unknown`, `derivation-unknown`, `derivation-cycle`, `channel`, `expired`, `grant-edition`, `document-missing` and `document-changed`. Any unverified level makes the audit `allowed:false`, the issue fail with HTTP 409 (`Hold`, CLI exit status 2), and the receipt reject the packet.

Alternative collection conventions are accepted: material aliases `derivesFrom`, `basedOn`, `sourceMaterial`, `translationOf`, `parentMaterial`, …; a top-level `derivations` / `chains` / `lineage` / `provenance` / `translations` array in `rights.json` (records may name several children, e.g. two translations of one original, or ordered `links`/`levels` chains); and grant markers `chainFrom` (a grant id or material id) plus `role`/`kind` relation fields. An adaptation grant pinned to a parent's exact revision is also discovered when registered under the derivative material.

Packets carry structured `chains` records (and a `derivationChains` alias) on the consignment slip: root-to-terminal path, per-level child/parent, relation, adaptation grant, instrument document, pinned digests and the evaluated candidates. Every chain instrument is packed as usual through the folio index. When two translations share one lawfully licensed original, the original instrument document and its tar member/slip record are deduplicated by document id and packed exactly once, while the CREDITS folio and the chain records spell out each derivation separately (for example `welcome -> welcome-zh` and `welcome -> welcome-fr` under one `studio-translation-charter`). On receipt, `inspectPacket` re-runs the full assessment against the current collection and deep-compares the slip chain records, so a recipient verifies every level from the packed instruments and structured records rather than trusting the terminal licence. The desk's Materials inspector shows the `Derives from` field and an `Authorization chain` table with one row per level, its grant/instrument and Verified/Hold badge.

A complete runnable fixture ships in [`examples/translation/`](examples/translation/README.md): two translations sharing one studio charter, plus a two-level chain (`reading -> reading-zh -> reading-zh-lit`).

```bash
node desk/cli.mjs audit   --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08
node desk/cli.mjs issue   --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08 --output .bundle/translation.tar
node desk/cli.mjs inspect --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08 --packet .bundle/translation.tar
node desk/cli.mjs receive --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08 \
  --packet .bundle/translation.tar --directory .bundle/received-translation
```

The chain behaviour is encoded in `tests/chain.test.mjs` (happy paths, shared-instrument dedup, every blocking case, tampered packets, stale authority, cycles, alias schemas, HTTP and CLI exit codes); `npm test` runs it together with the baseline suite.

Key operations are `compileEdition`, `followEntry`, `assessRequest`, `evaluateChain`/`buildEdgeMap`, `distributionPlan`, `issuePacket` and `inspectPacket`. No external builds, systems or credentials are needed. The local application is designed for studio-authored collections and synthetic materials only.
