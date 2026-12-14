"""Deterministic clean-up of model-written code, so test quality doesn't depend on the model.

Every question with code names its language. Each language gets the formatter it actually has (clang-format for C,
C++ and Java, gofmt, rustfmt, ruff/black, prettier) and, for 'what does this print' questions, a runner that executes
it and checks the expected output. A language the app has no formatter for is shown exactly as the model wrote it,
and one it can't run is kept as written: nothing is ever pushed through another language's tools (a C formatter
joins Python's lines into one, a C compiler rejects all of it)."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field

# ---- languages -------------------------------------------------------------------------------------------------

_ALIASES = {
    "c": "c", "h": "c", "c11": "c", "c99": "c", "c17": "c",
    "cpp": "cpp", "c++": "cpp", "cc": "cpp", "cxx": "cpp", "hpp": "cpp", "c++20": "cpp", "c++17": "cpp",
    "python": "python", "py": "python", "python3": "python",
    "javascript": "javascript", "js": "javascript", "node": "javascript", "nodejs": "javascript", "mjs": "javascript",
    "typescript": "typescript", "ts": "typescript",
    "go": "go", "golang": "go",
    "rust": "rust", "rs": "rust",
    "java": "java",
    "csharp": "csharp", "c#": "csharp", "cs": "csharp",
    "kotlin": "kotlin", "kt": "kotlin", "swift": "swift", "ruby": "ruby", "rb": "ruby", "php": "php",
    "lua": "lua", "haskell": "haskell", "hs": "haskell", "scala": "scala", "zig": "zig", "r": "r", "julia": "julia",
    "asm": "asm", "assembly": "asm", "nasm": "asm", "x86": "asm", "x86-64": "asm", "gas": "asm", "s": "asm",
    "armasm": "asm", "riscv": "asm", "mips": "asm",
    "css": "css", "scss": "scss", "sass": "scss", "less": "less", "html": "html", "xml": "xml", "svg": "xml",
    "sql": "sql", "bash": "shell", "sh": "shell", "shell": "shell", "zsh": "shell", "powershell": "powershell",
    "json": "json", "yaml": "yaml", "yml": "yaml", "toml": "toml", "make": "make", "makefile": "make",
    "dockerfile": "docker", "regex": "regex", "text": "", "plain": "", "pseudocode": "pseudo", "pseudo": "pseudo",
}

_CPP = re.compile(r"#include\s*<(iostream|vector|string|map|unordered_map|set|memory|algorithm|array|utility|optional|span)>"
                  r"|\bstd::|\bcout\b|\bclass\s+\w|\btemplate\s*<|\bnamespace\b|\bnullptr\b|\bauto\s+\w+\s*=")


def is_cpp(code: str) -> bool:
    return bool(_CPP.search(code))


def guess(code: str) -> str:
    """Only for questions that name no language (offline banks, older tests): the cases that are unmistakable."""
    if re.search(r"^\s*package\s+main\b|\bfmt\.Print", code, re.M):
        return "go"
    if re.search(r"\bfn\s+main\s*\(|\bprintln!\s*\(|\blet\s+mut\b", code):
        return "rust"
    if re.search(r"\bSystem\.out\.print|\bpublic\s+static\s+void\s+main\b", code):
        return "java"
    if re.search(r"\bconsole\.log\s*\(", code):
        return "typescript" if re.search(r":\s*(number|string|boolean)\b|\binterface\s+\w", code) else "javascript"
    if is_cpp(code):
        return "cpp"
    if re.search(r"#include\b|\bprintf\s*\(|\bint\s+main\s*\(", code) or re.search(r";\s*$", code, re.M):
        return "c"
    if re.search(r"^\s*(def |class \w+.*:|import \w|from \w+ import |for \w+ in |if .*:\s*$|elif |print\()", code, re.M):
        return "python"
    return ""


def lang_of(lang: str | None, code: str = "") -> str:
    """The canonical name of a question's language: what the model said, else a guess from the code.
    A name the app doesn't know is kept as said (lowercase), so it is still shown as is and never mangled."""
    raw = (lang or "").strip().lower()
    if raw:
        return _ALIASES.get(raw, re.sub(r"[^a-z0-9+#-]", "", raw)[:24])
    return guess(code) if code.strip() else ""


# ---- formatting ------------------------------------------------------------------------------------------------

