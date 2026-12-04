#!/usr/bin/env bash
# Run as root inside Ubuntu WSL. Builds a bootable Alpine VDI and a deleted-file
# FAT12 evidence image, using the organizer manifest written by build_photo.py.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK=/tmp/oops-ctf-build
ALPINE=alpine-3.24.2-x86_64-tiny-r1.qcow2
BASE=https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/cloud
ROOT_MOUNT=/mnt/oops-ctf-root
mkdir -p "$WORK" "$HERE/.build" "$ROOT_MOUNT"

if [[ ! -f "$WORK/$ALPINE" ]]; then
  curl -fsSL --retry 3 "$BASE/$ALPINE" -o "$WORK/$ALPINE"
fi
curl -fsSL --retry 3 "$BASE/$ALPINE.sha512" -o "$WORK/$ALPINE.sha512"
expected="$(awk '{print $1}' "$WORK/$ALPINE.sha512")"
actual="$(sha512sum "$WORK/$ALPINE" | awk '{print $1}')"
[[ "$expected" == "$actual" ]] || { echo 'Alpine SHA-512 mismatch' >&2; exit 1; }

RAW="$WORK/evidence.raw"
rm -f "$RAW"
qemu-img convert -f qcow2 -O raw "$WORK/$ALPINE" "$RAW"
LOOP="$(losetup --find --show --partscan "$RAW")"
cleanup() {
  if mountpoint -q "$ROOT_MOUNT"; then umount "$ROOT_MOUNT"; fi
  losetup -d "$LOOP" 2>/dev/null || true
}
trap cleanup EXIT
mount "${LOOP}p3" "$ROOT_MOUNT"
rm -f "$ROOT_MOUNT/etc/resolv.conf"
cp /etc/resolv.conf "$ROOT_MOUNT/etc/resolv.conf"
chroot "$ROOT_MOUNT" /sbin/apk add --no-cache testdisk >/dev/null
rm -f "$ROOT_MOUNT/etc/resolv.conf"

CASE="$WORK/casefile.img"
NOTE="$WORK/ROOTFLAG.TXT"
truncate -s 4M "$CASE"
mkfs.fat -F 12 -n EVIDENCE "$CASE" >/dev/null
python3 - "$HERE/manifest.json" "$NOTE" <<'PY'
import json
import pathlib
import sys
manifest = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
pathlib.Path(sys.argv[2]).write_text(manifest['root'] + '\n', encoding='utf-8')
PY
mcopy -i "$CASE" "$NOTE" ::ROOTFLAG.TXT
mdel -i "$CASE" ::ROOTFLAG.TXT
rm -f "$NOTE"
fls -d -f fat "$CASE" | grep -q 'OOTFLAG.TXT' || { echo 'Deleted text entry not found' >&2; exit 1; }
gzip -n -9 -c "$CASE" > "$WORK/casefile.img.gz"

mkdir -p "$ROOT_MOUNT/home/407484"
cp "$WORK/casefile.img.gz" "$ROOT_MOUNT/home/407484/casefile.img.gz"
cat > "$ROOT_MOUNT/home/407484/.profile" <<'PROFILE'
printf '\n================ OOPS INCIDENT WORKSTATION ================\n'
printf 'One evidence file is in your home directory.\n'
printf 'A TXT note was deleted from this compressed FAT12 diskette image.\n'
ls -lh "$HOME/casefile.img.gz"
printf '\nRun these commands exactly:\n'
printf '  gzip -dc casefile.img.gz > casefile.img\n'
printf '  testdisk casefile.img\n'
printf 'In TestDisk: Proceed -> [None] -> FAT12 -> press u (Undelete).\n'
printf 'Select the deleted TXT, press c, then C to copy it here.\n'
printf 'Press q repeatedly (about four times) until TestDisk exits, then run: cat ./*.TXT\n\n'
PROFILE
# The guest starts sshd on boot. Keep the six-digit coordinate password usable on the
# console only, so a bridged VM does not expose a weak password login on the network.
mkdir -p "$ROOT_MOUNT/etc/ssh/sshd_config.d"
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' \
  > "$ROOT_MOUNT/etc/ssh/sshd_config.d/10-ctf-console-only.conf"
chown -R 1001:1001 "$ROOT_MOUNT/home/407484"
chmod 700 "$ROOT_MOUNT/home/407484"

python3 - "$HERE/manifest.json" "$ROOT_MOUNT" <<'PY'
import json
import pathlib
import subprocess
import sys

manifest = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
root = pathlib.Path(sys.argv[2])
username = manifest['latitude_id']
password = manifest['longitude_password']
assert username.isdigit() and password.isdigit() and len(username) == len(password) == 6
hashed = subprocess.run(['openssl', 'passwd', '-6', '-stdin'], input=password.encode(),
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout.decode().strip()

passwd = root / 'etc/passwd'
lines = [x for x in passwd.read_text().splitlines() if not x.startswith(username + ':')]
lines.append(f'{username}:x:1001:1001:CTF investigator:/home/{username}:/bin/ash')
passwd.write_text('\n'.join(lines) + '\n')

groups = root / 'etc/group'
lines = [x for x in groups.read_text().splitlines() if not x.startswith('investigator:')]
lines.append('investigator:x:1001:')
groups.write_text('\n'.join(lines) + '\n')

shadow = root / 'etc/shadow'
lines = [x for x in shadow.read_text().splitlines() if not x.startswith(username + ':')]
lines.append(f'{username}:{hashed}:0:0:99999:7:::')
shadow.write_text('\n'.join(lines) + '\n')
shadow.chmod(0o640)

(root / 'etc/hostname').write_text('oops-incident\n')
(root / 'etc/motd').write_text('OOPS incident workstation. Recover the missing note after login.\n')
PY

# The Alpine image includes boot loaders for both EFI and legacy BIOS. Its virtual size
# is 381 MiB; dynamic VDI conversion keeps the delivered artifact much smaller.
VDI="$HERE/.build/evidence.vdi"
rm -f "$VDI"
sync
umount "$ROOT_MOUNT"
losetup -d "$LOOP"
trap - EXIT
qemu-img convert -f raw -O vdi "$RAW" "$VDI"
qemu-img check -f vdi "$VDI"
echo "Built $VDI"
