import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, openSync, closeSync, readSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = join(projectRoot, 'assets');
const manifestPath = join(assetsDir, 'manifest.json');
const banner = Buffer.from('<<< QEMU VM Virtual Disk Image >>>');

async function sha256(file, start = 0) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { start })) hash.update(chunk);
  return hash.digest('hex');
}

function readSection(file, start, length) {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    assert.equal(readSync(fd, buffer, 0, length, start), length);
    return buffer;
  } finally {
    closeSync(fd);
  }
}

function findLastMarker(file, marker) {
  const fd = openSync(file, 'r');
  const block = Buffer.alloc(1024 * 1024);
  let offset = 0;
  let tail = Buffer.alloc(0);
  let last = -1;
  try {
    while (true) {
      const count = readSync(fd, block, 0, block.length, offset);
      if (!count) return last;
      const bytes = Buffer.concat([tail, block.subarray(0, count)]);
      for (let position = bytes.indexOf(marker); position !== -1;
        position = bytes.indexOf(marker, position + 1)) {
        last = offset - tail.length + position;
      }
      tail = bytes.subarray(Math.max(0, bytes.length - marker.length + 1));
      offset += count;
    }
  } finally {
    closeSync(fd);
  }
}

test('photo steganography artifact is complete and carveable', async t => {
  assert.ok(existsSync(manifestPath), 'Organizer asset manifest is missing');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const image = join(assetsDir, manifest.image_file);
  const originalVdi = join(assetsDir, '.build', manifest.vdi_file);
  const originalPhoto = join(assetsDir, '.build', 'empire-state-building.jpg');
  assert.ok(existsSync(image), 'Packed public photograph is missing');
  assert.ok(existsSync(originalVdi), 'Organizer VDI source is missing');
  assert.ok(existsSync(originalPhoto), 'Organizer source photograph is missing');
  assert.ok(manifest.image_file.startsWith(manifest.authorization), 'Photo filename does not carry the authorization flag');
  const size = statSync(image).size;
  const photoSize = statSync(originalPhoto).size;
  const vdiSize = statSync(originalVdi).size;
  assert.ok(size < 1024 ** 3, 'Packed photo exceeds 1 GiB');
  assert.equal(size, manifest.image_bytes);
  assert.equal(size - manifest.vdi_offset, vdiSize);
  assert.ok(manifest.vdi_offset - photoSize >= 6 * 1024 * 1024, 'Blank area is too short');
  assert.deepEqual(readSection(image, 0, 2), Buffer.from([0xff, 0xd8]));
  assert.deepEqual(readSection(image, photoSize - 2, 2), Buffer.from([0xff, 0xd9]));
  assert.deepEqual(readSection(image, manifest.vdi_offset, banner.length), banner);

  const gap = readSection(image, photoSize, manifest.vdi_offset - photoSize).toString('ascii');
  assert.match(gap, /VirtualBox VDI disk is appended/si);
  assert.match(gap, /rfind\(m\)/);
  assert.ok(gap.includes(banner.toString('ascii')), 'Hint should show the VDI marker');
  assert.equal(findLastMarker(image, banner), manifest.vdi_offset,
    'The hinted last-marker carve would start at the wrong byte');
  assert.match(gap, /latitude.*longitude.*login ID.*password/si);
  assert.ok((gap.match(/ {1024,}/g) ?? []).length >= 3, 'Expected several conspicuous whitespace runs');
  const coordinates = manifest.building_coordinates_4dp;
  assert.equal(coordinates[0].replace(/[-.]/g, ''), manifest.latitude_id);
  assert.equal(coordinates[1].replace(/[-.]/g, ''), manifest.longitude_password);

  assert.equal(await sha256(image), manifest.image_sha256);
  assert.equal(await sha256(image, manifest.vdi_offset), await sha256(originalVdi),
    'Carving from the VDI banner does not recreate the original disk');

  await t.test('VDI header is accepted by qemu-img when installed', () => {
    const result = spawnSync('qemu-img', ['info', '-f', 'vdi', originalVdi], { encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') return t.diagnostic('qemu-img unavailable; header/hash checks still passed');
    assert.equal(result.status, 0, 'qemu-img rejected the carved VDI');
    assert.match(result.stdout, /file format: vdi/i);
  });
});
