"""check.py: run inside the box as the unprivileged user, after the script's processes are killed.

  check.py check <xlsx|pptx|none>     the checks only, in the separate check box (no script ever ran there): prints
                                      {checks: {type, file, problems, details}}
  check.py collect none               in the script's box: the output files only, {files: [...], checks: {...}}
  check.py collect <xlsx|pptx|none>   checks the output of that type in /work/out, then prints JSON
                                      {files: [{name, size, base64}], checks: {type, file, problems: [{check, message}], details}}
  check.py describe                   prints JSON {name: compact structure} for the binary inputs in /work/in
                                      (xlsx cells, pptx shapes), so the model can see what it cannot read as text.
"""
import sys, os, re, json, base64, pathlib, subprocess

sys.path.insert(0, "/opt/box")
IN, OUT = "/work/in", "/work/out"
MAX_FILES_BYTES = 40 * 1024 * 1024


# The file names a box accepts (box/server.py and the API's box.ts keep the same rule): safe on every OS.
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._()&,'+\-]{0,150}$")


def all_outputs():
    p = pathlib.Path(OUT)
    return sorted((f for f in p.iterdir() if f.is_file() and not f.is_symlink()), key=lambda f: f.name) if p.exists() else []


def outputs():
    return [f for f in all_outputs() if NAME.match(f.name)]


def rejected_outputs():
    """Files the script wrote whose names the box refuses, each with the exact reason, so the model can fix it."""
    out = []
    for f in all_outputs():
        if NAME.match(f.name):
            continue
        bad = sorted(set(ch for ch in f.name if not re.match(r"[A-Za-z0-9 ._()&,'+\-]", ch)))
        why = (f"its name has characters a file name can't carry here ({' '.join(repr(c) for c in bad)})" if bad else
               "its name must start with a letter or digit and be at most 151 characters")
        out.append({"name": f.name, "why": why})
    return out


def main_file(kind):
    files = [f for f in outputs() if f.suffix.lower() == "." + kind]
    return max(files, key=lambda f: f.stat().st_size) if files else None


def run_checks(kind):
    res = {"type": kind, "file": None, "problems": [], "details": {}}
    if kind == "none":
        return res
    f = main_file(kind)
    if not f:
        res["problems"].append({"check": "output", "message": f"The script ran but wrote no .{kind} file to /work/out."})
        return res
    res["file"] = f.name

    def add(check, message, warning=False):
        """An error the file must fix, or (warning=True) a question asked of the model once, never a target."""
        if len(res["problems"]) < 80:
            res["problems"].append({"check": check, "message": message, **({"level": "warning"} if warning else {})})

    try:
        if kind == "xlsx":
            import xlsx_checks
            res["details"] = xlsx_checks.check(str(f), IN, res["problems"], add)
        elif kind == "pptx":
            # The slide maker's hook: pptx_checks.check(path, in_dir, problems, add) -> details. Until it lands the deck
            # is only opened, so a broken file still comes back as a problem.
            try:
                import pptx_checks  # noqa: F401  (added by the slide maker)
                res["details"] = pptx_checks.check(str(f), IN, res["problems"], add)
            except ModuleNotFoundError:
                from pptx import Presentation
                res["details"] = {"slides": len(Presentation(str(f)).slides), "checks": "open only"}
    except Exception as e:
        add("checker", f"The checks could not read the file: {type(e).__name__}: {str(e)[:300]}")
    return res


def collect(kind):
    checks = run_checks(kind)
    files, total = [], 0
    for f in outputs():
        size = f.stat().st_size
        if total + size > MAX_FILES_BYTES:
            checks["problems"].append({"check": "output", "message": f"{f.name} was not returned: the files are over 40 MB together."})
            continue
        total += size
        files.append({"name": f.name, "size": size, "base64": base64.b64encode(f.read_bytes()).decode()})
    print(json.dumps({"files": files, "checks": checks, "rejected": rejected_outputs()}, default=str))


def describe():
    out = {}
    from nums import input_text, PDF_MIN_CHARS
    for f in sorted(pathlib.Path(IN).glob("*")):
        ext = f.suffix.lower()
        if ext == ".pdf":
            # What pdftotext -layout reads (the start of it), or the plain reason a script will find nothing.
            text = input_text(f) or ""
            if len(re.sub(r"[^A-Za-z0-9]", "", text)) < PDF_MIN_CHARS:
                out[f.name] = "No readable text: it looks like a scan. Nothing can be read from it here."
            else:
                out[f.name] = (f"Text as pdftotext -layout reads it ({len(text):,} characters; the start):\n"
                               + text[:8000])
            continue
        if ext not in (".xlsx", ".xlsm", ".pptx"):
            continue
        script = "/opt/box/inspect_pptx.py" if ext == ".pptx" else "/opt/box/inspect_xlsx.py"
        args = [sys.executable, "-I", script, str(f)] + (["--max-cells", "120"] if ext != ".pptx" else [])
        try:
            p = subprocess.run(args, capture_output=True, text=True, timeout=120)
            j = json.loads(p.stdout)
        except Exception as e:
            out[f.name] = f"(could not inspect: {type(e).__name__})"
            continue
        if ext == ".pptx":
            out[f.name] = json.dumps({
                "slide_size_in": [j.get("slide_width_in"), j.get("slide_height_in")],
                "layouts_available": j.get("layouts_available"),
                "slides": [{"slide": s["slide"], "layout": s.get("layout"),
                            "shapes": [{"name": x.get("name"), "placeholder": x.get("placeholder"),
                                        "box_in": [x.get("left"), x.get("top"), x.get("width"), x.get("height")],
                                        "text": (x.get("text") or "")[:200]} for x in s.get("shapes", [])]}
                           for s in j.get("slides", [])]}, indent=1)
        else:
            out[f.name] = json.dumps({"sheets": [{"name": s["name"], "dims": s["dims"], "merged": s["merged"],
                                                  "cells": [[c["cell"], c["type"], c["value"]] for c in s["cells"]]}
                                                 for s in j.get("sheets", [])]}, default=str)
    print(json.dumps(out))


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "describe":
        describe()
    elif len(sys.argv) >= 3 and sys.argv[1] == "collect" and sys.argv[2] in ("xlsx", "pptx", "none"):
        collect(sys.argv[2])
    elif len(sys.argv) >= 3 and sys.argv[1] == "check" and sys.argv[2] in ("xlsx", "pptx", "none"):
        # The check box: a fresh sandbox holding only the inputs and the output files, never the script.
        print(json.dumps({"checks": run_checks(sys.argv[2])}, default=str))
    else:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
