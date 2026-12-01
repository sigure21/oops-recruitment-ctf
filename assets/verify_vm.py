"""Boot the built VDI in QEMU and verify the coordinate login + evidence file.

Run from Ubuntu WSL with python3-pexpect installed. Uses QEMU snapshot mode.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pexpect


base = Path(__file__).resolve().parent
manifest = json.loads((base / "manifest.json").read_text(encoding="utf-8"))
disk = base / ".build" / manifest["vdi_file"]
interface = sys.argv[1] if len(sys.argv) > 1 else "virtio"
if interface not in ("virtio", "ide"):
    raise SystemExit("Usage: verify_vm.py [virtio|ide]")
cmd = [
    "qemu-system-x86_64", "-m", "512",
    "-drive", f"file={disk},format=vdi,if={interface}",
    "-display", "none", "-serial", "stdio", "-monitor", "none",
    "-snapshot", "-no-reboot", "-accel", "tcg",
]
child = pexpect.spawn(cmd[0], cmd[1:], encoding="utf-8", timeout=180)
try:
    child.expect(r"login:")
    print("Booted to guest login prompt")
    child.sendline(manifest["latitude_id"])
    child.expect(r"Password:")
    child.sendline(manifest["longitude_password"])
    child.expect(r"casefile\.img\.gz")
    child.expect(r"gzip -dc casefile\.img\.gz > casefile\.img")
    child.expect(r"testdisk casefile\.img")
    child.expect(r"press u \(Undelete\)")
    child.expect(r"cat \./\*\.TXT")
    child.sendline("command -v testdisk; ls -l ~/casefile.img.gz")
    child.expect(r"/usr/bin/testdisk")
    child.expect(r"casefile\.img\.gz")
    print("Coordinate account logged in; guest evidence and TestDisk are present")
finally:
    child.close(force=True)
    if child.isalive():
        sys.exit("QEMU did not terminate")
