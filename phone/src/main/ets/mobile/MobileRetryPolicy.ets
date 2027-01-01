/**
 * 手机端模型提供方重试策略子页：单页选择提供方并编辑策略。
 * 统一契约来自 appstate；仅通过 save 回调写入，不直接接触设置或连接。
 */
import { LengthMetrics } from '@kit.ArkUI';
import { validRetryPolicy } from 'appstate';
import type { RetryBackoff, RetryPolicy, RetryTarget } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { MobileSheetActions } from './MobileSheetActions';
import { Light, RADIUS_CARD, RADIUS_PILL, RADIUS_TILE, accentTint, neutralText, neutralTint } from './MobileTheme';

const MODE_NORMAL: string = 'normal';
const MODE_ALWAYS: string = 'always';
const MAX_TIMER_DELAY_MS: number = 2147483647;
const MAX_SAFE_INTEGER: number = 9007199254740991;
const DEFAULT_MAX_RETRIES: number = 5;
const DEFAULT_INITIAL_DELAY_MS: number = 500;
const DEFAULT_MAX_DELAY_MS: number = 10000;
const DEFAULT_JITTER_RATIO: number = 0.1;
const BUILTIN_CODES: string[] = [
  'EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT',
  'STREAM_CLOSED', 'MALFORMED_RESPONSE', 'QUOTA'
];
const DEFAULT_CODES: string[] = [
  'EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'
];
const DECIMAL_PATTERN: RegExp = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const INTEGER_PATTERN: RegExp = /^\d+$/;

interface BuildOutcome {
  error: string;
  policy?: RetryPolicy;
}

interface ParsedBackoff {
  error: string;
  initial: number;
  maxDelay: number;
  jitter: number;
}

@Component
export struct MobileRetryPolicy {
  @Prop @Watch('onTargetsChanged') targets: RetryTarget[] = [];
  @Prop @Watch('onActiveChanged') active: boolean = false;
  @Prop @Watch('onConnectedChanged') connected: boolean = false;
  save: (target: RetryTarget, policy?: RetryPolicy) => Promise<string> =
    (_target: RetryTarget, _policy?: RetryPolicy): Promise<string> => Promise.resolve('');

  @State private selectedKey: string = '';
  @State private mode: string = MODE_NORMAL;
  @State private maxRetriesText: string = '5';
  @State private codes: string[] = [];
  @State private extraCodes: string[] = [];
  @State private customCode: string = '';
  @State private initialDelayText: string = '500';
  @State private maxDelayText: string = '10000';
  @State private jitterText: string = '0.1';
  @State private advancedOpen: boolean = false;
  @State private busyAction: string = '';
  @State private errorCode: string = '';
  @State private errorDetail: string = '';

