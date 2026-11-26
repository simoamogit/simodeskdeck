import test from 'node:test';
import assert from 'node:assert/strict';
import { SystemState } from './system.js';

test('SystemState toggles update state cleanly', () => {
  const sys = new SystemState('DeskDeck-PC', 3000);
  assert.equal(sys.dnd, false);
  const res = sys.toggleKey('toggle:dnd');
  assert.equal(res.on, true);
  assert.equal(sys.dnd, true);

  const vpnRes = sys.toggleKey('toggle:vpn');
  assert.equal(vpnRes.on, true);
  assert.equal(sys.vpnProfiles.some((p) => p.connected), true);

  const vpnOff = sys.toggleKey('toggle:vpn');
  assert.equal(vpnOff.on, false);
  assert.equal(sys.vpnProfiles.some((p) => p.connected), false);
});

test('SystemState focuses existing running app instead of duplicating', () => {
  const sys = new SystemState('DeskDeck-PC', 3000);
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

test('SystemState brightness, desktops, cursor warp, and printers behave deterministically', () => {
  const sys = new SystemState('DeskDeck-PC', 3000);
  assert.equal(sys.setBrightness(150), 100);
  assert.equal(sys.setBrightness(-10), 5);

  assert.equal(sys.switchDesktop('prev'), 4);
  assert.equal(sys.switchDesktop('next'), 1);

  sys.warpCursor('mon-2', 0.8, 0.25);
  assert.equal(sys.cursor.monitorId, 'mon-2');
  assert.equal(sys.cursor.x, 0.8);

  const job = sys.addTestPrintJob('prt-1');
  assert.ok(job);
  assert.equal(sys.cancelPrintJob(job.id), true);
});
