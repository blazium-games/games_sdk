export type BridgeErrorCode =
  | 'AUTH_REQUIRED'
  | 'NOT_SUPPORTED'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'FEATURE_OFF'
  | 'BAD_REQUEST'
  | 'SERVER_ERROR'
  | 'GUEST_MERGED'
  | 'UPGRADE_FAILED'
  | 'NO_HOST';

export interface BridgeError {
  code: BridgeErrorCode | string;
  message: string;
  retryable: boolean;
  details: Record<string, unknown>;
}

export interface BridgeOk<T = Record<string, unknown>> {
  ok: true;
  data: T;
}

export interface BridgeFail {
  ok: false;
  error: BridgeError;
}

export type BridgeResult<T = Record<string, unknown>> = BridgeOk<T> | BridgeFail;

export type EventFieldValue = string | number | boolean | null | undefined;
export type EventFields = Record<string, EventFieldValue | EventFieldValue[] | Record<string, EventFieldValue>>;

export interface AnalyticsConfig {
  app_id?: string;
  build_id?: string;
  app_version?: string;
  engine_version?: string;
  os_version?: string;
  config_version?: string;
  test_version?: string;
  endpoint?: string;
  require_consent?: boolean;
  debug_build?: boolean;
  editor?: boolean;
  /** Test mode: marks events as tests, sends each one at once and prints the answer to the console. Leave it off for players. */
  editor_test?: boolean;
  flush_interval_ms?: number;
  flush_threshold?: number;
  max_queue_events?: number;
  max_queue_bytes?: number;
  max_queue_age_ms?: number;
  session_timeout_ms?: number;
}

export interface LevelEventFields {
  level: string;
  world?: string;
  stage?: string;
  score?: number;
  attempt?: number;
  seconds?: number;
  reason?: string;
}

export interface CurrencyEventFields {
  currency: string;
  amount: number;
  item_type?: string;
  item_id?: string;
  balance?: number;
}

export interface ItemEventFields {
  item_id: string;
  item_type?: string;
  amount?: number;
  source?: string;
}

export interface MatchEventFields {
  mode?: string;
  map?: string;
  result?: string;
  score?: number;
  seconds?: number;
  players?: number;
}

export interface TutorialStepFields {
  step: string | number;
  name?: string;
  completed?: boolean;
}

export interface UiActionFields {
  name: string;
  screen?: string;
}

export interface PurchaseEventFields {
  currency: string;
  amount: number;
  item_id: string;
  item_type?: string;
  place?: string;
  store?: string;
  transaction_id?: string;
}

export interface AdEventFields {
  action: string;
  ad_type: string;
  network?: string;
  placement?: string;
  revenue?: number;
  currency?: string;
  reason?: string;
  seconds?: number;
}

export interface ErrorEventFields {
  severity: 'debug' | 'info' | 'warning' | 'error' | 'critical' | string;
  message: string;
  where?: string;
}

export interface ConsentChoice {
  analytics?: boolean;
  consent?: boolean;
  required?: boolean;
}

// Only for an explicit answer to the usage text in the consent window.
// Unknown eligibility must never be represented as false.
export interface WindowConsentChoice {
  text_version: 2;
  usage: boolean;
  school_project?: boolean;
  child_account?: boolean;
  scene?: string;
}

export interface SessionStartOptions {
  session_id?: string;
  force?: boolean;
}

export interface SessionEndOptions {
  seconds?: number;
  client_time?: number;
}

export interface FlushOptions {
  keepalive?: boolean;
}

export interface AnalyticsState {
  app_id: string;
  build_id: string;
  session_id: string;
  session_active: boolean;
  install_id: string;
  consent: 'unknown' | 'granted' | 'denied';
  consent_text: 0 | 2;
  consent_required: boolean;
  sessions_available: boolean;
  sessions_agreed: boolean;
  queued: number;
  queued_bytes: number;
  storage_available: boolean;
  total_playtime_seconds: number;
  session_count: number;
  current_screen: string;
  player_group: string;
}

