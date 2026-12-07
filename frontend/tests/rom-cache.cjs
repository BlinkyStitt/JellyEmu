const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function fixture() {
  const stores = { files: new Map(), chunks: new Map() };
  const state = { version: 'one', gets: 0, denied: false, failPut: false, progress: null };
  const bar = { value: null, max: 1, removeAttribute() { this.value = null; } };
  const details = { textContent: '' };
  const transfer = { hidden: false, querySelector: () => bar };
  const status = { textContent: '' };
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const database = {
    createObjectStore() {}, close() {},
    transaction() {
      const tx = { abort() {}, objectStore(name) {
        const map = stores[name];
        function request(action) {
          const request = {};
          queueMicrotask(() => {
            try { request.result = action(); tx.oncomplete(); }
            catch (error) { tx.error = error; tx.onerror(); }
          });
          return request;
        }
        return {
          get: key => request(() => map.get(key)),
          getAll: () => request(() => [...map.values()]),
          delete: key => request(() => map.delete(key)),
          put: (value, key) => request(() => {
            if (state.failPut) throw new Error('quota');
            map.set(key ?? value.key, value);
            return key ?? value.key;
          })
        };
      }};
      return tx;
    }
  };
  const indexedDB = { open() {
    const request = { result: database };
    queueMicrotask(() => { request.onupgradeneeded(); request.onsuccess(); });
    return request;
  }};
  class Xhr {
    open() {}
    setRequestHeader() {}
    send() {
      state.gets++;
      this.status = state.denied ? 403 : 200;
      if (!state.denied) {
        this.onprogress({ loaded: 2, total: 4, lengthComputable: true });
        state.progress = { value: bar.value, max: bar.max, details: details.textContent };
      }
      this.response = this.responseType === 'blob' ? new Blob([bytes]) : bytes.buffer.slice(0);
      this.onload();
    }
  }
  const context = {
    console: { warn() {} }, Blob, Response, URL, TextEncoder, Uint8Array,
    crypto: webcrypto, indexedDB, navigator: {}, XMLHttpRequest: Xhr,
    fetch: async () => new Response(null, { status: state.denied ? 403 : 200, headers: {
      'X-Rom-Version': state.version, 'X-Rom-Size': String(bytes.length)
    }}),
    document: { getElementById: id => ({ 'je-loader-status': status, 'je-loader-transfer': transfer, 'je-loader-transfer-details': details })[id] || null }, performance, setInterval, clearInterval,
    location: { href: 'https://jellyfin.example/web/', origin: 'https://jellyfin.example' }
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync('../Web/jellyemu.utils.js', 'utf8'), context);
  return { state, bar, details, transfer, load: (token, type = 'arraybuffer', url = '/jellyemu/rom/game-1/game.chd') => context.JellyEmu.downloadGame(url, { Authorization: token }, type), clear: id => context.JellyEmu.clearRomCache(id) };
}

test('reuses a verified ROM while isolating users and invalidating changed files', async () => {
  const { state, load } = fixture();
  assert.equal((await load('user-a')).byteLength, 4);
  assert.equal((await load('user-a')).byteLength, 4);
  assert.equal(state.gets, 1);
  assert.equal((await load('user-b', 'blob')).size, 4);
  assert.equal(state.gets, 2);
  state.version = 'two';
  await load('user-a');
  assert.equal(state.gets, 3);
  state.denied = true;
  await assert.rejects(load('user-a'));
});

test('continues launching if storage rejects a cache write', async () => {
  const { state, load } = fixture();
  state.failPut = true;
  assert.equal((await load('user-a')).byteLength, 4);
  assert.equal((await load('user-a')).byteLength, 4);
  assert.equal(state.gets, 2);
});


test('delete cached ROM removes the selected game', async () => {
  const { state, load, clear } = fixture();
  await load('user-a');
  await clear('another-game');
  await load('user-a');
  assert.equal(state.gets, 1);
  await clear('game-1');
  await load('user-a');
  assert.equal(state.gets, 2);
});

test('caches each file in a multi-file game and clears them together', async () => {
  const { state, load, clear } = fixture();
  const cue = '/jellyemu/rom/game-1/file/game.cue';
  const track = '/jellyemu/rom/game-1/file/track.bin';
  await load('user-a', 'arraybuffer', cue);
  await load('user-a', 'arraybuffer', track);
  await load('user-a', 'arraybuffer', cue);
  await load('user-a', 'arraybuffer', track);
  assert.equal(state.gets, 2);
  await clear('game-1');
  await load('user-a', 'arraybuffer', cue);
  await load('user-a', 'arraybuffer', track);
  assert.equal(state.gets, 4);
});

test('shows measured download progress and keeps a visible indeterminate bar for startup', async () => {
  const { state, bar, details, transfer, load } = fixture();
  await load('user-a');
  assert.deepEqual(state.progress, { value: 2, max: 4, details: '50% · 1 KB of 1 KB' });
  assert.equal(transfer.hidden, false);
  assert.equal(bar.value, null);
  assert.equal(details.textContent, 'Starting emulator…');
});