STYLE = ("{BasedOnStyle: LLVM, IndentWidth: 4, ColumnLimit: 80, AllowShortFunctionsOnASingleLine: None, "
         "AllowShortIfStatementsOnASingleLine: Never, AllowShortLoopsOnASingleLine: false, "
         "AllowShortBlocksOnASingleLine: Never, SortIncludes: Never}")
_W = shutil.which
_CF = _W("clang-format")


def _formatter(lang: str) -> list[str] | None:
    """The command that reads code on stdin and writes it formatted, if this machine has one for the language."""
    if lang in ("c", "cpp", "java") and _CF:
        return [_CF, f"--style={STYLE}", f"--assume-filename=q.{ {'c': 'c', 'cpp': 'cpp', 'java': 'java'}[lang] }"]
    if lang == "go" and _W("gofmt"):
        return [_W("gofmt")]
    if lang == "rust" and _W("rustfmt"):
        return [_W("rustfmt"), "--edition", "2021", "--emit", "stdout", "--quiet"]
    if lang == "python":
        if _W("ruff"):
            return [_W("ruff"), "format", "--quiet", "--stdin-filename", "q.py", "-"]
        if _W("black"):
            return [_W("black"), "--quiet", "-"]
    if lang in ("javascript", "typescript", "css", "scss", "less", "html") and _W("prettier"):
        ext = {"javascript": "js", "typescript": "ts", "css": "css", "scss": "scss", "less": "less", "html": "html"}[lang]
        return [_W("prettier"), "--stdin-filepath", f"q.{ext}", "--tab-width", "4"]
    return None


def _lines(s: str) -> int:
    return sum(1 for ln in s.splitlines() if ln.strip())


def fmt(code: str, lang: str = "") -> str:
    """Lay the code out the way its language's own formatter does. No formatter for it: kept exactly as written
    (only tabs and trailing spaces tidied). A formatter that fails, or that would fold several lines into a
    fraction of them, is ignored: the model's own layout is better than a mangled one."""
    if not code.strip():
        return code
    lang = lang_of(lang, code)
    cmd = _formatter(lang)
    if cmd:
        try:
            r = subprocess.run(cmd, input=code, capture_output=True, text=True, timeout=10)
            out = r.stdout.rstrip("\n")
            if r.returncode == 0 and out.strip() and _lines(out) * 2 >= _lines(code):
                return out
        except (OSError, subprocess.SubprocessError):
            pass
    if lang in ("c", "cpp") and not _CF:
        return _reindent(code)
    return "\n".join(ln.rstrip() for ln in code.strip("\n").expandtabs(4).splitlines())


def _reindent(code: str) -> str:
    out, depth = [], 0
    for raw in code.strip("\n").splitlines():
        line = raw.strip()
        if line.startswith("}"):
            depth = max(0, depth - 1)
        out.append(("    " * depth + line) if line else "")
        depth = max(0, depth + line.count("{") - line.count("}") + (1 if line.startswith("}") else 0))
    return "\n".join(out)


# ---- running ---------------------------------------------------------------------------------------------------

# Model-written code runs inside bubblewrap when it's available: no network, no other processes, a read-only
# view of /usr and nothing of $HOME. C and C++ may also run without it, behind the denylist and resource limits
# (as they always have); every other language runs only inside the sandbox.
_BWRAP = _W("bwrap")
_ENV = {"PATH": "/usr/bin:/bin", "UBSAN_OPTIONS": "print_stacktrace=0", "HOME": "/tmp", "NO_COLOR": "1",
        "PYTHONHASHSEED": "0", "PYTHONDONTWRITEBYTECODE": "1", "DENO_DIR": "/tmp/deno", "DENO_NO_UPDATE_CHECK": "1",
        "LANG": "C.UTF-8"}


def _bwrap_args(d: str) -> list[str]:
    env = [a for k, v in _ENV.items() for a in ("--setenv", k, v)]
    return [_BWRAP, "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
            "--symlink", "usr/bin", "/bin", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
            "--ro-bind", d, d, "--chdir", d, "--unshare-all", "--die-with-parent", "--new-session", "--clearenv", *env]


def _probe_bwrap() -> bool:
    if not _BWRAP:
        return False
    try:
        with tempfile.TemporaryDirectory(prefix="ctu-bw-") as d:
            r = subprocess.run([*_bwrap_args(d), "/usr/bin/true"], capture_output=True, timeout=5)
        return r.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


SANDBOX = _probe_bwrap()


