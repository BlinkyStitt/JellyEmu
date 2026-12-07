/**
 * JellyEmu Shared Client Utilities
 * Single source of truth for URL resolution, dynamic Base URL detection,
 * authenticated API requests, and cross-module helper methods.
 */
(function (global) {
    'use strict';

    global.JellyEmu = global.JellyEmu || {};
    var JE = global.JellyEmu;

    function formatGameSize(bytes) {
        if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
        if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
        return Math.ceil(bytes / 1e3) + ' KB';
    }

    function downloadDetails(loaded, total, bytesPerSecond) {
        const percent = Math.floor(100 * Math.min(loaded, total) / total);
        const speed = bytesPerSecond === null ? 'Speed unavailable' : bytesPerSecond > 0 ? (bytesPerSecond * 8 / 1e6).toFixed(1) + ' Mbps' : 'Measuring speed…';
        const seconds = bytesPerSecond > 0 ? Math.ceil((total - loaded) / bytesPerSecond) : null;
        const time = seconds === null ? '' : seconds > 0
            ? 'About ' + (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's' : seconds + 's') + ' left'
            : 'Download complete';
        return 'Downloading ' + percent + '%\n' + formatGameSize(loaded) + ' of ' + formatGameSize(total) + ' @ ' + speed + (time ? '\n' + time : '');
    }

    function byteProgress(bar, details, label, total) {
        const started = performance.now();
        bar?.setAttribute?.('aria-label', label + ' progress');
        return function (loaded) {
            if (!Number.isSafeInteger(total) || total <= 0) return;
            const current = Math.min(loaded, total);
            if (bar) { bar.max = total; bar.value = current; }
            if (!details) return;
            const elapsed = (performance.now() - started) / 1000;
            const remaining = current >= total ? 0 : elapsed >= 0.25 && current > 0 ? Math.ceil((total - current) * elapsed / current) : null;
            const eta = remaining === null ? '' : remaining > 0 ? ' · About ' + (remaining >= 60 ? Math.floor(remaining / 60) + 'm ' + remaining % 60 + 's' : remaining + 's') + ' left' : '';
            details.textContent = label + ' · ' + Math.floor(100 * current / total) + '% · ' + formatGameSize(current) + ' of ' + formatGameSize(total) + eta;
        };
    }

    // Track all game files together. Unknown sizes keep the bar indeterminate.
    JE.gameProgress = function (files) {
        const parts = new Map(files.map(file => [file.key, { loaded: 0, total: file.size > 0 ? file.size : 0 }]));
        const transfer = document.getElementById('je-loader-transfer');
        const bar = transfer?.querySelector('progress');
        const details = document.getElementById('je-loader-transfer-details');
        const started = performance.now();
        let usedCache = false;
        if (transfer) transfer.hidden = false;
        return (key, loaded, total, cached) => {
            usedCache ||= Boolean(cached);
            const part = parts.get(key);
            if (!part) return;
            part.loaded = Math.max(0, loaded);
            if (Number.isSafeInteger(total) && total > 0) part.total = total;
            const all = Array.from(parts.values());
            const current = all.reduce((sum, value) => sum + value.loaded, 0);
            const size = all.every(value => value.total > 0) ? all.reduce((sum, value) => sum + value.total, 0) : 0;
            const seconds = (performance.now() - started) / 1000;
            if (size > 0 && current <= size) {
                if (bar) { bar.max = size; bar.value = current; }
                if (details) details.textContent = downloadDetails(current, size, usedCache ? null : seconds > 0 ? current / seconds : 0);
            } else {
                bar?.removeAttribute('value');
                if (details) details.textContent = formatGameSize(current) + ' downloaded';
            }
        };
    };

    // Estimate emulator startup from successful launches on this device and core.
    // Never predict completion: only the emulator can declare itself ready.
    JE.startStartupProgress = function (core) {
        const bar = document.querySelector('#je-loader-transfer progress');
        const details = document.getElementById('je-loader-transfer-details');
        const key = 'jellyemu-startup-ms:' + String(core || 'unknown');
        const started = performance.now();
        let estimate = 0;
        try {
            const previous = Number(global.localStorage.getItem(key));
            if (Number.isFinite(previous) && previous > 0) estimate = previous;
        } catch (_) {}
        bar?.setAttribute?.('aria-label', estimate > 0 ? 'Estimated emulator startup progress' : 'Emulator startup');
        const show = () => {
            const elapsed = Math.max(0, performance.now() - started);
            if (estimate > 0) {
                const percent = Math.min(95, Math.floor(elapsed / estimate * 100));
                if (bar) { bar.max = 100; bar.value = percent; }
                if (details) {
                    const remaining = Math.ceil((estimate - elapsed) / 1000);
                    details.textContent = remaining > 0 ? 'Starting emulator · ' + percent + '% estimated · About ' + remaining + 's left' : 'Starting emulator · Taking longer than usual…';
                }
            } else {
                if (bar) { bar.max = 100; bar.value = 0; }
                if (details) details.textContent = 'Starting emulator…';
            }
        };
        show();
        const timer = setInterval(show, 250);
        return function (success) {
            clearInterval(timer);
            if (!success) return;
            const elapsed = Math.max(1, performance.now() - started);
            try { global.localStorage.setItem(key, String(estimate > 0 ? Math.round(estimate * 0.6 + elapsed * 0.4) : Math.round(elapsed))); } catch (_) {}
            if (bar) { bar.max = 100; bar.value = 100; }
        };
    };

    // Store a small set of recently played ROMs. The server is checked before
    // every reuse; this cache is not an offline library or an authorization bypass.
    const romCacheName = 'jellyemu-rom-v1';
    const romCacheLimit = 8 * 1000 * 1000 * 1000;

    async function romVersion(url, headers) {
        const check = new URL(url, global.location.href);
        check.searchParams.set('cacheVersion', 'true');
        const response = await fetch(check.href, { method: 'HEAD', headers, cache: 'no-store' });
        if (!response.ok) return null;
        const version = response.headers.get('X-Rom-Version');
        const size = Number(response.headers.get('X-Rom-Size'));
        return version && Number.isSafeInteger(size) && size > 0 ? { version, size } : null;
    }

    async function romCacheKey(url, headers, version) {
        const bytes = new TextEncoder().encode(JSON.stringify([new URL(url, global.location.href).href, headers, version]));
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
        return new URL('/__jellyemu_rom_cache__/' + hash, global.location.origin).href;
    }

    const romChunkSize = 8 * 1024 * 1024;

    function openRomCache() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(romCacheName, 1);
            request.onupgradeneeded = () => {
                request.result.createObjectStore('files', { keyPath: 'key' });
                request.result.createObjectStore('chunks');
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('Game cache is blocked'));
        });
    }

    function romCacheAction(db, stores, mode, action) {
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(stores, mode);
            let request;
            try { request = action(transaction); } catch (error) { transaction.abort(); reject(error); return; }
            transaction.oncomplete = () => resolve(request?.result);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error || new Error('Game cache transaction aborted'));
        });
    }

    async function deleteRom(db, entry) {
        if (entry.storage === 'opfs' && navigator.storage?.getDirectory) {
            const root = await navigator.storage.getDirectory();
            try { await root.removeEntry(entry.key.split('/').pop()); } catch (error) {
                if (error.name !== 'NotFoundError') throw error;
            }
        }
        await romCacheAction(db, ['files', 'chunks'], 'readwrite', transaction => {
            const chunks = transaction.objectStore('chunks');
            for (let i = 0; i < entry.chunks; i++) chunks.delete(entry.key + ':' + i);
            return transaction.objectStore('files').delete(entry.key);
        });
    }

    async function readCachedRom(db, key, metadata, responseType, bar, details) {
        const entry = await romCacheAction(db, ['files'], 'readonly', transaction => transaction.objectStore('files').get(key));
        if (!entry?.complete || entry.size !== metadata.size) return null;
        const report = byteProgress(bar, details, 'Loading from this device', entry.size);
        report(0);
        if (entry.storage === 'opfs') {
            try {
                const root = await navigator.storage.getDirectory();
                const file = await (await root.getFileHandle(key.split('/').pop())).getFile();
                if (file.size !== entry.size) { await deleteRom(db, entry); return null; }
                entry.used = Date.now();
                await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').put(entry));
                if (responseType === 'blob') { report(entry.size); return file; }
                const output = new Uint8Array(entry.size);
                for (let offset = 0; offset < entry.size; offset += romChunkSize) {
                    const part = await file.slice(offset, Math.min(offset + romChunkSize, entry.size)).arrayBuffer();
                    output.set(new Uint8Array(part), offset);
                    report(offset + part.byteLength);
                }
                return output.buffer;
            } catch (error) {
                if (error.name === 'NotFoundError') { await deleteRom(db, entry); return null; }
                throw error;
            }
        }
        const parts = [];
        const output = responseType === 'blob' ? null : new Uint8Array(entry.size);
        let size = 0;
        for (let i = 0; i < entry.chunks; i++) {
            const part = await romCacheAction(db, ['chunks'], 'readonly', transaction => transaction.objectStore('chunks').get(key + ':' + i));
            if (!part) { await deleteRom(db, entry); return null; }
            const bytes = part instanceof Blob ? await part.arrayBuffer() : part;
            if (output) output.set(new Uint8Array(bytes), size);
            else parts.push(bytes);
            size += bytes.byteLength;
            report(size);
        }
        if (size !== entry.size) { await deleteRom(db, entry); return null; }
        entry.used = Date.now();
        await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').put(entry));
        return output ? output.buffer : new Blob(parts, { type: 'application/octet-stream' });
    }

    async function prepareRomCache(db, incomingSize) {
        const entries = await romCacheAction(db, ['files'], 'readonly', transaction => transaction.objectStore('files').getAll());
        let total = entries.reduce((sum, entry) => sum + entry.size, 0);
        let limit = romCacheLimit;
        if (navigator.storage?.estimate) {
            const estimate = await navigator.storage.estimate();
            if (Number.isFinite(estimate.quota) && Number.isFinite(estimate.usage)) {
                limit = Math.min(limit, Math.max(0, estimate.quota - estimate.usage + total));
            }
        }
        if (incomingSize > limit) return false;
        entries.sort((a, b) => (a.used || 0) - (b.used || 0));
        for (const entry of entries) {
            if (entry.complete && total + incomingSize <= limit) continue;
            await deleteRom(db, entry);
            total -= entry.size;
        }
        return true;
    }

    async function writeCachedRom(db, key, game, metadata, bar, details, itemId) {
        if (!await prepareRomCache(db, metadata.size)) return;
        let writer;
        let storage = 'chunks';
        if (game instanceof Blob && navigator.storage?.getDirectory) {
            let root;
            try {
                root = await navigator.storage.getDirectory();
                const handle = await root.getFileHandle(key.split('/').pop(), { create: true });
                if (typeof handle.createWritable === 'function') {
                    writer = await handle.createWritable();
                    storage = 'opfs';
                } else {
                    await root.removeEntry(key.split('/').pop());
                }
            } catch (error) {
                if (root) await root.removeEntry(key.split('/').pop()).catch(() => {});
                console.warn('[JellyEmu] File-backed game cache unavailable:', error);
            }
        }
        // Avoid materializing very large blob caches in memory on browsers
        // without a file-backed store. They can still launch normally.
        if (game instanceof Blob && !writer && metadata.size > 1000 * 1000 * 1000) return;
        const entry = { key, itemId, size: metadata.size, chunks: Math.ceil(metadata.size / romChunkSize), used: Date.now(), complete: false, storage };
        const report = byteProgress(bar, details, 'Saving on this device', entry.size);
        report(0);
        try {
            await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').put(entry));
            for (let i = 0; i < entry.chunks; i++) {
                const start = i * romChunkSize;
                let part = game.slice(start, Math.min(start + romChunkSize, entry.size));
                if (writer) await writer.write(part);
                else {
                    if (part instanceof Blob) part = await part.arrayBuffer();
                    await romCacheAction(db, ['chunks'], 'readwrite', transaction => transaction.objectStore('chunks').put(part, key + ':' + i));
                }
                report(Math.min((i + 1) * romChunkSize, entry.size));
            }
            if (writer) await writer.close();
            entry.complete = true;
            await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').put(entry));
        } catch (error) {
            if (writer) await writer.abort().catch(() => {});
            await deleteRom(db, entry).catch(() => {});
            throw error;
        }
    }

    // Large PS2 blobs can exceed a browser's XHR buffer limit. Stream them
    // into a file-backed cache so neither download nor reuse needs a 3 GB array.
    async function streamLargeRom(db, key, metadata, url, headers, bar, details, onProgress) {
        if (!navigator.storage?.getDirectory) return null;
        let root, writer, reader, idleTimer;
        const filename = key.split('/').pop();
        try {
            root = await navigator.storage.getDirectory();
            const handle = await root.getFileHandle(filename, { create: true });
            if (typeof handle.createWritable !== 'function') { await root.removeEntry(filename); return null; }
            writer = await handle.createWritable();
            if (!await prepareRomCache(db, metadata.size)) {
                await writer.abort(); writer = null;
                await root.removeEntry(filename);
                return null;
            }
            const itemId = new URL(url, global.location.href).pathname.match(/\/jellyemu\/rom\/([^/]+)/)?.[1] || '';
            const entry = { key, itemId, size: metadata.size, chunks: 0, used: Date.now(), complete: false, storage: 'opfs' };
            await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').put(entry));
            let lastProgress = performance.now();
            idleTimer = setInterval(() => {
                if (details && performance.now() - lastProgress >= 8000) details.textContent = 'Waiting for data…';
            }, 1000);
            const response = await fetch(url, { headers, cache: 'no-store' });
            if (!response.ok || !response.body) throw new Error('Game download failed (HTTP ' + response.status + ').');
            reader = response.body.getReader();
            let loaded = 0, sampleBytes = 0, sampleTime = performance.now(), rate = 0;
            let buffer = new Uint8Array(romChunkSize), buffered = 0;
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                lastProgress = performance.now();
                let offset = 0;
                while (offset < value.length) {
                    const count = Math.min(buffer.length - buffered, value.length - offset);
                    buffer.set(value.subarray(offset, offset + count), buffered);
                    buffered += count; offset += count; loaded += count;
                    if (buffered === buffer.length) { await writer.write(buffer); buffer = new Uint8Array(romChunkSize); buffered = 0; }
                }
                const now = performance.now(), seconds = (now - sampleTime) / 1000;
                if (seconds >= 1) { rate = (loaded - sampleBytes) / seconds; sampleBytes = loaded; sampleTime = now; }
                if (onProgress) onProgress(loaded, metadata.size);
                else {
                    if (bar) { bar.max = metadata.size; bar.value = loaded; }
                    if (details) details.textContent = downloadDetails(loaded, metadata.size, rate);
                }
            }
            if (buffered) await writer.write(buffer.subarray(0, buffered));
            await writer.close(); writer = null;
            const latest = await romVersion(url, headers);
            if (loaded !== metadata.size || latest?.version !== metadata.version || latest.size !== metadata.size) throw new Error('Game changed during download.');
            entry.complete = true;
            await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').put(entry));
            return await handle.getFile();
        } catch (error) {
            if (reader) await reader.cancel().catch(() => {});
            if (writer) await writer.abort().catch(() => {});
            if (root) await root.removeEntry(filename).catch(() => {});
            await romCacheAction(db, ['files'], 'readwrite', transaction => transaction.objectStore('files').delete(key)).catch(() => {});
            console.warn('[JellyEmu] File-backed streaming unavailable:', error);
            return null;
        } finally {
            if (idleTimer) clearInterval(idleTimer);
        }
    }

    JE.clearRomCache = async function (itemId) {
        if (!global.indexedDB) return;
        const db = await openRomCache();
        try {
            const entries = await romCacheAction(db, ['files'], 'readonly', transaction => transaction.objectStore('files').getAll());
            for (const entry of entries) {
                if (!itemId || entry.itemId === itemId) await deleteRom(db, entry);
            }
        } finally {
            db.close();
        }
    };

    JE.downloadGame = async function (url, headers, responseType, onProgress) {
        const transfer = document.getElementById('je-loader-transfer');
        const bar = transfer?.querySelector('progress');
        const details = document.getElementById('je-loader-transfer-details');
        let cache, cacheKey, metadata;
        try {
            if (global.indexedDB && global.crypto?.subtle) {
                metadata = await romVersion(url, headers);
                if (metadata && metadata.size <= romCacheLimit) {
                    cacheKey = await romCacheKey(url, headers, metadata.version);
                    cache = await openRomCache();
                    const cached = await readCachedRom(cache, cacheKey, metadata, responseType, bar, details);
                    if (cached) {
                        onProgress?.(metadata.size, metadata.size, true);
                        cache.close();
                        return cached;
                    }
                }
            }
        } catch (error) {
            console.warn('[JellyEmu] Game cache unavailable:', error);
            cache?.close();
            cache = null;
        }
        if (transfer) transfer.hidden = false;
        if (metadata?.size) {
            if (bar) { bar.max = metadata.size; bar.value = 0; }
            if (details) details.textContent = downloadDetails(0, metadata.size, 0);
        }
        else if (details) details.textContent = 'Waiting for game size…';

        if (responseType === 'blob' && cache && cacheKey && metadata?.size > 1000 * 1000 * 1000) {
            const file = await streamLargeRom(cache, cacheKey, metadata, url, headers, bar, details, onProgress);
            if (file) {
                cache.close();
                if (details) details.textContent = 'Starting emulator…';
                return file;
            }
        }

        let lastProgress = performance.now();
        const downloadStarted = lastProgress;
        let sampleTime = lastProgress;
        let sampleBytes = 0;
        let bytesPerSecond = 0;
        const idleTimer = setInterval(() => {
            if (details && performance.now() - lastProgress >= 8000) {
                details.textContent = 'Waiting for data…';
                bytesPerSecond = 0;
            }
        }, 1000);

        try {
            const game = await new Promise((resolve, reject) => {
                const request = new XMLHttpRequest();
                request.open('GET', url);
                request.responseType = responseType;
                for (const [name, value] of Object.entries(headers)) {
                    request.setRequestHeader(name, value);
                }

                request.onprogress = ({ loaded, total, lengthComputable }) => {
                    if (loaded <= sampleBytes) return;
                    lastProgress = performance.now();
                    const elapsed = (lastProgress - sampleTime) / 1000;
                    if (elapsed < 1 && sampleBytes !== 0) return;
                    if (elapsed >= 1 && sampleBytes > 0 && elapsed < 8) {
                        bytesPerSecond = (loaded - sampleBytes) / elapsed;
                    }
                    sampleTime = lastProgress;
                    sampleBytes = loaded;

                    if (bytesPerSecond <= 0 && lastProgress - downloadStarted >= 250) bytesPerSecond = loaded / ((lastProgress - downloadStarted) / 1000);
                    const rate = bytesPerSecond > 0
                        ? ' · ' + (bytesPerSecond * 8 / 1e6).toFixed(1) + ' Mbps'
                        : '';

                    total = lengthComputable && total > 0 ? total : metadata?.size || 0;
                    if (onProgress) { onProgress(loaded, total); return; }
                    if (total <= 0 || loaded > total) {
                        bar?.removeAttribute('value');
                        if (details) details.textContent = formatGameSize(loaded) + ' downloaded' + rate;
                        return;
                    }

                    if (bar) {
                        bar.max = total;
                        bar.value = loaded;
                    }
                    if (details) details.textContent = downloadDetails(loaded, total, bytesPerSecond);
                };

                request.onload = () => {
                    if (request.status < 200 || request.status >= 300 || request.response === null) {
                        reject(new Error('Game download failed (HTTP ' + request.status + ').'));
                        return;
                    }
                    const size = request.response instanceof Blob ? request.response.size : request.response.byteLength;
                    onProgress?.(size, metadata?.size || size);
                    resolve(request.response);
                };
                request.onerror = () => reject(new Error('Connection lost while downloading the game.'));
                request.onabort = () => reject(new Error('Game download cancelled.'));
                request.send();
            });
            if (cache && cacheKey && metadata) {
                try {
                    const latest = await romVersion(url, headers);
                    if (latest?.version === metadata.version && latest.size === metadata.size) {
                        const size = game instanceof Blob ? game.size : game.byteLength;
                        if (size === metadata.size) {
                            if (bar) { bar.max = size; bar.value = 0; }
                            if (details) details.textContent = 'Saving on this device…';
                            const itemId = new URL(url, global.location.href).pathname.match(/\/jellyemu\/rom\/([^/]+)/)?.[1] || '';
                            await writeCachedRom(cache, cacheKey, game, metadata, bar, details, itemId);
                        }
                    }
                } catch (error) {
                    console.warn('[JellyEmu] Could not save game cache:', error);
                }
            }
            return game;
        } finally {
            cache?.close();
            clearInterval(idleTimer);
            if (details) details.textContent = 'Starting emulator…';
        }
    };

    /**
     * Safely wraps navigator.wakeLock.request to prevent uncaught NotAllowedError exceptions
     * (e.g. "The requesting page is not visible at PlatformEmscriptenDoSetWakeLock")
     * from crashing Emscripten / WebAssembly runtimes or freezing the player UI.
     */
    try {
        if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
            var _origWakeLockRequest = navigator.wakeLock.request.bind(navigator.wakeLock);
            var _createDummySentinel = function (type) {
                var target = typeof EventTarget !== 'undefined' ? new EventTarget() : {};
                var sentinel = Object.assign(target, {
                    released: false,
                    type: type || 'screen',
                    onrelease: null,
                    release: function () {
                        sentinel.released = true;
                        if (typeof sentinel.dispatchEvent === 'function') {
                            try { sentinel.dispatchEvent(new Event('release')); } catch (e) { }
                        }
                        if (typeof sentinel.onrelease === 'function') {
                            try { sentinel.onrelease(new Event('release')); } catch (e) { }
                        }
                        return Promise.resolve();
                    }
                });
                return sentinel;
            };

            navigator.wakeLock.request = async function (type) {
                if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
                    return _createDummySentinel(type);
                }
                try {
                    return await _origWakeLockRequest(type);
                } catch (err) {
                    console.warn('[JellyEmu] Screen WakeLock request suppressed:', err && err.message ? err.message : err);
                    return _createDummySentinel(type);
                }
            };
        }

        if (typeof global.addEventListener === 'function') {
            global.addEventListener('unhandledrejection', function (ev) {
                if (ev && ev.reason && (
                    ev.reason.name === 'NotAllowedError' ||
                    (typeof ev.reason.message === 'string' && ev.reason.message.toLowerCase().indexOf('wakelock') !== -1)
                )) {
                    ev.preventDefault();
                    console.warn('[JellyEmu] Caught unhandled WakeLock rejection:', ev.reason);
                }
            });
        }
    } catch (e) {
        // Ignore initialization errors
    }

    /**
     * Resolves the active base URL (e.g. "/jellyfin" or "") from any available runtime source.
     * @returns {string}
     */
    JE.getBaseUrl = function () {
        if (typeof JE.baseUrl === 'string' && JE.baseUrl !== '') {
            return JE.baseUrl;
        }

        var base = '';
        if (typeof global.ApiClient !== 'undefined') {
            if (typeof global.ApiClient.baseUrl === 'function') {
                base = global.ApiClient.baseUrl() || '';
            } else if (typeof global.ApiClient.serverAddress === 'function') {
                try {
                    var s = global.ApiClient.serverAddress();
                    if (s) {
                        base = (new URL(s, global.location.origin)).pathname;
                    }
                } catch (e) { }
            } else if (global.ApiClient._serverAddress) {
                try {
                    base = (new URL(global.ApiClient._serverAddress, global.location.origin)).pathname;
                } catch (e) { }
            }
        }

        if (!base && global.location && global.location.pathname) {
            var idx = global.location.pathname.indexOf('/web');
            if (idx > 0) {
                base = global.location.pathname.substring(0, idx);
            } else {
                var emuIdx = global.location.pathname.indexOf('/jellyemu');
                if (emuIdx > 0) {
                    base = global.location.pathname.substring(0, emuIdx);
                }
            }
        }

        if (!base && global.JellyEmuConfig && global.JellyEmuConfig.baseUrl) {
            base = global.JellyEmuConfig.baseUrl;
        }

        JE.baseUrl = (base || '').replace(/\/+$/, '');
        return JE.baseUrl;
    };

    /**
     * Retrieves the Jellyfin authentication token from runtime ApiClient, parent ApiClient, or localStorage.
     * @param {string} [userId]
     * @returns {string}
     */
    JE.getAuthToken = function (userId) {
        if (global._jellyToken) return global._jellyToken;
        if (global.JellyEmuConfig && global.JellyEmuConfig.token) return global.JellyEmuConfig.token;
        if (global.JELLYEMU_CONFIG && global.JELLYEMU_CONFIG.token) return global.JELLYEMU_CONFIG.token;

        try {
            if (global.parent && global.parent !== global && global.parent.ApiClient && typeof global.parent.ApiClient.accessToken === 'function') {
                var pt = global.parent.ApiClient.accessToken();
                if (pt) return pt;
            }
        } catch (e) { }

        try {
            if (global.ApiClient && typeof global.ApiClient.accessToken === 'function') {
                var t = global.ApiClient.accessToken();
                if (t) return t;
            }
        } catch (e) { }

        try {
            var creds = JSON.parse(global.localStorage.getItem('jellyfin_credentials') || '{}');
            var servers = creds.Servers || [];
            if (userId) {
                var normUserId = String(userId).replace(/-/g, '').toLowerCase();
                var matched = servers.find(function (s) {
                    return s.UserId && String(s.UserId).replace(/-/g, '').toLowerCase() === normUserId;
                });
                if (matched && matched.AccessToken) return matched.AccessToken;
            }
            var firstValid = servers.find(function (s) { return s.AccessToken; });
            if (firstValid && firstValid.AccessToken) return firstValid.AccessToken;
        } catch (e) { }

        return '';
    };

    /**
     * Appends the auth token as an ApiKey query param, for loaders that cannot send headers
     * (EmulatorJS, the PICO-8 runtime).
     * @param {string} url
     * @param {string} [token]
     * @returns {string}
     */
    JE.withApiKey = function (url, token) {
        var t = token || JE.getAuthToken();
        if (!url || !t) return url;
        return url + (url.indexOf('?') === -1 ? '?' : '&') + 'ApiKey=' + encodeURIComponent(t);
    };

    /**
     * Constructs authorization headers for Jellyfin API endpoints.
     * @param {string} [token]
     * @param {Object} [customHeaders]
     * @returns {Object}
     */
    JE.getAuthHeaders = function (token, customHeaders) {
        var t = token || JE.getAuthToken();
        var h = Object.assign({}, customHeaders || {});
        if (t) {
            h['Authorization'] = 'MediaBrowser Token="' + t + '"';
            h['X-MediaBrowser-Token'] = t;
            h['X-Emby-Token'] = t;
            h['X-Emby-Authorization'] = 'MediaBrowser Client="JellyEmu", Device="Browser", DeviceId="jellyemu", Version="1.0", Token="' + t + '"';
        }
        return h;
    };

    /**
     * Constructs a fully-qualified or base-prefixed URL for any backend endpoint.
     * @param {string} endpoint - The relative endpoint path (e.g. "/jellyemu/rom/123" or "jellyemu/systems")
     * @returns {string}
     */
    JE.getUrl = function (endpoint) {
        if (!endpoint) return JE.getBaseUrl();
        if (/^https?:\/\//i.test(endpoint)) return endpoint;

        var clean = endpoint.replace(/^\//, '');

        if (typeof global.ApiClient !== 'undefined' && typeof global.ApiClient.getUrl === 'function') {
            return global.ApiClient.getUrl(clean);
        }

        var b = JE.getBaseUrl();
        return (b ? b : '') + '/' + clean;
    };

    /**
     * Executes an authenticated fetch request to a JellyEmu or Jellyfin endpoint with automatic Base URL prefixing.
     * @param {string} endpoint
     * @param {RequestInit} [options]
     * @returns {Promise<Response>}
     */
    JE.fetch = function (endpoint, options) {
        var opts = Object.assign({}, options || {});
        var token = JE.getAuthToken();
        if (token) {
            opts.headers = JE.getAuthHeaders(token, opts.headers);
        }
        return fetch(JE.getUrl(endpoint), opts);
    };

    /**
     * Fetches JSON from an endpoint with automatic Base URL and auth headers.
     * @param {string} endpoint
     * @param {RequestInit} [options]
     * @returns {Promise<any|null>}
     */
    JE.json = async function (endpoint, options) {
        try {
            var res = await JE.fetch(endpoint, options);
            if (!res.ok) return null;
            return await res.json();
        } catch (err) {
            console.warn('[JellyEmu] JSON fetch failed for ' + endpoint, err);
            return null;
        }
    };

    /**
     * Displays a lightweight toast notification on the active screen.
     * @param {string} message
     * @param {number|string} [durationOrType=2500]
     */
    JE.toast = function (message, durationOrType) {
        if (!global.document || !global.document.body) return;
        var duration = typeof durationOrType === 'number' ? durationOrType : 2500;
        var variant = typeof durationOrType === 'string' ? durationOrType : 'default';
        try {
            global.dispatchEvent(new CustomEvent('jellyemu:notify', {
                detail: { message: message, duration: duration, variant: variant, icon: 'info' }
            }));
        } catch (_) {}
        var toast = global.document.createElement('div');
        toast.className = 'je-toast' + (typeof durationOrType === 'string' ? ' je-toast-' + durationOrType : '');
        toast.textContent = message;
        global.document.body.appendChild(toast);

        setTimeout(function () {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(-50%) translateY(10px)';
            setTimeout(function () {
                if (toast.parentNode) toast.remove();
            }, 300);
        }, duration);
    };

    /**
     * Uploads a screenshot to the Jellyfin screenshot library or falls back to local download.
     * @param {string} itemId
     * @param {string|Blob} dataUrlOrBlob
     * @param {Object} [options]
     * @param {boolean} [options.toLibrary=true]
     * @param {string} [options.gameName='screenshot']
     * @returns {Promise<boolean>}
     */
    JE.uploadScreenshot = async function (itemId, dataUrlOrBlob, options) {
        var opts = options || {};
        var toLibrary = opts.toLibrary !== false;
        var gameName = (opts.gameName || 'screenshot').replace(/[^a-z0-9]/gi, '_');

        if (toLibrary && itemId) {
            try {
                var res;
                if (typeof dataUrlOrBlob === 'string' && dataUrlOrBlob.startsWith('data:')) {
                    res = await JE.fetch('/jellyemu/screenshot/' + itemId, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ dataUrl: dataUrlOrBlob })
                    });
                } else {
                    var blob = dataUrlOrBlob;
                    if (typeof dataUrlOrBlob === 'string') {
                        var bRes = await fetch(dataUrlOrBlob);
                        blob = await bRes.blob();
                    }
                    var formData = new FormData();
                    formData.append('file', blob, itemId + '_' + Date.now() + '.png');
                    res = await JE.fetch('/jellyemu/screenshot/' + itemId, {
                        method: 'POST',
                        body: formData
                    });
                }

                if (res && res.ok) {
                    JE.toast('Screenshot saved to Jellyfin library');
                    return true;
                }
            } catch (err) {
                console.warn('[JellyEmu] Screenshot library upload failed:', err);
            }
        }

        // Local browser download fallback
        try {
            var a = global.document.createElement('a');
            a.href = typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : URL.createObjectURL(dataUrlOrBlob);
            a.download = gameName + '_' + Date.now() + '.png';
            global.document.body.appendChild(a);
            a.click();
            a.remove();
            JE.toast('Screenshot downloaded');
            return true;
        } catch (err) {
            console.error('[JellyEmu] Screenshot download failed:', err);
            JE.toast('Screenshot capture failed');
            return false;
        }
    };

    /**
     * Formats an ISO date string into a user-friendly localized date string.
     * @param {string} iso
     * @returns {string}
     */
    JE.formatDate = function (iso) {
        if (!iso) return '';
        try {
            var d = new Date(iso);
            return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
                   ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        } catch (e) {
            return String(iso);
        }
    };

    /**
     * Formats a byte count into a human-readable string (e.g. "2.4 MB").
     * @param {number} bytes
     * @returns {string}
     */
    JE.formatBytes = function (bytes) {
        if (!bytes || bytes === 0) return '0 B';
        var k = 1024;
        var sizes = ['B', 'KB', 'MB', 'GB'];
        var i = Math.floor(Math.log(bytes) / Math.log(k));
        return (bytes / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i];
    };

    /**
     * Opens a popup/modal element by ID.
     * @param {string} popupId
     */
    JE.openModal = function (popupId) {
        var el = global.document.getElementById(popupId);
        if (el) el.classList.add('je-active');
    };

    /**
     * Closes a popup/modal element by ID.
     * @param {string} popupId
     */
    JE.closeModal = function (popupId) {
        var el = global.document.getElementById(popupId);
        if (el) el.classList.remove('je-active');
    };

    /**
     * Binds backdrop click listeners on .je-popup elements.
     */
    JE.initModals = function () {
        if (!global.document) return;
        global.document.querySelectorAll('.je-popup').forEach(function (popup) {
            popup.addEventListener('click', function (e) {
                if (e.target === popup) {
                    popup.classList.remove('je-active');
                }
            });
        });
    };

})(typeof window !== 'undefined' ? window : this);

