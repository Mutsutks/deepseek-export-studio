#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""verify_dsc.py — independent check of a DeepSeek export zip (no JS involved).

Mirrors the importer's fatal rules:
  entry order (manifest first, index after all sessions, files last),
  timestamps with ms precision, role alternation, fragment shapes,
  index/session set equality, attachment paths resolvable.

    python tools/verify_dsc.py <export.zip>
"""
import datetime
import json
import re
import sys
import zipfile

TS = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$")
ROLES = {"USER", "ASSISTANT"}
STATUS = {"WIP", "FINISHED", "CONTENT_FILTER", "FAILED", "INCOMPLETE",
          "CONTEXT_LENGTH_EXCEEDED", "TIMEOUT"}
MANIFEST, INDEX = "manifest.json", "chat_session_index.json"


def ts_ok(v):
    if not isinstance(v, str):
        return False
    m = TS.match(v)
    if not m:
        return False
    frac = (m.group(2) or "").ljust(3, "0")[:3]
    s = f"{m.group(1)}.{frac}Z"
    try:
        d = datetime.datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ")
    except ValueError:
        return False
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z" == s


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool) and 0 <= v < 2 ** 53


def check_frag(f, errs, tag):
    t = f.get("type")
    if t in ("REQUEST", "RESPONSE", "TEMPLATE_RESPONSE"):
        if not isinstance(f.get("content"), str):
            errs.append(f"{tag}{t}.content")
    elif t == "THINK":
        if not isinstance(f.get("content"), str):
            errs.append(f"{tag}THINK.content")
        if not (f.get("elapsed_secs") is None or isinstance(f.get("elapsed_secs"), (int, float))):
            errs.append(f"{tag}THINK.elapsed_secs")
    elif t == "TOOL_SEARCH":
        if not isinstance(f.get("queries"), list):
            errs.append(f"{tag}TOOL_SEARCH.queries")
        if not isinstance(f.get("results"), list):
            errs.append(f"{tag}TOOL_SEARCH.results")
    elif t == "TOOL_OPEN":
        if f.get("status") not in {"WIP", "FINISHED", "FAILED"}:
            errs.append(f"{tag}TOOL_OPEN.status")
    elif t == "TOOL_FIND":
        if f.get("status") not in {"WIP", "FINISHED", "NO_RESULT", "FAILED"}:
            errs.append(f"{tag}TOOL_FIND.status")
    elif t == "FILE":
        for r in f.get("files") or []:
            if not (isinstance(r.get("id"), str) and isinstance(r.get("file_name"), str)
                    and is_int(r.get("file_size")) and ts_ok(r.get("inserted_at"))
                    and isinstance(r.get("is_image"), bool)):
                errs.append(f"{tag}FILE record")
    else:
        errs.append(f"{tag}unknown fragment {t!r}")


def check_session(j, sid, names, errs):
    tag = f"[{sid[:8]}] "
    if j.get("id") != sid:
        errs.append(tag + "session.id != filename")
    for k in ("inserted_at", "updated_at"):
        if not ts_ok(j.get(k)):
            errs.append(tag + k)
    if not is_int(j.get("current_message_id")):
        errs.append(tag + "current_message_id")
    msgs = j.get("messages")
    if not isinstance(msgs, list):
        errs.append(tag + "messages")
        return
    by_id = {}
    for m in msgs:
        ok = (is_int(m.get("id")) and m.get("role") in ROLES and m.get("status") in STATUS
              and (m.get("parent_id") is None or is_int(m.get("parent_id")))
              and ts_ok(m.get("inserted_at")) and isinstance(m.get("fragments"), list))
        if not ok:
            errs.append(tag + f"message {m.get('id')} fields")
        for f in m.get("fragments") or []:
            check_frag(f, errs, tag)
        by_id[m.get("id")] = m
    for mid, m in by_id.items():
        pid = m.get("parent_id")
        if pid is None:
            if m.get("role") != "USER":
                errs.append(tag + f"root {mid} not USER")
        else:
            p = by_id.get(pid)
            if not p:
                errs.append(tag + f"msg {mid} parent missing")
            elif p.get("role") == m.get("role"):
                errs.append(tag + f"msg {mid} repeats parent role")
    if j.get("current_message_id") not in by_id:
        errs.append(tag + "current_message_id dangling")
    for m in by_id.values():
        for f in m.get("fragments") or []:
            if f.get("type") != "FILE":
                continue
            for r in f.get("files") or []:
                ep = r.get("export_path")
                if ep and r.get("is_image") and ep not in names:
                    errs.append(tag + f"image missing: {ep}")


def main(path):
    z = zipfile.ZipFile(path)
    infos = sorted(z.infolist(), key=lambda i: i.header_offset)
    names = {i.filename for i in infos}
    errs = []
    if not infos or infos[0].filename != MANIFEST:
        return ["first entry is not manifest.json"]
    for i in infos:
        if any(ord(c) > 127 for c in i.filename) and not (i.flag_bits & 0x800):
            errs.append(f"non-ascii name without UTF-8 flag: {i.filename}")
        if i.compress_type not in (0, 8):
            errs.append(f"bad method {i.compress_type}: {i.filename}")

    man = json.loads(z.read(MANIFEST))
    if man.get("export_format_version") != 3:
        errs.append("manifest version")

    index = None
    imported = set()
    cur = None
    for i in infos:
        n = i.filename
        if n == MANIFEST:
            continue
        sm = re.match(r"^chat_sessions/([^/]+)\.json$", n)
        if sm and index is None:
            sid = sm.group(1)
            check_session(json.loads(z.read(n)), sid, names, errs)
            imported.add(sid)
            cur = sid
            continue
        if n == INDEX and index is None:
            index = json.loads(z.read(n))
            continue
        fm = re.match(r"^chat_sessions/([^/]+)_files/", n)
        if fm and index is not None and fm.group(1) in imported:
            continue
        errs.append(f"out of order: {n[:70]}")

    if index is None:
        errs.append("index missing")
    else:
        ids = {e.get("id") for e in index}
        if ids != imported:
            errs.append(f"index/session mismatch: {len(ids)} vs {len(imported)}")
    print(f"entries={len(infos)} sessions={len(imported)} attachments={sum(1 for n in names if '_files/' in n)}")
    if errs:
        print(f"FAIL — {len(errs)} problem(s)")
        for e in errs[:20]:
            print("  -", e)
        return 1
    print("PASS — structure matches the importer's requirements")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