def _tool(*names: str, inside: bool = False) -> str | None:
    """A tool's real path (a link through /etc/alternatives resolved). One that runs inside the sandbox must live
    under /usr, the only part of the system the sandbox shows: the system's python3, not a virtualenv's."""
    for n in names:
        for path in (["/usr/local/bin:/usr/bin:/bin"] if inside else []) + [None]:
            p = _W(n, path=path)
            if p and (not inside or not SANDBOX or os.path.realpath(p).startswith("/usr/")):
                return os.path.realpath(p)
    return None


@dataclass
class Runner:
    ext: str
    compile: list[str] | None   # argv with {src} {exe}; None for interpreted languages
    run: list[str]              # argv with {src} {exe}
    danger: re.Pattern          # never executed: files, processes, the network, the shell
    nondet: re.Pattern          # runs, but the output isn't a fixed answer
    wrap: object = None         # code → a complete program, for bare snippets
    sandbox_only: bool = True
    mem_mb: int | None = 512    # address-space limit; None for runtimes that reserve huge virtual ranges (V8, JVM)
    nofile: int = 16
    cpu: int = 2
    env: dict = field(default_factory=dict)


_C_DANGER = re.compile(r"\b(system|popen|exec[lvpe]*|fork|vfork|fopen|freopen|remove|unlink|unlinkat|rmdir|rename|"
                       r"renameat|truncate|ftruncate|chmod|fchmod|chown|mkdir|symlink|linkat|socket|connect|"
                       r"kill|raise|asm|__asm__|syscall|dlopen|mmap|ptrace|setuid|chdir|opendir|ofstream|fstream|"
                       r"filesystem)\b|\b(open|openat|write|creat)\s*\(")
_C_NONDET = re.compile(r"\b(rand|srand|time|clock|scanf|getchar|fgets|gets|getenv|getline)\b")
_HEADERS = "#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <stdbool.h>\n#include <limits.h>\n"
_HEADERS_CPP = ("#include <iostream>\n#include <string>\n#include <vector>\n#include <map>\n#include <memory>\n"
                "#include <algorithm>\n#include <cstdio>\n#include <climits>\nusing namespace std;\n")


def _wrap_c(code: str, cpp: bool) -> str:
    body = code if re.search(r"\bmain\s*\(", code) else f"int main({'' if cpp else 'void'}) {{\n{code}\nreturn 0;\n}}\n"
    return (_HEADERS_CPP if cpp else _HEADERS) + body


_GO_PKGS = ("fmt", "strings", "strconv", "math", "sort", "errors", "unicode", "slices", "maps")


def _wrap_go(code: str) -> str:
    if re.search(r"^\s*package\s+\w+", code, re.M):
        return code
    if not re.search(r"\bfunc\s+main\s*\(", code):
        code = f"func main() {{\n{code}\n}}"
    if not re.search(r"^\s*import\b", code, re.M):
        used = [p for p in _GO_PKGS if re.search(rf"\b{p}\.", code)]
        code = "".join(f'import "{p}"\n' for p in used) + "\n" + code
    return "package main\n\n" + code + "\n"


def _wrap_rust(code: str) -> str:
    return code if re.search(r"\bfn\s+main\s*\(", code) else f"fn main() {{\n{code}\n}}\n"


def _wrap_java(code: str) -> str:
    if re.search(r"\b(class|record|interface|enum)\s+\w+", code):
        return code
    if re.search(r"\bstatic\s+[\w<>\[\], ]+\s+\w+\s*\(", code):   # methods without a class around them
        return f"public class Main {{\n{code}\n}}\n"
    return f"public class Main {{\npublic static void main(String[] args) {{\n{code}\n}}\n}}\n"


