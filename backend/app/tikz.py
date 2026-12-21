"""Figures the coach draws in TikZ / pgfplots, rendered by the LaTeX on this computer to SVG (pdflatex, then
pdftocairo). This is the coach's general drawing language: whatever a book figure can show (a curve with its area
shaded and labelled, geometry with angle marks and braces, a 3D surface, contour lines, a diagram of boxes and arrows,
a family of 2000 line segments) is written in the language textbooks are drawn in, instead of a shape made for one
topic. Results are cached on disk by the source's hash.

The source comes from a language model, so it is compiled locked down: no shell escape, no reading or writing files
outside a throwaway folder (openin_any/openout_any = p), no file, shell or catcode primitives in the source, a fixed
set of packages, and a time limit."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from .config import DB_PATH

PACKAGES = ("amsmath", "amssymb", "mathtools", "bm", "xcolor", "tikz", "pgfplots", "tikz-3dplot", "tikz-cd",
            "circuitikz", "chemfig", "lmodern", "fontenc", "inputenc", "graphicx", "standalone")
PREAMBLE = r"""\documentclass[border=8pt]{standalone}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb,mathtools,bm}
\usepackage{xcolor}
\usepackage{pgfplots}
\pgfplotsset{compat=1.18}
\usepgfplotslibrary{fillbetween,colormaps,polar}
\pgfplotsset{shader/interp/.code={\pgfkeysalso{/pgfplots/shader=flat corner}}}
\usepackage{tikz-3dplot}
\usepackage{tikz-cd}
\usetikzlibrary{arrows.meta,calc,angles,quotes,positioning,decorations.pathreplacing,decorations.markings,
  decorations.pathmorphing,patterns,shapes.geometric,shapes.misc,3d,intersections,backgrounds,fit,through,
  bending,matrix,shadings,fadings}
"""
# what may not appear in a source: reading and writing files, running programs, changing how TeX reads its input
# (which could spell any of these some other way), and the engine's own file primitives
_DENY = re.compile(
    r"\\(?:input|include\w*|openin|openout|read|readline|write\w*|immediate|catcode|csname|lccode|uccode|"
    r"scantokens|special|directlua|latelua|lua\w*|pdf[A-Za-z]*|endinput|every[A-Za-z]+|jobname|newread|newwrite|"
    r"IfFileExists|InputIfFileExists|verbatiminput|lstinputlisting|includegraphics|pgfplotstableread|"
    r"RequirePackage|shipout|output|batchmode|nonstopmode|scrollmode|errorstopmode|tracing[A-Za-z]*|"
    r"ShellEscape|write18|font)(?![A-Za-z])|\^\^|\bgnuplot\b|\braw gnuplot\b|\bfile\s*[{\[]|\btable\s*(\[[^\]]*\])?\s*\{\s*[\w./-]+\.\w+\s*\}")
_USE = re.compile(r"^\s*\\usepackage(\[[^\]]*\])?\{([^}]*)\}\s*$")
MAX_SRC = 40_000
MAX_SVG = 6_000_000
TIMEOUT = 30
_lock = asyncio.Semaphore(2)
_failed: dict[str, str] = {}


def available() -> bool:
    return bool(shutil.which("pdflatex") and shutil.which("pdftocairo"))


# what the coach is told when it wrote a tikz figure on a computer without LaTeX (its prompt already says so)
MISSING = ("LaTeX isn't installed on this computer, so tikz figures can't be drawn here: draw this figure as a graph, "
           "diagram or scene instead")


def cache_dir() -> Path:
    return DB_PATH.parent / "tikz"


def key(src: str) -> str:
    return hashlib.sha256(("v4\n" + src.strip()).encode()).hexdigest()[:32]


def document(src: str) -> tuple[str, int] | str:
    """The whole LaTeX file for a source, and how many lines come before the source's first line; or what is wrong."""
    src = src.replace("\r\n", "\n").strip()
    if not src:
        return "The figure is empty."
    if len(src) > MAX_SRC:
        return f"The figure is too long ({len(src)} characters, at most {MAX_SRC})."
    lines = []
    for ln in src.split("\n"):
        if re.match(r"^\s*\\documentclass\b", ln) or re.match(r"^\s*\\(begin|end)\{document\}\s*$", ln):
            lines.append("")
            continue
        m = _USE.match(ln)
        if m:
            bad = [p.strip() for p in m.group(2).split(",") if p.strip() and p.strip() not in PACKAGES]
            if bad:
                return f"The package {bad[0]} isn't available; these are loaded already: amsmath, amssymb, mathtools, bm, xcolor, tikz, pgfplots, tikz-3dplot, tikz-cd."
            lines.append("")
            continue
        lines.append(ln)
    body = "\n".join(lines)
    hit = _DENY.search(re.sub(r"(?<!\\)%.*", "", body))
    if hit:
        return f"“{hit.group(0).strip()}” can't be used in a figure (no files, programs or catcodes)."
    if "\\begin{tikzpicture}" not in body and "\\begin{tikzcd}" not in body and "\\chemfig" not in body \
            and "\\begin{circuitikz}" not in body:
        body = "\\begin{tikzpicture}\n" + body + "\n\\end{tikzpicture}"
        pre = PREAMBLE.count("\n") + 2
    else:
        pre = PREAMBLE.count("\n") + 1
    extra = ""
    if "\\chemfig" in body:
        extra += "\\usepackage{chemfig}\n"
    if "circuitikz" in body:
        extra += "\\usepackage{circuitikz}\n"
    pre += extra.count("\n")
    return PREAMBLE + extra + "\\begin{document}\n" + body + "\n\\end{document}\n", pre


