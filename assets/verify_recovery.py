"""Organizer-only end-to-end verification of photo carving and FAT recovery.

Run as root in Ubuntu WSL with qemu-img and Sleuth Kit installed.  The script
does not print either flag.
"""

from __future__ import annotations

import gzip
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


base = Path(__file__).resolve().parent
manifest = json.loads((base / "manifest.json").read_text(encoding="utf-8"))
photo = base / manifest["image_file"]
disk = base / ".build" / manifest["vdi_file"]
offset = manifest["vdi_offset"]

with tempfile.TemporaryDirectory(prefix="oops-verify-") as tmp:
    temp = Path(tmp)
    carved = temp / "carved.vdi"
    with photo.open("rb") as source, carved.open("wb") as target:
        source.seek(offset)
        shutil.copyfileobj(source, target, 1024 * 1024)
    if carved.read_bytes() != disk.read_bytes():
        raise AssertionError("Carved VDI differs from original")
    if manifest["root"].encode() in photo.read_bytes():
        raise AssertionError("ROOT flag is plainly visible in the JPEG byte stream")

    raw = temp / "disk.raw"
    run("qemu-img", "convert", "-f", "vdi", "-O", "raw", str(carved), str(raw))
    loop = run("losetup", "--find", "--show", "--partscan", "--read-only", str(raw)).strip()
    mount = temp / "root"
    mount.mkdir()
    mounted = False
    try:
        run("mount", "-o", "ro,noload", loop + "p3", str(mount))
        mounted = True
        shadow = dict(
            line.split(":", 2)[:2]
            for line in (mount / "etc/shadow").read_text().splitlines()
        )
        for alternate in ("root", "alpine"):
            if not shadow[alternate].startswith(("!", "*")):
                raise AssertionError(f"Unexpected alternate login: {alternate}")
        if not shadow[manifest["latitude_id"]].startswith("$6$"):
            raise AssertionError("Coordinate account lacks its password hash")
        evidence = mount / "home" / manifest["latitude_id"] / "casefile.img.gz"
        case = temp / "casefile.img"
        with gzip.open(evidence, "rb") as source, case.open("wb") as target:
            shutil.copyfileobj(source, target)
        listing = run("fls", "-d", "-f", "fat", str(case))
        match = re.search(r"\*\s*(\d+):\s*[^\n]*OOTFLAG\.TXT", listing, re.IGNORECASE)
        if not match:
            raise AssertionError(f"Deleted TXT entry missing: {listing!r}")
        recovered = subprocess.run(["icat", "-f", "fat", str(case), match.group(1)],
                                   check=True, capture_output=True).stdout
        if recovered.strip() != manifest["root"].encode():
            raise AssertionError("Recovered TXT does not contain expected ROOT flag")
        print("PASS: photo carve, bootable VDI structure, gzip evidence, deleted FAT12 TXT recovery")
        print("PASS: ROOT flag absent from plain JPEG byte scan")
    finally:
        if mounted:
            run("umount", str(mount))
        run("losetup", "-d", loop)
