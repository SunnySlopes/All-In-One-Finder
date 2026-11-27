// All-In-One Finder — Tauri host bridge.
//
// Injected before / with page scripts. Provides the same surface as the
// WebView2 bridge (native/host/web/bridge.js):
//   window.aio            — shell APIs
//   window.__AIO_RPC__    — op transport used by src/native.ts
//   window.__AIO_B64__    — base64 decoder for binary payloads
//
// Transport uses window.__TAURI__ (withGlobalTauri) instead of chrome.webview.
(function () {
  var tauri = window.__TAURI__;
  if (!tauri || !tauri.core || !tauri.event) return;

  var invoke = tauri.core.invoke;
  var listen = tauri.event.listen;

  var boot = window.__AIO_BOOT__ || {};
  var nextId = 1;
  var pending = new Map();
  var handlers = { 'show-about': [] };

  var ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function bytesToB64(bytes) {
    var out = '';
    var i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
    }
    if (i + 1 === bytes.length) {
      var a = bytes[i] << 16;
      out += ALPHABET[(a >> 18) & 63] + ALPHABET[(a >> 12) & 63] + '==';
    } else if (i + 2 === bytes.length) {
      var b = (bytes[i] << 16) | (bytes[i + 1] << 8);
      out += ALPHABET[(b >> 18) & 63] + ALPHABET[(b >> 12) & 63] + ALPHABET[(b >> 6) & 63] + '=';
    }
    return out;
  }

  function b64ToBytes(text) {
    var clean = String(text).replace(/[^A-Za-z0-9+/=]/g, '');
    var len = clean.length;
    while (len % 4 !== 0) len++;
    var out = new Uint8Array((len / 4) * 3);
    var o = 0;
    for (var i = 0; i < clean.length; i += 4) {
      var c0 = ALPHABET.indexOf(clean[i]);
      var c1 = ALPHABET.indexOf(clean[i + 1]);
      var c2 = ALPHABET.indexOf(clean[i + 2]);
      var c3 = ALPHABET.indexOf(clean[i + 3]);
      var n = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3);
      if (o < out.length) out[o++] = (n >> 16) & 255;
      if (i + 2 < clean.length && clean[i + 2] !== '=' && o < out.length) out[o++] = (n >> 8) & 255;
      if (i + 3 < clean.length && clean[i + 3] !== '=' && o < out.length) out[o++] = n & 255;
    }
    return out.subarray(0, o);
  }

  var encoder = new TextEncoder();
  var decoder = new TextDecoder();

  function utf8ToB64(text) { return bytesToB64(encoder.encode(String(text))); }
  function b64ToUtf8(text) { return decoder.decode(b64ToBytes(text)); }

  function resolveMessage(message) {
    if (!message || typeof message !== 'object') return;

    if (message.event) {
      var list = handlers[message.event] || [];
      var text = typeof message.textB64 === 'string' ? b64ToUtf8(message.textB64) : undefined;
      for (var i = 0; i < list.length; i++) {
        try { list[i](text); } catch (error) { /* keep other handlers alive */ }
      }
      return;
    }

    var entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (!message.ok) {
      entry.reject(new Error(message.error || 'host-error'));
      return;
    }
    if (typeof message.bin === 'string') entry.resolve(b64ToBytes(message.bin));
    else if (typeof message.b64 === 'string') {
      if (typeof message.pathB64 === 'string') {
        entry.resolve({ text: b64ToUtf8(message.b64), path: b64ToUtf8(message.pathB64) });
      } else {
        entry.resolve(b64ToUtf8(message.b64));
      }
    }
    else entry.resolve(message.result === undefined ? null : message.result);
  }

  function request(method, payload) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending.set(id, { resolve: resolve, reject: reject });
      var body = { id: id, method: method };
      if (payload) for (var key in payload) body[key] = payload[key];
      invoke('aio_call', { request: body }).then(resolveMessage).catch(function (error) {
        pending.delete(id);
        reject(error);
      });
    });
  }

  // Engine responses arrive as raw JSON strings from the sidecar reader thread.
  listen('aio-engine', function (event) {
    var message = event.payload;
    if (typeof message === 'string') {
      try { message = JSON.parse(message); } catch (error) { return; }
    }
    resolveMessage(message);
  });

  listen('aio-host-event', function (event) {
    resolveMessage(event.payload);
  });

  function report(level, message, where) {
    var text = String(message || 'error') + (where ? ' @ ' + where : '');
    try {
      invoke('aio_call', {
        request: { id: 0, method: 'log', text: '[' + level + '] ' + text }
      });
    } catch (error) { /* host gone */ }
  }
  window.addEventListener('error', function (event) {
    report('error', event.message, (event.filename || '') + ':' + (event.lineno || 0));
  });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    report('reject', (reason && (reason.stack || reason.message)) || String(reason), '');
  });

  window.aio = {
    initialLocale: boot.locale === 'zh' || boot.locale === 'en' ? boot.locale : undefined,
    hasSession: !!boot.hasSession,
    setTitle: function (title) {
      invoke('aio_call', {
        request: { id: 0, method: 'set-title', title: title == null ? '' : String(title) }
      });
    },
    setTheme: function (theme) {
      invoke('aio_call', {
        request: { id: 0, method: 'set-theme', theme: theme === 'light' ? 'light' : 'dark' }
      });
    },
    openFile: function (kind) {
      return request('open-file', kind ? { kind: String(kind) } : undefined);
    },
    openFileWithPath: function (kind) {
      var payload = { withPath: true };
      if (kind) payload.kind = String(kind);
      return request('open-file', payload);
    },
    saveFile: function (name, text, kind) {
      var payload = { name: String(name), text: String(text) };
      if (kind) payload.kind = String(kind);
      return request('save-file', payload);
    },
    readSession: function (name) {
      return request('read-session', { name: String(name) });
    },
    writeSession: function (name, text) {
      return request('write-session', { name: String(name), text: String(text) });
    },
    readPath: function (path) {
      return request('read-path', { path: path == null ? '' : String(path) });
    },
    onShowAbout: function (handler) { handlers['show-about'].push(handler); }
  };

  window.__AIO_RPC__ = function (op, args) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending.set(id, { resolve: resolve, reject: reject });
      invoke('engine_op', { request: { id: id, op: op, args: args } }).catch(function (error) {
        pending.delete(id);
        reject(error);
      });
    });
  };
  window.__AIO_B64__ = { decode: b64ToBytes };
})();