export interface FlushResult {
  sent: number;
  accepted?: number;
  rejected?: number;
  queued: number;
  keepalive?: boolean;
  backoff?: boolean;
}

export interface EnqueueResult {
  event_id?: string;
  session_id?: string;
  queued: boolean;
  queue_size?: number;
  direct?: boolean;
  anonymous?: boolean;
  reason?: string;
}

export interface AnalyticsClient {
  configure(config?: AnalyticsConfig): Promise<BridgeResult<{ app_id: string; build_id: string; session_id: string; storage_available: boolean }>>;
  track(name: string, fields?: EventFields): Promise<BridgeResult<EnqueueResult>>;
  levelStart(fields: LevelEventFields): Promise<BridgeResult<EnqueueResult>>;
  levelComplete(fields: LevelEventFields): Promise<BridgeResult<EnqueueResult>>;
  levelFail(fields: LevelEventFields): Promise<BridgeResult<EnqueueResult>>;
  currencyEarned(fields: CurrencyEventFields): Promise<BridgeResult<EnqueueResult>>;
  currencySpent(fields: CurrencyEventFields): Promise<BridgeResult<EnqueueResult>>;
  itemAcquired(fields: ItemEventFields): Promise<BridgeResult<EnqueueResult>>;
  itemUsed(fields: ItemEventFields): Promise<BridgeResult<EnqueueResult>>;
  matchStart(fields?: MatchEventFields): Promise<BridgeResult<EnqueueResult>>;
  matchEnd(fields?: MatchEventFields): Promise<BridgeResult<EnqueueResult>>;
  tutorialStep(fields: TutorialStepFields): Promise<BridgeResult<EnqueueResult>>;
  uiAction(fields: UiActionFields): Promise<BridgeResult<EnqueueResult>>;
  purchase(fields: PurchaseEventFields): Promise<BridgeResult<EnqueueResult>>;
  adEvent(fields: AdEventFields): Promise<BridgeResult<EnqueueResult>>;
  ad(fields: AdEventFields): Promise<BridgeResult<EnqueueResult>>;
  errorEvent(fields: ErrorEventFields): Promise<BridgeResult<EnqueueResult>>;
  error(fields: ErrorEventFields): Promise<BridgeResult<EnqueueResult>>;
  screen(screen: string, fields?: EventFields): Promise<BridgeResult<EnqueueResult>>;
  setGlobalFields(fields: Record<string, EventFieldValue> | null): Promise<BridgeResult<{ global_fields: Record<string, EventFieldValue> }>>;
  setPlayerGroup(group: string | null): Promise<BridgeResult<{ player_group: string }>>;
  startSession(opts?: SessionStartOptions): Promise<BridgeResult<{ session_id: string; session_count?: number; already_active?: boolean }>>;
  endSession(opts?: SessionEndOptions): Promise<BridgeResult<{ session_id: string; seconds: number; total_playtime_seconds: number }>>;
  setConsentFromWindow(choice: WindowConsentChoice): Promise<BridgeResult<{ consent: 'granted' | 'denied'; sessions_agreed: boolean; session_id: string }>>;
  setScene(scene: string): Promise<BridgeResult>;
  setConsent(choice: boolean | ConsentChoice): Promise<BridgeResult<{ consent: 'granted' | 'denied'; install_id: string; queued?: number; storage_available?: boolean }>>;
  flush(opts?: FlushOptions): Promise<BridgeResult<FlushResult>>;
  resetInstallId(): Promise<BridgeResult<{ install_id: string; storage_available?: boolean }>>;
  deleteMyData(): Promise<BridgeResult<{ cleared: boolean; consent: 'denied' }>>;
  getState(): Promise<BridgeResult<AnalyticsState>>;
}

