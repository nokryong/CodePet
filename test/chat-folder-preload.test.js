const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('preload uses exact folder channels and retains optional thread-creation defaults', () => {
  const calls = [], exposed = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/chat-preload.js'), 'utf8'), {
    process: { argv: [] }, require: name => {
      assert.equal(name, 'electron');
      return { contextBridge: { exposeInMainWorld: (key, value) => { exposed[key] = value; } },
        ipcRenderer: { invoke: (channel, args) => calls.push({ channel, args }), on() {}, removeListener() {} }, webUtils: {} };
    },
  });
  const api = exposed.chatApi;
  api.foldersCreate('p', 'A'); api.foldersRename('p', 'f', 'B');
  api.foldersSetCollapsed('p', 'f', false); api.foldersDelete('p', 'f');
  api.sessionsSetFolder('s', 'f'); api.sessionsSetArchived('s', true);
  api.sessionsCreate(); api.sessionsCreate('p', false, 'f');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { channel: 'chat:folders:create', args: { projectId: 'p', name: 'A' } },
    { channel: 'chat:folders:rename', args: { projectId: 'p', folderId: 'f', name: 'B' } },
    { channel: 'chat:folders:set-collapsed', args: { projectId: 'p', folderId: 'f', collapsed: false } },
    { channel: 'chat:folders:delete', args: { projectId: 'p', folderId: 'f' } },
    { channel: 'chat:sessions:set-folder', args: { sessionId: 's', folderId: 'f' } },
    { channel: 'chat:sessions:set-archived', args: { sessionId: 's', archived: true } },
    { channel: 'chat:sessions:create', args: { projectId: null, inheritProject: false, folderId: null } },
    { channel: 'chat:sessions:create', args: { projectId: 'p', inheritProject: false, folderId: 'f' } },
  ]);
});
