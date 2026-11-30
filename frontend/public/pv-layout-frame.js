// Anfitrião da ferramenta Solcor PV Layout (Layout FV). Ficheiro ESTÁTICO
// (frontend/public -> /pv-layout-frame.js), carregado por
// /pv-layout-frame.html dentro de um <iframe sandbox="allow-scripts
// allow-popups allow-popups-to-escape-sandbox"> SEM allow-same-origin.
//
// A ferramenta é um HTML autónomo (privado, vindo de /api/pv-layout-tool) que
// guardava tudo no browser: localStorage (preferências e estado aberto) e
// IndexedDB "solcor-fv-projetos" (biblioteca de layouts). Aqui:
//  - origem opaca: não vê os tokens MSAL, cookies nem o DOM da aplicação;
//  - nginx serve esta página com CSP própria (docker/security-csp-pvlayout.conf):
//    sem rede (connect-src 'none'); scripts inline e eval só aqui, porque a
//    ferramenta é um único HTML com scripts embutidos;
//  - localStorage e indexedDB são substituídos por versões em memória,
//    carregadas com os dados da obra e cujas alterações vão por mensagem para
//    a página, que as grava na API (só se a pessoa pode editar a obra);
//  - os ficheiros exportados saem pela mensagem `download` (a ferramenta usa
//    window.claude.use("downloads") quando existe) e é a página que descarrega;
//  - o assistente com IA da ferramenta (só funciona no claude.ai) fica escondido.
//
// Mensagens:
//   frame -> página  {source, type:"ready"}
//                    {source, type:"storage", storage}
//                    {source, type:"record-put", record}
//                    {source, type:"record-delete", id}
//                    {source, type:"download", filename, data}
//                    {source, type:"fatal", message}
//   página -> frame  {source, type:"init", html, storage, records, readOnly}
(function () {
  "use strict";
  var SOURCE = "op-pm-pv-layout";
  var LIB_DB = "solcor-fv-projetos";
  var MAX_HTML_CHARS = 9 * 1024 * 1024;
  var parentWindow = window.parent && window.parent !== window ? window.parent : null;
  if (!parentWindow) return;

  function post(message) {
    message.source = SOURCE;
    parentWindow.postMessage(message, "*"); // origem opaca: só "*" é possível
  }

  function define(name, value) {
    try {
      Object.defineProperty(window, name, { value: value, writable: false, configurable: false });
    } catch (ignored) {
      // Não redefinível: a CSP (connect-src 'none') continua a ser a barreira.
    }
  }

  // Defesa em profundidade: sem rede, além da CSP.
  ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "RTCPeerConnection",
    "BroadcastChannel", "SharedWorker", "caches", "sessionStorage"].forEach(function (name) {
    define(name, undefined);
  });
  try { navigator.sendBeacon = function () { return false; }; } catch (ignored) { /* sem efeito */ }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  // ------------------------------------------------------------ localStorage
  function installStorage(initial) {
    var data = Object.create(null);
    Object.keys(initial || {}).forEach(function (k) {
      if (typeof initial[k] === "string") data[k] = initial[k];
    });
    if (!("solcor-fv-lang" in data)) data["solcor-fv-lang"] = "pt";
    var timer = null;
    function changed() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        var snapshot = {};
        Object.keys(data).forEach(function (k) {
          if (k.indexOf("solcor-fv-") === 0) snapshot[k] = data[k];
        });
        post({ type: "storage", storage: snapshot });
      }, 800);
    }
    var storage = {
      getItem: function (k) { k = String(k); return k in data ? data[k] : null; },
      setItem: function (k, v) { data[String(k)] = String(v); changed(); },
      removeItem: function (k) { k = String(k); if (k in data) { delete data[k]; changed(); } },
      clear: function () { data = Object.create(null); changed(); },
      key: function (i) { return Object.keys(data)[i] || null; },
    };
    Object.defineProperty(storage, "length", { get: function () { return Object.keys(data).length; } });
    define("localStorage", storage);
  }

  // ------------------------------------------------------------ indexedDB
  // Só o necessário para a biblioteca da ferramenta: open, objectStore,
  // get/put/delete/getAll, com callbacks assíncronos como no IndexedDB real.
  function installIndexedDB(records) {
    function IDBRequest() {
      this.result = undefined;
      this.error = null;
      this.onsuccess = null;
      this.onerror = null;
      this.onupgradeneeded = null;
    }
    define("IDBRequest", IDBRequest);
    var databases = Object.create(null);

    function later(fn) { setTimeout(fn, 0); }

    function succeed(req, result) {
      req.result = result;
      later(function () { if (typeof req.onsuccess === "function") req.onsuccess({ target: req }); });
      return req;
    }

    function makeDb(name) {
      var stores = Object.create(null);
      if (name === LIB_DB) {
        stores.p = new Map();
        (records || []).forEach(function (rec) {
          if (rec && typeof rec.id === "string") stores.p.set(rec.id, clone(rec));
        });
      }
      var persisted = name === LIB_DB;
      var db = {
        name: name,
        version: 1,
        objectStoreNames: { contains: function (s) { return s in stores; } },
        createObjectStore: function (s) { if (!(s in stores)) stores[s] = new Map(); return {}; },
        close: function () {},
        transaction: function (storeName) {
          var map = stores[storeName] || (stores[storeName] = new Map());
          var tx = { oncomplete: null, onerror: null, onabort: null };
          var store = {
            get: function (id) { return succeed(new IDBRequest(), clone(map.get(id))); },
            getAll: function () {
              return succeed(new IDBRequest(), Array.from(map.values()).map(clone));
            },
            put: function (rec) {
              var copy = clone(rec);
              map.set(copy.id, copy);
              if (persisted && storeName === "p") post({ type: "record-put", record: copy });
              return succeed(new IDBRequest(), copy.id);
            },
            delete: function (id) {
              var had = map.delete(id);
              if (had && persisted && storeName === "p") post({ type: "record-delete", id: id });
              return succeed(new IDBRequest(), undefined);
            },
          };
          tx.objectStore = function () { return store; };
          later(function () { later(function () { if (typeof tx.oncomplete === "function") tx.oncomplete(); }); });
          return tx;
        },
      };
      return db;
    }

    define("indexedDB", {
      open: function (name) {
        var req = new IDBRequest();
        later(function () {
          var fresh = !(name in databases);
          if (fresh) databases[name] = makeDb(name);
          req.result = databases[name];
          if (fresh && typeof req.onupgradeneeded === "function") req.onupgradeneeded({ target: req });
          if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
        });
        return req;
      },
      deleteDatabase: function (name) { delete databases[name]; return succeed(new IDBRequest(), undefined); },
    });
  }

  // ------------------------------------------------------------ downloads
  function installDownloads() {
    var downloads = {
      save: function (opts) {
        var filename = opts && typeof opts.filename === "string" ? opts.filename : "layout";
        var data = opts ? opts.data : "";
        post({ type: "download", filename: filename, data: data });
        return Promise.resolve();
      },
    };
    define("claude", {
      use: function (capability) {
        if (capability === "downloads") return Promise.resolve(downloads);
        return Promise.reject(Object.assign(new Error("indisponível"), { code: "unavailable" }));
      },
    });
  }

  // ------------------------------------------------------------ arranque
  function render(html, readOnly) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    document.documentElement.lang = "pt-PT";
    var head = document.head;
    Array.prototype.slice.call(doc.head.childNodes).forEach(function (node) {
      if (node.nodeName === "SCRIPT" || node.nodeName === "TITLE" || node.nodeName === "BASE") return;
      head.appendChild(document.importNode(node, true));
    });
    var extra = document.createElement("style");
    // O assistente com IA e as extensões só funcionam no claude.ai.
    extra.textContent = "#bAI,#aiPanel{display:none!important}";
    head.appendChild(extra);

    var body = document.body;
    while (body.firstChild) body.removeChild(body.firstChild);
    var scripts = [];
    Array.prototype.slice.call(doc.body.childNodes).forEach(function (node) {
      var copy = document.importNode(node, true);
      body.appendChild(copy);
    });
    Array.prototype.slice.call(body.querySelectorAll("script")).forEach(function (old) {
      var type = (old.getAttribute("type") || "").trim().toLowerCase();
      if (type && type !== "text/javascript" && type !== "module") return; // dados (text/plain, octet-stream)
      scripts.push(old);
    });
    scripts.forEach(function (old) {
      var s = document.createElement("script");
      s.textContent = old.textContent;
      old.parentNode.replaceChild(s, old);
    });
    if (readOnly) document.documentElement.dataset.oppmReadOnly = "1";
  }

  var started = false;
  window.addEventListener("message", function (event) {
    if (event.source !== parentWindow || started) return;
    var msg = event.data;
    if (!msg || msg.source !== SOURCE || msg.type !== "init") return;
    if (typeof msg.html !== "string" || msg.html.length > MAX_HTML_CHARS) {
      post({ type: "fatal", message: "Ferramenta inválida." });
      return;
    }
    started = true;
    try {
      installStorage(msg.storage && typeof msg.storage === "object" ? msg.storage : {});
      installIndexedDB(Array.isArray(msg.records) ? msg.records : []);
      installDownloads();
      render(msg.html, !!msg.readOnly);
    } catch (err) {
      post({ type: "fatal", message: String((err && err.message) || err) });
    }
  });
  window.addEventListener("error", function (event) {
    if (!started) post({ type: "fatal", message: String(event.message || "erro") });
  });
  post({ type: "ready" });
})();
