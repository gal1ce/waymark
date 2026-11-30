"""Code in questions goes through its own language's tools only: Python is never laid out by clang-format
(which joined its lines into one) nor compiled by gcc (which dropped every Python output question)."""
from __future__ import annotations

import pytest

from app import codecheck
from app.codecheck import RUNNERS, SANDBOX, fmt, lang_of, run

PY = "total = 10\ntotal = total + 5\ntotal = total * 2\nprint(total)"


def _can(lang: str) -> bool:
    rn = RUNNERS.get(lang)
    return bool(rn) and (SANDBOX or not rn.sandbox_only)


def test_lang_names_and_guesses():
    assert lang_of("Python") == lang_of("py") == "python"
    assert lang_of("C++") == "cpp" and lang_of("golang") == "go" and lang_of("TS") == "typescript"
    assert lang_of("x86-64") == "asm" and lang_of("elixir") == "elixir"   # unknown: kept as said
    assert lang_of("", PY) == "python"
    assert lang_of("", 'int x = 3;\nprintf("%d\\n", x);') == "c"
    assert lang_of("", "std::cout << 1;") == "cpp"
    assert lang_of("", 'fn main() {\n    println!("hi");\n}') == "rust"
    assert lang_of("", "") == ""


def test_python_layout_is_kept():
    assert fmt(PY, "python") == PY
    code = "for i in range(3):\n    if i % 2:\n        print(i)"
    assert fmt(code, "python") == code


@pytest.mark.parametrize("lang,code", [
    ("css", ".box {\n    color: red;\n}"),
    ("asm", "mov eax, 1\nadd eax, 2"),
    ("sql", "SELECT name\nFROM users\nWHERE id = 1;"),
])
def test_languages_without_a_formatter_are_shown_as_written(lang, code):
    assert fmt(code, lang) == code


def test_a_formatter_that_would_fold_lines_is_ignored(monkeypatch):
    if not codecheck._CF:
        pytest.skip("no clang-format")
    # the old bug, forced: Python through the C formatter must not come back as one line
    monkeypatch.setattr(codecheck, "_formatter", lambda lang: [codecheck._CF, "--assume-filename=q.c"])
    assert fmt(PY, "python") == PY


def test_c_is_still_formatted():
    if not codecheck._CF:
        pytest.skip("no clang-format")
    assert fmt("int x=3;\nif(x>2){printf(\"a\");}", "c") == 'int x = 3;\nif (x > 2) {\n    printf("a");\n}'


@pytest.mark.skipif(not _can("python"), reason="python can't run here")
def test_python_output_question_runs():
    assert run(PY, "python") == ("ok", "30\n")
    st, why = run("name = 'Ada'\nprint(nme)", "python")
    assert st == "crash" and "NameError" in why
    st, why = run("if True\n    print(1)", "python")
    assert st == "compile" and "SyntaxError" in why
    assert run("import os\nprint(os.getcwd())", "python")[0] == "skip"
    assert run("import random\nprint(random.randint(1, 6))", "python")[0] == "skip"


@pytest.mark.skipif(not _can("c"), reason="no C compiler")
def test_c_snippet_still_runs():
    assert run('int x = 7;\nprintf("%d\\n", x / 2);', "c") == ("ok", "3\n")
    assert run('int x = 7;\nprintf("%d\\n", x / 2);', "") == ("ok", "3\n")   # older questions name no language
    assert run("printf(\"%d\\n\", y);", "c")[0] == "compile"


@pytest.mark.skipif(not _can("javascript"), reason="node can't run here")
def test_javascript_runs():
    assert run('const a = [1, 2, 3];\nconsole.log(a.map(x => x * 2).join(" "));', "js") == ("ok", "2 4 6\n")
    assert run('console.log(Math.random());', "js")[0] == "skip"
    assert run('require("fs").readFileSync("/etc/passwd");', "js")[0] == "skip"


@pytest.mark.skipif(not _can("typescript"), reason="typescript can't run here")
def test_typescript_runs():
    assert run("const n: number = 4;\nconsole.log(n * n);", "typescript") == ("ok", "16\n")


@pytest.mark.skipif(not _can("rust"), reason="rustc can't run here")
def test_rust_snippet_is_wrapped():
    assert run("let v = vec![1, 2, 3];\nprintln!(\"{}\", v.iter().sum::<i32>());", "rust") == ("ok", "6\n")
    st, why = run("println!(\"{}\", missing);", "rust")
    assert st == "compile" and "missing" in why


@pytest.mark.skipif(not _can("go"), reason="go can't run here")
def test_go_snippet_is_wrapped():
    assert run('x := 3\nfmt.Println(x * 4)', "go") == ("ok", "12\n")


@pytest.mark.skipif(not _can("java"), reason="java can't run here")
def test_java_snippet_is_wrapped():
    assert run('int x = 5;\nSystem.out.println(x + 1);', "java") == ("ok", "6\n")


def test_languages_that_dont_run_are_kept():
    assert run(".box { color: red; }", "css")[0] == "skip"
    assert run("mov eax, 1", "asm")[0] == "skip"
