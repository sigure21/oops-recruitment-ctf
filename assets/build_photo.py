"""Build the public photo + appended virtual disk for the recruitment CTF.

Run ``python build_photo.py prepare`` once, build the disk with build_disk.sh,
then run ``python build_photo.py pack``.  The manifest is organizer-only.
"""

from __future__ import annotations

import hashlib
import io
import json
import secrets
import sys
from pathlib import Path

import requests
from PIL import Image


HERE = Path(__file__).resolve().parent
MANIFEST = HERE / "manifest.json"
SOURCE = HERE / ".build" / "empire-state-building.jpg"
OUT = HERE
PHOTO_URL = "https://commons.wikimedia.org/wiki/Special:Redirect/file/Empire-State-Building.JPG"
VDI_BANNER = b"<<< QEMU VM Virtual Disk Image >>>"
GAP = 2 * 1024 * 1024


def prepare() -> None:
    if MANIFEST.exists():
        manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    else:
        auth = f"OOPS{{AUTH_{secrets.token_hex(12).upper()}}}"
        manifest = {
            "authorization": auth,
            "root": f"OOPS{{ROOT_{secrets.token_hex(16).upper()}}}",
            "image_file": f"{auth}.jpg",
            "vdi_file": "evidence.vdi",
            "latitude_id": "407484",
            "longitude_password": "739857",
            "building": "Empire State Building, New York City",
            "building_coordinates_4dp": ["40.7484", "-73.9857"],
            "photo_source": "https://commons.wikimedia.org/wiki/File:Empire-State-Building.JPG",
        }
        HERE.mkdir(parents=True, exist_ok=True)
        MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if not SOURCE.exists():
        SOURCE.parent.mkdir(parents=True, exist_ok=True)
        response = requests.get(PHOTO_URL, headers={"User-Agent": "OOPS recruitment CTF asset builder/1.0"}, timeout=60)
        response.raise_for_status()
        with Image.open(io.BytesIO(response.content)) as image:
            if image.format != "JPEG":
                raise ValueError("Expected a JPEG from Wikimedia Commons")
            image.convert("RGB").save(SOURCE, "JPEG", quality=94, optimize=True)
    print(f"Prepared organizer manifest and source photograph: {SOURCE}")


def pack() -> None:
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    vdi = HERE / ".build" / manifest["vdi_file"]
    if not vdi.exists():
        raise FileNotFoundError(vdi)
    with vdi.open("rb") as disk:
        if VDI_BANNER not in disk.read(64):
            raise ValueError("Input is not a VirtualBox VDI")

    extraction_hint = (
        b"\n[ARCHIVE NOTE]\n"
        b"A VirtualBox VDI disk is appended after this long blank area.\n"
        b"Rename this downloaded photograph to photo.jpg. Save these lines as carve.py\n"
        b"beside it, then run python3 carve.py (or py carve.py on Windows):\n"
        b"from pathlib import Path\n"
        b"d = Path('photo.jpg').read_bytes()\n"
        b"m = b'<<< QEMU VM Virtual Disk Image >>>'\n"
        b"Path('evidence.vdi').write_bytes(d[d.rfind(m):])\n"
        b"Open evidence.vdi in VirtualBox. VMware users may convert it to VMDK.\n"
    )
    login_hint = (
        b"\n[LOGIN NOTE] Identify the building in the photograph. Use the latitude and longitude "
        b"on that building's Mapcarta page. Round each to four decimal places. "
        b"Remove the decimal points and the minus sign. "
        b"The six latitude digits are the login ID; the six longitude digits are the password.\n"
    )

    OUT.mkdir(parents=True, exist_ok=True)
    output = OUT / manifest["image_file"]
    with output.open("wb") as destination:
        with SOURCE.open("rb") as photo:
            for block in iter(lambda: photo.read(1024 * 1024), b""):
                destination.write(block)
        destination.write(b" " * GAP)
        destination.write(extraction_hint)
        destination.write(b" " * GAP)
        destination.write(login_hint)
        destination.write(b" " * GAP)
        offset = destination.tell()
        with vdi.open("rb") as disk:
            for block in iter(lambda: disk.read(1024 * 1024), b""):
                destination.write(block)

    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    manifest["vdi_offset"] = offset
    manifest["image_bytes"] = output.stat().st_size
    manifest["image_sha256"] = digest
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if output.stat().st_size >= 1024**3:
        raise ValueError("Photo exceeds the requested 1 GiB bound")
    print(f"Packed image {output.name}: {output.stat().st_size:,} bytes; VDI at offset {offset:,}")


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        prepare()
    elif sys.argv[1:] == ["pack"]:
        pack()
    else:
        raise SystemExit("Usage: python build_photo.py {prepare|pack}")
