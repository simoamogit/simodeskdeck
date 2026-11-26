import test from 'node:test';
import assert from 'node:assert/strict';
import { FileStore } from './files.js';

test('FileStore lists directories, searches, uploads, renames, moves, and deletes', () => {
  const store = new FileStore();
  const root = store.listDir('~');
  assert.ok(root.dirs.some((d) => d.path === '~/Documenti'));

  const uploaded = store.uploadFile('~/Scaricati', 'test-note.txt', 'text/plain', Buffer.from('hello deskdeck'));
  assert.equal(uploaded.kind, 'text');
  assert.equal(uploaded.dir, '~/Scaricati');

  const hits = store.search('test-note');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, uploaded.id);

  const renamed = store.renameFile(uploaded.id, 'renamed-note.md');
  assert.equal(renamed?.name, 'renamed-note.md');

  const moved = store.moveFile(uploaded.id, '~/Documenti');
  assert.equal(moved?.dir, '~/Documenti');

  assert.equal(store.deleteFile(uploaded.id), true);
  assert.equal(store.getFile(uploaded.id), undefined);
});

test('FileStore creates and resolves temporary share links', () => {
  const store = new FileStore();
  const uploaded = store.uploadFile('~/Documenti', 'condiviso.txt', 'text/plain', Buffer.from('shared data'));
  const share = store.createShare(uploaded.id, 600);
  assert.ok(share);

  const resolved = store.resolveShare(share.token);
  assert.ok(resolved);
  assert.equal(resolved.file.name, 'condiviso.txt');

  // Expired link returns null
  share.expiresAt = Date.now() - 1000;
  assert.equal(store.resolveShare(share.token), null);
});