def _runners() -> dict[str, Runner]:
    r: dict[str, Runner] = {}
    cc, cxx = _tool("gcc", "cc", "clang"), _tool("g++", "clang++")
    san = ["-O0", "-w", "-fsanitize=undefined", "-fno-sanitize-recover=undefined"]
    if cc:
        r["c"] = Runner("c", [cc, "-std=c11", *san, "-o", "{exe}", "{src}", "-lm"], ["{exe}"], _C_DANGER, _C_NONDET,
                        lambda s: _wrap_c(s, False), sandbox_only=False)
    if cxx:
        r["cpp"] = Runner("cpp", [cxx, "-std=c++20", *san, "-o", "{exe}", "{src}", "-lm"], ["{exe}"], _C_DANGER,
                          _C_NONDET, lambda s: _wrap_c(s, True), sandbox_only=False)
    if py := _tool("python3", "python", inside=True):
        r["python"] = Runner(
            "py", None, [py, "-I", "-B", "{src}"],
            re.compile(r"\b(import|from)\s+(os|sys|subprocess|socket|shutil|pathlib|ctypes|multiprocessing|signal|"
                       r"importlib|builtins|io|tempfile|glob|urllib|http|asyncio|threading|pty|mmap)\b|\bopen\s*\(|"
                       r"\b(exec|eval|compile|__import__|breakpoint)\s*\("),
            re.compile(r"\b(random|time|datetime|uuid|secrets)\b|\binput\s*\(|\bid\s*\(|\bhash\s*\("),
            nofile=32)
    node = _tool("node", "nodejs", inside=True)
    js_danger = re.compile(r"\brequire\s*\(|\bimport\s*\(|^\s*import\b|\bprocess\.|\bDeno\.|\bBun\.|\beval\s*\(|"
                           r"\bFunction\s*\(|\bfetch\s*\(|\bWebSocket\b|\bglobalThis\b", re.M)
    js_nondet = re.compile(r"\bMath\.random\b|\bDate\b|\bperformance\.|\bprompt\s*\(|\bcrypto\.|\bsetTimeout\b|"
                           r"\bsetInterval\b|\breadline\b")
    if node:
        r["javascript"] = Runner("js", None, [node, "{src}"], js_danger, js_nondet, mem_mb=4096, nofile=64)
    if deno := _tool("deno", inside=True):   # full TypeScript (enums, namespaces); node only strips type annotations
        r["typescript"] = Runner("ts", None, [deno, "run", "--no-prompt", "--no-config", "--no-lock", "--quiet", "{src}"],
                                 js_danger, js_nondet, mem_mb=None, nofile=128)
    elif node:
        r["typescript"] = Runner("ts", None, [node, "{src}"], js_danger, js_nondet, mem_mb=4096, nofile=64)
    if go := _tool("go"):
        r["go"] = Runner(
            "go", [go, "build", "-o", "{exe}", "{src}"], ["{exe}"],
            re.compile(r'"(os|os/exec|net|net/\w+|syscall|unsafe|io/ioutil|io/fs|plugin|C)"'),
            re.compile(r'"(math/rand|math/rand/v2|time|crypto/rand|bufio)"|\bfmt\.Scan|\bos\.Stdin\b'),
            _wrap_go, mem_mb=2048, nofile=64,   # the Go runtime reserves more than 512 MB of address space at start
            env={"GOCACHE": os.path.join(tempfile.gettempdir(), "ctu-gocache"), "CGO_ENABLED": "0",
                 "GOTOOLCHAIN": "local"})
    if rustc := _tool("rustc"):
        r["rust"] = Runner(
            "rs", [rustc, "--edition", "2021", "-A", "warnings", "-o", "{exe}", "{src}"], ["{exe}"],
            re.compile(r"\bstd::(fs|process|net|env|os)\b|\bunsafe\b|\bextern\b|\binclude(_str|_bytes)?!|\benv!|"
                       r"\basm!|\bCommand\b|\bFile\b"),
            re.compile(r"\b(rand|SystemTime|Instant|stdin|thread_rng)\b"), _wrap_rust)
    if java := _tool("java", inside=True):   # single-file source launch (Java 11+): compiled and run in one step
        r["java"] = Runner(
            "java", None, [java, "-Xmx256m", "-Xss8m", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1", "{src}"],
            re.compile(r"\b(Runtime|ProcessBuilder|System\.exit|Class\.forName|reflect|ClassLoader|Thread)\b|"
                       r"\bjava\.(io\.File|nio|net)\b|\bFiles\.|\bnew\s+File\b"),
            re.compile(r"\b(Math\.random|Random|currentTimeMillis|nanoTime|Scanner|System\.in|LocalDate|LocalTime|"
                       r"Instant|UUID)\b"),
            _wrap_java, mem_mb=None, nofile=256, cpu=6)
    return r


RUNNERS = _runners()


def _limits(r: Runner):
    def apply() -> None:
        import resource   # Unix only; run() never gets here on Windows

        resource.setrlimit(resource.RLIMIT_CPU, (r.cpu, r.cpu))
        if r.mem_mb:
            resource.setrlimit(resource.RLIMIT_AS, (r.mem_mb << 20, r.mem_mb << 20))
        resource.setrlimit(resource.RLIMIT_FSIZE, (1 << 20, 1 << 20))
        resource.setrlimit(resource.RLIMIT_NOFILE, (r.nofile, r.nofile))
        os.setsid()
    return apply


def _first_error(stderr: str) -> str:
    """The line that says what is wrong, without file paths and line numbers: gcc, rustc, go and javac alike."""
    lines = [ln for ln in stderr.splitlines() if ln.strip() and not ln.startswith("#")]
    ln = next((x for x in lines if re.search(r"\berror\b", x, re.I)), lines[0] if lines else "")
    ln = re.sub(r"^.*?\berror(\[\w+\])?:\s*", "", ln, flags=re.I)
    ln = re.sub(r"^\S+\.\w+:\d+(:\d+)?:\s*", "", ln)
    return ln.strip()[:200]


def _last_line(stderr: str) -> str:
    lines = [ln.strip() for ln in stderr.splitlines()
             if ln.strip() and not ln.startswith((" ", "\t", "at ")) and not re.match(r"Node\.js v\d", ln)]
    return (lines[-1] if lines else "")[:200]


_SYNTAX = re.compile(r"SyntaxError|IndentationError|TabError|error: compilation failed|TS\d{4}")


def run(code: str, lang: str = "") -> tuple[str, str]:
    """('ok', stdout) | ('skip', why) | ('compile', error) | ('crash', why). A bare snippet is wrapped into a program
    where its language needs one (C, C++, Go, Rust, Java). 'skip' keeps the question as written."""
    if os.name == "nt":
        # the run is fenced in with Unix resource limits (and bwrap where there is one); Windows has neither here
        return "skip", "running code isn't supported on Windows"
    lang = lang_of(lang, code)
    if lang == "c" and is_cpp(code):
        lang = "cpp"
    rn = RUNNERS.get(lang)
    if not rn:
        return "skip", f"no way to run {lang or 'this code'} here"
    if rn.sandbox_only and not SANDBOX:
        return "skip", f"{lang} runs only inside the sandbox (bubblewrap), which this machine doesn't have"
    if rn.danger.search(code):
        return "skip", "uses files, processes, the network or the shell"
    if rn.nondet.search(code):
        return "skip", "reads input or uses randomness/time"
    with tempfile.TemporaryDirectory(prefix="ctu-q-") as d:
        src = os.path.join(d, ("Main." if lang == "java" else "q.") + rn.ext)
        exe = os.path.join(d, "q")
        with open(src, "w") as f:
            f.write(rn.wrap(code) if rn.wrap else code)
        sub = {"src": src, "exe": exe}
        if rn.compile:
            try:
                c = subprocess.run([a.format(**sub) for a in rn.compile], capture_output=True, text=True, timeout=60,
                                   cwd=d, env={**_ENV, "HOME": d, **rn.env}, stdin=subprocess.DEVNULL)
            except subprocess.TimeoutExpired:
                return "compile", "compiler timed out"
            if c.returncode != 0:
                return "compile", _first_error(c.stderr) or "compiler failed"
        argv = [a.format(**sub) for a in rn.run]
        cmd = [*_bwrap_args(d), *argv] if SANDBOX else argv
        outs = []
        for _ in range(2):   # twice: an output that changes between runs (Go map order, hashing) isn't an answer
            try:
                r = subprocess.run(cmd, cwd=d, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                   timeout=10 if rn.cpu > 2 else 5, env={**_ENV, **rn.env}, preexec_fn=_limits(rn))
            except subprocess.TimeoutExpired:
                return "crash", "ran too long"
            if "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX" in r.stderr:   # valid TypeScript that node can't strip (enum)
                return "skip", "TypeScript this machine can run only with deno"
            if r.returncode != 0 or "runtime error" in r.stderr:
                if rn.compile is None and _SYNTAX.search(r.stderr):
                    return "compile", _last_line(r.stderr) or "syntax error"
                why = ("undefined behaviour" if "runtime error" in r.stderr else
                       "ran too long" if r.returncode in (-9, -24) else
                       _last_line(r.stderr) if rn.compile is None and r.stderr.strip() else f"exit code {r.returncode}")
                return "crash", why
            outs.append(r.stdout[:2000])
        if outs[0] != outs[1]:
            return "skip", "prints something different each run"
        return "ok", outs[0]
