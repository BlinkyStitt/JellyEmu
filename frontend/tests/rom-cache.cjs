const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function fixture() {
  const stores = { files: new Map(), chunks: new Map() };
  const state = { version: 'one', gets: 0, denied: false, failPut: false, progress: null, unknownLength: false, clock: 0, tick: null, messages: [] };
  const bar = { value: null, max: 1, removeAttribute() { this.value = null; } };
  const details = { _text: '', get textContent() { return this._text; }, set textContent(value) { this._text = value; state.messages.push(value); } };
  const transfer = { hidden: false, querySelector: () => bar };
  const status = { textContent: '' };
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const storage = new Map();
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
        state.clock += 1000;
        this.onprogress({ loaded: 2, total: state.unknownLength ? 0 : 4, lengthComputable: !state.unknownLength });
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
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    document: { querySelector: () => bar, getElementById: id => ({ 'je-loader-status': status, 'je-loader-transfer': transfer, 'je-loader-transfer-details': details })[id] || null }, performance: { now: () => state.clock }, setInterval: fn => { state.tick = fn; return 1; }, clearInterval: () => {},
    location: { href: 'https://jellyfin.example/web/', origin: 'https://jellyfin.example' }
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync('../Web/jellyemu.utils.js', 'utf8'), context);
  return { state, bar, details, transfer, storage, start: core => context.JellyEmu.startStartupProgress(core), load: (token, type = 'arraybuffer', url = '/jellyemu/rom/game-1/game.chd', onProgress) => context.JellyEmu.downloadGame(url, { Authorization: token }, type, onProgress), progress: files => context.JellyEmu.gameProgress(files), clear: id => context.JellyEmu.clearRomCache(id) };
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

test('shows measured download progress and retains the completed data bar', async () => {
  const { state, bar, details, transfer, load } = fixture();
  await load('user-a');
  assert.equal(state.progress.value, 2);
  assert.equal(state.progress.max, 4);
  assert.match(state.progress.details, /Downloading 50%\n.* @ .* Mbps\nAbout 1s left/);
  assert.equal(transfer.hidden, false);
  assert.equal(bar.value, 4);
  assert.equal(details.textContent, 'Starting emulator…');
});

test('uses authenticated ROM size when the browser cannot determine download length', async () => {
  const { state, load } = fixture();
  state.unknownLength = true;
  await load('user-a');
  assert.equal(state.progress.value, 2);
  assert.equal(state.progress.max, 4);
  assert.match(state.progress.details, /Downloading 50%/);
});

test('reports cache reads as completed byte work without another download', async () => {
  const { state, bar, details, load } = fixture();
  await load('user-a');
  await load('user-a');
  assert.equal(state.gets, 1);
  assert.equal(bar.value, 4);
  assert.match(details.textContent, /Loading from this device · 100%/);
  assert.doesNotMatch(details.textContent, /Estimating time/);
});

test('estimates startup from the previous successful launch and caps incomplete progress', () => {
  const { state, bar, details, start } = fixture();
  const first = start('pcsx');
  assert.equal(details.textContent, 'Starting emulator…');
  state.clock += 1000;
  state.tick();
  assert.equal(details.textContent, 'Starting emulator…');
  state.clock += 1000;
  first(true);
  const second = start('pcsx');
  state.clock += 1000;
  state.tick();
  assert.equal(bar.value, 50);
  assert.match(details.textContent, /50% estimated · About 1s left/);
  state.clock += 2000;
  state.tick();
  assert.equal(bar.value, 95);
  assert.match(details.textContent, /Taking longer than usual/);
  second(false);
});

test('does not promise a time before transfer speed can be measured', async () => {
  const { state, load } = fixture();
  await load('user-a');
  const initial = state.messages.find(message => message.startsWith('Downloading 0%'));
  assert.ok(initial);
  assert.doesNotMatch(initial, /[Ee]stimating time|left/);
  assert.match(state.progress.details, /About 1s left/);
});

test('ignores invalid saved startup estimates', () => {
  const { storage, details, start } = fixture();
  for (const value of ['Infinity', '-100', 'not-a-number']) {
    storage.set('jellyemu-startup-ms:pcsx', value);
    const finish = start('pcsx');
    assert.equal(details.textContent, 'Starting emulator…');
    finish(false);
  }
});


test('reports aggregate progress and cache hits without another download', async () => {
  const { state, bar, load, progress } = fixture();
  const report = progress([{ key: 'primary', size: 4 }, { key: 'track', size: 4 }]);
  await load('user-a', 'arraybuffer', '/jellyemu/rom/game-1/track.bin', (loaded, total) => report('track', loaded, total));
  assert.equal(bar.max, 4); // cache save has its own phase
  await load('user-a', 'arraybuffer', '/jellyemu/rom/game-1/track.bin', (loaded, total) => report('primary', loaded, total));
  assert.equal(state.gets, 1);
  assert.equal(bar.max, 8);
  assert.equal(bar.value, 8);
});

test('aggregate progress stays indeterminate until every file size is known', () => {
  const { bar, progress } = fixture();
  const report = progress([{ key: 'primary', size: 4 }, { key: 'track', size: 0 }]);
  report('primary', 2, 4);
  assert.equal(bar.value, null);
  report('track', 1, 2);
  assert.equal(bar.max, 6);
  assert.equal(bar.value, 3);
});


test('does not estimate network speed from cached bytes', () => {
  const { state, details, progress } = fixture();
  const report = progress([{ key: 'cached', size: 4 }, { key: 'network', size: 4 }]);
  state.clock = 1000;
  report('cached', 4, 4, true);
  state.clock = 2000;
  report('network', 2, 4);
  assert.match(details.textContent, /Speed unavailable/);
  assert.doesNotMatch(details.textContent, /left|Mbps/);
});
