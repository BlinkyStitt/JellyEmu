const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function fixture() {
  const entries = new Map();
  const storage = new Map();
  const state = { version: 'one', gets: 0, denied: false, failPut: false };
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const cache = {
    async keys() { return [...entries.keys()].map(url => ({ url })); },
    async match(key) { return entries.get(typeof key === 'string' ? key : key.url)?.clone(); },
    async delete(key) { return entries.delete(typeof key === 'string' ? key : key.url); },
    async put(key, value) { if (state.failPut) throw new Error('quota'); entries.set(key, value.clone()); }
  };
  class Xhr {
    open() {}
    setRequestHeader() {}
    send() {
      state.gets++;
      this.status = state.denied ? 403 : 200;
      this.response = this.responseType === 'blob' ? new Blob([bytes]) : bytes.buffer.slice(0);
      this.onload();
    }
  }
  const context = {
    console: { warn() {} }, Blob, Response, URL, TextEncoder, Uint8Array,
    crypto: webcrypto, caches: { open: async () => cache }, XMLHttpRequest: Xhr,
    fetch: async () => new Response(null, { status: state.denied ? 403 : 200, headers: {
      'X-Rom-Version': state.version, 'X-Rom-Size': String(bytes.length)
    }}),
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    document: { getElementById: () => null }, performance, setInterval, clearInterval,
    location: { href: 'https://jellyfin.example/web/', origin: 'https://jellyfin.example' }
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync('../Web/jellyemu.utils.js', 'utf8'), context);
  return { state, load: (token, type = 'arraybuffer') => context.JellyEmu.downloadGame('/rom', { Authorization: token }, type) };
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
