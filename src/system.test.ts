import test from 'node:test';
import assert from 'node:assert/strict';
import { SystemState } from './system.js';

test('SystemState toggles update state cleanly', async () => {
  const sys = new SystemState('DeskDeck-PC', 3000, false);
  assert.equal(sys.dnd, false);
  const res = await sys.toggleKey('toggle:dnd');
  assert.equal(res.on, true);
  assert.equal(sys.dnd, true);

  const vpnRes = await sys.toggleKey('toggle:vpn');
  assert.equal(vpnRes.on, true);
  assert.equal(sys.vpnProfiles.some((p) => p.connected), true);

  const vpnOff = await sys.toggleKey('toggle:vpn');
  assert.equal(vpnOff.on, false);
  assert.equal(sys.vpnProfiles.some((p) => p.connected), false);
});

test('SystemState focuses existing running app instead of duplicating', () => {
  const sys = new SystemState('DeskDeck-PC', 3000, false);
  const initialCount = sys.windows.length;
  const focused = sys.launchOrFocusApp('spotify', 'Spotify');
  assert.equal(focused.action, 'focused');
  assert.equal(sys.windows.length, initialCount);
  assert.equal(sys.currentDesktop, 2);

  const launched = sys.launchOrFocusApp('gimp', 'GIMP');
  assert.equal(launched.action, 'launched');
  assert.equal(sys.windows.length, initialCount + 1);

  const closedCount = sys.closeApp('gimp', true);
  assert.equal(closedCount, 1);
  assert.equal(sys.windows.length, initialCount);
});

test('SystemState brightness, desktops, display modes, and printers behave deterministically', async () => {
  const sys = new SystemState('DeskDeck-PC', 3000, false);
  assert.equal(await sys.setBrightness(150), 100);
  assert.equal(await sys.setBrightness(-10), 5);
  assert.equal(await sys.setBrightness(45, 'mon-2'), 45);
  assert.equal(sys.monitors.find((m) => m.id === 'mon-2')?.brightness, 45);

  assert.equal(await sys.switchDesktop('prev'), 4);
  assert.equal(await sys.switchDesktop('next'), 1);

  const dm = await sys.setDisplayMode('primary');
  assert.equal(dm.ok, true);
  assert.equal(sys.monitors.length, 1);

  const job = sys.addTestPrintJob('prt-1');
  assert.ok(job);
  assert.equal(sys.cancelPrintJob(job.id), true);
});
