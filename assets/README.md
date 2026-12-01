# Organizer asset notes

`manifest.json` is **organizer-only**. It contains the authorization and ROOT flags and must never be served as a static file. The only asset to offer on the board is the JPEG named by `manifest.image_file` in this directory. The `.build/` directory, scripts, and this note are also private.

## Artifact construction

1. `python build_photo.py prepare` creates a stable manifest and downloads a public-domain photograph.
2. In Ubuntu WSL, install `qemu-utils dosfstools mtools sleuthkit`, then run `sudo bash build_disk.sh` (or run as WSL root). It downloads the official Alpine tiny cloud image, verifies its published SHA-512, builds a FAT12 evidence image with a deleted TXT, configures the coordinate account, and converts the bootable disk to VDI.
3. `python build_photo.py pack` appends the VDI to the JPEG after three 2 MiB blocks of ASCII spaces and two English hints. It records the offset, total size, and SHA-256 in the manifest.

The current packed JPEG is about 117 MiB, below the requested 1 GiB cap. It opens as a normal photograph. Its VDI begins at `manifest.vdi_offset` and has the banner `<<< QEMU VM Virtual Disk Image >>>` and VDI magic `7f 10 da be` at offset 64 within the VDI. `qemu-img check -f vdi` passed.

## Player path (spoilers)

1. Download the JPEG from the protected board post. The filename is the authorization flag.
2. Inspect the bytes after the JPEG end marker. The English hints in the long space gap describe carving and the coordinate login. The extraction hint gives a concrete Python example: rename the download to `photo.jpg`, save the shown code as `carve.py`, and run it. The VDI header is the **last** occurrence of `<<< QEMU VM Virtual Disk Image >>>`, since the hint also mentions this banner. A small Python carve example:

   ```python
   from pathlib import Path
   data = Path("photo.jpg").read_bytes()
   start = data.rfind(b"<<< QEMU VM Virtual Disk Image >>>")
   Path("evidence.vdi").write_bytes(data[start:])
   ```

3. In VirtualBox, create a 64-bit Linux VM with at least 512 MiB RAM, choose **Use an existing virtual hard disk file**, attach `evidence.vdi` to an IDE or SATA controller, and boot. The root [README.md](../README.md) has step-by-step setup for organizers. The disk contains both legacy BIOS and EFI boot partitions. QEMU BIOS boot and coordinate login passed with VirtIO and in an earlier emulated IDE run; a later IDE run timed out after root mount, so IDE boot timing is variable. A local VirtualBox installation was unavailable, so VirtualBox boot itself was not tested. VMware users can convert with `qemu-img convert -f vdi -O vmdk evidence.vdi evidence.vmdk`; VMware boot was not tested.
4. The image shows the Empire State Building. Its [Mapcarta entry](https://mapcarta.com/22578872) displays latitude `40.74844` and longitude `-73.98566`. To four decimal places these are `40.7484` and `-73.9857`. Remove the decimal points and minus sign for login ID `407484` and password `739857`. The [OpenStreetMap Nominatim centroid for way 34633854](https://nominatim.openstreetmap.org/details?osmtype=W&osmid=34633854&format=json) independently gives approximately `40.7484421`, `-73.9856589`, rounding to the same values.
5. After login, the user's home directory displays one evidence file, `casefile.img.gz`. The login banner now gives the exact safe commands `gzip -dc casefile.img.gz > casefile.img` and `testdisk casefile.img`, followed by the key sequence. In TestDisk, choose **Proceed → [None] → FAT12**, then press **u** for Undelete. The deleted `_OOTFLAG.TXT` appears; press **c** to choose it and **C** at the destination to copy it. Exit with **q**, then run `cat ./*.TXT`. This flow was manually verified with TestDisk 7.1 (`Copy done! 1 ok, 0 failed`), and the copied TXT exactly matched the private ROOT flag. See TestDisk's [official FAT undelete guide](https://www.cgsecurity.org/testdisk_doc/undelete_fat.html). Sleuth Kit `fls -d -f fat casefile.img` and `icat -f fat casefile.img <metadata-address>` provide an independently verified alternative.

The FAT12 image is gzip-compressed inside the guest disk, so a plain `strings` scan of the original JPEG does not expose the ROOT flag. The gzip step remains simple and explicit after guest login.

## Verification

- `verify_vm.py`: booted the rebuilt VDI through QEMU BIOS with VirtIO, used the coordinate account, and confirmed that the guest displayed the evidence file, installed `testdisk`, exact decompression and TestDisk commands, Undelete key, and final TXT reading command. An earlier VDI booted with emulated IDE, while a later 120-second IDE run reached root mount but timed out before login; current direct VirtualBox/VMware boot remains unverified.
- `verify_recovery.py`: carved the VDI byte-for-byte from the final JPEG, mounted the converted disk read-only, decompressed guest evidence, recovered the deleted TXT with `fls`/`icat`, compared the result with the private ROOT flag, and confirmed the ROOT flag is absent as plain bytes in the JPEG.
- TestDisk 7.1 was rerun interactively against the FAT12 image extracted from the rebuilt VDI. It detected the unpartitioned FAT12 filesystem, listed the deleted TXT, copied it with `1 ok, 0 failed`, and the recovered contents matched the private ROOT flag. This was verified on the host; the guest TestDisk binary is installed but its interface was not separately exercised inside the VM.

The photograph comes from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Empire-State-Building.JPG), where the uploader released it into the public domain. The base virtual disk comes from [Alpine Linux official cloud images](https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/cloud/).
