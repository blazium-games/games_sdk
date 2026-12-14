/*
 * Blazium web bridge SDK, version 1.0.0.
 *
 * Served by the play origin as /blazium-sdk.js and loaded early in <head>. It defines window.Blazium.
 * Plain ES2017, no inline script needed. Loading it twice is harmless.
 *
 * Passive until a game calls it: loading it only sends the harmless postMessage hello to the parent page
 * and installs the browser fixes (audio unlock, focus and visibility events, FS flush, canvas scroll lock,
 * cross-tab wallet channel, online/offline). It makes no network request on its own.
 */
(function (win) {
  'use strict';
  if (!win || (win.Blazium && win.Blazium.__bridge)) return;

  var VERSION = '1.0.0';
  var PROTO = '1.0';
  var SAPI = 'https://sapi.blazium.online';
  var MANIFEST = 'https://api.blazium.online/api/v1/runtime/games/';
  var ICE = 'https://stun.blazium.online/v1/ice';
  var MAX_BODY = 64 * 1024;
  var MAX_RETRIES = 3;
  var REQUEST_TIMEOUT = 15000;
  var LOGIC_RE = /^[a-z0-9_-]{1,64}$/;
  var ACTION_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
  var VERBS = { GET: 1, POST: 1, PUT: 1, PATCH: 1, DELETE: 1 };
  var NS = { hub: 'hub', daily: 'daily', wheel: 'wheel', chests: 'chests', quests: 'quests', leaderboards: 'leaderboards', economy: 'economy', lives: 'lives', meta: 'meta', cloudSave: 'profile' };
  var WALLET_LOGICS = { economy: 1, daily: 1, wheel: 1, chests: 1, quests: 1, lives: 1, hub: 1 };
  var GET_ACTIONS = { status: 1, bootstrap: 1, get: 1, list: 1 };
  var UNSUPPORTED_NS = { ads: 1, commerce: 1, ugc: 1 };
  var COALESCE = {
    'focus.lost': 'focus', 'focus.gained': 'focus',
    'lifecycle.hidden': 'vis', 'lifecycle.visible': 'vis',
    'net.offline': 'net', 'net.online': 'net',
    'overlay.changed': 'overlay.changed', 'audio.host_mute': 'audio.host_mute', 'wallet.updated': 'wallet.updated'
  };
  var FORWARD_HOST_EVENTS = { 'overlay.changed': 1, 'wallet.updated': 1, 'launch.intent': 1, 'audio.host_mute': 1, 'lifecycle.fullscreen': 1 };
  var noop = function () {};
  var doc = win.document;
  var nav = win.navigator;
  var loc = win.location;

  // ---------------------------------------------------------------- helpers

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function str(v) { return typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; } }
  function ok(data) { return { ok: true, data: data === undefined ? {} : data }; }
  function fail(code, message, retryable, details) {
    return { ok: false, error: { code: code, message: message || code, retryable: !!retryable, details: details === undefined || details === null ? {} : details } };
  }
  function toFail(e) {
    if (e && e.ok === false && isObj(e.error)) return e;
    return fail('SERVER_ERROR', (e && e.message) || 'unexpected error', true);
  }
  function sleep(ms) { return new Promise(function (resolve) { win.setTimeout(resolve, ms); }); }
  function warn(msg) { try { if (win.console && win.console.warn) win.console.warn('[Blazium] ' + msg); } catch (e) { /* ignore */ } }
  function meta(name) {
    try {
      var el = doc && doc.querySelector ? doc.querySelector('meta[name="' + name + '"]') : null;
      return el ? str(el.content || (el.getAttribute && el.getAttribute('content'))).trim() : '';
    } catch (e) { return ''; }
  }
  function newKey() {
    var out = '';
    try {
      var c = win.crypto;
      if (c && c.getRandomValues) {
        var b = new Uint8Array(16);
        c.getRandomValues(b);
        for (var i = 0; i < b.length; i++) out += (b[i] < 16 ? '0' : '') + b[i].toString(16);
        return out;
      }
    } catch (e) { /* fall through */ }
    for (var j = 0; j < 32; j++) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }
  function queryString(q) {
    var parts = [];
    Object.keys(q).forEach(function (k) {
      var v = q[k];
      if (v === undefined || v === null) return;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : String(v)));
    });
    return parts.join('&');
  }

  // ---------------------------------------------------------------- host detection

  var inFrame = false;
  try { inFrame = !!win.parent && win.parent !== win; } catch (e) { inFrame = true; }

  function pageIsLocal() {
    var h = str(loc && loc.hostname).toLowerCase();
    return h === 'localhost' || h === '127.0.0.1';
  }
  function hostOriginAllowed(origin) {
    if (typeof origin !== 'string' || !origin || origin === 'null') return false;
    var u;
    try { u = new win.URL(origin); } catch (e) { return false; }
    if (u.origin !== origin) return false;
    var h = u.hostname.toLowerCase();
    if (u.protocol === 'https:') {
      if (u.port) return false;
      return h === 'blazium.games' || (h.length > 14 && h.slice(-14) === '.blazium.games');
    }
    if (u.protocol === 'http:') return pageIsLocal() && (h === 'localhost' || h === '127.0.0.1');
    return false;
  }
  function hostUid() {
    var m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\./.exec(str(loc && loc.hostname).toLowerCase());
    return m ? m[1] : '';
  }

  // ---------------------------------------------------------------- state

  var init = null;
  var linked = false;
  var hostOrigin = '';
  var readyEmitted = false;
  var readyPromise = null;
  var readyWaiters = [];
  var linkWaiters = [];
  var synthesizing = false;
  var manifestCache = null;
  var epoch = 0;
  var tokens = { sapi: null, lobby: null };
  var tokenInflight = {};
  var iceCache = {};
  var authState = { known: false, signed_in: false, guest: true, user_id: '' };
  var clock = { offset: 0, src: '' };
  var evBuf = [];
  var evCb = null;
  var outQueue = [];
  var rpcSeq = 0;
  var rpcPending = {};
  var upgrading = null;
  var bc = null;
  var bcUid = '';

  function gameUid() { return hostUid() || str(init && init.game && init.game.uid); }
  function surface() { return str(init && init.host_surface); }

  // ---------------------------------------------------------------- events to the game

  function deliver(ev) {
    try { evCb(ev.name, ev.json); } catch (e) { warn('event callback threw: ' + (e && e.message)); }
  }
  function emit(name, data) {
    var ev = { name: name, json: JSON.stringify(data === undefined ? {} : data) };
    if (evCb) { deliver(ev); return; }
    var group = COALESCE[name];
    if (group) evBuf = evBuf.filter(function (x) { return COALESCE[x.name] !== group; });
    evBuf.push(ev);
    if (evBuf.length > 100) evBuf.shift();
  }

  // ---------------------------------------------------------------- messages to the host

  function post(msg) {
    msg.v = PROTO;
    try { win.parent.postMessage(msg, hostOrigin); return true; } catch (e) { return false; }
  }
  function sendEvent(name, data) {
    if (!inFrame) return;
    if (!linked) {
      outQueue.push({ name: name, data: data });
      if (outQueue.length > 50) outQueue.shift();
      return;
    }
    post({ type: 'blazium:event', name: name, data: data === undefined ? {} : data });
  }
  function hostRpc(method, params, timeoutMs) {
    return new Promise(function (resolve) {
      if (!linked) { resolve(fail('NO_HOST', 'there is no host page to ask')); return; }
      var id = 'r' + (++rpcSeq);
      var timer = win.setTimeout(function () {
        if (rpcPending[id]) { delete rpcPending[id]; resolve(fail('TIMEOUT', 'the host did not answer', true)); }
      }, timeoutMs || 15000);
      rpcPending[id] = { resolve: resolve, timer: timer };
      if (!post({ type: 'blazium:rpc:req', id: id, method: method, params: params || {} })) {
        win.clearTimeout(timer);
        delete rpcPending[id];
        resolve(fail('NO_HOST', 'the host page could not be reached'));
      }
    });
  }
  function waitLinked(ms) {
    if (linked) return Promise.resolve(true);
    if (!inFrame) return Promise.resolve(false);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      linkWaiters.push(finish);
      win.setTimeout(function () { finish(linked); }, ms);
    });
  }

  // ---------------------------------------------------------------- hello and the host handshake

  var helloActive = false;
  var helloTicks = 0;
  var helloStart = 0;
  var helloTimer = null;

  function hello() {
    try {
      win.parent.postMessage({ v: PROTO, type: 'blazium:hello', sdk_version: VERSION, game_uid: gameUid() }, '*');
    } catch (e) { /* ignore */ }
  }
  function stopHello() {
    helloActive = false;
    if (helloTimer !== null) { win.clearInterval(helloTimer); helloTimer = null; }
  }
  function startHello() {
    if (!inFrame) return;
    helloActive = true;
    helloStart = Date.now();
    hello();
    helloTimer = win.setInterval(function () {
      if (linked || ++helloTicks > 40 || Date.now() - helloStart > 21000) stopHello();
      else hello();
    }, 500);
  }

  function onMessage(ev) {
    if (!inFrame) return;
    var parent;
    try { parent = win.parent; } catch (e) { return; }
    if (!ev || ev.source !== parent || parent === win) return;
    if (!hostOriginAllowed(ev.origin)) return;
    var m = ev.data;
    if (!isObj(m) || m.v !== PROTO || typeof m.type !== 'string') return;
    if (linked && ev.origin !== hostOrigin) return;
    switch (m.type) {
      case 'blazium:init':
        if (!isObj(m.init)) return;
        if (!linked) {
          linked = true;
          hostOrigin = ev.origin;
          stopHello();
        }
        setInit(m.init);
        flushLinked();
        break;
      case 'blazium:rpc:res':
        if (!linked) return;
        onRpcResult(m);
        break;
      case 'blazium:event':
        if (!linked) return;
        onHostEvent(str(m.name), isObj(m.data) ? m.data : {});
        break;
      default:
        break;
    }
  }
  function flushLinked() {
    var q = outQueue;
    outQueue = [];
    q.forEach(function (x) { post({ type: 'blazium:event', name: x.name, data: x.data === undefined ? {} : x.data }); });
    var w = linkWaiters;
    linkWaiters = [];
    w.forEach(function (f) { f(true); });
  }
  function onRpcResult(m) {
    var p = rpcPending[str(m.id)];
    if (!p) return;
    delete rpcPending[str(m.id)];
    win.clearTimeout(p.timer);
    if (m.ok === true) { p.resolve(ok(m.data)); return; }
    var e = isObj(m.error) ? m.error : {};
    var known = { AUTH_REQUIRED: 1, NOT_SUPPORTED: 1, RATE_LIMITED: 1, NETWORK: 1, TIMEOUT: 1, FEATURE_OFF: 1, BAD_REQUEST: 1, SERVER_ERROR: 1, GUEST_MERGED: 1, UPGRADE_FAILED: 1, NO_HOST: 1 };
    p.resolve(fail(has(known, str(e.code)) ? e.code : 'SERVER_ERROR', str(e.message) || 'the host refused the request', !!e.retryable, isObj(e.details) ? e.details : {}));
  }
  function resetAuthCaches() {
    epoch++;
    tokens = { sapi: null, lobby: null };
    tokenInflight = {};
    iceCache = {};
  }
  function onHostEvent(name, data) {
    if (name === 'auth.upgrade') {
      runUpgrade(data);
      return;
    }
    if (name === 'auth.changed') {
      var signedIn = data.signed_in === true;
      resetAuthCaches();
      authState = { known: true, signed_in: signedIn, guest: !signedIn, user_id: signedIn ? str(data.user_id) : '' };
      if (init && isObj(init.player)) {
        init.player.signed_in = signedIn;
        if (signedIn && data.user_id) init.player.uid = str(data.user_id);
        if (!signedIn) delete init.player.uid;
      }
      emit('lobby.credentials_invalidated', {});
      emit('auth.changed', data);
      return;
    }
    if (has(FORWARD_HOST_EVENTS, name)) {
      if (name === 'wallet.updated') broadcastWallet();
      emit(name, data);
    }
  }

  // ---------------------------------------------------------------- init

  function normalizeInit(src) {
    var i = clone(src);
    if (!isObj(i)) i = {};
    if (!isObj(i.player)) i.player = {};
    if (typeof i.player.signed_in !== 'boolean') i.player.signed_in = false;
    if (!i.player.locale) i.player.locale = str(nav && nav.language) || 'en';
    if (!i.player.timezone) i.player.timezone = timezone();
    if (!isObj(i.game)) i.game = {};
    if (!isObj(i.launch_context)) i.launch_context = { type: 'none', params: {} };
    if (!isObj(i.capabilities)) i.capabilities = {};
    if (!isObj(i.lobby)) i.lobby = {};
    if (!i.host_surface) i.host_surface = 'blazium_web';
    return i;
  }
  function timezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; }
  }
  function setInit(src) {
    init = normalizeInit(src);
    var p = init.player;
    authState = { known: true, signed_in: !!p.signed_in, guest: !p.signed_in, user_id: p.signed_in ? str(p.uid) : '' };
    if (typeof init.server_time_ms === 'number' && isFinite(init.server_time_ms) && clock.src !== 'date') {
      clock.offset = init.server_time_ms - Date.now();
      clock.src = 'init';
    }
    startBroadcast();
    if (!readyEmitted) {
      readyEmitted = true;
      emit('ready', { init: init });
    }
    var w = readyWaiters;
    readyWaiters = [];
    w.forEach(function (f) { f(init); });
  }
  function ensureReady() {
    if (init) return Promise.resolve(init);
    if (readyPromise) return readyPromise;
    readyPromise = new Promise(function (resolve) { readyWaiters.push(resolve); });
    if (inFrame && helloActive) {
      win.setTimeout(function () { if (!init) synthesize(); }, 3000);
    } else {
      synthesize();
    }
    return readyPromise;
  }
  async function fetchManifest(uid) {
    if (!uid || !win.fetch) return null;
    if (manifestCache && manifestCache.uid === uid) return manifestCache.data;
    var data = null;
    try {
      var res = await timedFetch(MANIFEST + encodeURIComponent(uid) + '/manifest', { method: 'GET', credentials: 'omit', mode: 'cors', headers: { Accept: 'application/json' } }, 4000);
      if (res.ok) {
        var j = await res.json();
        if (isObj(j)) data = j;
      }
    } catch (e) { data = null; }
    manifestCache = { uid: uid, data: data };
    return data;
  }
  async function synthesize() {
    if (synthesizing || init) return;
    synthesizing = true;
    try {
      var uid = gameUid();
      var man = (await Promise.all([
        getToken('sapi').then(noop, noop),
        fetchManifest(uid)
      ]))[1] || {};
      if (init) return;
      var listing = isObj(man.listing) ? man.listing : {};
      var build = isObj(man.build) ? man.build : {};
      var player = { signed_in: authState.known && authState.signed_in, locale: str(nav && nav.language) || 'en', timezone: timezone() };
      if (player.signed_in && authState.user_id) player.uid = authState.user_id;
      var game = { uid: uid, build_designation: str(build.designation) || 'full', is_demo: build.is_demo === true };
      if (listing.vanity) game.vanity = str(listing.vanity);
      if (listing.name) game.name = str(listing.name);
      setInit({
        host_surface: 'standalone',
        player: player,
        game: game,
        launch_context: { type: 'none', params: {} },
        capabilities: isObj(man.capabilities) ? man.capabilities : {},
        lobby: isObj(man.lobby) ? man.lobby : {},
        server_time_ms: typeof man.server_time_ms === 'number' ? man.server_time_ms : Date.now()
      });
    } finally {
      synthesizing = false;
    }
  }

  // ---------------------------------------------------------------- network helpers

  function timedFetch(url, opts, ms) {
    var ctl = win.AbortController ? new win.AbortController() : null;
    var timer = null;
    var timedOut = false;
    if (ctl) {
      opts.signal = ctl.signal;
      timer = win.setTimeout(function () { timedOut = true; try { ctl.abort(); } catch (e) { /* ignore */ } }, ms);
    }
    return win.fetch(url, opts).then(function (res) {
      if (timer !== null) win.clearTimeout(timer);
      return res;
    }, function (err) {
      if (timer !== null) win.clearTimeout(timer);
      var e = err || new Error('network error');
      try { e.blaziumTimeout = timedOut; } catch (x) { /* ignore */ }
      throw e;
    });
  }
  function headerOf(res, name) {
    try { return res && res.headers && res.headers.get ? str(res.headers.get(name)) : ''; } catch (e) { return ''; }
  }
  function noteDate(res) {
    var d = headerOf(res, 'date');
    if (!d) return;
    var t = Date.parse(d);
    if (!isNaN(t)) { clock.offset = t - Date.now(); clock.src = 'date'; }
  }
  async function readJSON(res) {
    try {
      var text = await res.text();
      if (!text) return { text: '', json: null };
      try { return { text: text, json: JSON.parse(text) }; } catch (e) { return { text: text, json: null }; }
    } catch (e) { return { text: '', json: null }; }
  }

  // ---------------------------------------------------------------- tokens (same-origin /blazium/token)

  function tokenStatusFail(status, body) {
    var message = isObj(body) && typeof body.error === 'string' ? body.error : '';
    var details = { status: status };
    if (isObj(body) && body.code) details.key = str(body.code);
    if (status === 403 || status === 404 || status === 401) return fail('AUTH_REQUIRED', message || 'there is no play session to sign a token for', false, details);
    if (status === 409) return fail('FEATURE_OFF', message || 'this feature is off for the game', false, details);
    if (status === 429) return fail('RATE_LIMITED', message || 'too many token requests', true, details);
    if (status === 400) return fail('BAD_REQUEST', message || 'the token request was refused', false, details);
    return fail('SERVER_ERROR', message || 'tokens are unavailable', true, details);
  }
  async function fetchToken(audience, ep) {
    if (!win.fetch) throw fail('NETWORK', 'fetch is not available', true);
    var res;
    try {
      res = await win.fetch('/blazium/token', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ audience: audience })
      });
    } catch (e) { throw fail('NETWORK', 'the token request could not be sent', true); }
    var parsed = (await readJSON(res)).json;
    if (!res.ok) throw tokenStatusFail(res.status, parsed);
    if (!isObj(parsed) || !parsed.token) throw fail('AUTH_REQUIRED', 'no token was issued', false);
    var secs = Number(parsed.expires_in);
    if (!isFinite(secs) || secs <= 0) secs = 600;
    var r = { token: str(parsed.token), exp: Date.now() + secs * 1000, epoch: ep, guest: parsed.guest === true, user_id: str(parsed.user_id) };
    return r;
  }
  function getToken(audience, force) {
    var c = tokens[audience];
    if (!force && c && c.epoch === epoch && c.exp - Date.now() > 30000) return Promise.resolve(c);
    var inflight = tokenInflight[audience];
    if (!force && inflight && inflight.epoch === epoch) return inflight.p;
    var ep = epoch;
    var p = (async function () {
      try {
        var r = await fetchToken(audience, ep);
        if (ep === epoch) {
          if (audience === 'lobby' && r.guest) r.exp = Math.min(r.exp, Date.now() + 60000 + 30000);
          tokens[audience] = r;
          if (r.guest) authState = { known: true, signed_in: false, guest: true, user_id: '' };
          else authState = { known: true, signed_in: true, guest: false, user_id: authState.user_id };
        }
        return r;
      } finally {
        if (tokenInflight[audience] && tokenInflight[audience].p === p) delete tokenInflight[audience];
      }
    })();
    tokenInflight[audience] = { epoch: ep, p: p };
    return p;
  }

  // ---------------------------------------------------------------- Scripted API

  function sapiBase() {
    var h = str(loc && loc.hostname).toLowerCase();
    var m = /^(\d{17,20})\.discordsays\.com$/.exec(h);
    if (m) return 'https://' + h + '/.proxy/blazium/sapi';
    return SAPI;
  }
  function sapiFail(status, parsed, requestId) {
    var key = 'http_' + status;
    var message = 'the call was refused';
    if (isObj(parsed) && isObj(parsed.error)) {
      key = str(parsed.error.key) || key;
      message = str(parsed.error.message) || message;
    }
    var code;
    var retry = false;
    if (status === 401 || status === 403) code = 'AUTH_REQUIRED';
    else if (status === 429) { code = 'RATE_LIMITED'; retry = true; }
    else if (status >= 500) { code = 'SERVER_ERROR'; retry = true; }
    else code = 'BAD_REQUEST';
    if (/(^|_)(off|disabled)(_|$)/.test(key)) { code = 'FEATURE_OFF'; retry = false; }
    return fail(code, message, retry, { status: status, key: key, request_id: requestId });
  }
  async function sapiCall(p) {
    p = isObj(p) ? p : {};
    var logic = str(p.logic);
    if (!LOGIC_RE.test(logic)) return fail('BAD_REQUEST', 'logic names are lowercase letters, digits, _ and -');
    var uid = gameUid();
    if (!uid) return fail('BAD_REQUEST', 'the game uid is unknown');
    var method = str(p.method || 'POST').toUpperCase();
    if (!has(VERBS, method)) return fail('BAD_REQUEST', 'method must be GET, POST, PUT, PATCH or DELETE');
    if (!win.fetch) return fail('NETWORK', 'fetch is not available', true);
    var url = sapiBase() + '/v1/' + encodeURIComponent(uid) + '/' + logic;
    var query = isObj(p.query) ? Object.assign({}, p.query) : {};
    var body = '';
    if (method === 'GET') {
      if (p.action && !has(query, 'action')) query.action = str(p.action);
    } else {
      var payload = isObj(p.body) ? Object.assign({}, p.body) : {};
      if (p.action) payload.action = str(p.action);
      body = JSON.stringify(payload);
      var size = win.TextEncoder ? new win.TextEncoder().encode(body).length : body.length;
      if (size > MAX_BODY) return fail('BAD_REQUEST', 'the request body is larger than 64 KiB', false, { key: 'body_too_large' });
    }
    var qs = queryString(query);
    if (qs) url += '?' + qs;
    var channel = (str(p.channel).trim() || meta('blazium-channel') || 'stable').toLowerCase();
    var build = str(p.build_id).trim() || meta('blazium-build-id') || str(init && init.game && init.game.build_id).trim();
    var headers = { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Blazium-Channel': channel };
    if (build && build.length <= 64 && !/[\r\n]/.test(build)) headers['X-Build-Id'] = build;
    if (method !== 'GET') headers['Idempotency-Key'] = str(p.idempotency_key) || newKey();
    var anonymous = p.anonymous === true;
    var startEpoch = epoch;
    var refreshed = false;
    var attempt = 0;
    for (;;) {
      var h = Object.assign({}, headers);
      var scoped = false;
      if (!anonymous) {
        try {
          var t = await getToken('sapi');
          if (t && t.token) { h.Authorization = 'Bearer ' + t.token; scoped = true; }
        } catch (e) { /* send without a token, like BlaziumSapi */ }
        if (epoch !== startEpoch) return fail('AUTH_REQUIRED', 'the signed-in account changed while the call was waiting', true);
      }
      var res;
      try {
        var opts = { method: method, headers: h, credentials: 'omit', mode: 'cors', cache: 'no-store' };
        if (method !== 'GET') opts.body = body;
        res = await timedFetch(url, opts, REQUEST_TIMEOUT);
      } catch (e) {
        if (attempt < MAX_RETRIES) { await sleep(Math.min(8000, 500 * Math.pow(2, attempt))); attempt++; continue; }
        if (e && e.blaziumTimeout) return fail('TIMEOUT', 'the Scripted API did not answer in time', true);
        return fail('NETWORK', 'the Scripted API could not be reached', true);
      }
      noteDate(res);
      var requestId = headerOf(res, 'x-request-id');
      if (res.status === 401 && scoped && !refreshed) {
        refreshed = true;
        tokens.sapi = null;
        delete tokenInflight.sapi;
        continue;
      }
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < MAX_RETRIES) {
        var ra = parseFloat(headerOf(res, 'retry-after'));
        var wait = ra > 0 ? ra * 1000 : 500 * Math.pow(2, attempt);
        await sleep(Math.min(8000, wait));
        attempt++;
        continue;
      }
      var parsedBody = await readJSON(res);
      if (res.status >= 200 && res.status < 300) {
        if (method !== 'GET' && has(WALLET_LOGICS, logic)) broadcastWallet();
        return ok(parsedBody.json !== null ? parsedBody.json : parsedBody.text);
      }
      return sapiFail(res.status, parsedBody.json, requestId);
    }
  }

  // ---------------------------------------------------------------- namespace sugar and dispatch

  function hoist(params, call) {
    var rest = Object.assign({}, params);
    if (has(rest, 'idempotency_key')) { call.idempotency_key = rest.idempotency_key; delete rest.idempotency_key; }
    if (has(rest, 'anonymous')) { call.anonymous = rest.anonymous === true; delete rest.anonymous; }
    return rest;
  }
  async function nsCall(ns, action, params) {
    if (!has(NS, ns)) return fail('BAD_REQUEST', 'unknown namespace ' + ns);
    if (!ACTION_RE.test(action)) return fail('BAD_REQUEST', 'unknown action');
    var call = { logic: NS[ns] };
    var rest = hoist(isObj(params) ? params : {}, call);
    if (has(GET_ACTIONS, action)) {
      call.method = 'GET';
      call.query = Object.assign({ action: action }, rest);
    } else {
      call.method = 'POST';
      call.body = Object.assign({ action: action }, rest);
    }
    return sapiCall(call);
  }
  async function socialCall(action, params) {
    if (action !== 'setPresence') return fail('NOT_SUPPORTED', 'social.' + action + ' is not supported on the web');
    var status = str(isObj(params) ? params.status : '');
    var r = await sapiCall({ logic: 'meta', method: 'POST', body: { action: 'presence', status: status } });
    if (r.ok) { sendEvent('presence.set', { status: status }); return r; }
    var st = r.error.details && r.error.details.status;
    if (r.error.code === 'BAD_REQUEST' || st === 404 || st === 405 || st === 501) return fail('NOT_SUPPORTED', 'no pack answers social.setPresence');
    return r;
  }

  function lobbyAvailable() {
    var caps = isObj(init && init.capabilities) ? init.capabilities : {};
    var lob = isObj(init && init.lobby) ? init.lobby : {};
    var s = surface();
    if (s === 'discord' || s === 'telegram') return false;
    var h = str(loc && loc.hostname).toLowerCase();
    if (/\.discordsays\.com$/.test(h)) return false;
    try { if (win.Telegram && win.Telegram.WebApp && win.Telegram.WebApp.initData) return false; } catch (e) { /* ignore */ }
    var iceOn = caps.ice === true || (caps.ice === undefined && lob.ice_enabled === true);
    return iceOn && lob.ice_enabled !== false;
  }
  async function lobbyToken() {
    var t;
    try { t = await getToken('lobby'); } catch (e) { return toFail(e); }
    if (t.guest) return fail('AUTH_REQUIRED', 'sign in to use lobbies', false, { guest: true });
    return ok({ token: t.token, expires_in: Math.max(0, Math.round((t.exp - Date.now()) / 1000)), guest: false });
  }
  async function lobbyIce(params) {
    await ensureReady();
    if (!lobbyAvailable()) {
      var s = surface();
      if (s === 'discord' || s === 'telegram') return fail('NOT_SUPPORTED', 'relay servers are not available here');
      return fail('FEATURE_OFF', 'relay servers are off for this game');
    }
    var sid = str(isObj(params) ? params.session_id : '');
    var key = epoch + '|' + sid;
    if (has(iceCache, key)) return ok({ ice_servers: clone(iceCache[key]) });
    var startEpoch = epoch;
    var uid = gameUid();
    var url = ICE + '?game_uid=' + encodeURIComponent(uid) + (sid ? '&session_id=' + encodeURIComponent(sid) : '');
    var refreshed = false;
    for (;;) {
      var t;
      try { t = await getToken('lobby'); } catch (e) { return toFail(e); }
      if (t.guest) return fail('AUTH_REQUIRED', 'sign in to use lobbies', false, { guest: true });
      var res;
      try {
        res = await timedFetch(url, { method: 'GET', credentials: 'omit', mode: 'cors', cache: 'no-store', headers: { Authorization: 'Bearer ' + t.token, Accept: 'application/json' } }, 10000);
      } catch (e) {
        return e && e.blaziumTimeout ? fail('TIMEOUT', 'the relay service did not answer in time', true) : fail('NETWORK', 'the relay service could not be reached', true);
      }
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        tokens.lobby = null;
        delete tokenInflight.lobby;
        continue;
      }
      var parsed = await readJSON(res);
      if (!res.ok) return sapiFail(res.status, parsed.json, headerOf(res, 'x-request-id'));
      var list = isObj(parsed.json) ? parsed.json.ice_servers : null;
      if (!Array.isArray(list)) return fail('SERVER_ERROR', 'the relay service sent an unexpected reply', true);
      if (epoch === startEpoch) iceCache[key] = list;
      return ok({ ice_servers: clone(list) });
    }
  }

  async function dispatch(method, params) {
    var dot = method.indexOf('.');
    var ns = dot < 0 ? method : method.slice(0, dot);
    var action = dot < 0 ? '' : method.slice(dot + 1);
    if (has(UNSUPPORTED_NS, ns)) return fail('NOT_SUPPORTED', ns + ' is not supported on the web');
    switch (method) {
      case 'lifecycle.ready':
        sendEvent('lifecycle.ready', {});
        ensureReady().then(noop, noop);
        return ok({});
      case 'lifecycle.gameplayStart':
        sendEvent('lifecycle.gameplay_start', { mode: str(params.mode) });
        return ok({});
      case 'lifecycle.gameplayStop':
        sendEvent('lifecycle.gameplay_stop', {});
        return ok({});
      case 'auth.getState': {
        await ensureReady();
        var st = { signed_in: authState.signed_in, guest: !authState.signed_in };
        if (authState.signed_in && authState.user_id) st.user_id = authState.user_id;
        return ok(st);
      }
      case 'auth.promptSignIn':
        if (!inFrame || !(await waitLinked(3000))) return fail('NO_HOST', 'there is no host page, use the game\'s own sign-in');
        return hostRpc('auth.promptSignIn', { reason: str(params.reason) }, 15000);
      case 'host.requestFullscreen':
        if (!inFrame || !(await waitLinked(3000))) return fail('NO_HOST', 'there is no host page');
        return hostRpc('host.requestFullscreen', { on: params.on !== false }, 15000);
      case 'time.now':
        return ok({ server_now_ms: serverNow() });
      case 'sapi.call':
        return sapiCall(params);
      case 'lobby.config': {
        await ensureReady();
        return ok(Object.assign({}, isObj(init.lobby) ? clone(init.lobby) : {}, { ice_available: lobbyAvailable() }));
      }
      case 'lobby.token':
        return lobbyToken();
      case 'lobby.iceServers':
        return lobbyIce(params);
      case 'lobby.forget':
        tokens.lobby = null;
        delete tokenInflight.lobby;
        iceCache = {};
        return ok({});
      default:
        break;
    }
    if (ns === 'social') return socialCall(action, params);
    if (dot > 0 && has(NS, ns)) return nsCall(ns, action, params);
    return fail('BAD_REQUEST', 'unknown method ' + method);
  }

  // ---------------------------------------------------------------- in-place sign-in upgrade (3.1)

  function runUpgrade(data) {
    var ut = str(data && data.upgrade_token);
    if (!ut || upgrading) return upgrading;
    upgrading = (async function () {
      try {
        if (!win.fetch) throw fail('UPGRADE_FAILED', 'fetch is not available');
        var res;
        try {
          res = await win.fetch('/blazium/upgrade', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ upgrade_token: ut })
          });
        } catch (e) { throw fail('UPGRADE_FAILED', 'the upgrade request could not be sent', true); }
        var body = (await readJSON(res)).json;
        if (!res.ok || !isObj(body) || body.ok !== true || !body.token) {
          throw fail('UPGRADE_FAILED', isObj(body) && typeof body.error === 'string' ? body.error : 'the sign-in could not be applied', res.status === 429 || res.status >= 500, { status: res.status });
        }
        win.playToken = str(body.token);
        resetAuthCaches();
        var userId = str(body.user_id);
        authState = { known: true, signed_in: true, guest: false, user_id: userId };
        if (!init) init = normalizeInit({});
        init.player.signed_in = true;
        if (userId) init.player.uid = userId;
        emit('lobby.credentials_invalidated', {});
        var changed = { signed_in: true };
        if (userId) changed.user_id = userId;
        if (body.merged_guest !== undefined) changed.merged_guest = body.merged_guest;
        emit('auth.changed', changed);
        sendEvent('auth.upgraded', { player: clone(init.player) });
        broadcastWallet();
        return ok(changed);
      } catch (e) {
        var f = toFail(e);
        warn('sign-in upgrade failed: ' + f.error.code);
        return f;
      } finally {
        upgrading = null;
      }
    })();
    return upgrading;
  }

  // ---------------------------------------------------------------- clock

  function serverNow() { return Math.round(Date.now() + clock.offset); }

  // ---------------------------------------------------------------- cross-tab wallet channel

  function startBroadcast() {
    var uid = gameUid();
    if (!uid || bcUid === uid || !win.BroadcastChannel) return;
    try {
      if (bc) bc.close();
      bc = new win.BroadcastChannel('blazium:' + uid);
      bcUid = uid;
      bc.onmessage = function (e) {
        if (e && isObj(e.data) && e.data.type === 'wallet.updated') emit('wallet.updated', {});
      };
    } catch (e) { bc = null; bcUid = ''; }
  }
  function broadcastWallet() {
    startBroadcast();
    try { if (bc) bc.postMessage({ type: 'wallet.updated' }); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- built-in browser fixes

  function installFixes() {
    // WebAudio unlock: resume every AudioContext on the first gesture and for later contexts.
    var contexts = [];
    var gestured = false;
    function resumeAll() {
      contexts = contexts.filter(function (c) { return c && c.state !== 'closed'; });
      contexts.forEach(function (c) {
        try { if (c.state === 'suspended' && c.resume) { var r = c.resume(); if (r && r.catch) r.catch(noop); } } catch (e) { /* ignore */ }
      });
    }
    ['AudioContext', 'webkitAudioContext'].forEach(function (name) {
      try {
        var Orig = win[name];
        if (typeof Orig !== 'function' || Orig.__blaziumWrapped) return;
        var Wrapped = class extends Orig {
          constructor(...args) {
            super(...args);
            contexts.push(this);
            if (gestured) resumeAll();
          }
        };
        Wrapped.__blaziumWrapped = true;
        win[name] = Wrapped;
      } catch (e) { /* ignore */ }
    });
    var onGesture = function () { gestured = true; resumeAll(); };
    ['pointerdown', 'mousedown', 'touchend', 'keydown', 'click'].forEach(function (t) {
      try { win.addEventListener(t, onGesture, { capture: true, passive: true }); } catch (e) { /* ignore */ }
    });

    // Focus and visibility, normalized and de-duplicated.
    var lastFocus = true;
    var lastVisible = true;
    try { lastFocus = doc && doc.hasFocus ? !!doc.hasFocus() : true; } catch (e) { /* ignore */ }
    try { lastVisible = !(doc && (doc.hidden === true || doc.visibilityState === 'hidden')); } catch (e) { /* ignore */ }
    function setFocus(v) {
      if (v === lastFocus) return;
      lastFocus = v;
      emit(v ? 'focus.gained' : 'focus.lost', {});
    }
    function setVisible(v) {
      if (v === lastVisible) return;
      lastVisible = v;
      emit(v ? 'lifecycle.visible' : 'lifecycle.hidden', {});
    }

    // Persistent storage flush (Emscripten FS) when the page goes away.
    var syncing = false;
    function flushFs() {
      try {
        var fs = win.FS;
        if (!fs || typeof fs.syncfs !== 'function' || syncing) return;
        syncing = true;
        var reset = win.setTimeout(function () { syncing = false; }, 5000);
        fs.syncfs(false, function () { syncing = false; win.clearTimeout(reset); });
      } catch (e) { syncing = false; }
    }

    try {
      win.addEventListener('blur', function () { setFocus(false); });
      win.addEventListener('focus', function () { setFocus(true); });
      win.addEventListener('pagehide', function () { setVisible(false); flushFs(); });
      win.addEventListener('pageshow', function () { setVisible(true); });
      win.addEventListener('online', function () { emit('net.online', {}); });
      win.addEventListener('offline', function () { emit('net.offline', {}); });
      if (doc && doc.addEventListener) {
        doc.addEventListener('visibilitychange', function () {
          var hidden = doc.visibilityState === 'hidden' || doc.hidden === true;
          setVisible(!hidden);
          if (hidden) { setFocus(false); flushFs(); } else { try { setFocus(doc.hasFocus ? !!doc.hasFocus() : true); } catch (e) { setFocus(true); } }
        });
      }
    } catch (e) { /* ignore */ }

    // Canvas scroll lock: only while the canvas is focused or hovered.
    var hovering = false;
    var LOCK_KEYS = { ' ': 1, Spacebar: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, PageUp: 1, PageDown: 1 };
    function isCanvas(el) { return !!el && str(el.tagName).toUpperCase() === 'CANVAS'; }
    function isTextField(el) {
      if (!el) return false;
      var t = str(el.tagName).toUpperCase();
      return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || el.isContentEditable === true;
    }
    function canvasActive() {
      try { return isCanvas(doc && doc.activeElement); } catch (e) { return false; }
    }
    try {
      win.addEventListener('mouseover', function (e) { hovering = isCanvas(e && e.target); }, { capture: true, passive: true });
      win.addEventListener('mouseout', function (e) { if (!e || !e.relatedTarget) hovering = false; }, { capture: true, passive: true });
      win.addEventListener('keydown', function (e) {
        if (!e || e.defaultPrevented || isTextField(e.target)) return;
        if (!has(LOCK_KEYS, str(e.key)) && e.code !== 'Space') return;
        if (hovering || canvasActive() || isCanvas(e.target)) e.preventDefault();
      }, { capture: true, passive: false });
      win.addEventListener('wheel', function (e) {
        if (!e || e.defaultPrevented) return;
        if (hovering || canvasActive() || isCanvas(e.target)) e.preventDefault();
      }, { capture: true, passive: false });
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- public API

  function godotCall(method, paramsJson, cb) {
    var done = typeof cb === 'function' ? cb : noop;
    Promise.resolve().then(function () {
      var params = {};
      if (isObj(paramsJson)) params = paramsJson;
      else if (paramsJson !== undefined && paramsJson !== null && paramsJson !== '') {
        try { params = JSON.parse(String(paramsJson)); } catch (e) { return fail('BAD_REQUEST', 'paramsJson is not valid JSON'); }
        if (!isObj(params)) params = {};
      }
      return dispatch(str(method), params);
    }).then(null, toFail).then(function (result) {
      var text;
      try { text = JSON.stringify(result); } catch (e) { text = JSON.stringify(fail('SERVER_ERROR', 'the result could not be encoded', false)); }
      try { done(text); } catch (e) { warn('callback threw: ' + (e && e.message)); }
    });
  }
  function godotOnEvent(cb) {
    if (typeof cb !== 'function') return;
    evCb = cb;
    ensureReady().then(noop, noop);
    var pending = evBuf;
    evBuf = [];
    pending.forEach(deliver);
  }
  function getInitDataJson() {
    ensureReady().then(noop, noop);
    return init ? JSON.stringify(init) : '{}';
  }

  // The Blazium engine script is an Emscripten module factory that is also called Blazium (`var Blazium = ...`).
  // When the engine loads it assigns window.Blazium and the SDK would be lost, while the engine still needs
  // its factory under that name. So window.Blazium is a property whose setter keeps the engine's function
  // and carries the SDK surface onto it. Before the engine loads it is the SDK object itself.
  function publish(sdk) {
    var current = sdk;
    var SURFACE = ['version', 'godotCall', 'godotOnEvent', 'getInitDataJson', 'getServerNowMs'];
    function carry(fn) {
      SURFACE.forEach(function (k) {
        try { Object.defineProperty(fn, k, { value: sdk[k], enumerable: true, configurable: true, writable: false }); } catch (e) { /* ignore */ }
      });
      try { Object.defineProperty(fn, '__bridge', { value: true, enumerable: false, configurable: true, writable: false }); } catch (e) { /* ignore */ }
    }
    try {
      Object.defineProperty(win, 'Blazium', {
        configurable: true,
        enumerable: true,
        get: function () { return current; },
        set: function (v) {
          if (typeof v === 'function') carry(v);
          current = v === undefined || v === null ? sdk : v;
        }
      });
    } catch (e) {
      win.Blazium = sdk;
    }
  }

  var api = {
    version: VERSION,
    godotCall: godotCall,
    godotOnEvent: godotOnEvent,
    getInitDataJson: getInitDataJson,
    getServerNowMs: serverNow
  };
  Object.defineProperty(api, '__bridge', { value: true });
  Object.freeze(api);
  publish(api);

  try { installFixes(); } catch (e) { /* the fixes never stop the SDK */ }
  if (win.addEventListener) win.addEventListener('message', onMessage);
  startHello();
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
