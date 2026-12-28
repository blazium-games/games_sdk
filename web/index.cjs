'use strict';

require('./blazium-sdk.js');

function hostOf() {
  var win = typeof window !== 'undefined' ? window : globalThis;
  var host = win && win.Blazium;
  if (host && typeof host.godotCall === 'function') return host;
  return null;
}

function randomHex32() {
  var c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.getRandomValues === 'function') {
    var b = new Uint8Array(16);
    c.getRandomValues(b);
    var out = '';
    for (var i = 0; i < b.length; i++) out += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return out;
  }
  var fallback = '';
  for (var j = 0; j < 32; j++) fallback += Math.floor(Math.random() * 16).toString(16);
  return fallback;
}

function hasHost() {
  return hostOf() !== null;
}

function call(method, params) {
  var host = hostOf();
  if (!host) {
    return Promise.resolve({
      ok: false,
      error: { code: 'NO_HOST', message: 'window.Blazium is not available', retryable: false, details: {} },
    });
  }
  return new Promise(function (resolve) {
    host.godotCall(method, JSON.stringify(params || {}), function (text) {
      try {
        resolve(JSON.parse(text));
      } catch (e) {
        resolve({
          ok: false,
          error: { code: 'SERVER_ERROR', message: 'the result could not be read', retryable: false, details: {} },
        });
      }
    });
  });
}

function onEvent(callback) {
  var host = hostOf();
  if (!host || typeof host.godotOnEvent !== 'function' || typeof callback !== 'function') return function () {};
  host.godotOnEvent(function (name, json) {
    var data = {};
    try { data = JSON.parse(json || '{}'); } catch (e) { data = {}; }
    callback(name, data);
  });
  return function () {};
}

function getInitData() {
  var host = hostOf();
  if (!host || typeof host.getInitDataJson !== 'function') return {};
  try { return JSON.parse(host.getInitDataJson() || '{}'); } catch (e) { return {}; }
}

function getServerNowMs() {
  var host = hostOf();
  if (!host || typeof host.getServerNowMs !== 'function') return Date.now();
  return host.getServerNowMs();
}

function getSessionId() {
  var host = hostOf();
  if (!host || typeof host.getSessionId !== 'function') return '';
  return host.getSessionId();
}

var analytics = {
  configure: function (config) { return call('analytics.configure', config || {}); },
  track: function (name, fields) { return call('analytics.track', { name: name, fields: fields || {} }); },
  levelStart: function (fields) { return call('analytics.levelStart', fields); },
  levelComplete: function (fields) { return call('analytics.levelComplete', fields); },
  levelFail: function (fields) { return call('analytics.levelFail', fields); },
  currencyEarned: function (fields) { return call('analytics.currencyEarned', fields); },
  currencySpent: function (fields) { return call('analytics.currencySpent', fields); },
  itemAcquired: function (fields) { return call('analytics.itemAcquired', fields); },
  itemUsed: function (fields) { return call('analytics.itemUsed', fields); },
  matchStart: function (fields) { return call('analytics.matchStart', fields || {}); },
  matchEnd: function (fields) { return call('analytics.matchEnd', fields || {}); },
  tutorialStep: function (fields) { return call('analytics.tutorialStep', fields); },
  uiAction: function (fields) { return call('analytics.uiAction', fields); },
  purchase: function (fields) { return call('analytics.purchase', fields); },
  adEvent: function (fields) { return call('analytics.adEvent', fields); },
  ad: function (fields) { return call('analytics.adEvent', fields); },
  errorEvent: function (fields) { return call('analytics.errorEvent', fields); },
  error: function (fields) { return call('analytics.errorEvent', fields); },
  screen: function (screen, fields) { return call('analytics.screen', { screen: screen, fields: fields || {} }); },
  setGlobalFields: function (fields) { return call('analytics.setGlobalFields', fields === null ? { clear: true } : { fields: fields }); },
  setPlayerGroup: function (group) { return call('analytics.setPlayerGroup', { group: group || '' }); },
  startSession: function (opts) { return call('analytics.startSession', opts || {}); },
  endSession: function (opts) { return call('analytics.endSession', opts || {}); },
  setConsentFromWindow: function (choice) { return call('analytics.setConsentFromWindow', choice); },
  setScene: function (scene) { return call('analytics.setScene', { scene: scene }); },
  setConsent: function (choice) { return call('analytics.setConsent', typeof choice === 'boolean' ? { analytics: choice } : choice); },
  flush: function (opts) { return call('analytics.flush', opts || {}); },
  resetInstallId: function () { return call('analytics.resetInstallId', {}); },
  deleteMyData: function () { return call('analytics.deleteMyData', {}); },
  getState: function () { return call('analytics.getState', {}); },
};

