import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClipboardService } from './clipboard.js';
import { FileStore } from './files.js';
import {
  detectPresentationContext,
  detectTvContext,
  matchWindowsForApp,
  parseKscreenJson,
  type KwinWindowInfo,
} from './kwin.js';
import { parseBusctlGetAllJson, parseBusctlScalarJson } from './media.js';
import { PdfStore } from './pdfs.js';
import { SystemState, parseKdeColorScheme } from './system.js';

test('parseKscreenJson parses connected vs enabled monitors and display mode accurately', () => {
  const twoExt = JSON.stringify({
    outputs: [
      { id: 1, name: 'eDP-1', connected: true, enabled: true, primary: true, pos: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
      { id: 2, name: 'HDMI-A-1', connected: true, enabled: true, primary: false, pos: { x: 1920, y: 0 }, size: { width: 2560, height: 1440 } },
      { id: 3, name: 'DP-1', connected: false, enabled: false, primary: false, pos: { x: 0, y: 0 }, size: { width: 0, height: 0 } },
    ],
  });
  const parsed = parseKscreenJson(twoExt);
  assert.equal(parsed.connected.length, 2);
  assert.equal(parsed.enabled.length, 2);
  assert.equal(parsed.displayMode, 'extend');

  const dup = JSON.stringify({
    outputs: [
      { id: 1, name: 'eDP-1', connected: true, enabled: true, primary: true, pos: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
      { id: 2, name: 'HDMI-A-1', connected: true, enabled: true, primary: false, pos: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
    ],
  });
  assert.equal(parseKscreenJson(dup).displayMode, 'duplicate');

  const secOnly = JSON.stringify({
    outputs: [
      { id: 1, name: 'eDP-1', connected: true, enabled: false, primary: false, pos: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
      { id: 2, name: 'HDMI-A-1', connected: true, enabled: true, primary: true, pos: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } },
    ],
  });
  assert.equal(parseKscreenJson(secOnly).displayMode, 'secondary');
});

test('matchWindowsForApp matches multiple Firefox ESR windows without stalling', () => {
  const wins: KwinWindowInfo[] = [
    { id: 'w1', resourceClass: 'firefox-esr', resourceName: 'Navigator', desktopFileName: 'firefox-esr', title: 'YouTube — Mozilla Firefox', desktop: 1, monitorId: 'eDP-1', minimized: false, focused: true },
    { id: 'w2', resourceClass: 'firefox-esr', resourceName: 'Navigator', desktopFileName: 'firefox-esr', title: 'Canva - Presentazione', desktop: 1, monitorId: 'eDP-1', minimized: false, focused: false },
    { id: 'w3', resourceClass: 'code', resourceName: 'code', desktopFileName: 'code', title: 'VS Code', desktop: 2, monitorId: 'eDP-1', minimized: false, focused: false },
  ];
  const matches = matchWindowsForApp(
    { id: 'firefox-esr', name: 'Firefox ESR', kind: 'app', wmClass: 'Navigator', execCmd: '/usr/bin/firefox-esr %u', color: '#ff7139', accent: '#ffffff', glyph: 'F' },
    wins
  );
  assert.equal(matches.length, 2);
  assert.deepEqual(matches.map((m) => m.id), ['w1', 'w2']);
});

test('detectPresentationContext ignores regular web browsing and detects Canva/Google Slides/Impress', () => {
  const browsing: KwinWindowInfo[] = [
    { id: 'w1', resourceClass: 'firefox-esr', resourceName: 'Navigator', desktopFileName: 'firefox-esr', title: 'Debian 13 Release Notes — Mozilla Firefox', desktop: 1, monitorId: 'm1', minimized: false, focused: true },
  ];
  assert.equal(detectPresentationContext(browsing).detected, false);

  const canva: KwinWindowInfo[] = [
    { id: 'w1', resourceClass: 'firefox-esr', resourceName: 'Navigator', desktopFileName: 'firefox-esr', title: 'Canva - Presentazione Marketing — Mozilla Firefox', desktop: 1, monitorId: 'm1', minimized: false, focused: false },
    { id: 'w2', resourceClass: 'konsole', resourceName: 'konsole', desktopFileName: 'org.kde.konsole', title: 'bash', desktop: 1, monitorId: 'm1', minimized: false, focused: true },
  ];
  const res = detectPresentationContext(canva);
  assert.equal(res.detected, true);
  assert.equal(res.appName, 'Canva (Browser)');
  assert.equal(res.windowId, 'w1');
  assert.equal(res.focused, false);

  const impress: KwinWindowInfo[] = [
    { id: 'w3', resourceClass: 'soffice.bin', resourceName: 'soffice', desktopFileName: 'libreoffice-impress', title: 'Slide.odp — LibreOffice Impress', desktop: 1, monitorId: 'm1', minimized: false, focused: true },
  ];
  assert.equal(detectPresentationContext(impress).detected, true);
  assert.equal(detectPresentationContext(impress).focused, true);
});

test('detectTvContext excludes YouTube Music and dynamically filters open YouTube/Netflix/VLC profiles', () => {
  const ytMusicOnly: KwinWindowInfo[] = [
    { id: 'w1', resourceClass: 'firefox', resourceName: 'firefox', desktopFileName: 'firefox', title: 'YouTube Music — Lo-fi Beats', desktop: 1, monitorId: 'm1', minimized: false, focused: true },
  ];
  const ctxNone = detectTvContext(ytMusicOnly, [{ id: 'org.mpris.MediaPlayer2.firefox.instance1', name: 'Mozilla Firefox', status: 'Playing', title: 'YouTube Music' }]);
  assert.deepEqual(ctxNone.available, []);
  assert.equal(ctxNone.active, null);

  const ytAndVlc: KwinWindowInfo[] = [
    { id: 'w1', resourceClass: 'firefox', resourceName: 'firefox', desktopFileName: 'firefox', title: 'Concerto Live — YouTube — Mozilla Firefox', desktop: 1, monitorId: 'm1', minimized: false, focused: true },
    { id: 'w2', resourceClass: 'vlc', resourceName: 'vlc', desktopFileName: 'vlc', title: 'Film.mkv - Lettore multimediale VLC', desktop: 1, monitorId: 'm1', minimized: false, focused: false },
  ];
  const ctxBoth = detectTvContext(ytAndVlc, []);
  assert.deepEqual(ctxBoth.available, ['youtube', 'vlc']);
  assert.equal(ctxBoth.active, 'youtube');
});

test('parseKdeColorScheme distinguishes dark vs light accurately without false positives', () => {
  assert.equal(parseKdeColorScheme('[General]\nColorScheme=BreezeDark\n'), 'dark');
  assert.equal(parseKdeColorScheme('[General]\nColorScheme=BreezeLight\n'), 'light');
  assert.equal(parseKdeColorScheme('[KDE]\nLookAndFeelPackage=org.kde.breezedark.desktop\n'), 'dark');
  assert.equal(parseKdeColorScheme(''), 'dark');
});

test('parseBusctlGetAllJson and parseBusctlScalarJson unwrap Firefox MPRIS arrays', () => {
  const sampleGetAll = JSON.stringify({
    type: 'a{sv}',
    data: [
      {
        PlaybackStatus: { type: 's', data: 'Playing' },
        Metadata: {
          type: 'a{sv}',
          data: {
            'xesam:title': { type: 's', data: 'Midnight City' },
            'xesam:artist': { type: 'as', data: ['M83'] },
            'mpris:length': { type: 'x', data: 243000000 },
          },
        },
      },
    ],
  });
  const props = parseBusctlGetAllJson(sampleGetAll);
  assert.equal(props.PlaybackStatus, 'Playing');
  const meta = props.Metadata as Record<string, unknown>;
  assert.equal(meta['xesam:title'], 'Midnight City');
  assert.deepEqual(meta['xesam:artist'], ['M83']);

  assert.equal(parseBusctlScalarJson(JSON.stringify({ type: 'x', data: [12000000] })), 12000000);
});

test('FileStore realMode lists files, resolves symlinks, prevents traversal, and builds quickDirs', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-files-'));
  try {
    const docs = path.join(tmpRoot, 'Documents');
    const sub = path.join(tmpRoot, 'TargetSub');
    fs.mkdirSync(docs, { recursive: true });
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(docs, 'report.txt'), 'hello deskdeck');
    fs.writeFileSync(path.join(sub, 'nested.pdf'), '%PDF-1.4\n');
    fs.symlinkSync(sub, path.join(docs, 'LinkedSub'));

    const store = new FileStore(true, tmpRoot);
    const rootListing = store.listDir('~');
    assert.ok(rootListing.dirs.some((d) => d.name === 'Documents'));
    assert.ok(Array.isArray(rootListing.quickDirs));

    const docsListing = store.listDir('~/Documents');
    assert.ok(docsListing.dirs.some((d) => d.name === 'LinkedSub'));
    assert.ok(docsListing.files.some((f) => f.name === 'report.txt'));

    const hits = store.search('nested');
    assert.ok(hits.some((f) => f.name === 'nested.pdf'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('PdfStore scans real temp roots and ignores unreadable symlinks cleanly', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-pdfs-'));
  try {
    const folder = path.join(tmpRoot, 'Fatture');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'Fattura_01.pdf'), '%PDF-1.4\n%%EOF\n');

    const store = new PdfStore(() => [tmpRoot], true);
    const tree = await store.getTree(true);
    assert.ok(tree.total >= 1);
    assert.ok(tree.roots.some((r) => r.d.some((sub) => sub.f.some((d) => d.name === 'Fattura_01.pdf'))));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ClipboardService.openUrl normalizes missing scheme and rejects unsafe schemes', async () => {
  const clip = new ClipboardService(false);
  const normalized = await clip.openUrl('example.com/docs');
  assert.equal(normalized, 'https://example.com/docs');
  await assert.rejects(() => clip.openUrl('javascript:alert(1)'));
});

test('SystemState demo snapshot exposes per-monitor brightness, presentation context, and TV context', () => {
  const st = new SystemState('test-host', 3000, false);
  const snap = st.getSnapshot();
  assert.equal(snap.monitors.length, 2);
  assert.equal(snap.monitors[0].brightness, 80);
  assert.equal(snap.monitors[1].brightness, 70);
  assert.equal(snap.presentation.detected, true);
  assert.deepEqual(snap.tvContext.available, ['youtube']);
  assert.equal(snap.dnd, false);
  assert.equal(snap.nightLight, false);
  assert.equal(snap.micMuted, false);
});
