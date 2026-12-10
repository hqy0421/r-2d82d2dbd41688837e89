# Translation chain example

A self-contained BundleRights collection demonstrating the full
authorization-chain feature. It is **not** the default sample; point any CLI
command at this directory with `--collection examples/translation`.

## Story

The studio (Mira Wen) authored two original letters. Each original has
translations, and one letter has a **two-level** translation chain:

```
welcome (studio original)
  └─ welcome-zh      Chinese translation        ┐
  └─ welcome-fr      French translation         ┘  both licensed by ONE charter

reading (studio original)
  └─ reading-zh            Chinese first translation
       └─ reading-zh-lit    literary Chinese second translation (compiled)
```

The compiled entrance `translated-letters` embeds exactly the three terminal
materials `welcome-zh`, `welcome-fr` and `reading-zh-lit`. The root originals
`welcome` and `reading`, and the intermediate `reading-zh`, are package
materials but do **not** appear directly in the compiled edition; the chain
engine still verifies every derivation level from the catalogue and
`rights.json`.

## Materials (`packs/letters/package.json`)

| Material | File | Derives from | Relation |
| --- | --- | --- | --- |
| `welcome` | `welcome.txt` | — | original |
| `welcome-zh` | `welcome.zh.txt` | `welcome` | translation |
| `welcome-fr` | `welcome.fr.txt` | `welcome` | translation |
| `reading` | `reading.txt` | — | original |
| `reading-zh` | `reading.zh.txt` | `reading` | translation |
| `reading-zh-lit` | `reading.zh-lit.txt` | `reading-zh` | adaptation |

## Instruments and grants (`rights.json`, `instruments/`)

| Grant | Material | Use | Instrument | Covers |
| --- | --- | --- | --- | --- |
| `welcome-adapt-2026` | `welcome` | `adapt` | `studio-translation-charter.txt` | shared adaptation licence for **both** welcome translations |
| `welcome-zh-2026` | `welcome-zh` | `embed` | `welcome-zh-letter.txt` | terminal Chinese translation |
| `welcome-fr-2026` | `welcome-fr` | `embed` | `welcome-fr-letter.txt` | terminal French translation |
| `reading-zh-adapt-2026` | `reading` | `adapt` | `reading-adaptation.txt` | level 1 `reading → reading-zh` |
| `reading-zh-lit-adapt-2026` | `reading-zh` | `adapt` | `zh-lit-adaptation.txt` | level 2 `reading-zh → reading-zh-lit` |
| `reading-zh-lit-2026` | `reading-zh-lit` | `embed` | `reading-zh-lit-letter.txt` | terminal literary translation |

All grants cover `proof`, `gallery` and `public` on 2026-01-01 through
2026-12-31. The default selection is `translated-letters` / `public` /
`2026-12-08`.

The shared charter is packed into the distribution archive exactly once
(`instruments/studio-translation-charter.txt`); the CREDITS folio records two
separate derivation entries under that instrument.

## Run the happy path

From the repository root:

```bash
node desk/cli.mjs audit --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08
node desk/cli.mjs issue --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08 --output .bundle/translation.tar
node desk/cli.mjs inspect --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08 --packet .bundle/translation.tar
node desk/cli.mjs receive --collection examples/translation --storage .bundle/translation \
  --entry translated-letters --channel public --date 2026-12-08 \
  --packet .bundle/translation.tar --directory .bundle/received-translation
```

Expected: audit `allowed: true` with `chains.length === 3`; inspect/receive
`accepted: true` with no problems; the restored directory contains
`CREDITS.txt`, `distribution.json`, six instruments and the three site assets.

Serve `.bundle/received-translation/site` over HTTP and open
`entries/translated-letters.html` to read the compiled edition.

## Try the blocking cases on a copy

Copy this directory to `/tmp` first (never mutate the reference fixture),
then re-run the audit:

- Delete the `welcome-adapt-2026` grant from `rights.json` → both
  `welcome-zh` and `welcome-fr` fail with `adaptation-missing`; issue exits 2
  with HTTP 409 even though `welcome-zh-2026` / `welcome-fr-2026` remain
  valid.
- Alter `instruments/studio-translation-charter.txt` → `document-changed`
  blocks both welcome chains; delete it → `document-missing`.
- Delete `reading-zh-lit-adapt-2026` → the `reading → reading-zh` link stays
  verified while `reading-zh → reading-zh-lit` is `adaptation-missing` and
  the terminal work cannot be issued.
- Shorten a chain grant's `until` before `2026-12-08` → `expired`; narrow its
  `channels` to `proof` → `channel` on the public request.
- Issue the happy packet, then expire a chain grant in the copied collection
  and run `inspect` on the old packet → `accepted:false` with
  `current-hold` problems.
- Tamper a member or a `chains` record inside the tar → receipt reports
  `member-differs` / `member-missing` / `chain-record`.

The automated version of every check above lives in
`tests/chain.test.mjs`.