def _errors(log: str, pre: int) -> str:
    """The first error in a LaTeX log, said with the source's own line number."""
    lines = log.split("\n")
    for i, ln in enumerate(lines):
        if ln.startswith("!"):
            msg = ln[1:].strip()
            undefined = msg.startswith("Undefined control sequence")
            j = i + 1
            while j < len(lines) and j < i + 6 and not re.match(r"^l\.\d+", lines[j]):
                if lines[j].strip() and not undefined and not lines[j].startswith("See the") and not lines[j].startswith("Type"):
                    msg += " " + lines[j].strip()
                j += 1
            at = ""
            if j < len(lines):
                m = re.match(r"^l\.(\d+)\s?(.*)", lines[j])
                if m:
                    n = int(m.group(1)) - pre
                    at = f"line {n}: " if n > 0 else ""
                    cs = re.findall(r"\\[A-Za-z@]+", m.group(2))
                    if undefined and cs:
                        msg = f"unknown command {cs[-1]}"
                    elif m.group(2).strip():
                        msg += f" (at “{m.group(2).strip()[-60:]}”)"
            return (at + msg)[:600]
    return "LaTeX stopped without saying why."


def _compile(src: str) -> tuple[str | None, str | None]:
    doc = document(src)
    if isinstance(doc, str):
        return None, doc
    text, pre = doc
    with tempfile.TemporaryDirectory(prefix="ctu-tikz-") as tmp:
        d = Path(tmp)
        (d / "fig.tex").write_text(text, encoding="utf-8")
        env = {**os.environ, "openin_any": "p", "openout_any": "p", "shell_escape": "f", "TEXMFOUTPUT": tmp,
               "HOME": tmp, "TEXMFVAR": str(d / "var"), "max_print_line": "1000"}
        env.pop("TEXINPUTS", None)
        try:
            r = subprocess.run(["pdflatex", "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "fig.tex"],
                               cwd=tmp, env=env, capture_output=True, timeout=TIMEOUT)
        except subprocess.TimeoutExpired:
            return None, f"Drawing took longer than {TIMEOUT} s (fewer samples, or a loop that never ends?)."
        pdf = d / "fig.pdf"
        if r.returncode != 0 or not pdf.is_file():
            log = (d / "fig.log").read_text(errors="replace") if (d / "fig.log").is_file() else r.stdout.decode(errors="replace")
            return None, _errors(log, pre)
        try:
            subprocess.run(["pdftocairo", "-svg", "fig.pdf", "fig.svg"], cwd=tmp, env=env, capture_output=True, timeout=TIMEOUT, check=True)
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            return None, "The drawing compiled but could not be turned into a picture."
        svg = (d / "fig.svg").read_text(encoding="utf-8", errors="replace")
        if "<feImage" in svg:
            # cairo writes smooth shadings (a surface coloured by height) as filters that point at elements, which
            # Firefox doesn't draw: such a figure is drawn as a sharp picture (3x) inside an SVG of the same size
            svg = _as_picture(d, svg, env) or svg
    if len(svg) > MAX_SVG:
        return None, "The picture came out too large; use fewer samples or lines."
    return svg, None


def _as_picture(d: Path, svg: str, env: dict) -> str | None:
    m = re.search(r'<svg[^>]*\bwidth="([\d.]+)pt"[^>]*\bheight="([\d.]+)pt"', svg)
    if not m:
        return None
    try:
        subprocess.run(["pdftocairo", "-png", "-r", "216", "-transp", "-singlefile", "fig.pdf", "fig"], cwd=d, env=env,
                       capture_output=True, timeout=TIMEOUT, check=True)
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
        return None
    png = base64.b64encode((d / "fig.png").read_bytes()).decode()
    w, h = m.group(1), m.group(2)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{w}pt" height="{h}pt" '
            f'viewBox="0 0 {w} {h}"><image width="{w}" height="{h}" xlink:href="data:image/png;base64,{png}"/></svg>')


def render_sync(src: str) -> tuple[str | None, str | None]:
    """(svg, None) or (None, what went wrong)."""
    if not available():
        return None, "LaTeX isn't installed on this computer (pdflatex and pdftocairo are needed to draw TikZ figures)."
    k = key(src)
    f = cache_dir() / f"{k}.svg"
    if f.is_file():
        return f.read_text(encoding="utf-8"), None
    if k in _failed:
        return None, _failed[k]
    svg, err = _compile(src)
    if err:
        _failed[k] = err
        if len(_failed) > 500:
            _failed.pop(next(iter(_failed)))
        return None, err
    cache_dir().mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".part")
    tmp.write_text(svg, encoding="utf-8")
    tmp.replace(f)
    return svg, None


async def render(src: str) -> tuple[str | None, str | None]:
    async with _lock:
        return await asyncio.to_thread(render_sync, src)


FENCE = re.compile(r"```tikz\s*\n(.*?)```", re.S)


async def check_text(text: str) -> list[str]:
    """What is wrong with each ```tikz figure in a piece of Markdown (also draws them into the cache)."""
    out = []
    for i, m in enumerate(FENCE.finditer(text or "")):
        if not available():
            out.append(f"tikz figure {i + 1}: {MISSING}")
            continue
        _, err = await render(m.group(1))
        if err:
            out.append(f"tikz figure {i + 1}: {err}")
    return out
