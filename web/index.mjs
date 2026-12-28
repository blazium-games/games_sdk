import './blazium-sdk.js';

function hostOf() {
  const win = typeof window !== 'undefined' ? window : globalThis;
  const host = win && win.Blazium;
  if (host && typeof host.godotCall === 'function') return host;
  return null;
}

function randomHex32() {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.getRandomValues === 'function') {
    const b = new Uint8Array(16);
    c.getRandomValues(b);
    let out = '';
    for (let i = 0; i < b.length; i++) out += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return out;
  }
  let out = '';
  for (let i = 0; i < 32; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

export function hasHost() {
  return hostOf() !== null;
}

export function call(method, params = {}) {
  const host = hostOf();
  if (!host) {
    return Promise.resolve({
      ok: false,
      error: { code: 'NO_HOST', message: 'window.Blazium is not available', retryable: false, details: {} },
    });
  }
  return new Promise((resolve) => {
    host.godotCall(method, JSON.stringify(params ?? {}), (text) => {
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({
          ok: false,
          error: { code: 'SERVER_ERROR', message: 'the result could not be read', retryable: false, details: {} },
        });
      }
    });
  });
}

export function onEvent(callback) {
  const host = hostOf();
  if (!host || typeof host.godotOnEvent !== 'function' || typeof callback !== 'function') return () => {};
  host.godotOnEvent((name, json) => {
    let data = {};
    try { data = JSON.parse(json || '{}'); } catch { data = {}; }
    callback(name, data);
  });
  return () => {};
}

export function getInitData() {
  const host = hostOf();
  if (!host || typeof host.getInitDataJson !== 'function') return {};
  try { return JSON.parse(host.getInitDataJson() || '{}'); } catch { return {}; }
}

export function getServerNowMs() {
  const host = hostOf();
  if (!host || typeof host.getServerNowMs !== 'function') return Date.now();
  return host.getServerNowMs();
}

export function getSessionId() {
  const host = hostOf();
  if (!host || typeof host.getSessionId !== 'function') return '';
  return host.getSessionId();
}

export const analytics = {
  configure: (config = {}) => call('analytics.configure', config),
  track: (name, fields = {}) => call('analytics.track', { name, fields }),
  levelStart: (fields) => call('analytics.levelStart', fields),
  levelComplete: (fields) => call('analytics.levelComplete', fields),
  levelFail: (fields) => call('analytics.levelFail', fields),
  currencyEarned: (fields) => call('analytics.currencyEarned', fields),
  currencySpent: (fields) => call('analytics.currencySpent', fields),
  itemAcquired: (fields) => call('analytics.itemAcquired', fields),
  itemUsed: (fields) => call('analytics.itemUsed', fields),
  matchStart: (fields = {}) => call('analytics.matchStart', fields),
  matchEnd: (fields = {}) => call('analytics.matchEnd', fields),
  tutorialStep: (fields) => call('analytics.tutorialStep', fields),
  uiAction: (fields) => call('analytics.uiAction', fields),
  purchase: (fields) => call('analytics.purchase', fields),
  adEvent: (fields) => call('analytics.adEvent', fields),
  ad: (fields) => call('analytics.adEvent', fields),
  errorEvent: (fields) => call('analytics.errorEvent', fields),
  error: (fields) => call('analytics.errorEvent', fields),
  screen: (screen, fields = {}) => call('analytics.screen', { screen, fields }),
  setGlobalFields: (fields) => call('analytics.setGlobalFields', fields === null ? { clear: true } : { fields }),
  setPlayerGroup: (group) => call('analytics.setPlayerGroup', { group: group ?? '' }),
  startSession: (opts = {}) => call('analytics.startSession', opts),
  endSession: (opts = {}) => call('analytics.endSession', opts),
  setConsentFromWindow: (choice) => call('analytics.setConsentFromWindow', choice),
  setScene: (scene) => call('analytics.setScene', { scene }),
  setConsent: (choice) => call('analytics.setConsent', typeof choice === 'boolean' ? { analytics: choice } : choice),
  flush: (opts = {}) => call('analytics.flush', opts),
  resetInstallId: () => call('analytics.resetInstallId', {}),
  deleteMyData: () => call('analytics.deleteMyData', {}),
  getState: () => call('analytics.getState', {}),
};

export const lifecycle = {
  ready: () => call('lifecycle.ready'),
  gameplayStart: (mode = '') => call('lifecycle.gameplayStart', { mode }),
  gameplayStop: () => call('lifecycle.gameplayStop'),
};

export const auth = {
  getState: () => call('auth.getState'),
  promptSignIn: (reason = '') => call('auth.promptSignIn', { reason }),
  logout: () => call('auth.logout'),
};

export const host = {
  requestFullscreen: (on = true) => call('host.requestFullscreen', { on }),
};

export const time = {
  now: () => call('time.now'),
};

export const sapi = {
  call: (logic, options = {}) => call('sapi.call', { logic, ...options }),
};

export const lobby = {
  config: () => call('lobby.config'),
  token: () => call('lobby.token'),
  iceServers: (sessionId = '') => call('lobby.iceServers', sessionId ? { session_id: sessionId } : {}),
  forget: () => call('lobby.forget'),
  create: (options = {}) => call('lobby.create', options),
  join: (lobbyId, options = {}) => call('lobby.join', { ...options, lobby_id: lobbyId }),
  send: (actionId, params = {}) => call('lobby.send', { action_id: actionId, params }),
  start: (params = {}) => call('lobby.start', { params }),
  ready: (ready = true) => call('lobby.ready', { ready }),
  kick: (peerId) => call('lobby.kick', { peer_id: peerId }),
  chat: (message, meta = {}) => call('lobby.chat', { message, meta }),
  data: (keys) => call('lobby.data', keys ? { keys } : {}),
};

export const bugs = {
  report: (message, extra = {}) => call('bugs.report', { message, ...extra }),
  notices: () => call('bugs.notices'),
  ack: (uids) => call('bugs.ack', { uids }),
};

export const patches = {
  notices: () => call('patches.notices'),
  ack: (uids) => call('patches.ack', { uids }),
};

export const player = {
  ownership: () => call('player.ownership'),
  progress: () => call('player.progress'),
  achievement: (slug) => call('player.achievement', { slug }),
  stat: (slug, value) => call('player.stat', { slug, value }),
  event: (event, extra = {}) => call('player.event', { event, ...extra }),
  events: (events, requestId) => call('player.events', { events, request_id: requestId || randomHex32() }),
  transfer: (body) => call('player.transfer', body),
};

export const chat = {
  token: () => call('chat.token'),
};

export function createBlaziumWeb(config) {
  if (config) analytics.configure(config);
  return {
    hasHost,
    call,
    onEvent,
    getInitData,
    getServerNowMs,
    getSessionId,
    analytics,
    lifecycle,
    auth,
    host,
    time,
    sapi,
    lobby,
    bugs,
    patches,
    player,
    chat,
  };
}

export default createBlaziumWeb;
