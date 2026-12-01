"""Prepare a temporary FAT12 case image for a manual TestDisk UI check.

Run as root in Ubuntu WSL. The output is outside the project and must be
removed after the check because it contains recoverable organizer-only data.
"""

from __future__ import annotations

import gzip
import json
import shutil
import subprocess
from pathlib import Path


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


base = Path(__file__).resolve().parent
manifest = json.loads((base / "manifest.json").read_text(encoding="utf-8"))
target = Path("/home/myhap/oops-testdisk-check")
target.mkdir(exist_ok=True)
raw = target / "evidence.raw"
case = target / "casefile.img"
run("qemu-img", "convert", "-f", "vdi", "-O", "raw", str(base / ".build" / manifest["vdi_file"]), str(raw))
loop = run("losetup", "--find", "--show", "--partscan", "--read-only", str(raw)).strip()
mount = target / "mount"
mount.mkdir(exist_ok=True)
mounted = False
try:
    run("mount", "-o", "ro,noload", loop + "p3", str(mount))
    mounted = True
    with gzip.open(mount / "home" / manifest["latitude_id"] / "casefile.img.gz", "rb") as source:
        with case.open("wb") as destination:
            shutil.copyfileobj(source, destination)
finally:
    if mounted:
        run("umount", str(mount))
    run("losetup", "-d", loop)
    raw.unlink()
    mount.rmdir()
print(case)