  private mounted: boolean = false;
  private opSerial: number = 0;
  private draftRevision: number = -1;
  private baselineSignature: string = '';
  private baselineMode: string = MODE_NORMAL;
  private baselineMaxRetriesText: string = '5';
  private baselineCodes: string[] = [];
  private baselineInitialText: string = '500';
  private baselineMaxText: string = '10000';
  private baselineJitterText: string = '0.1';
  private targetsDirty: boolean = false;
  private awaitingRefresh: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.syncFromTargets(true);
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.opSerial++;
  }

  private keyOf(target: RetryTarget): string {
    return target.ns + '\u0000' + target.path.join('/');
  }

  private targetByKey(key: string): RetryTarget | undefined {
    for (let i: number = 0; i < this.targets.length; i++) {
      if (this.keyOf(this.targets[i]) === key) { return this.targets[i]; }
    }
    return undefined;
  }

  private providerTitle(target: RetryTarget): ResourceStr {
    if (target.ns === 'llm-deepseek') {
      return $r('app.string.mobile_retry_provider_deepseek_api');
    }
    if (target.ns === 'llm-deepseek-account') {
      return $r('app.string.mobile_retry_provider_deepseek_account');
    }
    const label: string = target.label;
    if (label.length > 0 && label.indexOf('llm-') !== 0 && label !== 'live' && label !== target.ns) {
      return label;
    }
    if (target.ns === 'llm-pi-ai' && target.path.length >= 2 &&
      target.path[1].indexOf('llm-') !== 0 && target.path[1] !== 'live') {
      return target.path[1];
    }
    return $r('app.string.mobile_retry_provider_generic');
  }

  private providerTitleOfKey(key: string): ResourceStr {
    const target: RetryTarget | undefined = this.targetByKey(key);
    if (target === undefined) {
      return $r('app.string.mobile_retry_provider_generic');
    }
    return this.providerTitle(target);
  }

  private indexOfKey(key: string): number {
    for (let i: number = 0; i < this.targets.length; i++) {
      if (this.keyOf(this.targets[i]) === key) { return i; }
    }
    return -1;
  }

  private selectedTarget(): RetryTarget | undefined {
    const index: number = this.indexOfKey(this.selectedKey);
    if (index < 0) { return undefined; }
    return this.targets[index];
  }

  private clearError(): void {
    this.errorCode = '';
    this.errorDetail = '';
  }

  private setError(code: string): void {
    this.errorCode = code;
    this.errorDetail = '';
  }

  private hasError(): boolean {
    return this.errorCode.length > 0 || this.errorDetail.length > 0;
  }

  private errorMessage(): ResourceStr {
    if (this.errorDetail.length > 0) { return this.errorDetail; }
    switch (this.errorCode) {
      case 'empty_code': return $r('app.string.mobile_retry_err_empty_code');
      case 'max_retries': return $r('app.string.mobile_retry_err_max_retries');
      case 'number': return $r('app.string.mobile_retry_err_number');
      case 'positive': return $r('app.string.mobile_retry_err_positive');
      case 'order': return $r('app.string.mobile_retry_err_order');
      case 'jitter': return $r('app.string.mobile_retry_err_jitter');
      case 'codes': return $r('app.string.mobile_retry_err_codes');
      case 'policy': return $r('app.string.mobile_retry_err_policy');
      case 'stale': return $r('app.string.mobile_retry_err_stale');
      case 'offline': return $r('app.string.mobile_retry_err_offline');
      case 'readonly': return $r('app.string.mobile_retry_err_readonly');
      default: return $r('app.string.mobile_retry_err_failed');
    }
  }

  private codeLabel(code: string): ResourceStr {
    switch (code) {
      case 'EMPTY_RESPONSE': return $r('app.string.mobile_retry_code_empty_response');
      case 'INVALID_TOOL_ARGUMENTS': return $r('app.string.mobile_retry_code_invalid_tool_arguments');
      case 'RATE_LIMIT': return $r('app.string.mobile_retry_code_rate_limit');
      case 'SERVER': return $r('app.string.mobile_retry_code_server');
      case 'TIMEOUT': return $r('app.string.mobile_retry_code_timeout');
      case 'TRANSPORT': return $r('app.string.mobile_retry_code_transport');
      case 'STREAM_CLOSED': return $r('app.string.mobile_retry_code_stream_closed');
      case 'MALFORMED_RESPONSE': return $r('app.string.mobile_retry_code_malformed_response');
      case 'QUOTA': return $r('app.string.mobile_retry_code_quota');
      default: return code;
    }
  }

  private isBuiltinCode(code: string): boolean {
    return BUILTIN_CODES.indexOf(code) >= 0;
  }

  private codeChoices(): string[] {
    const out: string[] = BUILTIN_CODES.slice();
    for (let i: number = 0; i < this.extraCodes.length; i++) {
      if (out.indexOf(this.extraCodes[i]) < 0) { out.push(this.extraCodes[i]); }
    }
    for (let i: number = 0; i < this.codes.length; i++) {
      if (out.indexOf(this.codes[i]) < 0) { out.push(this.codes[i]); }
    }
    return out;
  }

  private baseMaxRetries(): number {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target !== undefined && target.base.maxRetries !== undefined) { return target.base.maxRetries; }
    return DEFAULT_MAX_RETRIES;
  }

  private baseCodes(): string[] {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target !== undefined) {
      const list: string[] | undefined = target.base.retryableCodes;
      if (list !== undefined && list.length > 0) { return list.slice(); }
    }
    return DEFAULT_CODES.slice();
  }

  private baseInitialDelay(): number {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined) { return DEFAULT_INITIAL_DELAY_MS; }
    const backoff: RetryBackoff | undefined = target.base.backoff;
    if (backoff !== undefined && backoff.initialDelayMs !== undefined) { return backoff.initialDelayMs; }
    return DEFAULT_INITIAL_DELAY_MS;
  }

  private baseMaxDelay(): number {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined) { return DEFAULT_MAX_DELAY_MS; }
    const backoff: RetryBackoff | undefined = target.base.backoff;
    if (backoff !== undefined && backoff.maxDelayMs !== undefined) { return backoff.maxDelayMs; }
    return DEFAULT_MAX_DELAY_MS;
  }

  private baseJitter(): number {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined) { return DEFAULT_JITTER_RATIO; }
    const backoff: RetryBackoff | undefined = target.base.backoff;
    if (backoff !== undefined && backoff.jitterRatio !== undefined) { return backoff.jitterRatio; }
    return DEFAULT_JITTER_RATIO;
  }

  private currentMode(target: RetryTarget): string {
    const value: string | undefined = target.current.mode;
    if (value !== undefined && value.length > 0) { return value === MODE_ALWAYS ? MODE_ALWAYS : MODE_NORMAL; }
    const inherited: string | undefined = target.base.mode;
    return inherited === MODE_ALWAYS ? MODE_ALWAYS : MODE_NORMAL;
  }

  private currentMaxRetries(target: RetryTarget): number {
    if (target.current.maxRetries !== undefined) { return target.current.maxRetries; }
    if (target.base.maxRetries !== undefined) { return target.base.maxRetries; }
    return DEFAULT_MAX_RETRIES;
  }

  private currentCodes(target: RetryTarget): string[] {
    const current: string[] | undefined = target.current.retryableCodes;
    if (current !== undefined && current.length > 0) { return current.slice(); }
    const base: string[] | undefined = target.base.retryableCodes;
    if (base !== undefined && base.length > 0) { return base.slice(); }
    return DEFAULT_CODES.slice();
  }

  private currentInitialDelay(target: RetryTarget): number {
    const current: RetryBackoff | undefined = target.current.backoff;
    if (current !== undefined && current.initialDelayMs !== undefined) { return current.initialDelayMs; }
    const base: RetryBackoff | undefined = target.base.backoff;
    if (base !== undefined && base.initialDelayMs !== undefined) { return base.initialDelayMs; }
    return DEFAULT_INITIAL_DELAY_MS;
  }

  private currentMaxDelay(target: RetryTarget): number {
    const current: RetryBackoff | undefined = target.current.backoff;
    if (current !== undefined && current.maxDelayMs !== undefined) { return current.maxDelayMs; }
    const base: RetryBackoff | undefined = target.base.backoff;
    if (base !== undefined && base.maxDelayMs !== undefined) { return base.maxDelayMs; }
    return DEFAULT_MAX_DELAY_MS;
  }

  private currentJitter(target: RetryTarget): number {
    const current: RetryBackoff | undefined = target.current.backoff;
    if (current !== undefined && current.jitterRatio !== undefined) { return current.jitterRatio; }
    const base: RetryBackoff | undefined = target.base.backoff;
    if (base !== undefined && base.jitterRatio !== undefined) { return base.jitterRatio; }
    return DEFAULT_JITTER_RATIO;
  }

  private canonicalNumber(raw: string, fallback: number): string {
    const trimmed: string = raw.trim();
    if (trimmed.length === 0) { return String(fallback); }
    if (!DECIMAL_PATTERN.test(trimmed)) { return 'invalid:' + trimmed; }
    const value: number = Number(trimmed);
    if (!Number.isFinite(value)) { return 'invalid:' + trimmed; }
    return String(value);
  }

  private sortedCodes(list: string[]): string {
    return list.slice().sort().join(',');
  }

  private targetSignature(target: RetryTarget): string {
    const mode: string = this.currentMode(target);
    let maxPart: string = '-';
    let codesPart: string = '-';
    if (mode === MODE_NORMAL) {
      maxPart = String(this.currentMaxRetries(target));
      codesPart = this.sortedCodes(this.currentCodes(target));
    }
    return [mode, maxPart, codesPart,
      String(this.currentInitialDelay(target)),
      String(this.currentMaxDelay(target)),
      String(this.currentJitter(target))].join('|');
  }

  private formSignature(): string {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined) { return ''; }
    let maxPart: string = '-';
    let codesPart: string = '-';
    if (this.mode === MODE_NORMAL) {
      maxPart = this.canonicalNumber(this.maxRetriesText, this.baseMaxRetries());
      codesPart = this.sortedCodes(this.codes);
    }
    return [this.mode, maxPart, codesPart,
      this.canonicalNumber(this.initialDelayText, this.baseInitialDelay()),
      this.canonicalNumber(this.maxDelayText, this.baseMaxDelay()),
      this.canonicalNumber(this.jitterText, this.baseJitter())].join('|');
  }

  private formClean(): boolean {
    return this.formSignature() === this.baselineSignature;
  }

  private applyTarget(target: RetryTarget, collapse: boolean): void {
    this.selectedKey = this.keyOf(target);
    this.mode = this.currentMode(target);
    this.maxRetriesText = String(this.currentMaxRetries(target));
    const selected: string[] = this.currentCodes(target);
    this.codes = selected.slice();
    const extras: string[] = [];
    for (let i: number = 0; i < selected.length; i++) {
      if (!this.isBuiltinCode(selected[i]) && extras.indexOf(selected[i]) < 0) {
        extras.push(selected[i]);
      }
    }
    this.extraCodes = extras;
    this.customCode = '';
    this.initialDelayText = String(this.currentInitialDelay(target));
    this.maxDelayText = String(this.currentMaxDelay(target));
    this.jitterText = String(this.currentJitter(target));
    if (collapse) { this.advancedOpen = false; }
    this.draftRevision = target.revision;
    this.baselineMode = this.mode;
    this.baselineMaxRetriesText = this.maxRetriesText;
    this.baselineCodes = selected.slice();
    this.baselineInitialText = this.initialDelayText;
    this.baselineMaxText = this.maxDelayText;
    this.baselineJitterText = this.jitterText;
    this.baselineSignature = this.targetSignature(target);
    this.awaitingRefresh = false;
  }

  private resetEmptyState(): void {
    this.selectedKey = '';
    this.baselineSignature = '';
    this.draftRevision = -1;
    this.baselineCodes = [];
    this.targetsDirty = false;
    this.awaitingRefresh = false;
  }

  private syncFromTargets(reset: boolean): void {
    if (this.targets.length === 0) {
      if (reset) { this.resetEmptyState(); }
      return;
    }
    let index: number = this.indexOfKey(this.selectedKey);
    if (index < 0) { index = 0; }
    const target: RetryTarget = this.targets[index];
    if (reset) {
      this.applyTarget(target, true);
      return;
    }
    if (this.selectedKey !== this.keyOf(target)) {
      this.applyTarget(target, false);
      return;
    }
    // A WebUI edit must not replace unsaved phone input. Keep the original
    // revision so neither save nor reset can overwrite the other client's data.
    if (!this.awaitingRefresh && target.revision !== this.draftRevision && !this.formClean()) {
      if (!this.hasError()) { this.setError('stale'); }
      return;
    }
    // 只以 Host 重新投影出的真实目标为准：版本或有效内容变化时整体回填。
    if (target.revision !== this.draftRevision || this.targetSignature(target) !== this.baselineSignature) {
      this.applyTarget(target, false);
    }
  }

  private flushTargets(force: boolean): void {
    if (this.busyAction.length > 0) { return; }
    if (!force && !this.targetsDirty) { return; }
    this.targetsDirty = false;
    if (!this.mounted) { return; }
    this.syncFromTargets(false);
  }

  private onTargetsChanged(): void {
    this.targetsDirty = true;
    this.flushTargets(false);
  }

  private onActiveChanged(): void {
    if (!this.active) { return; }
    this.opSerial++;
    this.busyAction = '';
    this.targetsDirty = false;
    this.clearError();
    this.syncFromTargets(true);
  }

  private onConnectedChanged(): void {
    if (this.connected) {
      this.syncFromTargets(true);
    } else {
      this.clearError();
    }
  }

  private chooseTarget(key: string): void {
    if (key === this.selectedKey) { return; }
    const index: number = this.indexOfKey(key);
    if (index < 0) { return; }
    this.opSerial++;
    this.busyAction = '';
    this.targetsDirty = false;
    this.clearError();
    this.applyTarget(this.targets[index], true);
  }

  private hasOverride(): boolean {
    const target: RetryTarget | undefined = this.selectedTarget();
    return target !== undefined && target.user !== undefined;
  }

  private canEdit(): boolean {
    const target: RetryTarget | undefined = this.selectedTarget();
    return target !== undefined && this.connected && target.writable &&
      this.busyAction.length === 0 && !this.awaitingRefresh;
  }

  private selectedWritable(): boolean {
    const target: RetryTarget | undefined = this.selectedTarget();
    return target !== undefined && target.writable;
  }

  private saveEnabled(): boolean {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined || !this.connected || !target.writable || this.busyAction.length > 0 ||
      this.awaitingRefresh) {
      return false;
    }
    if (this.selectedKey !== this.keyOf(target)) { return false; }
    return !this.formClean();
  }

  private restoreEnabled(): boolean {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined || !this.connected || !target.writable || this.busyAction.length > 0 ||
      this.awaitingRefresh) {
      return false;
    }
    return this.hasOverride();
  }

  private toggleCode(code: string): void {
    if (!this.canEdit()) { return; }
    const index: number = this.codes.indexOf(code);
    if (index >= 0) {
      if (this.codes.length <= 1) {
        this.setError('codes');
        return;
      }
      this.codes = this.codes.filter((item: string): boolean => item !== code);
    } else {
      this.codes = this.codes.concat([code]);
    }
    this.clearError();
  }

  private addCustomCode(): void {
    if (!this.canEdit()) { return; }
    const code: string = this.customCode.trim();
    if (code.length === 0) {
      this.setError('empty_code');
      return;
    }
    if (this.codes.indexOf(code) >= 0) {
      this.setError('empty_code');
      return;
    }
    if (!this.isBuiltinCode(code) && this.extraCodes.indexOf(code) < 0) {
      this.extraCodes = this.extraCodes.concat([code]);
    }
    this.codes = this.codes.concat([code]);
    this.customCode = '';
    this.clearError();
  }

  private parseDelays(): ParsedBackoff {
    let initial: number = this.baseInitialDelay();
    let maxDelay: number = this.baseMaxDelay();
    const rawInitial: string = this.initialDelayText.trim();
    if (rawInitial.length > 0) {
      if (!DECIMAL_PATTERN.test(rawInitial)) {
        return { error: 'number', initial: initial, maxDelay: maxDelay, jitter: 0 };
      }
      initial = Number(rawInitial);
      if (!Number.isFinite(initial) || initial <= 0 || initial > MAX_TIMER_DELAY_MS) {
        return { error: 'positive', initial: initial, maxDelay: maxDelay, jitter: 0 };
      }
    }
    const rawMax: string = this.maxDelayText.trim();
    if (rawMax.length > 0) {
      if (!DECIMAL_PATTERN.test(rawMax)) {
        return { error: 'number', initial: initial, maxDelay: maxDelay, jitter: 0 };
      }
      maxDelay = Number(rawMax);
      if (!Number.isFinite(maxDelay) || maxDelay <= 0 || maxDelay > MAX_TIMER_DELAY_MS) {
        return { error: 'positive', initial: initial, maxDelay: maxDelay, jitter: 0 };
      }
    }
    if (initial > maxDelay) {
      return { error: 'order', initial: initial, maxDelay: maxDelay, jitter: 0 };
    }
    let jitter: number = this.baseJitter();
    const rawJitter: string = this.jitterText.trim();
    if (rawJitter.length > 0) {
      if (!DECIMAL_PATTERN.test(rawJitter)) {
        return { error: 'number', initial: initial, maxDelay: maxDelay, jitter: jitter };
      }
      jitter = Number(rawJitter);
      if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1) {
        return { error: 'jitter', initial: initial, maxDelay: maxDelay, jitter: jitter };
      }
    }
    return { error: '', initial: initial, maxDelay: maxDelay, jitter: jitter };
  }

  private codeListValid(): boolean {
    if (this.codes.length === 0) { return false; }
    for (let i: number = 0; i < this.codes.length; i++) {
      const code: string = this.codes[i];
      if (code.length === 0) { return false; }
      for (let j: number = 0; j < i; j++) {
        if (this.codes[j] === code) { return false; }
      }
    }
    return true;
  }

  private buildPolicy(target: RetryTarget): BuildOutcome {
    const base: RetryPolicy = target.base;
    const existing: RetryPolicy | undefined = target.user;
    const policy: RetryPolicy = { mode: this.mode };
    if (this.mode === MODE_NORMAL) {
      let maxRetries: number = this.baseMaxRetries();
      const rawMaxRetries: string = this.maxRetriesText.trim();
      if (rawMaxRetries.length > 0) {
        if (!INTEGER_PATTERN.test(rawMaxRetries)) {
          return { error: 'max_retries' };
        }
        maxRetries = Number(rawMaxRetries);
        if (!Number.isFinite(maxRetries) || maxRetries < 0 || maxRetries > MAX_SAFE_INTEGER ||
          Math.floor(maxRetries) !== maxRetries) {
          return { error: 'max_retries' };
        }
      }
      if (!this.codeListValid()) {
        return { error: 'codes' };
      }
      const maxModified: boolean =
        this.canonicalNumber(this.maxRetriesText, this.baseMaxRetries()) !== this.baselineMaxRetriesText;
      if (maxModified) {
        if (maxRetries !== this.baseMaxRetries()) { policy.maxRetries = maxRetries; }
      } else if (existing !== undefined && existing.maxRetries !== undefined) {
        // 未修改且可能等于默认值的用户层字段必须保留。
        policy.maxRetries = existing.maxRetries;
      } else if (maxRetries !== this.baseMaxRetries()) {
        policy.maxRetries = maxRetries;
      }
      const codesModified: boolean = this.sortedCodes(this.codes) !== this.sortedCodes(this.baselineCodes);
      if (codesModified) {
        if (this.sortedCodes(this.codes) !== this.sortedCodes(this.baseCodes())) {
          policy.retryableCodes = this.codes.slice();
        }
      } else if (existing !== undefined && existing.retryableCodes !== undefined) {
        policy.retryableCodes = existing.retryableCodes.slice();
      } else if (this.sortedCodes(this.codes) !== this.sortedCodes(this.baseCodes())) {
        policy.retryableCodes = this.codes.slice();
      }
    } else if (existing !== undefined) {
      if (existing.maxRetries !== undefined) { policy.maxRetries = existing.maxRetries; }
      if (existing.retryableCodes !== undefined) {
        policy.retryableCodes = existing.retryableCodes.slice();
      }
    }
    const delays: ParsedBackoff = this.parseDelays();
    if (delays.error.length > 0) { return { error: delays.error }; }
    const existingBackoff: RetryBackoff | undefined =
      existing !== undefined ? existing.backoff : undefined;
    const backoff: RetryBackoff = {};
    let hasBackoff: boolean = false;
    const initialModified: boolean =
      this.canonicalNumber(this.initialDelayText, this.baseInitialDelay()) !== this.baselineInitialText;
    if (initialModified) {
      if (delays.initial !== this.baseInitialDelay()) {
        backoff.initialDelayMs = delays.initial;
        hasBackoff = true;
      }
    } else if (existingBackoff !== undefined && existingBackoff.initialDelayMs !== undefined) {
      backoff.initialDelayMs = existingBackoff.initialDelayMs;
      hasBackoff = true;
    } else if (delays.initial !== this.baseInitialDelay()) {
      backoff.initialDelayMs = delays.initial;
      hasBackoff = true;
    }
    const maxDelayModified: boolean =
      this.canonicalNumber(this.maxDelayText, this.baseMaxDelay()) !== this.baselineMaxText;
    if (maxDelayModified) {
      if (delays.maxDelay !== this.baseMaxDelay()) {
        backoff.maxDelayMs = delays.maxDelay;
        hasBackoff = true;
      }
    } else if (existingBackoff !== undefined && existingBackoff.maxDelayMs !== undefined) {
      backoff.maxDelayMs = existingBackoff.maxDelayMs;
      hasBackoff = true;
    } else if (delays.maxDelay !== this.baseMaxDelay()) {
      backoff.maxDelayMs = delays.maxDelay;
      hasBackoff = true;
    }
    const jitterModified: boolean =
      this.canonicalNumber(this.jitterText, this.baseJitter()) !== this.baselineJitterText;
    if (jitterModified) {
      if (delays.jitter !== this.baseJitter()) {
        backoff.jitterRatio = delays.jitter;
        hasBackoff = true;
      }
    } else if (existingBackoff !== undefined && existingBackoff.jitterRatio !== undefined) {
      backoff.jitterRatio = existingBackoff.jitterRatio;
      hasBackoff = true;
    } else if (delays.jitter !== this.baseJitter()) {
      backoff.jitterRatio = delays.jitter;
      hasBackoff = true;
    }
    if (hasBackoff) { policy.backoff = backoff; }
    if (!validRetryPolicy(policy, base)) {
      return { error: 'policy' };
    }
    return { error: '', policy: policy };
  }

  private async commit(): Promise<void> {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined || this.busyAction.length > 0 || this.awaitingRefresh) { return; }
    if (!this.connected) {
      this.setError('offline');
      return;
    }
    if (!target.writable) {
      this.setError('readonly');
      return;
    }
    if (this.selectedKey !== this.keyOf(target) || this.draftRevision !== target.revision) {
      this.setError('stale');
      return;
    }
    const outcome: BuildOutcome = this.buildPolicy(target);
    if (outcome.error.length > 0) {
      this.setError(outcome.error);
      return;
    }
    const policy: RetryPolicy | undefined = outcome.policy;
    if (policy === undefined) { return; }
    const key: string = this.keyOf(target);
    const serial: number = ++this.opSerial;
    this.busyAction = 'save';
    this.clearError();
    try {
      const code: string = await this.save(target, policy);
      if (!this.mounted || !this.active || serial !== this.opSerial || this.selectedKey !== key) {
        return;
      }
      if (code.length > 0) {
        this.errorCode = '';
        this.errorDetail = code;
        return;
      }
      // 无成功提示，也不臆测 revision：等待 refreshed 目标回填真实值。
      this.awaitingRefresh = true;
    } catch (err) {
      if (this.mounted && this.active && serial === this.opSerial && this.selectedKey === key) {
        this.setError('failed');
      }
    } finally {
      if (serial === this.opSerial) {
        this.busyAction = '';
        if (this.mounted && this.active && this.selectedKey === key) {
          this.flushTargets(true);
        }
      }
    }
  }

  private async restoreInherit(): Promise<void> {
    const target: RetryTarget | undefined = this.selectedTarget();
    if (target === undefined || this.busyAction.length > 0 || this.awaitingRefresh || !this.hasOverride()) {
      return;
    }
    if (!this.connected) {
      this.setError('offline');
      return;
    }
    if (!target.writable) {
      this.setError('readonly');
      return;
    }
    if (this.selectedKey !== this.keyOf(target) || this.draftRevision !== target.revision) {
      this.setError('stale');
      return;
    }
    const key: string = this.keyOf(target);
    const serial: number = ++this.opSerial;
    this.busyAction = 'restore';
    this.clearError();
    try {
      const code: string = await this.save(target, undefined);
      if (!this.mounted || !this.active || serial !== this.opSerial || this.selectedKey !== key) {
        return;
      }
      if (code.length > 0) {
        this.errorCode = '';
        this.errorDetail = code;
        return;
      }
      this.awaitingRefresh = true;
    } catch (err) {
      if (this.mounted && this.active && serial === this.opSerial && this.selectedKey === key) {
        this.setError('failed');
      }
    } finally {
      if (serial === this.opSerial) {
        this.busyAction = '';
        if (this.mounted && this.active && this.selectedKey === key) {
          this.flushTargets(true);
        }
      }
    }
  }

  private inputType(numeric: boolean, decimal: boolean): InputType {
    if (!numeric) { return InputType.Normal; }
    return decimal ? InputType.NUMBER_DECIMAL : InputType.Number;
  }

  @Builder
  MaxRetriesInput() {
    Column({ space: 6 }) {
      Text($r('app.string.mobile_retry_max_retries'))
        .fontSize(13)
        .fontWeight(500)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
      TextInput({ text: this.maxRetriesText, placeholder: String(this.baseMaxRetries()) })
        .type(InputType.Number)
        .maxLength(16)
        .fontSize(15)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Light.FIELD_BG)
        .borderRadius(RADIUS_PILL)
        .height(46)
        .width('100%')
        .enabled(this.canEdit())
        .onChange((text: string): void => {
          this.maxRetriesText = text;
          this.clearError();
        })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  InitialDelayInput() {
    Column({ space: 6 }) {
      Text($r('app.string.mobile_retry_initial_delay'))
        .fontSize(13)
        .fontWeight(500)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
      TextInput({ text: this.initialDelayText, placeholder: String(this.baseInitialDelay()) })
        .type(InputType.NUMBER_DECIMAL)
        .maxLength(12)
        .fontSize(15)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Light.FIELD_BG)
        .borderRadius(RADIUS_PILL)
        .height(46)
        .width('100%')
        .enabled(this.canEdit())
        .onChange((text: string): void => {
          this.initialDelayText = text;
          this.clearError();
        })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  MaxDelayInput() {
    Column({ space: 6 }) {
      Text($r('app.string.mobile_retry_max_delay'))
        .fontSize(13)
        .fontWeight(500)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
      TextInput({ text: this.maxDelayText, placeholder: String(this.baseMaxDelay()) })
        .type(InputType.NUMBER_DECIMAL)
        .maxLength(12)
        .fontSize(15)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Light.FIELD_BG)
        .borderRadius(RADIUS_PILL)
        .height(46)
        .width('100%')
        .enabled(this.canEdit())
        .onChange((text: string): void => {
          this.maxDelayText = text;
          this.clearError();
        })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  JitterInput() {
    Column({ space: 6 }) {
      Text($r('app.string.mobile_retry_jitter'))
        .fontSize(13)
        .fontWeight(500)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
      TextInput({ text: this.jitterText, placeholder: String(this.baseJitter()) })
        .type(InputType.NUMBER_DECIMAL)
        .maxLength(8)
        .fontSize(15)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .backgroundColor(Light.FIELD_BG)
        .borderRadius(RADIUS_PILL)
        .height(46)
        .width('100%')
        .enabled(this.canEdit())
        .onChange((text: string): void => {
          this.jitterText = text;
          this.clearError();
        })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  ModeChoice(value: string, label: Resource) {
    Row() {
      Text(label)
        .fontSize(14)
        .fontWeight(500)
        .fontColor(this.mode === value ? Light.ACCENT : Light.TEXT)
    }
    .layoutWeight(1)
    .height(42)
    .borderRadius(RADIUS_PILL)
    .justifyContent(FlexAlign.Center)
    .backgroundColor(this.mode === value ? Light.ACCENT_SOFT : Light.PRESS_BG)
    .opacity(this.canEdit() ? 1 : 0.55)
    .stateStyles({ pressed: { .opacity(0.7) } })
    .accessibilityGroup(true)
    .accessibilitySelected(this.mode === value)
    .onClick((): void => {
      if (!this.canEdit() || this.mode === value) { return; }
      this.mode = value;
      this.clearError();
    })
  }

  @Builder
  CodeChip(code: string) {
    Row() {
      Text(this.codeLabel(code))
        .fontSize(13)
        .fontWeight(this.codes.indexOf(code) >= 0 ? 600 : 500)
        .fontColor(this.codes.indexOf(code) >= 0 ? Light.ACCENT : Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 200 })
    }
    .padding({ left: 13, right: 13, top: 9, bottom: 9 })
    .borderRadius(16)
    .backgroundColor(this.codes.indexOf(code) >= 0 ? Light.ACCENT_SOFT : Light.SURFACE_MUTED)
    .border({ width: 0.8, color: this.codes.indexOf(code) >= 0 ? Light.ACCENT : Light.BORDER })
    .opacity(this.canEdit() ? 1 : 0.55)
    .stateStyles({ pressed: { .opacity(0.65) } })
    .accessibilityGroup(true)
    .accessibilitySelected(this.codes.indexOf(code) >= 0)
    .onClick((): void => { this.toggleCode(code); })
  }

  @Builder
  ProviderChip(key: string) {
    Row() {
      Text(this.providerTitleOfKey(key))
        .fontSize(13)
        .fontWeight(this.selectedKey === key ? 600 : 500)
        .fontColor(this.selectedKey === key ? Light.ACCENT : Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 220 })
    }
    .height(36)
    .padding({ left: 13, right: 13 })
    .borderRadius(18)
    .backgroundColor(this.selectedKey === key ? Light.ACCENT_SOFT : Light.SURFACE_ELEVATED)
    .border({ width: 0.8, color: this.selectedKey === key ? Light.ACCENT : Light.BORDER })
    .stateStyles({ pressed: { .opacity(0.65) } })
    .accessibilityGroup(true)
    .accessibilitySelected(this.selectedKey === key)
    .onClick((): void => { this.chooseTarget(key); })
  }

  @Builder
  NoticeCard(icon: Resource, text: Resource, tone: string) {
    Row({ space: 8 }) {
      SymbolGlyph(icon)
        .fontSize(15)
        .fontColor([tone === 'danger' ? Light.DANGER : tone === 'warning' ? Light.WARNING : Light.ACCENT])
      Text(text)
        .fontSize(12)
        .lineHeight(18)
        .fontColor(tone === 'danger' ? Light.DANGER : tone === 'warning' ? Light.WARNING : Light.TEXT_SECONDARY)
        .layoutWeight(1)
    }
    .width('100%')
    .padding(12)
    .borderRadius(RADIUS_TILE)
    .backgroundColor(tone === 'danger' ? Light.DANGER_SOFT : tone === 'warning' ? Light.WARNING_SOFT : Light.ACCENT_SOFT_2)
    .alignItems(VerticalAlign.Top)
  }

  @Builder
  RetryForm() {
    Column({ space: 12 }) {
      Text($r('app.string.mobile_retry_mode'))
        .fontSize(13)
        .fontWeight(600)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
      Row({ space: 8 }) {
        this.ModeChoice(MODE_NORMAL, $r('app.string.mobile_retry_mode_normal'))
        this.ModeChoice(MODE_ALWAYS, $r('app.string.mobile_retry_mode_always'))
      }
      .width('100%')

      if (this.mode === MODE_ALWAYS) {
        this.NoticeCard($r('sys.symbol.exclamationmark_circle'),
          $r('app.string.mobile_retry_always_risk'), 'danger')
      } else {
        Text($r('app.string.mobile_retry_mode_normal_hint'))
          .fontSize(12)
          .lineHeight(18)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
        this.MaxRetriesInput()
        Text($r('app.string.mobile_retry_max_retries_hint'))
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
      }

      Column() {
        Row({ space: 8 }) {
          Text($r('app.string.mobile_retry_advanced'))
            .fontSize(14)
            .fontWeight(500)
            .fontColor(Light.TEXT)
            .layoutWeight(1)
          SymbolGlyph(this.advancedOpen ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
            .fontSize(14)
            .fontColor([Light.TEXT_TERTIARY])
        }
        .width('100%')
        .height(42)
        .padding({ left: 4, right: 4 })
        .stateStyles({ pressed: { .opacity(0.65) } })
        .accessibilityGroup(true)
        .accessibilitySelected(this.advancedOpen)
        .onClick((): void => { this.advancedOpen = !this.advancedOpen; })

        if (this.advancedOpen) {
          Column({ space: 12 }) {
            if (this.mode === MODE_NORMAL) {
              Text($r('app.string.mobile_retry_codes'))
                .fontSize(13)
                .fontWeight(500)
                .fontColor(Light.TEXT_SECONDARY)
                .width('100%')
              Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(7), cross: LengthMetrics.vp(8) } }) {
                ForEach(this.codeChoices(), (code: string): void => {
                  this.CodeChip(code)
                }, (code: string): string => code)
              }
              .width('100%')
              Text($r('app.string.mobile_retry_codes_hint'))
                .fontSize(12)
                .fontColor(Light.TEXT_TERTIARY)
                .width('100%')
              Row({ space: 8 }) {
                TextInput({ text: this.customCode, placeholder: $r('app.string.mobile_retry_code_custom') })
                  .maxLength(64)
                  .fontSize(14)
                  .fontColor(Light.TEXT)
                  .placeholderColor(Light.TEXT_TERTIARY)
                  .backgroundColor(Light.FIELD_BG)
                  .borderRadius(RADIUS_PILL)
                  .height(42)
                  .layoutWeight(1)
                  .enabled(this.canEdit())
                  .onChange((text: string): void => {
                    this.customCode = text;
                    this.clearError();
                  })
                Button($r('app.string.mobile_retry_add'))
                  .height(42)
                  .fontSize(13)
                  .fontColor(neutralText())
                  .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                  .systemMaterial(actionButtonMaterial(neutralTint()))
                  .enabled(this.canEdit() && this.customCode.trim().length > 0)
                  .onClick((): void => { this.addCustomCode(); })
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
            }
            this.InitialDelayInput()
            this.MaxDelayInput()
            this.JitterInput()
            Text($r('app.string.mobile_retry_advanced_hint'))
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 2, bottom: 2 })
      .borderRadius(RADIUS_TILE)
      .backgroundColor(Light.SURFACE_ALT)
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .enabled(this.canEdit())
  }

  build() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          if (!this.connected && this.targets.length === 0) {
            this.NoticeCard($r('sys.symbol.exclamationmark_circle'),
              $r('app.string.mobile_retry_empty_disconnected'), 'warning')
          } else if (this.targets.length === 0) {
            this.NoticeCard($r('sys.symbol.exclamationmark_circle'),
              $r('app.string.mobile_retry_empty'), 'neutral')
          } else {
            if (!this.connected) {
              this.NoticeCard($r('sys.symbol.exclamationmark_circle'),
                $r('app.string.mobile_retry_offline'), 'warning')
            }
            Column({ space: 8 }) {
              Text($r('app.string.mobile_retry_provider'))
                .fontSize(13)
                .fontWeight(600)
                .fontColor(Light.TEXT_SECONDARY)
                .width('100%')
              Scroll() {
                Row({ space: 8 }) {
                  ForEach(this.targets, (target: RetryTarget): void => {
                    this.ProviderChip(this.keyOf(target))
                  }, (target: RetryTarget): string => this.keyOf(target))
                }
              }
              .width('100%')
              .scrollable(ScrollDirection.Horizontal)
              .scrollBar(BarState.Off)
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)

            if (this.selectedTarget() !== undefined) {
              if (!this.selectedWritable()) {
                this.NoticeCard($r('sys.symbol.exclamationmark_circle'),
                  $r('app.string.mobile_retry_readonly'), 'warning')
              }

              Column() {
                this.RetryForm()
              }
              .width('100%')
              .padding(14)
              .borderRadius(RADIUS_CARD)
              .backgroundColor(Light.SURFACE_ELEVATED)
              .border({ width: 0.8, color: Light.BORDER })
              .shadow({ radius: 18, color: Light.SHADOW_SOFT, offsetX: 0, offsetY: 6 })
            }
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ top: 2, bottom: 16 })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)

      if (this.targets.length > 0) {
        if (this.hasError()) {
          Text(this.errorMessage())
            .fontSize(13).lineHeight(19)
            .fontColor(Light.DANGER)
            .width('100%')
            .padding({ left: 8, right: 8, top: 6, bottom: 8 })
        }
        MobileSheetActions({ actionHeight: 46 }) {
          Row({ space: 10 }) {
            Button(this.busyAction === 'restore' ? $r('app.string.mobile_retry_restoring')
              : $r('app.string.mobile_retry_restore'))
              .height(46)
              .fontSize(15)
              .padding({ left: 14, right: 14 })
              .fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(this.restoreEnabled())
              .onClick((): void => {
                this.restoreInherit().catch((_err: Object): void => {});
              })
            Button(this.busyAction === 'save' ? $r('app.string.mobile_retry_saving')
              : $r('app.string.mobile_retry_save'))
              .height(46)
              .layoutWeight(1)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(immersiveMaterialSupported() ? Color.White : Light.ON_ACCENT)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.saveEnabled())
              .onClick((): void => {
                this.commit().catch((_err: Object): void => {});
              })
          }
          .width('100%')
        }
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, bottom: 14 })
  }
}
