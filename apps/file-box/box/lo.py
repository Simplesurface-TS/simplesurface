"""Shared LibreOffice helper. Every conversion gets a fresh, empty profile (recalculate OOXML on load), made in a new
temp dir, so nothing a script left in /tmp can change how the checks open its file."""
import os, subprocess, pathlib, tempfile, shutil

XCU = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="ODFRecalcMode" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
</oor:items>
"""


def convert(src, fmt, outdir, timeout=100):
    """soffice --convert-to <fmt>; returns the path of the converted file."""
    profile = pathlib.Path(tempfile.mkdtemp(prefix="lo-profile-"))
    try:
        user = profile / "user"
        user.mkdir(parents=True, exist_ok=True)
        (user / "registrymodifications.xcu").write_text(XCU)
        os.makedirs(outdir, exist_ok=True)
        cmd = ["soffice", f"-env:UserInstallation=file://{profile}", "--headless", "--norestore",
               "--nolockcheck", "--convert-to", fmt, "--outdir", str(outdir), str(src)]
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(profile), "LANG": "C.UTF-8"}
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
        stem = pathlib.Path(src).stem
        ext = fmt.split(":")[0]
        out = pathlib.Path(outdir) / f"{stem}.{ext}"
        if not out.exists():
            raise RuntimeError(f"soffice failed ({p.returncode}): {p.stderr[-800:]} {p.stdout[-400:]}")
        return out
    finally:
        shutil.rmtree(profile, ignore_errors=True)
