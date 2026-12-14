# DeepSeek Export Studio

Convert chat histories from several AI clients into **DeepSeek's history export format**
(`export_format_version: 3`) — and prove the result is importable by replaying the
importer's own rules, not by eyeballing the file.

Everything ships as **one HTML file**: double-click, no network, no CLI, no server.

[中文说明](README.md)

## What it does

| | |
|---|---|
| **① Convert** | RikkaHub backup / Cherry Studio backup / Gemini `.md` → DeepSeek export |
| Output: ZIP | ready to import (structure is verified before the file is produced) |
| Output: Markdown | restored-layout `.md` for reading in Obsidian / Typora / VS Code |
| **② Merge** | set-union of several exports, de-duplicated by content or by session id |
| Self-check | mirrors the importer's fatal rules and lists anything it would reject |

## Supported inputs

| Source | Shape | Notes |
|---|---|---|
| DeepSeek export | `.zip` | merges with anything else; also the verification target |
| RikkaHub | `.zip` with `rikka_hub.db` | built-in SQLite reader, selected branch only, attachments copied |
| Cherry Studio | `.zip` with `data.json` | topics + message_blocks + files |
| Gemini export | `.md` / `.docx` | `title / 用户提示词 / 回答 / ---` structure; UI chips stripped |

## Why it does not fail like other converters

The DeepSeek importer has counter-intuitive ZIP requirements: `manifest.json` must be the
first entry, the session index must come **after** every session, attachments last, UTF-8
filename flags for non-ASCII names, millisecond round-trip timestamps, alternating
USER/ASSISTANT roles, `TOOL_SEARCH.results` present — otherwise you get
"invalid or old export" (or silently dropped fragments).

This tool keeps three things separate: the **contract** (enforced in code), the
**container** (`src/zipio.js` writes the ZIP byte by byte), and an **independent
verifier** (`src/merge.js#verifyExport`, cross-checked by `tools/verify_dsc.py`).

## Known limitations

- RikkaHub: only the selected branch is kept; a `-wal` file is not replayed.
- Cherry Studio: topics carry no title (first user message is used); if `Data/Files/` is
  missing from the backup, attachments keep their names but no bytes.
- Gemini: the export has no timestamps, so file mtime + per-turn offsets are used; session
  ids are derived from file name + conversation URL; original paragraph boundaries are lost.
- Memory usage is roughly input + output size; zip64 is not supported.

## Development

```bash
node build.mjs     # bundle into dist/deepseek-export-studio.html (+ global scope syntax check)
node tests/run.js  # 8 test files: zip / gemini / cherry / merge / pipeline / bundle
python tools/verify_dsc.py some-export.zip   # independent verifier
```

## License

MIT — see [LICENSE](LICENSE).
