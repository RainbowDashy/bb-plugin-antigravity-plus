import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAgyAuthStateStamp, readAgyBinaryStamp } from '../auth-state.ts';

test('readAgyAuthStateStamp tracks acp-auth-state.json metadata without reading contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-auth-state-'));
  try {
    assert.equal(readAgyAuthStateStamp(undefined), undefined);
    assert.equal(readAgyAuthStateStamp('   '), undefined);
    assert.equal(readAgyAuthStateStamp(root), 'absent');

    const cacheDir = join(root, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    const stateFile = join(cacheDir, 'acp-auth-state.json');

    writeFileSync(stateFile, JSON.stringify({ methodId: 'secret-marker-should-not-leak' }), { mode: 0o600 });
    const stamp1 = readAgyAuthStateStamp(root);
    assert.ok(stamp1 && stamp1.startsWith('file:'), `expected file stamp, got ${stamp1}`);
    assert.ok(!stamp1.includes('secret-marker'), 'stamp must never expose file contents');

    // Rewriting via atomic rename (new inode / mtime) changes the stamp.
    const tmpFile = join(cacheDir, 'acp-auth-state.json.tmp');
    writeFileSync(tmpFile, JSON.stringify({ methodId: 'secret-marker-should-not-leak' }), { mode: 0o600 });
    utimesSync(tmpFile, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    renameSync(tmpFile, stateFile);
    const stamp2 = readAgyAuthStateStamp(root);
    assert.ok(stamp2 && stamp2.startsWith('file:'));
    assert.notEqual(stamp2, stamp1, 'atomic replace must advance the metadata stamp');

    // Deleting the auth state file (e.g. /logout) transitions back to absent.
    unlinkSync(stateFile);
    assert.equal(readAgyAuthStateStamp(root), 'absent');

    // Non-file entries (e.g. a directory at that path) return undefined rather than throwing.
    mkdirSync(stateFile);
    assert.equal(readAgyAuthStateStamp(root), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('host.handlers.readAuthStateStamp respects BB_ANTIGRAVITY_GEMINI_DIR and BB_ANTIGRAVITY_APP_DATA_DIR', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-host-auth-stamp-'));
  try {
    const geminiDir = join(root, 'custom-gemini');
    const appDataDir = join(geminiDir, 'alt-app');
    mkdirSync(join(appDataDir, 'cache'), { recursive: true });
    writeFileSync(join(appDataDir, 'cache', 'acp-auth-state.json'), '{"methodId":"google-login"}\n', { mode: 0o600 });

    const out = execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '-e',
        'const { experimental_createHostEntryHarness } = await import("@get-bb/plugin-sdk/testing/host"); const { default: host } = await import("./host.ts"); const harness = experimental_createHostEntryHarness(host); try { console.log(JSON.stringify(await harness.experimental_call("readAuthStateStamp", {}))); } finally { await harness.experimental_dispose(); }',
      ],
      {
        cwd: join(import.meta.dirname, '..'),
        env: {
          ...process.env,
          HOME: root,
          USERPROFILE: root,
          BB_ANTIGRAVITY_GEMINI_DIR: geminiDir,
          BB_ANTIGRAVITY_APP_DATA_DIR: 'alt-app',
        },
        encoding: 'utf8',
      },
    );
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.stamp, readAgyAuthStateStamp(appDataDir));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readAgyBinaryStamp tracks resolved binary metadata across atomic replaces and symlinks without reading contents', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-binary-stamp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.equal(readAgyBinaryStamp(undefined), undefined);
  assert.equal(readAgyBinaryStamp('   '), undefined);
  assert.equal(readAgyBinaryStamp('agy'), undefined, 'relative command names must return undefined');
  assert.equal(readAgyBinaryStamp(join(root, 'missing-agy')), undefined);
  assert.equal(readAgyBinaryStamp(root), undefined, 'directories must return undefined');

  const binPath = join(root, 'agy');
  writeFileSync(binPath, '#!/bin/sh\necho secret-binary-payload-v1\n', { mode: 0o755 });
  const stamp1 = readAgyBinaryStamp(binPath);
  assert.ok(stamp1 && stamp1.startsWith('bin:'), `expected bin stamp, got ${stamp1}`);
  assert.equal(stamp1.includes('secret-binary-payload'), false);

  const tmpPath = join(root, 'agy.new');
  writeFileSync(tmpPath, '#!/bin/sh\necho secret-binary-payload-v2-longer\n', { mode: 0o755 });
  utimesSync(tmpPath, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
  renameSync(tmpPath, binPath);
  const stamp2 = readAgyBinaryStamp(binPath);
  assert.ok(stamp2 && stamp2.startsWith('bin:'));
  assert.notEqual(stamp2, stamp1, 'replacing the binary must change its metadata stamp');

  if (process.platform !== 'win32') {
    const v1 = join(root, 'agy-1.5.30');
    const v2 = join(root, 'agy-1.5.31');
    const link = join(root, 'agy-link');
    writeFileSync(v1, '#!/bin/sh\necho 1.5.30\n', { mode: 0o755 });
    writeFileSync(v2, '#!/bin/sh\necho 1.5.31-updated\n', { mode: 0o755 });
    symlinkSync(v1, link);
    const linkStamp1 = readAgyBinaryStamp(link);
    assert.equal(linkStamp1, readAgyBinaryStamp(v1));
    unlinkSync(link);
    symlinkSync(v2, link);
    const linkStamp2 = readAgyBinaryStamp(link);
    assert.equal(linkStamp2, readAgyBinaryStamp(v2));
    assert.notEqual(linkStamp2, linkStamp1, 'repointing a symlinked binary must advance the stamp');
  }
});