export interface BlaziumWebClient {
  hasHost(): boolean;
  call<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<BridgeResult<T>>;
  onEvent(callback: (name: string, data: Record<string, unknown>) => void): () => void;
  getInitData(): Record<string, unknown>;
  getServerNowMs(): number;
  getSessionId(): string;
  analytics: AnalyticsClient;
  lifecycle: {
    ready(): Promise<BridgeResult>;
    gameplayStart(mode?: string): Promise<BridgeResult>;
    gameplayStop(): Promise<BridgeResult>;
  };
  auth: {
    getState(): Promise<BridgeResult>;
    promptSignIn(reason?: string): Promise<BridgeResult>;
    logout(): Promise<BridgeResult>;
  };
  host: {
    requestFullscreen(on?: boolean): Promise<BridgeResult>;
  };
  time: {
    now(): Promise<BridgeResult<{ server_now_ms: number }>>;
  };
  sapi: {
    call(logic: string, options?: Record<string, unknown>): Promise<BridgeResult>;
  };
  lobby: {
    config(): Promise<BridgeResult>;
    token(): Promise<BridgeResult>;
    iceServers(sessionId?: string): Promise<BridgeResult>;
    forget(): Promise<BridgeResult>;
    create(options?: { name?: string; password?: string; max_players?: number; sealed?: boolean; tags?: Record<string, unknown> }): Promise<BridgeResult<{ lobby_id: string }>>;
    join(lobbyId: string, options?: { password?: string }): Promise<BridgeResult<{ lobby_id: string }>>;
    send(actionId: string, params?: Record<string, unknown>): Promise<BridgeResult>;
    start(params?: Record<string, unknown>): Promise<BridgeResult>;
    ready(ready?: boolean): Promise<BridgeResult>;
    kick(peerId: string): Promise<BridgeResult>;
    chat(message: string, meta?: Record<string, unknown>): Promise<BridgeResult>;
    data(keys?: string[]): Promise<BridgeResult>;
  };
  bugs: {
    report(message: string, extra?: Record<string, unknown>): Promise<BridgeResult>;
    notices(): Promise<BridgeResult>;
    ack(uids: string[]): Promise<BridgeResult>;
  };
  patches: {
    notices(): Promise<BridgeResult>;
    ack(uids: string[]): Promise<BridgeResult>;
  };
  player: {
    ownership(): Promise<BridgeResult>;
    progress(): Promise<BridgeResult>;
    achievement(slug: string): Promise<BridgeResult>;
    stat(slug: string, value: number): Promise<BridgeResult>;
    event(event: string, extra?: Record<string, unknown>): Promise<BridgeResult>;
    events(events: unknown[], requestId?: string): Promise<BridgeResult>;
    transfer(body: Record<string, unknown>): Promise<BridgeResult>;
  };
  chat: {
    token(): Promise<BridgeResult>;
  };
}

export declare function hasHost(): boolean;
export declare function call<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<BridgeResult<T>>;
export declare function onEvent(callback: (name: string, data: Record<string, unknown>) => void): () => void;
export declare function getInitData(): Record<string, unknown>;
export declare function getServerNowMs(): number;
export declare function getSessionId(): string;
export declare const analytics: AnalyticsClient;
export declare const lifecycle: BlaziumWebClient['lifecycle'];
export declare const auth: BlaziumWebClient['auth'];
export declare const host: BlaziumWebClient['host'];
export declare const time: BlaziumWebClient['time'];
export declare const sapi: BlaziumWebClient['sapi'];
export declare const lobby: BlaziumWebClient['lobby'];
export declare const bugs: BlaziumWebClient['bugs'];
export declare const patches: BlaziumWebClient['patches'];
export declare const player: BlaziumWebClient['player'];
export declare const chat: BlaziumWebClient['chat'];
export declare function createBlaziumWeb(config?: AnalyticsConfig): BlaziumWebClient;
export default createBlaziumWeb;
