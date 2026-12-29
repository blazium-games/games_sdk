/*
 * Blazium web bridge SDK, version 1.8.0.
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

  var VERSION = '1.8.0';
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
    cancelPlay();
    epoch++;
    tokens = { sapi: null, lobby: null };
    launchRows = {};
    launchTokenRetryAt = 0;
    tokenInflight = {};
    iceCache = {};
    closeLobby();
    rcLoginChanged();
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
      // Our host sends a 504 in place of the service's 503 and names the 503 in a header. Any other 504 can
      // come after the script changed something, so it is not sent again.
      var replaced503 = res.status === 504 && headerOf(res, 'x-do-orig-status') === '503';
      if ((res.status === 429 || res.status === 503 || replaced503) && attempt < MAX_RETRIES) {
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

  var PLAY_ROUTES = {
    'bugs.report': '/blazium/bug',
    'bugs.notices': '/blazium/bugs/notices',
    'bugs.ack': '/blazium/bugs/notices/ack',
    'patches.notices': '/blazium/patch/notices',
    'patches.ack': '/blazium/patch/notices/ack',
    'player.ownership': '/blazium/ownership',
    'player.progress': '/blazium/progress',
    'player.achievement': '/blazium/progress/write',
    'player.stat': '/blazium/progress/write',
    'player.event': '/blazium/progress/write',
    'player.events': '/blazium/progress/write',
    'player.transfer': '/blazium/items/transfer',
    'chat.token': '/blazium/chat/token',
    'auth.logout': '/blazium/logout'
  };
  function playBody(method, params) {
    var body = isObj(params) ? clone(params) : {};
    if (method === 'player.achievement') body.kind = 'achievement';
    if (method === 'player.stat') body.kind = 'stat';
    if (method === 'player.event') body.kind = 'event';
    if (method === 'player.events') {
      body.kind = 'events';
      if (!str(body.request_id).trim()) body.request_id = newKey();
    }
    delete body.audience;
    return body;
  }
  async function playPost(method, params) {
    if (!win.fetch) return fail('NETWORK', 'fetch is not available', true);
    var res;
    try {
      res = await win.fetch(PLAY_ROUTES[method], {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(playBody(method, params))
      });
    } catch (e) { return fail('NETWORK', 'the request could not be sent', true); }
    var parsed = (await readJSON(res)).json;
    // 404 is the bug reporter that the developer has not turned on. A play session that ended is 401.
    if (res.status === 404 && method === 'bugs.report') return fail('FEATURE_OFF', isObj(parsed) && typeof parsed.error === 'string' ? parsed.error : 'bug reports are off for this game', false, { status: 404 });
    if (!res.ok) return tokenStatusFail(res.status, parsed);
    if (!isObj(parsed)) return fail('SERVER_ERROR', 'the play origin sent an unexpected reply', true);
    if (method === 'auth.logout') {
      resetAuthCaches();
      authState = { known: true, signed_in: false, guest: true, user_id: '' };
      if (init && isObj(init.player)) {
        init.player.signed_in = false;
        delete init.player.uid;
      }
      emit('lobby.credentials_invalidated', {});
      emit('auth.changed', { signed_in: false });
    }
    return ok(parsed);
  }

  // Engine adapters can listen without replacing the game's single godotOnEvent handler.
  var chatRejectionListeners = new Set();
  function onLobbyChatRejected(fn) {
    if (typeof fn !== 'function') return noop;
    var listener = function (reply) { fn(reply); };
    chatRejectionListeners.add(listener);
    return function () { chatRejectionListeners.delete(listener); };
  }
  function chatRejected(msg) {
    var reply = { request_id: str(msg.id), code: msg.err.code, message: str(msg.err.msg || msg.err.message) };
    emit('lobby.chat_rejected', reply);
    Array.from(chatRejectionListeners).forEach(function (listener) {
      try { listener(Object.assign({}, reply)); } catch (e) { warn('chat rejection callback threw'); }
    });
  }
  var lobbyWS = null;
  var lobbyEpoch = -1;
  var lobbySeq = 1;
  var lobbyHold = '';
  var lobbyWaits = {}; // a request id and the function that takes its answer
  var LOBBY_WAIT_MS = 45000; // the server answers after 30 seconds at the latest while it loads a script
  function discordAppHost() {
    var h = str(loc && loc.hostname).toLowerCase();
    var m = /^(\d{17,20})\.discordsays\.com$/.exec(h);
    return m ? h : '';
  }
  function apiBase() {
    var h = discordAppHost();
    if (h) return 'https://' + h + '/.proxy/blazium/api/api/v1';
    return 'https://api.blazium.online/api/v1';
  }
  function lobbySocketURL() {
    var h = discordAppHost();
    if (h) return 'wss://' + h + '/.proxy/blazium/lobby/';
    return 'wss://lobby.blazium.online/';
  }
  function closeLobby() {
    lobbyHold = '';
    dropLobbyWaits();
    if (lobbyWS) {
      try { lobbyWS.close(); } catch (e) { /* ignore */ }
      lobbyWS = null;
    }
  }
  var LOBBY_LEAVE_MS = 3000;
  var lobbyLeft = 0; // how often the page left. An attempt to connect from before does not go on.
  var lobbyLeaving = null; // the goodbye of the last socket
  // The server keeps a player's seat for a while after a closed socket, so tell it first and close after its answer.
  function leaveLobby() {
    lobbyLeft++;
    lobbyOpening = null;
    var ws = lobbyWS;
    if (!ws || ws.readyState !== 1) {
      closeLobby();
      return lobbyLeaving || Promise.resolve();
    }
    lobbyWS = null;
    lobbyHold = '';
    dropLobbyWaits();
    var env = lobbyEnvelope('leave_lobby', {}, '');
    var bye = new Promise(function (resolve) {
      var timer;
      ws.blaziumLeft = function (msg) {
        if (msg && (str(msg.id) !== env.id || typeof msg.ok !== 'boolean')) return;
        win.clearTimeout(timer);
        ws.blaziumLeft = function () {};
        try { ws.close(); } catch (e) { /* ignore */ }
        resolve();
      };
      timer = win.setTimeout(function () { ws.blaziumLeft(null); }, LOBBY_LEAVE_MS);
      try { ws.send(JSON.stringify(env)); } catch (e) { ws.blaziumLeft(null); }
    });
    lobbyLeaving = bye;
    bye.then(function () { if (lobbyLeaving === bye) lobbyLeaving = null; });
    return bye;
  }
  function dropLobbyWaits() {
    var open = lobbyWaits;
    lobbyWaits = {};
    Object.keys(open).forEach(function (id) { open[id](fail('NETWORK', 'the lobby connection ended', true)); });
  }
  // Sends one request and waits for the server's own answer to it.
  function lobbyAsk(ws, env) {
    return new Promise(function (resolve) {
      var timer = win.setTimeout(function () {
        delete lobbyWaits[env.id];
        resolve(fail('TIMEOUT', 'the lobby did not answer', true));
      }, LOBBY_WAIT_MS);
      lobbyWaits[env.id] = function (result) {
        win.clearTimeout(timer);
        delete lobbyWaits[env.id];
        resolve(result);
      };
      try { ws.send(JSON.stringify(env)); } catch (e) { lobbyWaits[env.id](fail('NETWORK', 'the lobby socket could not send', true)); }
    });
  }
  function lobbyAnswer(msg) {
    var take = has(lobbyWaits, str(msg.id)) ? lobbyWaits[str(msg.id)] : null;
    if (!take) return;
    // A join that waits for the script or the player's data gets ok with this state first, and its result later: a
    // `seated` notice without ok, a second ok, or a refusal.
    if (msg.ok === true && isObj(msg.payload) && msg.payload.state === 'lobby_loading') return;
    if (msg.op === 'seated') { take(ok(isObj(msg.payload) ? msg.payload : {})); return; }
    if (typeof msg.ok !== 'boolean') return;
    var err = isObj(msg.err) ? msg.err : {};
    take(msg.ok ? ok(isObj(msg.payload) ? msg.payload : {})
      : fail(str(err.code) || 'SERVER_ERROR', str(err.msg) || 'the lobby refused the request', err.retryable === true));
  }
  function lobbyEnvelope(op, payload, lobby) {
    var id = String(lobbySeq++);
    var layer = 'data';
    if (op === 'game_action') layer = 'action';
    else if (op === 'chat_lobby') layer = 'chat';
    return { v: 1, id: id, ts: Date.now(), layer: layer, op: op, lobby: lobby || '', payload: payload || {} };
  }
  function unwrapData(parsed) {
    if (isObj(parsed) && isObj(parsed.data)) return parsed.data;
    return isObj(parsed) ? parsed : {};
  }
  // Why games_service did not admit the player. A 409 with a code from 5000 on is a fault that passes.
  function admitFail(status, parsed) {
    var err = isObj(parsed.error) ? parsed.error : {};
    var message = str(err.message) || 'the lobby did not admit this player';
    var details = { status: status };
    if (err.code) details.key = str(err.code);
    if (status === 401 || status === 403) return fail('AUTH_REQUIRED', message, false, details);
    if (status === 409 && Number(err.code) < 5000) return fail('FEATURE_OFF', message, false, details);
    if (status === 400 || status === 404) return fail('BAD_REQUEST', message, false, details);
    if (status === 429) return fail('RATE_LIMITED', message, true, details);
    return fail('SERVER_ERROR', message, true, details);
  }
  async function lobbyAdmit(lobbyId) {
    var t = await getToken('lobby');
    if (t.guest) throw fail('AUTH_REQUIRED', 'sign in to use lobbies', false, { guest: true });
    var uid = gameUid();
    var path = lobbyId
      ? apiBase() + '/private/lobbies/' + encodeURIComponent(uid) + '/join'
      : apiBase() + '/private/lobbies';
    var body = { game_uid: uid };
    if (lobbyId) body.lobby_id = lobbyId;
    var res;
    try {
      res = await timedFetch(path, {
        method: 'POST', credentials: 'omit', mode: 'cors', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + t.token, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body)
      }, 10000);
    } catch (e) { throw fail('NETWORK', 'the lobby could not be reached', true); }
    var json = (await readJSON(res)).json;
    var parsed = unwrapData(json);
    if (!res.ok || !parsed.ticket) throw admitFail(res.status, isObj(json) ? json : {});
    return { ticket: str(parsed.ticket), lobby: str(parsed.lobby_id) || lobbyId || uid };
  }
  function openLobbySocket(ticket) {
    return new Promise(function (resolve, reject) {
      if (typeof win.WebSocket !== 'function') {
        reject(fail('NETWORK', 'this page cannot open a lobby socket', true));
        return;
      }
      var ws;
      try { ws = new win.WebSocket(lobbySocketURL()); } catch (e) {
        reject(fail('NETWORK', 'the lobby socket could not be opened', true));
        return;
      }
      lobbyWS = ws;
      lobbyEpoch = epoch;
      var settled = false;
      ws.onopen = function () {
        ws.blaziumAuth = lobbyAsk(ws, lobbyEnvelope('auth', { ticket: ticket, user_id: str(tokens.lobby && tokens.lobby.user_id) || authState.user_id || '', game_uid: gameUid() }, ''));
        if (!settled) { settled = true; resolve(ws); }
      };
      ws.blaziumChats = new Set();
      ws.onmessage = function (ev) {
        var msg = null;
        try { msg = JSON.parse(str(ev && ev.data)); } catch (e) { msg = null; }
        if (!isObj(msg)) return;
        if (ws.blaziumLeft) { ws.blaziumLeft(msg); return; }
        if (lobbyWS === ws) {
          lobbyAnswer(msg);
          if (typeof msg.ok === 'boolean' && ws.blaziumChats.delete(str(msg.id)) &&
              !msg.ok && isObj(msg.err) && msg.err.code === 'CHAT_REJECTED') {
            chatRejected(msg);
          }
        }
        emit('lobby.message', msg);
      };
      ws.onerror = function () {
        if (!settled) { settled = true; reject(fail('NETWORK', 'the lobby socket could not be opened', true)); }
      };
      ws.onclose = function () {
        if (!settled) { settled = true; reject(fail('NETWORK', 'the lobby socket could not be opened', true)); }
        if (ws.blaziumLeft) { ws.blaziumLeft(null); return; }
        if (lobbyWS !== ws) return;
        closeLobby();
        emit('lobby.closed', {});
      };
    });
  }
  var lobbyOpening = null; // calls at the same moment share one socket
  function ensureLobby(params) {
    if (lobbyOpening && lobbyOpening.epoch === epoch) return lobbyOpening.socket;
    var mine = { epoch: epoch, socket: null };
    lobbyOpening = mine;
    var done = function () { if (lobbyOpening === mine) lobbyOpening = null; };
    mine.socket = connectLobby(params);
    mine.socket.then(done, done);
    return mine.socket;
  }
  async function connectLobby(params) {
    if (lobbyOpen()) return lobbyWS;
    closeLobby();
    var ep = epoch;
    var left = lobbyLeft;
    if (lobbyLeaving) await lobbyLeaving;
    var entry = { ticket: str(params && params.ticket), lobby: str(params && (params.lobby_id || params.lobby)) };
    if (!entry.ticket) entry = await lobbyAdmit(entry.lobby);
    // The player can change while the service answers. The new player's own call connects then.
    if (ep !== epoch) throw fail('NETWORK', 'the sign-in changed', true);
    if (left !== lobbyLeft) throw leftFail();
    lobbyHold = entry.lobby;
    return openLobbySocket(entry.ticket);
  }
  function lobbyOpen() { return !!lobbyWS && lobbyWS.readyState === 1 && lobbyEpoch === epoch; }
  function leftFail() { return fail('NETWORK', 'the page left the lobby', true); }
  async function lobbyOp(op, payload, params) {
    var ws = lobbyWS;
    // An open socket is used at once, so a message goes out before a lobby.forget that follows it.
    if (!lobbyOpen()) {
      try { ws = await ensureLobby(params); } catch (e) { return toFail(e); }
      if (lobbyWS !== ws) return leftFail();
    }
    var lobby = str(params && (params.lobby || params.lobby_id)) || lobbyHold;
    var env = lobbyEnvelope(op, payload, lobby);
    try { ws.send(JSON.stringify(env)); } catch (e) { return fail('NETWORK', 'the lobby socket could not send', true); }
    if (op === 'chat_lobby') {
      // Only remember IDs, never the player's text. Discard unanswered IDs with the socket.
      ws.blaziumChats.add(env.id);
      if (ws.blaziumChats.size > 64) ws.blaziumChats.delete(ws.blaziumChats.values().next().value);
    }
    return ok({ request_id: env.id, lobby: lobby });
  }

  // lobby.create and lobby.join: ok only after the server made the lobby or let the player in.
  async function lobbyEnter(op, params) {
    var payload = {};
    if (op === 'join_lobby') {
      payload.lobby_id = str(params.lobby_id || params.lobby).trim();
      if (!payload.lobby_id) return fail('BAD_REQUEST', 'lobby_id is required');
      payload.game_uid = gameUid();
    } else {
      if (params.name !== undefined) payload.name = str(params.name);
      if (params.sealed !== undefined) payload.sealed = params.sealed === true;
      if (isObj(params.tags)) payload.tags = params.tags;
    }
    if (str(params.password)) payload.password = str(params.password);
    if (op === 'create_lobby' && params.max_players !== undefined) {
      if (!(Number.isInteger(params.max_players) && params.max_players > 0)) return fail('BAD_REQUEST', 'max_players must be a whole number above 0');
      payload.max_players = params.max_players;
    }
    var ws;
    try { ws = await ensureLobby(payload.lobby_id ? { lobby_id: payload.lobby_id, ticket: params.ticket } : { ticket: params.ticket }); } catch (e) { return toFail(e); }
    var auth = await ws.blaziumAuth;
    if (!auth.ok) {
      if (lobbyWS === ws) closeLobby();
      return auth;
    }
    if (lobbyWS !== ws) return leftFail();
    var answer = await lobbyAsk(ws, lobbyEnvelope(op, payload, ''));
    if (!answer.ok) return answer;
    var id = str(answer.data.lobby_id) || payload.lobby_id;
    if (!id) return fail('SERVER_ERROR', 'the lobby server named no lobby', true);
    if (lobbyWS === ws) lobbyHold = id;
    return ok(Object.assign({}, answer.data, { lobby_id: id }));
  }

  // ---------------------------------------------------------------- analytics queue, sessions and consent

  var HEX32_RE = /^[0-9a-f]{32}$/;
  var ISO_CURRENCY_RE = /^[A-Za-z]{3}$/;
  var LAUNCH_EVENTS = { session_start: 1, session_end: 1, boot_ok: 1, first_input: 1, quit: 1, crash: 1 };
  var PUBLIC_LAUNCH_MILESTONES = { session_start: 1, session_end: 1, boot_ok: 1, first_input: 1, quit: 1 };
  var HIGH_PRIORITY_EVENTS = { session_start: 1, session_end: 1, boot_ok: 1, first_input: 1, quit: 1, purchase: 1 };
  var MED_PRIORITY_EVENTS = {
    level_start: 1, level_complete: 1, level_fail: 1,
    currency_earned: 1, currency_spent: 1,
    item_acquired: 1, item_used: 1,
    match_start: 1, match_end: 1,
    tutorial_step: 1, ad_event: 1, error_event: 1
  };
  var ANALYTICS_MAX_EVENT_BYTES = 4096;
  var ANALYTICS_MAX_EVENT_FIELDS = 32;
  var ANALYTICS_MAX_BATCH_EVENTS = 100;
  var ANALYTICS_MAX_REQUEST_BYTES = 256 * 1024;
  var ANALYTICS_MAX_BEACON_BYTES = 64 * 1024;
  var ANALYTICS_MAX_GLOBAL_FIELDS = 3;
  var ANALYTICS_IDB_NAME = 'blazium_analytics_v1';

  var analyticsCfg = {
    app_id: '',
    build_id: '',
    app_version: '',
    engine_version: '',
    os_version: '',
    config_version: '',
    test_version: '',
    experiment_id: '',
    experiment_variant: '',
    experiments: {},
    endpoint: '',
    require_consent: false,
    debug_build: false,
    editor: false,
    editor_test: false,
    flush_interval_ms: 30000,
    flush_threshold: 50,
    max_queue_events: 500,
    max_queue_bytes: 1024 * 1024,
    max_queue_age_ms: 7 * 24 * 60 * 60 * 1000,
    session_timeout_ms: 30 * 60 * 1000
  };

  var analyticsActive = false;
  var analyticsReadyPromise = null;
  var analyticsDb = null;
  var storageState = 'unknown'; // 'unknown' | 'available' | 'blocked'
  var consentState = 'unknown'; // 'unknown' | 'granted' | 'denied'
  var installId = '';
  var sessionId = '';
  var sessionActive = false;
  var sessionStartedAt = 0;
  var sessionVisibleSince = 0;
  var sessionVisibleMs = 0;
  var sessionHiddenAt = 0;
  var totalPlaytimeSeconds = 0;
  var sessionCount = 0;
  var levelAttempts = {};
  var globalFields = {};
  var playerGroup = '';
  var currentScreen = '';
  var memQueue = [];
  var memQueueBytes = 0;
  var flushTimer = null;
  var flushInflight = null;
  var unloadInflightIds = {};
  var launchRows = {}; // launch events recorded in this page for the player who is signed in now
  var launchTokenRetryAt = 0;
  var retryFailures = 0;
  var nextRetryAt = 0;
  var reportingOff = false; // the service said 4033: no more events from this page

  function byteLen(text) {
    var s = str(text);
    try { if (win.TextEncoder) return new win.TextEncoder().encode(s).length; } catch (e) { /* fall through */ }
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code < 0x80) n += 1;
      else if (code < 0x800) n += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  function isHex32(v) { return HEX32_RE.test(str(v)); }
  function distinctHex32(a, b) {
    for (var i = 0; i < 8; i++) {
      var k = newKey();
      if (k !== a && k !== b && isHex32(k)) return k;
    }
    return newKey();
  }
  function clampInt(v, lo, hi) {
    var n = Math.floor(Number(v));
    if (!isFinite(n)) return lo;
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }
  function sanitizeValue(v, depth) {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'string') return v.replace(/\u0000/g, '');
    if (typeof v === 'number') return isFinite(v) ? v : undefined;
    if (typeof v === 'boolean') return v;
    if (depth >= 2) return str(v).replace(/\u0000/g, '');
    if (Array.isArray(v)) {
      var arr = [];
      for (var i = 0; i < v.length && arr.length < 32; i++) {
        var item = sanitizeValue(v[i], depth + 1);
        if (item !== undefined) arr.push(item);
      }
      return arr;
    }
    if (isObj(v)) {
      var obj = {};
      var keys = Object.keys(v);
      for (var j = 0; j < keys.length; j++) {
        var key = keys[j].replace(/\u0000/g, '');
        if (!key) continue;
        var val = sanitizeValue(v[key], depth + 1);
        if (val !== undefined) obj[key] = val;
      }
      return obj;
    }
    return undefined;
  }
  function eventPriority(name) {
    if (has(HIGH_PRIORITY_EVENTS, name)) return 3;
    if (has(MED_PRIORITY_EVENTS, name)) return 2;
    return 1;
  }
  function analyticsAppId() {
    return str(analyticsCfg.app_id).trim() || gameUid() || meta('blazium-app-id');
  }
  function analyticsBuildId() {
    return str(analyticsCfg.build_id).trim() || meta('blazium-build-id') ||
      str(init && init.game && (init.game.build_id || init.game.build_uid)).trim();
  }
  function analyticsEndpoint() {
    var ep = str(analyticsCfg.endpoint).trim();
    if (ep) return ep;
    return apiBase() + '/public/events';
  }
  function syncSessionMeta(sid) {
    if (!sid || !doc) return;
    try {
      var el = doc.querySelector ? doc.querySelector('meta[name="blazium-session-id"]') : null;
      if (el) {
        if (el.setAttribute) el.setAttribute('content', sid);
        else el.content = sid;
      }
    } catch (e) { /* ignore */ }
  }
  function readSessionMeta() {
    var m = meta('blazium-session-id');
    return isHex32(m) ? m : '';
  }
  function ensureSessionId() {
    if (isHex32(sessionId)) return sessionId;
    var fromMeta = readSessionMeta();
    if (fromMeta && fromMeta !== installId) {
      sessionId = fromMeta;
      return sessionId;
    }
    sessionId = distinctHex32(installId, '');
    syncSessionMeta(sessionId);
    return sessionId;
  }
  function getAnalyticsSessionId() {
    if (isHex32(sessionId)) return sessionId;
    return readSessionMeta();
  }
  // The session number for uses outside the game's own events. Only a yes of the player counts, not a game that never asked.
  function getAgreedSessionId() {
    return consentState === 'granted' ? getAnalyticsSessionId() : '';
  }
  function analyticsMetaKey(suffix) {
    return (analyticsAppId() || 'default') + ':' + suffix;
  }
  function isOpaqueOrigin() {
    try {
      if (loc && str(loc.origin) === 'null') return true;
      if (loc && str(loc.protocol) === 'about:') return true;
    } catch (e) { return true; }
    return false;
  }
  function openAnalyticsDb() {
    if (storageState === 'blocked') return Promise.resolve(null);
    if (analyticsDb) return Promise.resolve(analyticsDb);
    if (isOpaqueOrigin()) { storageState = 'blocked'; return Promise.resolve(null); }
    var idb = null;
    try { idb = win.indexedDB; } catch (e) { storageState = 'blocked'; return Promise.resolve(null); }
    if (!idb || typeof idb.open !== 'function') {
      storageState = 'blocked';
      return Promise.resolve(null);
    }
    return new Promise(function (resolve) {
      var settled = false;
      function done(db) {
        if (settled) return;
        settled = true;
        if (db) {
          analyticsDb = db;
          storageState = 'available';
        } else {
          storageState = 'blocked';
        }
        resolve(db);
      }
      try {
        var req = idb.open(ANALYTICS_IDB_NAME, 1);
        req.onupgradeneeded = function (ev) {
          try {
            var db = (ev && ev.target && ev.target.result) || req.result;
            if (db && db.objectStoreNames) {
              if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'event_id' });
              if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
            }
          } catch (e) { /* ignore */ }
        };
        req.onsuccess = function () { done(req.result || null); };
        req.onerror = function () { done(null); };
        req.onblocked = function () { done(null); };
      } catch (e) {
        done(null);
      }
    });
  }
  function idbPut(storeName, record) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(false);
    return new Promise(function (resolve) {
      try {
        var tx = analyticsDb.transaction(storeName, 'readwrite');
        var store = tx.objectStore(storeName);
        var req = store.put(record);
        req.onsuccess = function () { resolve(true); };
        req.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }
  function idbDelete(storeName, key) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(false);
    return new Promise(function (resolve) {
      try {
        var tx = analyticsDb.transaction(storeName, 'readwrite');
        var store = tx.objectStore(storeName);
        var req = store.delete(key);
        req.onsuccess = function () { resolve(true); };
        req.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }
  function idbClear(storeName) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(false);
    return new Promise(function (resolve) {
      try {
        var tx = analyticsDb.transaction(storeName, 'readwrite');
        var store = tx.objectStore(storeName);
        var req = store.clear();
        req.onsuccess = function () { resolve(true); };
        req.onerror = function () { resolve(false); };
      } catch (e) { resolve(false); }
    });
  }
  function idbGetAll(storeName) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve([]);
    return new Promise(function (resolve) {
      try {
        var tx = analyticsDb.transaction(storeName, 'readonly');
        var store = tx.objectStore(storeName);
        var req = store.getAll();
        req.onsuccess = function () { resolve(Array.isArray(req.result) ? req.result : []); };
        req.onerror = function () { resolve([]); };
      } catch (e) { resolve([]); }
    });
  }
  function idbGet(storeName, key) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(null);
    return new Promise(function (resolve) {
      try {
        var tx = analyticsDb.transaction(storeName, 'readonly');
        var store = tx.objectStore(storeName);
        var req = store.get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
  }
  function saveMeta(suffix, value) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(false);
    return idbPut('meta', { key: analyticsMetaKey(suffix), value: value });
  }
  function deleteMeta(suffix) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(false);
    return idbDelete('meta', analyticsMetaKey(suffix));
  }
  function loadMeta(suffix) {
    if (storageState !== 'available' || !analyticsDb) return Promise.resolve(null);
    return idbGet('meta', analyticsMetaKey(suffix)).then(function (row) { return row ? row.value : null; });
  }

  function consentAllowsTracking() {
    if (consentState === 'denied') return false;
    if (analyticsCfg.require_consent && consentState !== 'granted') return false;
    return true;
  }
  function canPersistInstallId() {
    if (storageState !== 'available') return false;
    if (consentState === 'denied') return false;
    if (analyticsCfg.require_consent && consentState !== 'granted') return false;
    return true;
  }
  function ensureInstallId() {
    if (!canPersistInstallId()) return '';
    if (isHex32(installId)) return installId;
    installId = distinctHex32(sessionId, '');
    saveMeta('install_id', installId).then(noop, noop);
    return installId;
  }
  function startFlushTimer() {
    if (reportingOff || flushTimer !== null || !consentAllowsTracking() || storageState === 'blocked') return;
    var interval = clampInt(analyticsCfg.flush_interval_ms, 1000, 3600000);
    flushTimer = win.setInterval(function () {
      if (memQueue.length > 0 && consentAllowsTracking()) flushAnalytics({ force: false }).then(noop, noop);
    }, interval);
  }
  function stopFlushTimer() {
    if (flushTimer !== null) {
      win.clearInterval(flushTimer);
      flushTimer = null;
    }
  }
  function pruneExpiredQueue() {
    var cutoff = Date.now() - Math.max(1000, analyticsCfg.max_queue_age_ms);
    var kept = [];
    var bytes = 0;
    for (var i = 0; i < memQueue.length; i++) {
      var item = memQueue[i];
      if (item.queued_at < cutoff) {
        idbDelete('queue', item.event_id).then(noop, noop);
        continue;
      }
      kept.push(item);
      bytes += item.bytes;
    }
    memQueue = kept;
    memQueueBytes = bytes;
  }
  function enforceQueueBounds() {
    pruneExpiredQueue();
    var maxEvents = Math.max(1, analyticsCfg.max_queue_events);
    var maxBytes = Math.max(4096, analyticsCfg.max_queue_bytes);
    while (memQueue.length > maxEvents || memQueueBytes > maxBytes) {
      var dropIdx = -1;
      for (var prio = 1; prio <= 3 && dropIdx < 0; prio++) {
        for (var i = 0; i < memQueue.length; i++) {
          if (memQueue[i].priority === prio) { dropIdx = i; break; }
        }
      }
      if (dropIdx < 0) dropIdx = 0;
      var removed = memQueue.splice(dropIdx, 1)[0];
      if (!removed) break;
      memQueueBytes = Math.max(0, memQueueBytes - removed.bytes);
      idbDelete('queue', removed.event_id).then(noop, noop);
    }
  }
  function removeQueueIds(ids) {
    if (!ids || !ids.length) return;
    var drop = {};
    for (var i = 0; i < ids.length; i++) {
      drop[ids[i]] = 1;
      delete launchRows[ids[i]];
      idbDelete('queue', ids[i]).then(noop, noop);
    }
    var kept = [];
    var bytes = 0;
    for (var j = 0; j < memQueue.length; j++) {
      if (drop[memQueue[j].event_id]) continue;
      kept.push(memQueue[j]);
      bytes += memQueue[j].bytes;
    }
    memQueue = kept;
    memQueueBytes = bytes;
  }
  // 4033: the project takes no reports, for example because its owner paused them. Asking again does
  // not help, so the page drops what waits and stops. The next page load tries once more.
  function reportingRefused(status, parsed) {
    if (status !== 403 || !isObj(parsed) || !isObj(parsed.error) || Number(parsed.error.code) !== 4033) return false;
    if (!reportingOff) warn('Analytics stops for this page. ' + (str(parsed.error.message) || 'Reporting is off for this project.'));
    cancelPlay();
    reportingOff = true;
    stopFlushTimer();
    memQueue = [];
    memQueueBytes = 0;
    launchRows = {};
    if (storageState === 'available') idbClear('queue').then(noop, noop);
    return true;
  }
  function reportingOffFail(parsed) {
    var said = isObj(parsed) && isObj(parsed.error) ? str(parsed.error.message) : '';
    return fail('FEATURE_OFF', said || 'reporting is off for this project', false, { status: 403, queued: 0 });
  }
  // Only the window whose usage text names play sessions may enter this path.
  // A saved analytics answer alone must never upgrade events from an earlier run.
  var play = null;
  // A grant belongs to one app and one exact version of the usage text.
  // Store the version on the same IndexedDB row as the decision. Legacy SDKs
  // can still read the string and their plain writes remove the extra field.
  var consentApp = '';
  function consentText() {
    return consentState === 'granted' && consentApp && consentApp === analyticsAppId() ? 2 : 0;
  }
  async function resumePlay(revision, scene) {
    if (revision !== playRevision || consentText() !== 2 || !sessionsAvailable() || !canPersistInstallId()) return;
    listenForWithdrawal();
    if (!play && !playOpening) playOpening = openPlay(revision, scene);
    if (playOpening) {
      var opening = playOpening;
      try { await opening; } finally { if (opening === playOpening) playOpening = null; }
    }
  }
  var playRevision = 0;
  var playOpening = null;
  var playScene = '';
  var lastPageRun = '';
  var withdrawalChannel;
  function listenForWithdrawal() {
    if (!win.BroadcastChannel || !analyticsAppId()) return;
    try {
      var channel = analyticsMetaKey('play_withdrawal');
      if (withdrawalChannel && withdrawalChannel.name === channel) return;
      if (withdrawalChannel) withdrawalChannel.close();
      withdrawalChannel = new win.BroadcastChannel(channel);
      withdrawalChannel.onmessage = function (event) {
        if (event.data === 'withdraw') {
          cancelPlay();
          consentApp = '';
          consentState = 'denied';
          installId = '';
          memQueue = [];
          memQueueBytes = 0;
          stopFlushTimer();
        }
      };
    } catch (e) { /* local withdrawal still works without shared storage */ }
  }
  function broadcastWithdrawal() {
    listenForWithdrawal();
    try { if (withdrawalChannel) withdrawalChannel.postMessage('withdraw'); } catch (e) { /* local denial still applies */ }
  }
  function sessionScene(value) {
    return typeof value === 'string' ? value.trim().slice(0, 255) : '';
  }
  function sessionsAvailable() {
    // The play host supplies one policy decision, never a student's status.
    // An old host, a private share or a failed lookup has no permission.
    return meta('blazium-play-sessions') === '1' &&
      !!analyticsAppId() && !!analyticsBuildId() &&
      (!hostUid() || analyticsAppId() === hostUid()) &&
      analyticsBuildId() === meta('blazium-build-id') &&
      !reportingOff && !analyticsCfg.editor && !analyticsCfg.editor_test &&
      !analyticsCfg.debug_build && !str(analyticsCfg.endpoint).trim() &&
      !(init && init.game && (init.game.school_project || init.game.class_project)) &&
      !(init && init.player && (init.player.child_account || init.player.child_session));
  }
  function eligibleWindow(p) {
    // Only an explicit choice on the window with the approved session wording.
    return p.text_version === 2 && p.usage === true && sessionsAvailable() &&
      (!has(p, 'school_project') || p.school_project === false) &&
      (!has(p, 'child_account') || p.child_account === false) &&
      !p.class_project && !p.child_session;
  }
  function playKey(id) { return 'play_session:' + id; }
  function releasePlay() {
    if (!play) return;
    win.clearInterval(play.timer);
    deleteMeta(playKey(play.id)).then(noop, noop);
    play.release();
    play = null;
    playScene = '';
  }
  function cancelPlay() {
    playRevision++;
    playOpening = null;
    try { win.sessionStorage.removeItem(analyticsMetaKey('page_run')); } catch (e) { /* no tab storage */ }
    if (play) {
      sessionActive = false;
      sessionVisibleSince = sessionHiddenAt = 0;
      releasePlay();
    }
    removeQueueIds(memQueue.filter(agreedRow).map(function (row) { return row.event_id; }));
  }
  async function forgetPlays() {
    var prefix = analyticsMetaKey(playKey(''));
    var metaRows = await idbGetAll('meta');
    for (var i = 0; i < metaRows.length; i++) {
      if (str(metaRows[i].key).indexOf(prefix) === 0) await idbDelete('meta', metaRows[i].key);
    }
  }
  // A lock lives for the life of a document, including a hidden tab. The
  // browser releases it after a crash. Never end a sibling's play on startup.
  function claimRun(id) {
    return new Promise(function (resolve) {
      try {
        nav.locks.request(analyticsMetaKey(playKey(id)), { ifAvailable: true }, function (lock) {
          if (!lock) { resolve(null); return; }
          return new Promise(function (release) { resolve(release); });
        }).catch(function () { resolve(null); });
      } catch (e) { resolve(null); }
    });
  }
  function agreedRow(row) { return !!row && row.agreed === true; }
  function playRecord(event, fields, id, clientTime, endId) {
    if (playScene && !fields.ending) fields.properties = { scene: playScene };
    var record = buildEventRecord(event, fields, { session_id: id, client_time: clientTime });
    if (record && record.payload.install_id) {
      // A second tab recovering stale metadata must reuse the same delivery
      // ID as the original end. The service deduplicates by event ID.
      if (event === 'session_end' && isHex32(endId)) record.event_id = record.payload.event_id = endId;
      record.agreed = true;
      record.build_id = analyticsBuildId();
    }
    return record;
  }
  async function recoverPlays(revision, hasLocks, previous, ended) {
    var prefix = analyticsMetaKey(playKey(''));
    var metaRows = await idbGetAll('meta');
    var queued = await idbGetAll('queue');
    var pending = new Map();
    metaRows.forEach(function (m) {
      if (str(m.key).indexOf(prefix) === 0 && isObj(m.value)) pending.set(m.value.session_id, []);
    });
    queued.forEach(function (r) {
      if (!agreedRow(r) || r.app_id !== analyticsAppId() || !isObj(r.payload)) return;
      if (r.queued_at < Date.now() - analyticsCfg.max_queue_age_ms || r.payload.install_id !== installId) {
        idbDelete('queue', r.event_id).then(noop, noop);
        return;
      }
      if (r.build_id !== analyticsBuildId()) return;
      var id = r.payload.session_id;
      if (!pending.has(id)) pending.set(id, []);
      pending.get(id).push(r);
    });
    for (var entry of pending) {
      var id = entry[0];
      if (revision !== playRevision) return;
      if (!isHex32(id)) continue;
      // Without Web Locks only a reload of our own tab proves the old
      // document is gone. Never mistake a suspended tab for a closed one.
      if (!hasLocks && id !== previous) continue;
      var release = hasLocks ? await claimRun(id) : noop;
      if (!release) continue;
      try {
        var prev = await loadMeta(playKey(id));
        if (revision !== playRevision) return;
        // Restore only this run's original consented records, with the original
        // event IDs. Never copy an arriving player's proof onto a saved start.
        entry[1].sort(function (a, b) { return a.queued_at - b.queued_at; }).forEach(function (row) {
          if (memQueue.some(function (q) { return q.event_id === row.event_id; })) return;
          memQueue.push(row);
          memQueueBytes += row.bytes;
        });
        if (!prev) continue;
        if (prev.install_id !== installId || prev.last_active_ms < Date.now() - analyticsCfg.max_queue_age_ms) {
          await deleteMeta(playKey(id));
          continue;
        }
        if (prev.build_id !== analyticsBuildId()) continue;
        // IndexedDB work started during pagehide can be abandoned. A synchronous
        // marker in this tab or an existing queued end wins over stale state.
        if (ended === id || entry[1].some(function (r) { return r.payload.event === 'session_end'; })) {
          await deleteMeta(playKey(id));
          continue;
        }
        var at = Math.min(Date.now(), prev.last_active_ms);
        var secs = clampInt(Math.round(prev.visible_ms / 1000), 0, 86400);
        enqueueRecord(playRecord('session_end', { seconds: secs, ending: 'recovered' }, id, Math.floor(at / 1000), prev.end_id));
        await deleteMeta(playKey(id));
      } finally { release(); }
    }
    enforceQueueBounds();
  }
  async function openPlay(revision, scene) {
    var hasLocks = false;
    try { hasLocks = nav && nav.locks && typeof nav.locks.request === 'function'; } catch (e) { /* sandbox */ }
    var sid = ensureSessionId();
    var previous = '';
    try { previous = win.sessionStorage.getItem(analyticsMetaKey('page_run')); } catch (e) { /* storage may be disabled */ }
    var ended = '';
    if (previous && previous.indexOf('ended:') === 0) ended = previous = previous.slice(6);
    // Each document owns one run. A page ID is shared with its game, but a
    // reload or duplicate tab must never continue the first document's run.
    if (sessionActive || sid === previous || sid === lastPageRun || await loadMeta(playKey(sid))) {
      sid = distinctHex32(installId, sid);
    }
    var release = hasLocks ? await claimRun(sid) : noop;
    if (!release) {
      sid = distinctHex32(installId, sid);
      release = await claimRun(sid);
    }
    if (!release) return;
    var navigation = win.performance && win.performance.getEntriesByType && win.performance.getEntriesByType('navigation')[0];
    await recoverPlays(revision, hasLocks, navigation && navigation.type === 'reload' ? previous : '', ended);
    if (revision !== playRevision || !canPersistInstallId()) { release(); return; }
    if (sessionActive) endAnalyticsSession({});
    lastPageRun = sid;
    try { win.sessionStorage.setItem(analyticsMetaKey('page_run'), sid); } catch (e) { /* no per-tab storage */ }
    playScene = sessionScene(scene);
    play = { id: sid, endId: distinctHex32(sid, installId), release: release, timer: win.setInterval(function () {
      if (!play || !sessionActive || !sessionVisibleSince || !canPersistInstallId()) return;
      if (doc && (doc.hidden === true || doc.visibilityState === 'hidden')) return;
      persistSessionMeta(false);
      // A heartbeat only updates an existing session. Never persist or retry
      // it, or include installation and experiment data in the request.
      if (reportingOff || !consentAllowsTracking()) return;
      var fields = playScene ? { properties: { scene: playScene } } : {};
      var beat = buildEventRecord('session_alive', fields, { session_id: sessionId, anonymous: true });
      if (beat) {
        beat.agreed = true;
        sendDirectNoQueue(beat).then(noop, noop);
      }
    }, 60000) };
    startAnalyticsSession({ session_id: sid });
    flushAnalytics({ force: false }).then(noop, noop);
  }
  async function consentFromWindow(params) {
    var yes = eligibleWindow(params);
    var revision = playRevision;
    if (!yes && params.usage !== false) {
      cancelPlay();
      return ok({ consent: consentState, sessions_agreed: false, session_id: '' });
    }
    if (yes) listenForWithdrawal();
    // Only this private call site can supply a versioned choice. In particular
    // no field of a public setConsent payload can opt a player in.
    await analyticsDispatch('setConsent', { analytics: yes }, yes ? { revision: revision, scene: params.scene } : null);
    if (yes && play && has(params, 'scene')) playScene = sessionScene(params.scene);
    return ok({ consent: consentState, sessions_agreed: !!play, session_id: play ? play.id : '' });
  }

  function persistSessionMeta(ended) {
    if (storageState !== 'available' || !analyticsDb || !sessionId) return;
    var now = Date.now();
    var vis = sessionVisibleMs + (sessionVisibleSince > 0 ? Math.max(0, now - sessionVisibleSince) : 0);
    if (play) {
      if (!ended) saveMeta(playKey(play.id), {
        session_id: play.id, end_id: play.endId, build_id: analyticsBuildId(), install_id: installId,
        last_active_ms: now, visible_ms: vis
      }).then(noop, noop);
      return;
    }
    saveMeta('active_session', {
      session_id: sessionId,
      started_at_ms: sessionStartedAt || now,
      last_active_ms: now,
      visible_ms: vis,
      ended: !!ended
    }).then(noop, noop);
  }
  function ensureAnalyticsReady() {
    analyticsActive = true;
    if (meta('blazium-require-consent') === '1' && !analyticsCfg._consentConfigured) {
      analyticsCfg.require_consent = true;
    }
    if (analyticsReadyPromise) return analyticsReadyPromise;
    analyticsReadyPromise = (async function () {
      var db = await openAnalyticsDb();
      if (!db) {
        storageState = 'blocked';
        installId = '';
        ensureSessionId();
        return;
      }
      var app = analyticsAppId();
      var saved = await idbGet('meta', analyticsMetaKey('consent'));
      if (app === analyticsAppId() && consentState === 'unknown' && saved &&
          (saved.value === 'granted' || saved.value === 'denied')) {
        consentState = saved.value;
        if (saved.value === 'granted' && saved.consent_text === 2) {
          consentApp = app;
          listenForWithdrawal();
        }
      }
      var savedId = await loadMeta('install_id');
      if (isHex32(savedId) && canPersistInstallId()) {
        installId = savedId;
      } else if (consentState === 'denied') {
        installId = '';
      }
      var savedAttempts = await loadMeta('attempts');
      if (isObj(savedAttempts)) levelAttempts = Object.assign({}, savedAttempts, levelAttempts);
      var savedPlaytime = await loadMeta('total_playtime_seconds');
      if (typeof savedPlaytime === 'number' && isFinite(savedPlaytime) && savedPlaytime >= 0) {
        totalPlaytimeSeconds = Math.max(totalPlaytimeSeconds, savedPlaytime);
      }
      var savedCount = await loadMeta('session_count');
      if (typeof savedCount === 'number' && isFinite(savedCount) && savedCount >= 0) {
        sessionCount = Math.max(sessionCount, savedCount);
      }
      ensureSessionId();
      if (consentState === 'denied' || reportingOff) {
        await idbClear('queue');
        memQueue = [];
        memQueueBytes = 0;
        return;
      }
      var rows = await idbGetAll('queue');
      var existing = {};
      for (var i = 0; i < memQueue.length; i++) existing[memQueue[i].event_id] = 1;
      rows.sort(function (a, b) { return (a.queued_at || 0) - (b.queued_at || 0); });
      var prefix = [];
      for (var j = 0; j < rows.length; j++) {
        var r = rows[j];
        if (!r || !r.event_id || !isObj(r.payload) || existing[r.event_id]) continue;
        if (agreedRow(r)) continue; // Replay only after validating the versioned grant.
        if (r.app_id && analyticsAppId() && r.app_id !== analyticsAppId()) continue;
        prefix.push({
          event_id: r.event_id,
          app_id: r.app_id || analyticsAppId(),
          queued_at: r.queued_at || Date.now(),
          bytes: r.bytes || byteLen(JSON.stringify(r.payload)),
          priority: r.priority || eventPriority(str(r.payload.event)),
          payload: r.payload
        });
      }
      if (prefix.length) {
        memQueue = prefix.concat(memQueue);
        memQueueBytes = 0;
        for (var k = 0; k < memQueue.length; k++) memQueueBytes += memQueue[k].bytes;
      }
      // Recover an unclosed previous session on the next start (#754).
      var prev = await loadMeta('active_session');
      if (isObj(prev) && !prev.ended && isHex32(prev.session_id) && prev.session_id !== sessionId && consentAllowsTracking()) {
        var lastMs = typeof prev.last_active_ms === 'number' && isFinite(prev.last_active_ms) ? prev.last_active_ms : Date.now();
        var minTs = Date.now() - 6 * 24 * 60 * 60 * 1000;
        var ct = Math.floor(Math.max(minTs, Math.min(Date.now(), lastMs)) / 1000);
        var prevSecs = clampInt(Math.round((prev.visible_ms || Math.max(0, lastMs - (prev.started_at_ms || lastMs))) / 1000), 0, 86400);
        enqueueRecord(buildEventRecord('session_end', { seconds: prevSecs }, { session_id: prev.session_id, client_time: ct }));
        await saveMeta('active_session', Object.assign({}, prev, { ended: true }));
      }
      enforceQueueBounds();
      startFlushTimer();
    })();
    return analyticsReadyPromise;
  }

  function buildEventRecord(name, fields, overrides) {
    overrides = isObj(overrides) ? overrides : {};
    var sid = isHex32(overrides.session_id) ? overrides.session_id : ensureSessionId();
    var iid = canPersistInstallId() ? ensureInstallId() : '';
    var anon = !iid || overrides.anonymous === true;
    var eid = distinctHex32(iid, sid);
    var ct = typeof overrides.client_time === 'number' && isFinite(overrides.client_time)
      ? Math.floor(overrides.client_time)
      : Math.floor(serverNow() / 1000);
    var ev = {
      event: name,
      event_id: eid,
      session_id: sid,
      client_time: ct,
      anonymous: anon
    };
    if (!anon && iid) {
      ev.install_id = iid;
      if (analyticsCfg.experiment_id && analyticsCfg.experiment_variant) {
        ev.experiment_id = str(analyticsCfg.experiment_id).slice(0, 64);
        ev.experiment_variant = str(analyticsCfg.experiment_variant).slice(0, 64);
      }
      if (isObj(analyticsCfg.experiments) && Object.keys(analyticsCfg.experiments).length > 0) {
        ev.experiments = clone(analyticsCfg.experiments);
      }
    }

    var isLaunch = has(LAUNCH_EVENTS, name) || name === 'session_alive';
    if (!isLaunch) {
      ev.platform = 'web';
      ev.sdk_version = 'blazium-web/' + VERSION;
      var lang = str(nav && nav.language).trim().slice(0, 32);
      if (lang) ev.language = lang;
      if (analyticsCfg.app_version) ev.app_version = str(analyticsCfg.app_version).slice(0, 64);
      if (analyticsCfg.engine_version) ev.engine_version = str(analyticsCfg.engine_version).slice(0, 64);
      if (analyticsCfg.os_version) ev.os_version = str(analyticsCfg.os_version).slice(0, 64);
      if (analyticsCfg.config_version) ev.config_version = str(analyticsCfg.config_version).slice(0, 64);
      var tv = playerGroup || analyticsCfg.test_version;
      if (tv) ev.test_version = str(tv).slice(0, 64);
      if (currentScreen && !has(fields, 'screen')) ev.screen = currentScreen;
      // Merge up to 3 global custom fields without overwriting event fields.
      var gKeys = Object.keys(globalFields);
      for (var gi = 0; gi < gKeys.length && gi < ANALYTICS_MAX_GLOBAL_FIELDS; gi++) {
        var gk = gKeys[gi];
        if (!has(ev, gk) && !has(fields, gk)) {
          var gv = sanitizeValue(globalFields[gk], 1);
          if (gv !== undefined) ev[gk] = gv;
        }
      }
    }
    var fKeys = Object.keys(fields || {});
    for (var fi = 0; fi < fKeys.length; fi++) {
      var fk = fKeys[fi].replace(/\u0000/g, '');
      if (!fk || fk === 'event' || fk === 'event_id' || fk === 'install_id' || fk === 'device_uid' || fk === 'anonymous') continue;
      if (Object.keys(ev).length >= ANALYTICS_MAX_EVENT_FIELDS && !has(ev, fk)) break;
      var fv = sanitizeValue(fields[fKeys[fi]], 1);
      if (fv !== undefined) ev[fk] = fv;
    }
    var raw = JSON.stringify(ev);
    var sz = byteLen(raw);
    if (sz > ANALYTICS_MAX_EVENT_BYTES) {
      return null;
    }
    return {
      event_id: eid,
      app_id: analyticsAppId(),
      queued_at: Date.now(),
      bytes: sz,
      priority: eventPriority(name),
      payload: ev
    };
  }

  function buildBatchEnvelope(records, maxBytes) {
    var out = [];
    var ids = [];
    // The service corrects the event times when the clock is wrong. Each attempt builds this again.
    var base = { sent_at: Math.floor(serverNow() / 1000), partial: true, events: [] };
    var agreed = records.length > 0 && agreedRow(records[0]);
    if (agreed) {
      base.sessions_agreed = true;
      base.os = 'web';
    }
    if (analyticsCfg.editor) base.editor = true;
    if (analyticsCfg.debug_build) base.debug_build = true;
    if (analyticsCfg.editor_test) base.editor_test = true;
    if (analyticsCfg.config_version) base.config_version = str(analyticsCfg.config_version).slice(0, 64);
    if (canPersistInstallId() && !(agreed && records[0].payload.event === 'session_alive')) {
      if (analyticsCfg.experiment_id && analyticsCfg.experiment_variant) {
        base.experiment_id = str(analyticsCfg.experiment_id).slice(0, 64);
        base.experiment_variant = str(analyticsCfg.experiment_variant).slice(0, 64);
      }
      if (isObj(analyticsCfg.experiments) && Object.keys(analyticsCfg.experiments).length > 0) {
        base.experiments = clone(analyticsCfg.experiments);
      }
    }
    var baseBytes = byteLen(JSON.stringify(base));
    var used = baseBytes;
    for (var i = 0; i < records.length && out.length < ANALYTICS_MAX_BATCH_EVENTS; i++) {
      var r = records[i];
      if (agreedRow(r) !== agreed) continue;
      var extra = r.bytes + (out.length > 0 ? 1 : 0);
      if (out.length > 0 && used + extra > maxBytes) break;
      if (out.length === 0 && used + extra > maxBytes) break;
      out.push(r.payload);
      ids.push(r.event_id);
      used += extra;
    }
    base.events = out;
    var body = JSON.stringify(base);
    while (out.length > 1 && byteLen(body) > maxBytes) {
      out.pop();
      ids.pop();
      base.events = out;
      body = JSON.stringify(base);
    }
    if (out.length === 0 || byteLen(body) > maxBytes) return null;
    return { body: body, ids: ids, count: out.length };
  }

  // Test mode (editor_test): print what the service said about each event.
  function printTestLine(line, problem) {
    try {
      var c = win.console;
      var out = problem ? c && c.warn : c && (c.info || c.log);
      if (out) out.call(c, '[Blazium test] ' + line);
    } catch (e) { /* ignore */ }
  }
  function explainTestBatch(batch, status, answer) {
    var body = JSON.parse(batch.body);
    if (!body.editor_test) return; // the setting may have changed since this was sent
    var sent = body.events;
    var rows = isObj(answer) && Array.isArray(answer.results) ? answer.results : [];
    var refused = isObj(answer) && Array.isArray(answer.rejected) ? answer.rejected : [];
    var error = isObj(answer) && isObj(answer.error) ? str(answer.error.message) : '';
    var find = function (list, i) { return list.filter(function (r) { return isObj(r) && r.index === i; })[0] || {}; };
    sent.forEach(function (ev, i) {
      if (!status) return printTestLine(ev.event + ': not sent. The service could not be reached.', true);
      var no = find(refused, i);
      if (status > 299 && refused.length > 0 && !has(no, 'index')) return; // sent again without the refused ones
      if (status < 200 || status > 299 || has(no, 'index')) {
        return printTestLine(ev.event + ': refused. ' + (str(find(rows, i).message) || str(no.message) || error || 'The service answered ' + status + '.'), true);
      }
      var warnings = find(rows, i).warnings;
      if (!Array.isArray(warnings) || warnings.length === 0) return printTestLine(ev.event + ': accepted.', false);
      warnings.forEach(function (w) { printTestLine(ev.event + ': accepted, but ' + str(isObj(w) && w.message), true); });
    });
  }

  // The store counts a launch when it comes with an "events" token. Only a signed-in player who said yes
  // to analytics gets one. Everyone else's events are sent as before, without a token.
  function mayCountLaunches() {
    return authState.signed_in && consentState === 'granted' && !analyticsCfg.editor_test && !analyticsCfg.editor &&
      !analyticsCfg.debug_build && !str(analyticsCfg.endpoint).trim() && analyticsAppId() === gameUid();
  }
  function launchRow(r) { return has(launchRows, r.event_id); }
  function heldLaunchToken() {
    var t = tokens.events;
    return t && t.epoch === epoch && t.exp - Date.now() > 30000 ? t.token : '';
  }
  async function launchToken() {
    if (heldLaunchToken()) return heldLaunchToken();
    if (Date.now() < launchTokenRetryAt) return '';
    var timer;
    try {
      await Promise.race([getToken('events'), new Promise(function (_, no) { timer = win.setTimeout(no, REQUEST_TIMEOUT); })]);
    } catch (e) {
      // Without a token the events are still stored, they only do not count for the store.
      launchTokenRetryAt = Date.now() + 10 * 60 * 1000;
    } finally {
      win.clearTimeout(timer);
    }
    return heldLaunchToken();
  }

  function sendDirectNoQueue(record) {
    var appId = analyticsAppId();
    var buildId = analyticsBuildId();
    if (!appId || !buildId || !win.fetch) {
      return Promise.resolve({ sent: 0, accepted: 0, rejected: 0, queued: 0, storage_blocked: true });
    }
    var batch = buildBatchEnvelope([record], ANALYTICS_MAX_BEACON_BYTES);
    if (!batch) return Promise.resolve({ sent: 0, accepted: 0, rejected: 1, queued: 0, storage_blocked: true });
    var headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-App-Id': appId,
      'X-Build-Id': buildId
    };
    return win.fetch(analyticsEndpoint(), {
      method: 'POST',
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      keepalive: record.payload.event !== 'session_alive',
      headers: headers,
      body: batch.body
    }).then(function (res) {
      if (analyticsCfg.editor_test || res.status === 403) {
        readJSON(res).then(function (read) {
          explainTestBatch(batch, res.status, read.json);
          reportingRefused(res.status, read.json);
        }).then(noop, noop);
      }
      return { sent: res && res.ok ? 1 : 0, accepted: res && res.ok ? 1 : 0, rejected: 0, queued: 0, storage_blocked: true };
    }, function () {
      explainTestBatch(batch, 0, null);
      return { sent: 0, accepted: 0, rejected: 0, queued: 0, storage_blocked: true };
    });
  }

  function enqueueRecord(record) {
    if (!record) return fail('BAD_REQUEST', 'event is larger than 4 KiB');
    if (!consentAllowsTracking()) {
      return ok({ queued: false, reason: consentState === 'denied' ? 'consent_denied' : 'consent_pending' });
    }
    if (reportingOff) return ok({ queued: false, reason: 'reporting_off' });
    if (storageState === 'blocked') {
      sendDirectNoQueue(record).then(noop, noop);
      return ok({ event_id: record.event_id, session_id: record.payload.session_id, queued: false, direct: true, anonymous: true });
    }
    var counts = consentState === 'granted' && record.payload.ending !== 'recovered' && has(LAUNCH_EVENTS, record.payload.event) && record.payload.anonymous === false && record.payload.session_id === sessionId;
    if (counts) launchRows[record.event_id] = 1;
    memQueue.push(record);
    memQueueBytes += record.bytes;
    enforceQueueBounds();
    if (storageState === 'available') {
      idbPut('queue', record).then(noop, noop);
    }
    startFlushTimer();
    // A saved launch cannot prove its player on the next visit, so it does not wait.
    var now = counts && (record.payload.event === 'boot_ok' || record.payload.event === 'crash') && mayCountLaunches();
    if (now || analyticsCfg.editor_test || memQueue.length >= Math.max(1, analyticsCfg.flush_threshold)) {
      flushAnalytics({ force: false }).then(noop, noop);
    }
    return ok({ event_id: record.event_id, session_id: record.payload.session_id, queued: true, queue_size: memQueue.length });
  }

  function parseRetryAfterMs(res) {
    var ra = headerOf(res, 'retry-after').trim();
    if (!ra) return 0;
    var secs = Number(ra);
    if (isFinite(secs) && secs > 0) return Math.min(300000, Math.round(secs * 1000));
    var ts = Date.parse(ra);
    if (!isNaN(ts)) return Math.max(0, Math.min(300000, ts - Date.now()));
    return 0;
  }

  function flushUnloadSync() {
    if (!analyticsActive || !consentAllowsTracking() || memQueue.length === 0) return false;
    var appId = analyticsAppId();
    var buildId = analyticsBuildId();
    if (!appId || !buildId) return false;
    pruneExpiredQueue();
    var pending = memQueue.filter(function (r) { return !unloadInflightIds[r.event_id]; });
    if (pending.length === 0) return false;
    var token = win.fetch && mayCountLaunches() ? heldLaunchToken() : '';
    // Keep the two independent permissions separate even during pagehide.
    var groups = [[], [], [], []];
    pending.forEach(function (r) {
      groups[(agreedRow(r) ? 0 : 2) + (token && launchRow(r) ? 0 : 1)].push(r);
    });
    var count = groups.filter(function (g) { return g.length; }).length;
    var sent = false;
    groups.forEach(function (rows, i) {
      if (rows.length) sent = sendUnloadBatch(rows, Math.floor(ANALYTICS_MAX_BEACON_BYTES / count), i % 2 ? '' : token) || sent;
    });
    return sent;
  }
  function sendUnloadBatch(pending, maxBytes, token) {
    var appId = analyticsAppId();
    var buildId = analyticsBuildId();
    var batch = buildBatchEnvelope(pending, maxBytes);
    if (!batch) return false;
    var url = analyticsEndpoint();
    var headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-App-Id': appId,
      'X-Build-Id': buildId
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (win.fetch) {
      try {
        var sentIds = batch.ids.slice();
        sentIds.forEach(function (id) { unloadInflightIds[id] = 1; });
        var p = win.fetch(url, {
          method: 'POST',
          credentials: 'omit',
          mode: 'cors',
          cache: 'no-store',
          keepalive: true,
          headers: headers,
          body: batch.body
        });
        if (p && p.then) {
          p.then(function (res) {
            sentIds.forEach(function (id) { delete unloadInflightIds[id]; });
            if (res && res.ok) removeQueueIds(sentIds);
            if (analyticsCfg.editor_test || res.status === 403) {
              return readJSON(res).then(function (read) {
                explainTestBatch(batch, res.status, read.json);
                reportingRefused(res.status, read.json);
              }).then(noop, noop);
            }
          }, function () {
            sentIds.forEach(function (id) { delete unloadInflightIds[id]; });
          });
        }
        return true;
      } catch (e) {
        batch.ids.forEach(function (id) { delete unloadInflightIds[id]; });
      }
    }
    // A beacon cannot carry the required app and build headers or confirm
    // acceptance. Leave the same event IDs queued for the next fetch.
    return false;
  }

  async function flushAnalytics(opts) {
    opts = isObj(opts) ? opts : {};
    if (storageState === 'unknown') await ensureAnalyticsReady();
    else analyticsActive = true;
    if (!consentAllowsTracking()) return ok({ sent: 0, accepted: 0, rejected: 0, queued: 0 });
    if (opts.keepalive) {
      var dispatched = flushUnloadSync();
      return ok({ sent: dispatched ? Math.min(memQueue.length, ANALYTICS_MAX_BATCH_EVENTS) : 0, keepalive: true, queued: memQueue.length });
    }
    if (flushInflight) return flushInflight;
    var p = (async function () {
      pruneExpiredQueue();
      if (memQueue.length === 0) return ok({ sent: 0, accepted: 0, rejected: 0, queued: 0 });
      if (!opts.force && Date.now() < nextRetryAt) {
        return ok({ sent: 0, accepted: 0, rejected: 0, queued: memQueue.length, backoff: true });
      }
      var appId = analyticsAppId();
      var buildId = analyticsBuildId();
      if (!appId || !buildId) {
        return fail('BAD_REQUEST', 'app_id and build_id are required to send analytics');
      }
      if (!win.fetch) return fail('NETWORK', 'fetch is not available', true);
      var totalSent = 0;
      var totalAccepted = 0;
      var totalRejected = 0;
      var maxRounds = 10;
      for (var round = 0; round < maxRounds && memQueue.length > 0; round++) {
        var records = memQueue;
        var token = '';
        if (mayCountLaunches() && memQueue.some(launchRow)) {
          token = await launchToken();
          if (!consentAllowsTracking() || memQueue.length === 0) break;
          // The player or the answer may have changed during the request.
          if (token && token === heldLaunchToken() && mayCountLaunches() && memQueue.some(launchRow)) records = memQueue.filter(launchRow);
          else { token = ''; records = memQueue; }
        }
        var batch = buildBatchEnvelope(records, ANALYTICS_MAX_REQUEST_BYTES);
        if (!batch) break;
        var headers = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-App-Id': appId,
          'X-Build-Id': buildId
        };
        if (token) headers.Authorization = 'Bearer ' + token;
        var res;
        try {
          res = await timedFetch(analyticsEndpoint(), {
            method: 'POST',
            credentials: 'omit',
            mode: 'cors',
            cache: 'no-store',
            headers: headers,
            body: batch.body
          }, REQUEST_TIMEOUT);
        } catch (e) {
          explainTestBatch(batch, 0, null);
          retryFailures++;
          nextRetryAt = Date.now() + Math.min(60000, 1000 * Math.pow(2, Math.min(6, retryFailures - 1)));
          return fail('NETWORK', 'analytics could not be delivered', true, { queued: memQueue.length });
        }
        noteDate(res);
        var parsed = (await readJSON(res)).json;
        explainTestBatch(batch, res.status, parsed);
        if (res.status >= 200 && res.status < 300) {
          retryFailures = 0;
          nextRetryAt = 0;
          removeQueueIds(batch.ids);
          totalSent += batch.count;
          var rejLen = isObj(parsed) && Array.isArray(parsed.rejected) ? parsed.rejected.length : 0;
          var acc = isObj(parsed) && typeof parsed.count === 'number' ? parsed.count : Math.max(0, batch.count - rejLen);
          totalAccepted += acc;
          totalRejected += rejLen;
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          retryFailures++;
          var ra = parseRetryAfterMs(res);
          var wait = ra > 0 ? ra : Math.min(60000, 1000 * Math.pow(2, Math.min(6, retryFailures - 1)));
          nextRetryAt = Date.now() + wait;
          return fail(res.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR', 'analytics delivery will retry later', true, { status: res.status, retry_after_ms: wait, queued: memQueue.length });
        }
        if (reportingRefused(res.status, parsed)) return reportingOffFail(parsed);
        // 4xx client error: drop only the explicitly refused rows when partial rejection is returned.
        if (isObj(parsed) && Array.isArray(parsed.rejected) && parsed.rejected.length > 0) {
          var dropIds = [];
          for (var ri = 0; ri < parsed.rejected.length; ri++) {
            var idx = parsed.rejected[ri] && parsed.rejected[ri].index;
            if (typeof idx === 'number' && idx >= 0 && idx < batch.ids.length) dropIds.push(batch.ids[idx]);
          }
          if (dropIds.length > 0) {
            removeQueueIds(dropIds);
            totalRejected += dropIds.length;
            continue;
          }
        }
        if (res.status === 400 || res.status === 413) {
          removeQueueIds(batch.ids);
          totalRejected += batch.count;
          return fail('BAD_REQUEST', 'analytics batch was refused', false, { status: res.status, queued: memQueue.length });
        }
        return fail('AUTH_REQUIRED', 'analytics app_id or build_id was refused', false, { status: res.status, queued: memQueue.length });
      }
      return ok({ sent: totalSent, accepted: totalAccepted, rejected: totalRejected, queued: memQueue.length });
    })();
    flushInflight = p;
    try { return await p; } finally { if (flushInflight === p) flushInflight = null; }
  }

  function startAnalyticsSession(params) {
    params = isObj(params) ? params : {};
    var now = Date.now();
    if (play && sessionActive) return ok({ session_id: play.id, already_active: true });
    if (isHex32(params.session_id) && params.session_id !== installId) {
      sessionId = params.session_id;
      syncSessionMeta(sessionId);
    } else if (sessionActive && params.force !== true) {
      return ok({ session_id: ensureSessionId(), already_active: true });
    } else if (params.force === true || !isHex32(sessionId)) {
      if (params.force === true) {
        sessionId = distinctHex32(installId, sessionId);
        syncSessionMeta(sessionId);
      } else {
        ensureSessionId();
      }
    }
    sessionActive = true;
    sessionStartedAt = now;
    var hidden = !!(doc && (doc.hidden === true || doc.visibilityState === 'hidden'));
    sessionVisibleSince = hidden ? 0 : now;
    sessionVisibleMs = 0;
    sessionHiddenAt = hidden ? now : 0;
    sessionCount++;
    if (storageState === 'available') {
      saveMeta('session_count', sessionCount).then(noop, noop);
      persistSessionMeta(false);
    }
    var rec = play ? playRecord('session_start', {}, sessionId) :
      buildEventRecord('session_start', {});
    var r = enqueueRecord(rec);
    if (!r.ok) return r;
    return ok(Object.assign({}, r.data, { session_id: sessionId, session_count: sessionCount }));
  }

  function endAnalyticsSession(params) {
    params = isObj(params) ? params : {};
    var now = Date.now();
    if (sessionVisibleSince > 0) {
      sessionVisibleMs += Math.max(0, now - sessionVisibleSince);
      sessionVisibleSince = 0;
    }
    var secs = params.seconds !== undefined
      ? clampInt(params.seconds, 0, 86400)
      : clampInt(Math.round(sessionVisibleMs / 1000), 0, 86400);
    var sid = ensureSessionId();
    var ct = typeof params.client_time === 'number' && isFinite(params.client_time) ? Math.floor(params.client_time) : undefined;
    sessionActive = false;
    totalPlaytimeSeconds += secs;
    if (storageState === 'available') {
      saveMeta('total_playtime_seconds', totalPlaytimeSeconds).then(noop, noop);
      persistSessionMeta(true);
    }
    var rec = play ? playRecord('session_end', { seconds: secs }, sid, ct, play.endId) :
      buildEventRecord('session_end', { seconds: secs }, { session_id: sid, client_time: ct });
    var r = enqueueRecord(rec);
    if (play && r.ok) {
      try { win.sessionStorage.setItem(analyticsMetaKey('page_run'), 'ended:' + sid); } catch (e) { /* optional */ }
    }
    releasePlay();
    if (!r.ok) return r;
    if (str(params.reason).trim().toLowerCase() === 'quit' || params.quit === true) {
      var quitRec = buildEventRecord('quit', {}, ct !== undefined ? { session_id: sid, client_time: ct } : { session_id: sid });
      if (quitRec) enqueueRecord(quitRec);
    }
    return ok(Object.assign({}, r.data, { session_id: sid, seconds: secs, total_playtime_seconds: totalPlaytimeSeconds }));
  }

  function isPublicLaunchBatch(params) {
    if (!isObj(params) || params.partial !== true || !Array.isArray(params.events) ||
        params.events.length === 0 || params.events.length > ANALYTICS_MAX_BATCH_EVENTS) {
      return false;
    }
    for (var i = 0; i < params.events.length; i++) {
      var ev = params.events[i];
      if (!isObj(ev)) return false;
      var name = str(ev.event).trim().toLowerCase();
      if (!has(PUBLIC_LAUNCH_MILESTONES, name)) return false;
    }
    return true;
  }

  function launchBuildId(params) {
    var buildId = str(params.build_id).trim() || analyticsBuildId();
    if (!buildId && Array.isArray(params.events) && isObj(params.events[0])) {
      buildId = str(params.events[0].build_id).trim();
    }
    return buildId;
  }

  async function sendPublicLaunchBatch(params) {
    if (!win.fetch) return fail('NETWORK', 'fetch is not available', true);
    var appId = analyticsAppId();
    var buildId = launchBuildId(params);
    if (!appId || !buildId) {
      return fail('BAD_REQUEST', 'app_id and build_id are required to send launch events');
    }
    var fallbackSid = ensureSessionId();
    var nowSec = Math.floor(serverNow() / 1000);
    var clean = [];
    for (var i = 0; i < params.events.length; i++) {
      var src = params.events[i];
      var name = str(src.event).trim().toLowerCase();
      var sid = isHex32(src.session_id) ? src.session_id : fallbackSid;
      var eid = isHex32(src.event_id) && src.event_id !== sid ? src.event_id : distinctHex32('', sid);
      var ct = typeof src.client_time === 'number' && isFinite(src.client_time) ? Math.floor(src.client_time) : nowSec;
      var row = {
        event: name,
        event_id: eid,
        session_id: sid,
        client_time: ct,
        anonymous: true
      };
      if (name === 'session_end') {
        row.seconds = clampInt(src.seconds !== undefined ? src.seconds : 0, 0, 86400);
      } else if (name === 'boot_ok' || name === 'first_input') {
        row.ms = clampInt(src.ms !== undefined ? src.ms : 0, 0, 600000);
      }
      clean.push(row);
    }
    if (reportingOff) return reportingOffFail(null);
    var envelope = { partial: true, events: clean };
    if (params.editor === true || analyticsCfg.editor) envelope.editor = true;
    if (params.debug_build === true || analyticsCfg.debug_build) envelope.debug_build = true;
    if (params.editor_test === true || analyticsCfg.editor_test) envelope.editor_test = true;
    var res;
    try {
      res = await timedFetch(analyticsEndpoint(), {
        method: 'POST',
        credentials: 'omit',
        mode: 'cors',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-App-Id': appId,
          'X-Build-Id': buildId
        },
        body: JSON.stringify(envelope)
      }, REQUEST_TIMEOUT);
    } catch (e) {
      return fail('NETWORK', 'launch events could not be delivered', true);
    }
    noteDate(res);
    var parsed = (await readJSON(res)).json;
    if (res.status >= 200 && res.status < 300) {
      return ok(isObj(parsed) ? parsed : { ok: true, count: clean.length, inserted: clean.length, rejected: [] });
    }
    if (res.status === 429 || res.status >= 500) {
      return fail(res.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR', 'launch events will retry later', true, { status: res.status });
    }
    if (reportingRefused(res.status, parsed)) return reportingOffFail(parsed);
    var msg = isObj(parsed) && isObj(parsed.error) && typeof parsed.error.message === 'string'
      ? parsed.error.message
      : (isObj(parsed) && typeof parsed.error === 'string' ? parsed.error : 'launch events were refused');
    return fail(res.status === 400 || res.status === 413 || res.status === 422 ? 'BAD_REQUEST' : 'AUTH_REQUIRED', msg, false, { status: res.status });
  }

  function onAnalyticsVisibility(visible, isPagehide) {
    if (!analyticsActive) return;
    var now = Date.now();
    if (!visible) {
      if (sessionActive && sessionVisibleSince > 0) {
        sessionVisibleMs += Math.max(0, now - sessionVisibleSince);
        sessionVisibleSince = 0;
      }
      if (!sessionHiddenAt) sessionHiddenAt = now;
      if (isPagehide) playRevision++;
      if (isPagehide && sessionActive) {
        endAnalyticsSession({ seconds: clampInt(Math.round(sessionVisibleMs / 1000), 0, 86400) });
      } else if (sessionActive) {
        persistSessionMeta(false);
      }
      flushUnloadSync();
      return;
    }
    if (!play && sessionActive && sessionHiddenAt > 0 && (now - sessionHiddenAt) >= analyticsCfg.session_timeout_ms) {
      var pauseAt = sessionHiddenAt;
      sessionHiddenAt = 0;
      if (sessionActive) {
        endAnalyticsSession({ seconds: clampInt(Math.round(sessionVisibleMs / 1000), 0, 86400), client_time: Math.floor(pauseAt / 1000) });
      }
      startAnalyticsSession({ force: true });
      return;
    }
    sessionHiddenAt = 0;
    if (sessionActive && !sessionVisibleSince) sessionVisibleSince = now;
  }

  function pickFields(src, allowed) {
    var out = {};
    for (var i = 0; i < allowed.length; i++) {
      var k = allowed[i];
      if (has(src, k) && src[k] !== undefined && src[k] !== null) out[k] = src[k];
    }
    return out;
  }

  async function analyticsDispatch(action, params, windowChoice) {
    params = isObj(params) ? params : {};
    if (action === 'configure') {
      if ((typeof params.app_id === 'string' && params.app_id.trim() !== analyticsAppId()) ||
          (typeof params.build_id === 'string' && params.build_id.trim() !== analyticsBuildId()) ||
          (typeof params.endpoint === 'string' && params.endpoint.trim() !== analyticsCfg.endpoint) ||
          params.editor || params.editor_test || params.debug_build) cancelPlay();
      if (typeof params.app_id === 'string') analyticsCfg.app_id = params.app_id.trim();
      if (typeof params.build_id === 'string') analyticsCfg.build_id = params.build_id.trim();
      if (typeof params.app_version === 'string') analyticsCfg.app_version = params.app_version.trim();
      if (typeof params.engine_version === 'string') analyticsCfg.engine_version = params.engine_version.trim();
      if (typeof params.os_version === 'string') analyticsCfg.os_version = params.os_version.trim();
      if (typeof params.config_version === 'string') analyticsCfg.config_version = params.config_version.trim();
      if (typeof params.test_version === 'string') analyticsCfg.test_version = params.test_version.trim();
      if (typeof params.endpoint === 'string') analyticsCfg.endpoint = params.endpoint.trim();
      if (typeof params.require_consent === 'boolean') {
        analyticsCfg.require_consent = params.require_consent;
        analyticsCfg._consentConfigured = true;
      }
      if (typeof params.debug_build === 'boolean') analyticsCfg.debug_build = params.debug_build;
      if (typeof params.editor === 'boolean') analyticsCfg.editor = params.editor;
      if (typeof params.editor_test === 'boolean') analyticsCfg.editor_test = params.editor_test;
      if (typeof params.flush_interval_ms === 'number' && isFinite(params.flush_interval_ms)) {
        analyticsCfg.flush_interval_ms = clampInt(params.flush_interval_ms, 1000, 3600000);
      }
      if (typeof params.flush_threshold === 'number' && isFinite(params.flush_threshold)) {
        analyticsCfg.flush_threshold = clampInt(params.flush_threshold, 1, 100);
      }
      if (typeof params.max_queue_events === 'number' && isFinite(params.max_queue_events)) {
        analyticsCfg.max_queue_events = clampInt(params.max_queue_events, 1, 10000);
      }
      if (typeof params.max_queue_bytes === 'number' && isFinite(params.max_queue_bytes)) {
        analyticsCfg.max_queue_bytes = clampInt(params.max_queue_bytes, 4096, 5 * 1024 * 1024);
      }
      if (typeof params.max_queue_age_ms === 'number' && isFinite(params.max_queue_age_ms)) {
        analyticsCfg.max_queue_age_ms = clampInt(params.max_queue_age_ms, 1000, 30 * 24 * 60 * 60 * 1000);
      }
      if (typeof params.session_timeout_ms === 'number' && isFinite(params.session_timeout_ms)) {
        analyticsCfg.session_timeout_ms = clampInt(params.session_timeout_ms, 1000, 24 * 60 * 60 * 1000);
      }
      await ensureAnalyticsReady();
      await resumePlay(playRevision);
      return ok({
        app_id: analyticsAppId(),
        build_id: analyticsBuildId(),
        session_id: ensureSessionId(),
        storage_available: storageState === 'available'
      });
    }

    await ensureAnalyticsReady();

    switch (action) {
      case 'getState':
        return ok({
          app_id: analyticsAppId(),
          build_id: analyticsBuildId(),
          session_id: ensureSessionId(),
          session_active: sessionActive,
          install_id: canPersistInstallId() ? installId : '',
          consent: consentState,
          consent_text: sessionsAvailable() ? consentText() : 0,
          consent_required: analyticsCfg.require_consent,
          sessions_available: sessionsAvailable(),
          sessions_agreed: !!play,
          queued: memQueue.length,
          queued_bytes: memQueueBytes,
          storage_available: storageState === 'available',
          total_playtime_seconds: totalPlaytimeSeconds,
          session_count: sessionCount,
          current_screen: currentScreen,
          player_group: playerGroup
        });
      case 'setConsentFromWindow':
        return consentFromWindow(params);
      case 'setScene':
        if (play) playScene = sessionScene(params.scene);
        return ok({});
      case 'setConsent': {
        var allowed = has(params, 'analytics') ? params.analytics === true : params.consent === true;
        // A no to analytics or to errors also stops the error reports of the page. A yes is not passed on:
        // the page asks the player itself.
        if (win.blaziumErrorReports && (params.errors === false || (!allowed && params.errors !== true))) {
          win.blaziumErrorReports.off();
        }
        if (typeof params.required === 'boolean') {
          analyticsCfg.require_consent = params.required;
          analyticsCfg._consentConfigured = true;
        }
        var revision = playRevision;
        if (windowChoice && (windowChoice.revision !== revision || !sessionsAvailable())) {
          return ok({ consent: consentState });
        }
        consentState = allowed ? 'granted' : 'denied';
        if (!allowed) {
          consentApp = '';
          broadcastWithdrawal();
          cancelPlay();
          stopFlushTimer();
          memQueue = [];
          memQueueBytes = 0;
          installId = '';
          rcForgetPlayer();
          if (storageState === 'available') {
            await saveMeta('consent', 'denied');
            await idbClear('queue');
            await forgetPlays();
            await deleteMeta('active_session');
            await deleteMeta('install_id');
          }
          return ok({ consent: 'denied', queued: 0, install_id: '' });
        }
        if (storageState === 'available') {
          if (windowChoice) consentApp = analyticsAppId();
          var row = { key: analyticsMetaKey('consent'), value: 'granted' };
          if (consentText() === 2) row.consent_text = 2;
          await idbPut('meta', row);
          if (revision === playRevision && consentState === 'granted') {
            ensureInstallId();
            await resumePlay(revision, windowChoice && windowChoice.scene);
          }
        }
        startFlushTimer();
        return ok({ consent: 'granted', install_id: canPersistInstallId() ? installId : '', storage_available: storageState === 'available' });
      }
      case 'resetInstallId': {
        cancelPlay();
        if (!canPersistInstallId()) {
          installId = '';
          return ok({ install_id: '', storage_available: storageState === 'available' });
        }
        installId = distinctHex32(sessionId, installId);
        await saveMeta('install_id', installId);
        return ok({ install_id: installId });
      }
      case 'deleteMyData': {
        consentApp = '';
        broadcastWithdrawal();
        cancelPlay();
        stopFlushTimer();
        memQueue = [];
        memQueueBytes = 0;
        installId = '';
        levelAttempts = {};
        totalPlaytimeSeconds = 0;
        sessionCount = 0;
        globalFields = {};
        playerGroup = '';
        consentState = 'denied';
        rcForgetPlayer();
        if (win.blaziumErrorReports) win.blaziumErrorReports.off();
        if (storageState === 'available') {
          await idbClear('queue');
          await idbClear('meta');
          await saveMeta('consent', 'denied');
        }
        return ok({ cleared: true, consent: 'denied' });
      }
      case 'setGlobalFields': {
        if (params.clear === true) { globalFields = {}; return ok({ global_fields: {} }); }
        var src = isObj(params.fields) ? params.fields : params;
        var next = Object.assign({}, globalFields);
        Object.keys(src).forEach(function (k) {
          if (k === 'clear' || k === 'fields') return;
          if (src[k] === null || src[k] === undefined || src[k] === '') delete next[k];
          else next[k] = src[k];
        });
        var keys = Object.keys(next);
        if (keys.length > ANALYTICS_MAX_GLOBAL_FIELDS) {
          return fail('BAD_REQUEST', 'at most 3 global fields are allowed');
        }
        globalFields = next;
        return ok({ global_fields: clone(globalFields) });
      }
      case 'setPlayerGroup': {
        var g = str(has(params, 'group') ? params.group : params.test_version).trim().slice(0, 64);
        playerGroup = g;
        return ok({ player_group: playerGroup });
      }
      case 'startSession':
        return startAnalyticsSession(params);
      case 'endSession':
        return endAnalyticsSession(params);
      case 'bootOk':
        return enqueueRecord(buildEventRecord('boot_ok', { ms: clampInt(params.ms !== undefined ? params.ms : 0, 0, 600000) }));
      case 'firstInput':
        return enqueueRecord(buildEventRecord('first_input', { ms: clampInt(params.ms !== undefined ? params.ms : 0, 0, 600000) }));
      case 'quit':
        return enqueueRecord(buildEventRecord('quit', {}));
      case 'flush':
        return flushAnalytics({ force: true, keepalive: params.keepalive === true });
      case 'track': {
        var evName = str(params.name || params.event).trim().toLowerCase();
        if (!evName || evName.length > 128) return fail('BAD_REQUEST', 'event name is required');
        var merged = {};
        if (isObj(params.properties)) Object.assign(merged, params.properties);
        if (isObj(params.fields)) Object.assign(merged, params.fields);
        Object.keys(params).forEach(function (k) {
          if (k === 'name' || k === 'event' || k === 'fields' || k === 'properties') return;
          if (!has(merged, k)) merged[k] = params[k];
        });
        return enqueueRecord(buildEventRecord(evName, merged));
      }
      case 'levelStart':
      case 'levelComplete':
      case 'levelFail': {
        var level = str(params.level).trim();
        if (!level) return fail('BAD_REQUEST', 'level is required');
        var lf = pickFields(params, ['world', 'stage', 'score', 'attempt', 'seconds', 'reason']);
        lf.level = level;
        if (action === 'levelStart') {
          var nextAttempt = (levelAttempts[level] || 0) + 1;
          levelAttempts[level] = nextAttempt;
          if (lf.attempt === undefined) lf.attempt = nextAttempt;
          if (storageState === 'available') saveMeta('attempts', levelAttempts).then(noop, noop);
          return enqueueRecord(buildEventRecord('level_start', lf));
        }
        if (lf.attempt === undefined) lf.attempt = levelAttempts[level] || 1;
        return enqueueRecord(buildEventRecord(action === 'levelComplete' ? 'level_complete' : 'level_fail', lf));
      }
      case 'currencyEarned':
      case 'currencySpent': {
        var currency = str(params.currency).trim();
        var amt = Number(params.amount);
        if (!currency) return fail('BAD_REQUEST', 'currency is required');
        if (!isFinite(amt) || amt <= 0) return fail('BAD_REQUEST', 'amount must be greater than 0');
        var cf = pickFields(params, ['item_type', 'item_id', 'balance']);
        cf.currency = currency;
        cf.amount = amt;
        return enqueueRecord(buildEventRecord(action === 'currencyEarned' ? 'currency_earned' : 'currency_spent', cf));
      }
      case 'itemAcquired':
      case 'itemUsed': {
        var itemId = str(params.item_id).trim();
        if (!itemId) return fail('BAD_REQUEST', 'item_id is required');
        var itf = pickFields(params, ['item_type', 'amount', 'source']);
        itf.item_id = itemId;
        return enqueueRecord(buildEventRecord(action === 'itemAcquired' ? 'item_acquired' : 'item_used', itf));
      }
      case 'matchStart':
      case 'matchEnd': {
        var mf = pickFields(params, ['mode', 'map', 'result', 'score', 'seconds', 'players']);
        return enqueueRecord(buildEventRecord(action === 'matchStart' ? 'match_start' : 'match_end', mf));
      }
      case 'tutorialStep': {
        if (params.step === undefined || params.step === null || str(params.step).trim() === '') {
          return fail('BAD_REQUEST', 'step is required');
        }
        var tf = pickFields(params, ['step', 'name', 'completed']);
        return enqueueRecord(buildEventRecord('tutorial_step', tf));
      }
      case 'uiAction': {
        var uiName = str(params.name).trim();
        if (!uiName) return fail('BAD_REQUEST', 'name is required');
        var uf = pickFields(params, ['screen']);
        uf.name = uiName;
        if (!uf.screen && currentScreen) uf.screen = currentScreen;
        return enqueueRecord(buildEventRecord('ui_action', uf));
      }
      case 'screen': {
        var sc = str(params.screen || params.name).trim();
        if (!sc) return fail('BAD_REQUEST', 'screen name is required');
        currentScreen = sc;
        var sf = Object.assign({}, isObj(params.fields) ? params.fields : {});
        sf.name = 'screen_view';
        sf.screen = sc;
        return enqueueRecord(buildEventRecord('ui_action', sf));
      }
      case 'purchase': {
        var pCur = str(params.currency).trim().toUpperCase();
        var pAmt = Number(params.amount);
        var pItem = str(params.item_id).trim();
        if (!ISO_CURRENCY_RE.test(pCur)) return fail('BAD_REQUEST', 'currency must be a 3-letter ISO code');
        if (!isFinite(pAmt) || Math.floor(pAmt) !== pAmt || pAmt <= 0) return fail('BAD_REQUEST', 'amount must be positive integer cents');
        if (!pItem) return fail('BAD_REQUEST', 'item_id is required');
        var pf = pickFields(params, ['item_type', 'place', 'store', 'transaction_id']);
        pf.currency = pCur;
        pf.amount = pAmt;
        pf.item_id = pItem;
        return enqueueRecord(buildEventRecord('purchase', pf));
      }
      case 'adEvent':
      case 'ad': {
        var adAction = str(params.action).trim().toLowerCase();
        var adType = str(params.ad_type).trim().toLowerCase();
        if (!adAction || !adType) return fail('BAD_REQUEST', 'action and ad_type are required');
        var af = pickFields(params, ['network', 'placement', 'revenue', 'currency', 'reason', 'seconds']);
        if (af.currency !== undefined) {
          var adCur = str(af.currency).trim().toUpperCase();
          if (adCur) af.currency = adCur;
          else delete af.currency;
        }
        af.action = adAction;
        af.ad_type = adType;
        return enqueueRecord(buildEventRecord('ad_event', af));
      }
      case 'errorEvent':
      case 'error': {
        var sev = str(params.severity).trim();
        var msg = str(params.message).trim();
        if (!sev || !msg) return fail('BAD_REQUEST', 'severity and message are required');
        var ef = pickFields(params, ['where']);
        ef.severity = sev;
        ef.message = msg;
        return enqueueRecord(buildEventRecord('error_event', ef));
      }
      default:
        return fail('BAD_REQUEST', 'unknown analytics action ' + action);
    }
  }

  // ---------------------------------------------------------------- remote config (#780)

  var RC_ENDPOINT = 'https://api.blazium.online/api/v1/public/config';
  var RC_DEFAULT_REFRESH_MS = 300000;
  var RC_MIN_REFRESH_MS = 30000;
  var rcCfg = {
    app_id: '',
    build_id: '',
    channel: 'stable',
    endpoint: '',
    refresh_interval_ms: RC_DEFAULT_REFRESH_MS
  };
  var rcState = {
    loaded_for: '',
    version: '',
    etag: '',
    channel: 'stable',
    values: {},
    experiment_id: '',
    experiment_variant: '',
    experiments: {},
    updated_at: 0,
    cached: false
  };
  var rcInflight = null;
  var rcTimer = null;
  var rcPersonal = false; // the values were chosen for the signed-in player
  var rcGroups = false; // the game has values for a group of players

  function rcClearExperiments() {
    rcState.experiment_id = '';
    rcState.experiment_variant = '';
    rcState.experiments = {};
    analyticsCfg.experiment_id = '';
    analyticsCfg.experiment_variant = '';
    analyticsCfg.experiments = {};
  }

  function rcNormalizeExperiments(data) {
    var map = {};
    if (isObj(data)) {
      if (Array.isArray(data.experiments)) {
        for (var i = 0; i < data.experiments.length && Object.keys(map).length < 5; i++) {
          var item = data.experiments[i];
          if (!isObj(item)) continue;
          var eid = str(item.experiment_id).trim().slice(0, 64);
          var evar = str(item.experiment_variant).trim().slice(0, 64);
          if (eid && evar) map[eid] = evar;
        }
      } else if (isObj(data.experiments)) {
        var keys = Object.keys(data.experiments).sort();
        for (var ki = 0; ki < keys.length && Object.keys(map).length < 5; ki++) {
          var k = str(keys[ki]).trim().slice(0, 64);
          var v = str(data.experiments[keys[ki]]).trim().slice(0, 64);
          if (k && v) map[k] = v;
        }
      }
      var primaryId = str(data.experiment_id).trim().slice(0, 64);
      var primaryVar = str(data.experiment_variant).trim().slice(0, 64);
      if (primaryId && primaryVar && !has(map, primaryId) && Object.keys(map).length < 5) {
        map[primaryId] = primaryVar;
      }
      if ((!primaryId || !primaryVar) && Object.keys(map).length > 0) {
        var firstKey = Object.keys(map).sort()[0];
        primaryId = firstKey;
        primaryVar = map[firstKey];
      }
      return { experiment_id: primaryId, experiment_variant: primaryVar, experiments: map };
    }
    return { experiment_id: '', experiment_variant: '', experiments: {} };
  }

  function rcAppId() { return str(rcCfg.app_id || analyticsAppId() || gameUid()).trim(); }
  function rcBuildId() { return str(rcCfg.build_id || analyticsBuildId() || 'web').trim(); }
  function rcEndpoint() { return str(rcCfg.endpoint).trim() || RC_ENDPOINT; }
  function rcStorageKey(appId) { return 'blazium:rc:' + appId; }

  function rcLoadCache(appId) {
    if (!appId) return false;
    if (rcState.loaded_for === appId) return rcState.cached;
    rcPersonal = false;
    rcState = { loaded_for: appId, version: '', etag: '', channel: rcCfg.channel || 'stable', values: {}, experiment_id: '', experiment_variant: '', experiments: {}, updated_at: 0, cached: false };
    try {
      if (!win.localStorage || typeof win.localStorage.getItem !== 'function') return false;
      var raw = win.localStorage.getItem(rcStorageKey(appId));
      if (!raw) return false;
      var parsed = JSON.parse(raw);
      if (!isObj(parsed) || !isObj(parsed.values)) return false;
      rcState.version = str(parsed.version).trim();
      rcState.etag = str(parsed.etag).trim();
      rcState.channel = str(parsed.channel || rcCfg.channel || 'stable').trim() || 'stable';
      rcState.values = clone(parsed.values);
      rcState.updated_at = typeof parsed.updated_at === 'number' ? parsed.updated_at : 0;
      rcState.cached = true;
      if (rcState.version && !analyticsCfg.config_version) {
        analyticsCfg.config_version = rcState.version;
      }
      if (parsed.experiment_id && !canPersistInstallId()) {
        // The storage may not be open yet. Without the tag the server answers in full,
        // and the names of the tests come back with it.
        rcState.etag = '';
        if (!consentAllowsTracking()) rcState.values = {};
      }
      if (canPersistInstallId()) {
        var cachedExp = rcNormalizeExperiments(parsed);
        rcState.experiment_id = cachedExp.experiment_id;
        rcState.experiment_variant = cachedExp.experiment_variant;
        rcState.experiments = cachedExp.experiments;
        analyticsCfg.experiment_id = cachedExp.experiment_id;
        analyticsCfg.experiment_variant = cachedExp.experiment_variant;
        analyticsCfg.experiments = clone(cachedExp.experiments);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function rcSaveCache(appId) {
    // Somebody else may open the page next. The normal values stay saved.
    if (!appId || rcPersonal) return;
    try {
      if (!win.localStorage || typeof win.localStorage.setItem !== 'function') return;
      var payload = {
        version: rcState.version,
        etag: rcState.etag,
        channel: rcState.channel,
        values: rcState.values,
        updated_at: rcState.updated_at
      };
      if (canPersistInstallId() && rcState.experiment_id && rcState.experiment_variant) {
        payload.experiment_id = rcState.experiment_id;
        payload.experiment_variant = rcState.experiment_variant;
        payload.experiments = rcState.experiments;
      }
      win.localStorage.setItem(rcStorageKey(appId), JSON.stringify(payload));
    } catch (e) { /* storage may be blocked in sandboxed frames */ }
  }

  function rcClearCache(appId) {
    rcPersonal = false;
    rcState = { loaded_for: appId || '', version: '', etag: '', channel: rcCfg.channel || 'stable', values: {}, experiment_id: '', experiment_variant: '', experiments: {}, updated_at: 0, cached: false };
    analyticsCfg.config_version = '';
    rcClearExperiments();
    if (!appId) return;
    try {
      if (win.localStorage && typeof win.localStorage.removeItem === 'function') {
        win.localStorage.removeItem(rcStorageKey(appId));
      }
    } catch (e) { /* ignore */ }
  }

  // A player who says no to analytics gets the normal values again, not those of a test.
  function rcForgetPlayer() {
    var appId = rcAppId();
    var cached = rcLoadCache(appId);
    rcClearExperiments();
    if (!appId || (!cached && !rcInflight)) return;
    rcClearCache(appId);
    var again = function () { return refreshRemoteConfig({ force: true }); };
    (rcInflight ? rcInflight.then(again, again) : again()).then(noop, noop);
  }

  // Values for a group belong to the player who was signed in.
  function rcLoginChanged() {
    if (rcPersonal) return rcForgetPlayer();
    var again = function () { return rcGroups ? refreshRemoteConfig({ force: true }) : null; };
    if (rcInflight || rcGroups) (rcInflight || Promise.resolve()).then(again, again).then(noop, noop);
  }

  // A developer can give a group of players other values. The service says when a game has such values.
  // Only then, and only for a signed-in player who said yes to analytics, the SDK asks with a token.
  function rcMayAsk(appId) {
    return mayCountLaunches() && canPersistInstallId() && appId === gameUid() && !str(rcCfg.endpoint).trim();
  }

  function rcStopTimer() {
    if (rcTimer !== null) {
      win.clearInterval(rcTimer);
      rcTimer = null;
    }
  }

  function rcStartTimer() {
    rcStopTimer();
    if (rcCfg.refresh_interval_ms <= 0) return;
    var ms = Math.max(RC_MIN_REFRESH_MS, rcCfg.refresh_interval_ms);
    rcTimer = win.setInterval(function () {
      refreshRemoteConfig({}).then(noop, noop);
    }, ms);
  }

  async function rcRolloutKey(appId) {
    // Remote config works without analytics consent and never sends an install ID
    // when analytics is denied or not consented.
    if (!canPersistInstallId() || !installId) return '';
    try {
      if (win.crypto && win.crypto.subtle && typeof win.crypto.subtle.digest === 'function' && win.TextEncoder) {
        var bytes = new win.TextEncoder().encode('rc:v1:' + appId + ':' + installId);
        var digest = await win.crypto.subtle.digest('SHA-256', bytes);
        var arr = new Uint8Array(digest);
        var hex = '';
        for (var i = 0; i < arr.length; i++) hex += (arr[i] < 16 ? '0' : '') + arr[i].toString(16);
        return hex;
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  async function refreshRemoteConfig(params) {
    params = isObj(params) ? params : {};
    var appId = str(params.app_id).trim() || rcAppId();
    var buildId = str(params.build_id).trim() || rcBuildId();
    var channel = str(params.channel).trim().toLowerCase() || rcCfg.channel || 'stable';
    if (!appId || !buildId) return fail('BAD_REQUEST', 'app_id and build_id are required');
    rcLoadCache(appId);
    if (rcInflight) return rcInflight;
    if (!win.fetch) {
      return ok({ version: rcState.version, channel: rcState.channel, values: clone(rcState.values), cached: rcState.cached, offline: true });
    }
    var p = (async function () {
      var q = {
        app_id: appId,
        build_id: buildId,
        platform: 'web',
        channel: channel
      };
      var lang = str(nav && nav.language).trim().replace(/_/g, '-').toLowerCase();
      if (lang) q.language = lang;
      if (consentAllowsTracking() && storageState === 'available') {
        q.new_player = sessionCount <= 1 ? 'true' : 'false';
      }
      var rk = await rcRolloutKey(appId);
      if (rk) q.rollout_key = rk;
      var url = rcEndpoint() + '?' + queryString(q);
      var headers = {
        Accept: 'application/json',
        'X-App-Id': appId,
        'X-Build-Id': buildId
      };
      if (rcState.etag && params.force !== true) {
        headers['If-None-Match'] = rcState.etag;
      }
      var res, parsed, data, token, at;
      var asks = !!rk && rcGroups && rcMayAsk(appId);
      try {
        for (;;) {
          at = epoch;
          token = asks ? await launchToken() : '';
          if (token) headers.Authorization = 'Bearer ' + token;
          res = await timedFetch(url, {
            method: 'GET',
            credentials: 'omit',
            mode: 'cors',
            cache: 'no-store',
            headers: headers
          }, REQUEST_TIMEOUT);
          parsed = res.ok ? (await readJSON(res)).json : null;
          data = isObj(parsed) && isObj(parsed.data) ? parsed.data : parsed;
          if (isObj(data)) rcGroups = data.player_groups === true;
          if (asks || !rk || !rcGroups || !rcMayAsk(appId)) break;
          asks = true;
        }
      } catch (e) {
        return ok({ version: rcState.version, channel: rcState.channel, values: clone(rcState.values), cached: rcState.cached, offline: true });
      }
      if (res.status === 304) {
        return ok({ version: rcState.version, channel: rcState.channel, values: clone(rcState.values), not_modified: true, cached: rcState.cached });
      }
      if (!res.ok) {
        return ok({ version: rcState.version, channel: rcState.channel, values: clone(rcState.values), cached: rcState.cached, status: res.status });
      }
      if (!isObj(data) || !isObj(data.values)) {
        return ok({ version: rcState.version, channel: rcState.channel, values: clone(rcState.values), cached: rcState.cached });
      }
      if ((rk && !canPersistInstallId()) || (token && at !== epoch)) {
        // The player said no or somebody else signed in while this answer was on its way.
        return ok({ version: rcState.version, channel: rcState.channel, values: clone(rcState.values), cached: rcState.cached });
      }
      var nextValues = clone(data.values);
      var nextVersion = str(data.version).trim();
      var nextChannel = str(data.channel || channel).trim() || 'stable';
      var nextEtag = headerOf(res, 'etag').trim();
      var allowExperiments = canPersistInstallId() && !!rk;
      var nextExp = allowExperiments ? rcNormalizeExperiments(data) : { experiment_id: '', experiment_variant: '', experiments: {} };
      var prevJson = JSON.stringify(rcState.values);
      var nextJson = JSON.stringify(nextValues);
      var changed = prevJson !== nextJson || rcState.version !== nextVersion || rcState.experiment_id !== nextExp.experiment_id || rcState.experiment_variant !== nextExp.experiment_variant;
      rcPersonal = !!token;
      rcState.values = nextValues;
      rcState.version = nextVersion;
      rcState.channel = nextChannel;
      rcState.experiment_id = nextExp.experiment_id;
      rcState.experiment_variant = nextExp.experiment_variant;
      rcState.experiments = nextExp.experiments;
      if (nextEtag) rcState.etag = nextEtag;
      rcState.updated_at = Date.now();
      rcState.cached = true;
      if (nextVersion) analyticsCfg.config_version = nextVersion;
      analyticsCfg.experiment_id = nextExp.experiment_id;
      analyticsCfg.experiment_variant = nextExp.experiment_variant;
      analyticsCfg.experiments = clone(nextExp.experiments);
      rcSaveCache(appId);
      if (changed) {
        emit('config.updated', {
          version: rcState.version,
          channel: rcState.channel,
          values: clone(rcState.values),
          experiment_id: rcState.experiment_id,
          experiment_variant: rcState.experiment_variant,
          experiments: clone(rcState.experiments)
        });
      }
      return ok({
        version: rcState.version,
        channel: rcState.channel,
        values: clone(rcState.values),
        experiment_id: rcState.experiment_id,
        experiment_variant: rcState.experiment_variant,
        experiments: clone(rcState.experiments),
        changed: changed,
        cached: true
      });
    })();
    rcInflight = p;
    try { return await p; } finally { if (rcInflight === p) rcInflight = null; }
  }

  function rcTypedValue(kind, key, fallback) {
    var k = str(key).trim();
    if (!k || !has(rcState.values, k)) return kind === 'json' ? clone(fallback) : fallback;
    var v = rcState.values[k];
    switch (kind) {
      case 'string':
        return typeof v === 'string' ? v : fallback;
      case 'number':
        return typeof v === 'number' && isFinite(v) ? v : fallback;
      case 'bool':
        return typeof v === 'boolean' ? v : fallback;
      case 'json':
        if (v !== null && typeof v === 'object') return clone(v);
        if (typeof v === 'string') {
          try {
            var p = JSON.parse(v);
            if (p !== null && typeof p === 'object') return p;
          } catch (e) { /* fall through */ }
        }
        return clone(fallback);
      default:
        return clone(v);
    }
  }

  async function configDispatch(action, params) {
    params = isObj(params) ? params : {};
    var appId = str(params.app_id).trim() || rcAppId();
    if (action === 'configure') {
      if (typeof params.app_id === 'string') rcCfg.app_id = params.app_id.trim();
      if (typeof params.build_id === 'string') rcCfg.build_id = params.build_id.trim();
      if (typeof params.channel === 'string' && params.channel.trim()) rcCfg.channel = params.channel.trim().toLowerCase();
      if (typeof params.endpoint === 'string') rcCfg.endpoint = params.endpoint.trim();
      if (typeof params.refresh_interval_ms === 'number' && isFinite(params.refresh_interval_ms)) {
        rcCfg.refresh_interval_ms = params.refresh_interval_ms <= 0 ? 0 : Math.max(RC_MIN_REFRESH_MS, Math.round(params.refresh_interval_ms));
      }
      appId = rcAppId();
      rcLoadCache(appId);
      if (params.auto_refresh !== false) {
        // Non-blocking startup fetch and periodic refresh.
        refreshRemoteConfig({}).then(noop, noop);
        rcStartTimer();
      } else {
        rcStopTimer();
      }
      return ok({
        app_id: appId,
        build_id: rcBuildId(),
        channel: rcState.channel,
        version: rcState.version,
        cached: rcState.cached,
        values: clone(rcState.values)
      });
    }
    rcLoadCache(appId);
    switch (action) {
      case 'refresh':
        return refreshRemoteConfig(params);
      case 'get':
        return ok({ value: rcTypedValue('any', params.key, params.default), version: rcState.version });
      case 'getString':
        return ok({ value: rcTypedValue('string', params.key, typeof params.default === 'string' ? params.default : ''), version: rcState.version });
      case 'getNumber':
        return ok({ value: rcTypedValue('number', params.key, typeof params.default === 'number' && isFinite(params.default) ? params.default : 0), version: rcState.version });
      case 'getBool':
        return ok({ value: rcTypedValue('bool', params.key, params.default === true), version: rcState.version });
      case 'getJson':
        return ok({ value: rcTypedValue('json', params.key, params.default === undefined ? {} : params.default), version: rcState.version });
      case 'getAll':
        return ok({
          version: rcState.version,
          channel: rcState.channel,
          values: clone(rcState.values),
          experiment_id: rcState.experiment_id,
          experiment_variant: rcState.experiment_variant,
          experiments: clone(rcState.experiments),
          cached: rcState.cached
        });
      case 'getExperiment': {
        var wantExp = str(params.experiment_id || params.id).trim();
        var activeMap = canPersistInstallId() ? rcState.experiments : {};
        var assigned = wantExp ? (has(activeMap, wantExp) ? activeMap[wantExp] : '') : (canPersistInstallId() ? rcState.experiment_variant : '');
        return ok({ experiment_id: wantExp || (assigned ? rcState.experiment_id : ''), variant: assigned });
      }
      case 'getExperiments': {
        var allowedExp = canPersistInstallId();
        return ok({
          experiment_id: allowedExp ? rcState.experiment_id : '',
          experiment_variant: allowedExp ? rcState.experiment_variant : '',
          experiments: allowedExp ? clone(rcState.experiments) : {}
        });
      }
      case 'clearCache':
        rcStopTimer();
        rcClearCache(appId);
        return ok({ cleared: true });
      default:
        return fail('BAD_REQUEST', 'unknown config action ' + action);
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
        if (authState.signed_in && init && isObj(init.player)) {
          if (init.player.display_name) st.display_name = str(init.player.display_name);
          if (init.player.avatar_url) st.avatar_url = str(init.player.avatar_url);
          if (init.player.username) st.username = str(init.player.username);
        }
        if (init && isObj(init.game) && init.game.uid) st.game_uid = str(init.game.uid);
        return ok(st);
      }
      case 'auth.logout':
        return playPost(method, params);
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
        await leaveLobby();
        return ok({});
      case 'lobby.create':
        return lobbyEnter('create_lobby', params);
      case 'lobby.join':
        return lobbyEnter('join_lobby', params);
      case 'lobby.send':
        return lobbyOp('game_action', { action_id: str(params.action_id), params: isObj(params.params) ? params.params : {} }, params);
      case 'lobby.start':
        return lobbyOp('game_action', { action_id: 'start_game', params: isObj(params.params) ? params.params : {} }, params);
      case 'lobby.ready':
        return lobbyOp('game_action', { action_id: 'ready', params: { ready: params.ready !== false } }, params);
      case 'lobby.kick':
        return lobbyOp('game_action', { action_id: 'kick', params: { peer_id: str(params.peer_id) } }, params);
      case 'lobby.chat':
        return lobbyOp('chat_lobby', { message: str(params.message).slice(0, 256), meta: isObj(params.meta) ? params.meta : {} }, params);
      case 'lobby.data':
        return lobbyOp('get_data', { scope: 'lobby', lobby_id: str(params.lobby || params.lobby_id), keys: Array.isArray(params.keys) ? params.keys : ['public_data', 'tags'] }, params);
      case 'bugs.report':
      case 'bugs.notices':
      case 'bugs.ack':
      case 'patches.notices':
      case 'patches.ack':
      case 'player.ownership':
      case 'player.progress':
      case 'player.achievement':
      case 'player.stat':
      case 'player.event':
        return playPost(method, params);
      case 'player.events': {
        if (isPublicLaunchBatch(params)) {
          if (!authState.known || !authState.signed_in) {
            return sendPublicLaunchBatch(params);
          }
          var launchBuild = launchBuildId(params);
          if (!launchBuild) return fail('BAD_REQUEST', 'build_id is required to send launch events');
          // The play service checks the batch against the active build and
          // each row against the batch. Preserve explicit mismatches for it.
          var launch = Object.assign({}, params, {
            launch_batch: true,
            build_id: launchBuild,
            events: params.events.map(function (event) {
              return str(event.build_id).trim() ? event : Object.assign({}, event, { build_id: launchBuild });
            })
          });
          var relayed = await playPost(method, launch);
          if (!relayed.ok && relayed.error && relayed.error.code === 'AUTH_REQUIRED') {
            return sendPublicLaunchBatch(params);
          }
          return relayed;
        }
        return playPost(method, params);
      }
      case 'player.transfer':
      case 'chat.token':
        return playPost(method, params);
      default:
        break;
    }
    if (ns === 'analytics') return analyticsDispatch(action, params);
    if (ns === 'config') return configDispatch(action, params);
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
      win.addEventListener('pagehide', function () { setVisible(false); flushFs(); onAnalyticsVisibility(false, true); });
      win.addEventListener('pageshow', function () { setVisible(true); onAnalyticsVisibility(true, false); });
      win.addEventListener('online', function () { emit('net.online', {}); if (analyticsActive && memQueue.length > 0) flushAnalytics({ force: false }).then(noop, noop); });
      win.addEventListener('offline', function () { emit('net.offline', {}); });
      if (doc && doc.addEventListener) {
        doc.addEventListener('visibilitychange', function () {
          var hidden = doc.visibilityState === 'hidden' || doc.hidden === true;
          setVisible(!hidden);
          onAnalyticsVisibility(!hidden, false);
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
      try { Object.defineProperty(fn, 'getSessionId', { value: sdk.getSessionId, enumerable: false, configurable: true, writable: false }); } catch (e) { /* ignore */ }
      try { Object.defineProperty(fn, 'getAgreedSessionId', { value: sdk.getAgreedSessionId, enumerable: false, configurable: true, writable: false }); } catch (e) { /* ignore */ }
      try { Object.defineProperty(fn, 'onLobbyChatRejected', { value: sdk.onLobbyChatRejected, enumerable: false, configurable: true, writable: false }); } catch (e) { /* ignore */ }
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
  Object.defineProperty(api, 'getSessionId', { value: getAnalyticsSessionId, enumerable: false });
  Object.defineProperty(api, 'getAgreedSessionId', { value: getAgreedSessionId, enumerable: false });
  Object.defineProperty(api, 'onLobbyChatRejected', { value: onLobbyChatRejected, enumerable: false });
  Object.defineProperty(api, '__bridge', { value: true });
  Object.freeze(api);
  publish(api);

  try { installFixes(); } catch (e) { /* the fixes never stop the SDK */ }
  if (win.addEventListener) win.addEventListener('message', onMessage);
  startHello();
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
