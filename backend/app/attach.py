"""Files the user adds to a chat message: screenshots and photos, PDFs, and text or code files.

A file is stored once under the data folder, named by its content hash, with a small JSON beside it (name, type,
size). A chat row keeps only references to its files (in its meta), so the stored conversation stays small and its
text stays the plain string the rest of the chat code expects. When a turn is sent, the references become what the
model reads: a picture or a PDF as it is (in the last few turns that have one; older ones as a line of text, so a long
chat doesn't resend every picture), a text file as its contents."""
from __future__ import annotations

import base64
import hashlib
import json
import re
from pathlib import Path

from . import state
from .config import DATA_DIR

DIR = DATA_DIR / "chat-files"
IMAGES = {"image/png", "image/jpeg", "image/webp", "image/gif"}
PDF = "application/pdf"
MAX_IMAGE = 3_700_000      # bytes; base64 of it stays under the API's 5 MB a picture (the app shrinks big ones first)
MAX_PDF = 20_000_000
MAX_TEXT = 400_000
TEXT_SHOWN = 60_000        # characters of a text file the model reads
MAX_FILES = 6              # on one message
FULL_TURNS = 4             # the last turns with pictures or PDFs send them as they are
_ID = re.compile(r"^[0-9a-f]{32}$")
TEXT_EXT = {"txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "toml", "ini", "cfg", "log", "xml", "html",
            "htm", "css", "scss", "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "c", "h", "cc", "cpp", "cxx", "hpp", "java",
            "kt", "go", "rs", "rb", "php", "swift", "cs", "sql", "sh", "bash", "zsh", "ps1", "s", "asm", "tex", "bib",
            "r", "m", "jl", "lua", "hs", "scala", "zig", "dart", "vue", "svelte", "gradle", "makefile", "dockerfile"}


def _kind_of(name: str, mime: str, data: bytes) -> tuple[str, str]:
    """(kind, mime) from what the bytes are, not from what the browser said: image | pdf | text."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image", "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image", "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image", "image/webp"
    if data.startswith(b"%PDF-"):
        return "pdf", PDF
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else name.lower()
    if mime.startswith("text/") or ext in TEXT_EXT or mime in ("application/json", "application/xml"):
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            raise state.Refused(f"{name} isn't UTF-8 text.") from None
        return "text", "text/plain"
    raise state.Refused(f"{name}: only pictures (PNG, JPEG, WebP, GIF), PDFs and text or code files can be added.")


def save(name: str, mime: str, data_b64: str) -> dict:
    """Store one file; the same bytes give the same id. Returns what the client shows and sends back."""
    name = (Path(name or "file").name or "file")[:120]
    try:
        data = base64.b64decode(data_b64, validate=True)
    except ValueError:
        raise state.Refused("The file didn't arrive whole.") from None
    if not data:
        raise state.Refused(f"{name} is empty.")
    kind, mime = _kind_of(name, mime or "", data)
    limit = {"image": MAX_IMAGE, "pdf": MAX_PDF, "text": MAX_TEXT}[kind]
    if len(data) > limit:
        raise state.Refused(f"{name} is too big ({len(data) // 1024} KB; at most {limit // 1024} KB for this kind of file).")
    fid = hashlib.sha256(data).hexdigest()[:32]
    DIR.mkdir(parents=True, exist_ok=True)
    p = DIR / fid
    if not p.exists():
        p.write_bytes(data)
    meta = {"id": fid, "name": name, "mime": mime, "kind": kind, "size": len(data)}
    (DIR / f"{fid}.json").write_text(json.dumps(meta, ensure_ascii=False))
    return meta


def info(fid: str) -> dict | None:
    if not _ID.match(fid or ""):
        return None
    try:
        return json.loads((DIR / f"{fid}.json").read_text())
    except (OSError, ValueError):
        return None


def path(fid: str) -> Path | None:
    p = DIR / fid
    return p if _ID.match(fid or "") and p.is_file() else None


def resolve(ids: list[str]) -> list[dict]:
    """The files a message names, in order, each once; an unknown id is refused (it was never uploaded here)."""
    out, seen = [], set()
    for fid in ids or []:
        if fid in seen:
            continue
        seen.add(fid)
        m = info(fid)
        if not m or not path(fid):
            raise state.Refused("One of the attached files is gone; add it again.")
        out.append({k: m[k] for k in ("id", "name", "mime", "kind", "size")})
    if len(out) > MAX_FILES:
        raise state.Refused(f"At most {MAX_FILES} files on one message.")
    return out


def blocks(files: list[dict], full: bool) -> list[dict]:
    """What the model reads for a message's files (Anthropic content blocks; oai.py and cli.py translate them)."""
    out: list[dict] = []
    for f in files or []:
        p, name = path(f.get("id", "")), f.get("name", "file")
        if not p:
            out.append({"type": "text", "text": f"[{name}: the file is no longer available]"})
            continue
        if f["kind"] == "text":
            body = p.read_bytes().decode("utf-8", errors="replace")
            cut = f"\n[... {len(body) - TEXT_SHOWN} more characters not shown]" if len(body) > TEXT_SHOWN else ""
            out.append({"type": "text", "text": f'<file name="{name}">\n{body[:TEXT_SHOWN]}{cut}\n</file>'})
        elif not full:
            what = "picture" if f["kind"] == "image" else "PDF"
            out.append({"type": "text", "text": f"[{name}: a {what} the user sent earlier; not sent again]"})
        else:
            data = base64.b64encode(p.read_bytes()).decode()
            src = {"type": "base64", "media_type": f["mime"], "data": data}
            if f["kind"] == "image":
                out += [{"type": "text", "text": f"[picture: {name}]"}, {"type": "image", "source": src}]
            else:
                out.append({"type": "document", "source": src, "title": name})
    return out
