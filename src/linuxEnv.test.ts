import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDesktopFile, parseExecTokens } from './apps.js';
import { ConfigStore, collapseHome, expandHome, isRealHost } from './linuxEnv.js';
import { renderAlbumArtPng } from './pngRenderer.js';
import { SignatureStore } from './signatures.js';

test('parseDesktopFile parses localized Italian KDE entries and ignores NoDisplay', () => {
  const desktop = `
[Desktop Entry]
Type=Application
Name=Document Viewer
Name[it]=Visualizzatore documenti Okular
Exec=/usr/bin/okular --unique %U
Icon=okular
StartupWMClass=okular
`;
  const parsed = parseDesktopFile(desktop, 'it');
  assert.ok(parsed);
  assert.equal(parsed._localizedName, 'Visualizzatore documenti Okular');
  assert.deepEqual(parseExecTokens(parsed.Exec), ['/usr/bin/okular', '--unique']);

  const hidden = parseDesktopFile('[Desktop Entry]\nType=Application\nName=Hidden\nExec=foo\nNoDisplay=true\n', 'it');
  assert.equal(hidden, null);
});

test('parseExecTokens handles quoted commands with spaces and strips field codes', () => {
  const tokens = parseExecTokens('"/opt/My App/bin" --flag "hello world" %F');
  assert.deepEqual(tokens, ['/opt/My App/bin', '--flag', 'hello world']);
});

test('ConfigStore and SignatureStore persist safely to disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskdeck-test-'));
  try {
    const cfg = new ConfigStore(tmpDir);
    cfg.data.pairedTokens = ['hash1'];
    cfg.data.settings = { hostName: 'simo-debian', port: 3000, keyboardLayout: 'it' };
    cfg.save();

    const cfg2 = new ConfigStore(tmpDir);
    assert.deepEqual(cfg2.data.pairedTokens, ['hash1']);
    assert.equal(cfg2.data.settings?.hostName, 'simo-debian');

    const sigDir = path.join(tmpDir, 'sigs');
    const store1 = new SignatureStore(sigDir, true);
    const png = renderAlbumArtPng([10, 20, 30], [10, 20, 30], [10, 20, 30]);
    const added = store1.add('Simone', png);

    const store2 = new SignatureStore(sigDir, true);
    assert.equal(store2.list().length, 1);
    assert.equal(store2.list()[0].name, 'Simone');
    assert.equal(store2.getPng(added.id).length, png.length);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('expandHome and collapseHome roundtrip cleanly', () => {
  const absDocs = expandHome('~/Documenti');
  assert.equal(collapseHome(absDocs), '~/Documenti');
  assert.equal(collapseHome(os.homedir()), '~');
  assert.equal(typeof isRealHost(), 'boolean');
});