var lifecycle = {
  ready: function () { return call('lifecycle.ready'); },
  gameplayStart: function (mode) { return call('lifecycle.gameplayStart', { mode: mode || '' }); },
  gameplayStop: function () { return call('lifecycle.gameplayStop'); },
};

var auth = {
  getState: function () { return call('auth.getState'); },
  promptSignIn: function (reason) { return call('auth.promptSignIn', { reason: reason || '' }); },
  logout: function () { return call('auth.logout'); },
};

var host = {
  requestFullscreen: function (on) { return call('host.requestFullscreen', { on: on !== false }); },
};

var time = {
  now: function () { return call('time.now'); },
};

var sapi = {
  call: function (logic, options) { return call('sapi.call', Object.assign({ logic: logic }, options || {})); },
};

var lobby = {
  config: function () { return call('lobby.config'); },
  token: function () { return call('lobby.token'); },
  iceServers: function (sessionId) { return call('lobby.iceServers', sessionId ? { session_id: sessionId } : {}); },
  forget: function () { return call('lobby.forget'); },
  create: function (options) { return call('lobby.create', options || {}); },
  join: function (lobbyId, options) { return call('lobby.join', Object.assign({}, options, { lobby_id: lobbyId })); },
  send: function (actionId, params) { return call('lobby.send', { action_id: actionId, params: params || {} }); },
  start: function (params) { return call('lobby.start', { params: params || {} }); },
  ready: function (ready) { return call('lobby.ready', { ready: ready !== false }); },
  kick: function (peerId) { return call('lobby.kick', { peer_id: peerId }); },
  chat: function (message, meta) { return call('lobby.chat', { message: message, meta: meta || {} }); },
  data: function (keys) { return call('lobby.data', keys ? { keys: keys } : {}); },
};

var bugs = {
  report: function (message, extra) { return call('bugs.report', Object.assign({ message: message }, extra || {})); },
  notices: function () { return call('bugs.notices'); },
  ack: function (uids) { return call('bugs.ack', { uids: uids }); },
};

var patches = {
  notices: function () { return call('patches.notices'); },
  ack: function (uids) { return call('patches.ack', { uids: uids }); },
};

var player = {
  ownership: function () { return call('player.ownership'); },
  progress: function () { return call('player.progress'); },
  achievement: function (slug) { return call('player.achievement', { slug: slug }); },
  stat: function (slug, value) { return call('player.stat', { slug: slug, value: value }); },
  event: function (event, extra) { return call('player.event', Object.assign({ event: event }, extra || {})); },
  events: function (events, requestId) { return call('player.events', { events: events, request_id: requestId || randomHex32() }); },
  transfer: function (body) { return call('player.transfer', body); },
};

var chat = {
  token: function () { return call('chat.token'); },
};

function createBlaziumWeb(config) {
  if (config) analytics.configure(config);
  return {
    hasHost: hasHost,
    call: call,
    onEvent: onEvent,
    getInitData: getInitData,
    getServerNowMs: getServerNowMs,
    getSessionId: getSessionId,
    analytics: analytics,
    lifecycle: lifecycle,
    auth: auth,
    host: host,
    time: time,
    sapi: sapi,
    lobby: lobby,
    bugs: bugs,
    patches: patches,
    player: player,
    chat: chat,
  };
}

module.exports = {
  default: createBlaziumWeb,
  createBlaziumWeb: createBlaziumWeb,
  hasHost: hasHost,
  call: call,
  onEvent: onEvent,
  getInitData: getInitData,
  getServerNowMs: getServerNowMs,
  getSessionId: getSessionId,
  analytics: analytics,
  lifecycle: lifecycle,
  auth: auth,
  host: host,
  time: time,
  sapi: sapi,
  lobby: lobby,
  bugs: bugs,
  patches: patches,
  player: player,
  chat: chat,
};
