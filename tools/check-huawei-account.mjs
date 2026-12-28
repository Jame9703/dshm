#!/usr/bin/env node
/**
 * 门禁：华为账号应用级登录（Account Kit）全链路。
 *
 * 覆盖：
 *   ① 三端 module.json5 都配置正式 App Client ID（entry 2in1 曾缺失）；
 *   ② build-beta 同步替换 entry/phone/tablet 的 client_id 并校验；
 *   ③ 共享 HuaweiAccountPanel 存在且经确认框登录、只用 profile-only HuaweiCloud、不展示内部 UnionID；
 *   ④ entry/tablet 原生账号菜单、phone「我的」页、Web 菜单兜底与三壳桥/methodList 全部接线；
 *   ⑤ platform 导出账号面板。
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const FILES = {
  entryModule: 'entry/src/main/module.json5',
  tabletModule: 'tablet/src/main/module.json5',
  phoneModule: 'phone/src/main/module.json5',
  buildBeta: 'tools/build-beta.mjs',
  panel: 'platform/src/main/ets/view/HuaweiAccountPanel.ets',
  platformIndex: 'platform/src/main/ets/Index.ets',
  entryWeb: 'entry/src/main/ets/pages/WebApp.ets',
  tabletWeb: 'tablet/src/main/ets/pages/WebApp.ets',
  phoneWeb: 'phone/src/main/ets/pages/WebApp.ets',
  mobileShell: 'phone/src/main/ets/mobile/MobileShell.ets',
  accountMenu: 'dshcompat/src/main/ets/WebAccountMenu.ets',
  accountCard: 'phone/src/main/resources/base/element/mobile_account_card.json',
  accountHeader: 'platform/src/main/ets/view/AccountSheetHeader.ets',
};

const PROD_APP_ID = '6917614360926110054';

function load() {
  const out = {};
  for (const [key, rel] of Object.entries(FILES)) out[key] = readFileSync(rel, 'utf8');
  return out;
}

function methodText(text, signature) {
  const at = text.indexOf(signature);
  if (at < 0) return '';
  const end = text.indexOf('\n  }', at + signature.length);
  return end > at ? text.slice(at, end + 4) : '';
}

/** 共享面板默认路径（entry/tablet 仍走原自绘面板）不许被手机浮窗改造改坏。 */
function judgeSharedDefaults(text, label, problems) {
  for (const prop of ['sheetMode', 'dragHandle', 'solidSurface', 'themeDark']) {
    if (!text.includes(`@Prop ${prop}: boolean = false;`)) {
      problems.push(`${label} 共享默认路径被改：${prop} 默认值必须保持 false`);
    }
  }
  if (!text.includes('@Prop bottomInset: number = 0;')) {
    problems.push(`${label} 共享默认路径被改：bottomInset 默认值必须保持 0`);
  }
  for (const prop of ['sheetTitle', 'sheetSubtitle', 'sheetCloseLabel']) {
    if (!text.includes(`@Prop ${prop}: ResourceStr = '';`)) {
      problems.push(`${label} 共享默认路径被改：${prop} 默认值必须为空`);
    }
  }
  if (!text.includes('if (!this.sheetMode) {')) {
    problems.push(`${label} 非 sheet 默认路径丢失（entry/tablet 自绘面板被误删）`);
  }
  if (!text.includes('#4D000000')) problems.push(`${label} 非 sheet 默认遮罩丢失`);
  if (!text.includes("Button('‹ 返回')")) problems.push(`${label} 非 sheet 默认返回按钮丢失`);
}

/** 系统材质绑定由共享 AccountSheetHeader 承载：HdsTabs 底栏 + tintedMaterial thick + 实底兜底 + 关闭回调。 */
function judgeSheetHeader(text, problems) {
  if (!/export\s+struct\s+AccountSheetHeader/.test(text)) {
    problems.push('AccountSheetHeader 未导出（账号/云备份共用系统浮窗标题丢失）');
  }
  if (!text.includes('@Prop dragHandle: boolean = false;') || !text.includes('@Prop themeDark: boolean = false;')) {
    problems.push('AccountSheetHeader 默认拖拽条/深浅参数被改（共享默认路径破坏）');
  }
  const tab = methodText(text, '  private SheetCloseTabBar() {');
  if (tab.length === 0) {
    problems.push('AccountSheetHeader 缺 SheetCloseTabBar（系统材质关闭钮）');
  } else {
    if (!tab.includes("tintedMaterial('thick', true")) {
      problems.push('AccountSheetHeader 关闭钮未绑定系统沉浸材质（tintedMaterial thick）');
    }
    if (!tab.includes('immersiveMaterialSupported()')) {
      problems.push('AccountSheetHeader 关闭钮缺系统材质不可用时的实底兜底');
    }
    if (!tab.includes('this.onClose();')) {
      problems.push('AccountSheetHeader 关闭钮丢失关闭回调');
    }
    if (!tab.includes('this.closeLabel')) {
      problems.push('AccountSheetHeader 关闭钮未使用独立资源无障碍文案');
    }
  }
  if (!text.includes('HdsTabs()') || !text.includes('.tabBar(this.SheetCloseTabBar())')) {
    problems.push('AccountSheetHeader 关闭钮未由 HdsTabs 承载原生材质底栏');
  }
}

/** 共享面板在 sheetMode 下必须改用 AccountSheetHeader，不保留各自的自绘标题/关闭钮。 */
function judgePanelUsesHeader(text, label, problems) {
  if (!text.includes("import { AccountSheetHeader } from './AccountSheetHeader';")) {
    problems.push(`${label} 未引入共享 AccountSheetHeader`);
  }
  const hdrAt = text.indexOf('AccountSheetHeader({');
  const before = hdrAt < 0 ? '' : text.slice(Math.max(0, hdrAt - 200), hdrAt);
  const seg = hdrAt < 0 ? '' : text.slice(hdrAt, hdrAt + 700);
  if (hdrAt < 0 || !before.includes('if (this.sheetMode) {')) {
    problems.push(`${label} sheetMode 未改用共享 AccountSheetHeader（系统材质标题栏）`);
  } else {
    for (const needle of ['heading: this.sheetTitle', 'subtitle: this.sheetSubtitle',
      'closeLabel: this.sheetCloseLabel', 'dragHandle: this.dragHandle', 'themeDark: this.themeDark',
      'onClose: (): void => { this.onClose(); }']) {
      if (!seg.includes(needle)) problems.push(`${label} 未向 AccountSheetHeader 传 ${needle}`);
    }
  }
  if (!text.includes('.fadingEdge(this.sheetMode')) {
    problems.push(`${label} sheet 模式缺滚动渐隐`);
  }
}

function judgeModuleClientId(text, label, problems) {
  if (!text.includes('"name": "client_id"')) problems.push(`${label} module.json5 缺 client_id metadata`);
  if (!text.includes(`"value": "${PROD_APP_ID}"`)) problems.push(`${label} module.json5 client_id 不是正式 App ID ${PROD_APP_ID}`);
}

function judgeBuildBeta(text, problems) {
  if (!text.includes("rel === 'entry/src/main/module.json5'")) {
    problems.push('build-beta 未把 entry module.json5 纳入 client_id 来源文件（beta 包 account kit 会拿到正式 ID）');
  }
  if (!text.includes("['entry', entrySrc]")) {
    problems.push('build-beta 未校验 entry HAP 的 client_id');
  }
}

function judgePanel(text, problems) {
  if (!/export\s+struct\s+HuaweiAccountPanel/.test(text)) problems.push('HuaweiAccountPanel 未导出');
  const confirmAt = text.indexOf('private confirmSignIn(');
  const confirmEnd = confirmAt >= 0 ? text.indexOf('private async signIn(', confirmAt) : -1;
  const confirmBody = confirmAt >= 0 && confirmEnd > confirmAt ? text.slice(confirmAt, confirmEnd) : '';
  if (!/showAlertDialog\s*\(/.test(confirmBody)) problems.push('账号中心登录缺少确认框');
  for (const needle of ["value: '取消'", "value: '登录'", 'silentSignIn(ctx)', 'fetchAccountDisplayName(ctx)',
    'SyncEngine.adoptLogin', 'SyncEngine.adoptAccountLabel', 'SyncEngine.signOut']) {
    if (!text.includes(needle)) problems.push('HuaweiAccountPanel 缺关键路径：' + needle);
  }
  if (confirmBody.length > 0 && !confirmBody.includes("value: '取消'")) {
    problems.push('账号中心登录确认框缺取消按钮');
  }
  if (confirmBody.length > 0 && !confirmBody.includes("value: '登录'")) {
    problems.push('账号中心登录确认框缺登录按钮');
  }
  if (confirmBody.length > 0 && !confirmBody.includes('this.signIn();')) {
    problems.push('账号中心登录确认框点「登录」后未真正发起登录');
  }
  if (!text.includes('this.confirmSignIn();')) {
    problems.push('账号中心登录按钮绕过确认框');
  }
  if (/onClick\(\(\): void => \{\s*this\.signIn\(\);/.test(text)) {
    problems.push('账号中心登录按钮直接调用 signIn（绕过确认框）');
  }
  if (/maskedUnionId/.test(text)) problems.push('HuaweiAccountPanel 展示了 maskedUnionId（内部代号不得上 UI）');
  if (/credential\./.test(text) || /request\.permissions\s*=/.test(text)) {
    problems.push('HuaweiAccountPanel 直接读取账号凭据（违反 profile-only / 不取 authorizationCode 纪律）');
  }
  if (/request\.scopes\s*=/.test(text) && !/request\.scopes\s*=\s*\['profile'\]/.test(text)) {
    problems.push('HuaweiAccountPanel 自行申请了非 profile scope');
  }
  judgeSharedDefaults(text, 'HuaweiAccountPanel', problems);
  judgePanelUsesHeader(text, 'HuaweiAccountPanel', problems);
}

function judgeShell(text, label, problems) {
  if (!text.includes('HuaweiAccountPanel')) problems.push(`${label} 未引入 HuaweiAccountPanel`);
  if (!text.includes('@State huaweiAccountOpen')) problems.push(`${label} 缺 huaweiAccountOpen 状态`);
  if (!text.includes("'openHuaweiAccount': (): string => this.openHuaweiAccountPanel()")) {
    problems.push(`${label} 缺 openHuaweiAccount 桥`);
  }
  if (!/methodList:\s*\[[^\]]*'openHuaweiAccount'/.test(text)) problems.push(`${label} methodList 缺 openHuaweiAccount`);
  if (!text.includes('HuaweiAccountPanel({')) problems.push(`${label} 未渲染 HuaweiAccountPanel`);
  if (label === 'phone') {
    /* 手机：账号中心改系统沉浸浮窗（bindSheet + 系统材质），不再自绘全屏遮罩。 */
    if (!text.includes('.bindSheet($$this.huaweiAccountOpen, this.HuaweiAccountSheet(), this.huaweiAccountSheetOptions())')) {
      problems.push('phone 华为账号未挂系统 Sheet 锚点（bindSheet）');
    }
    if (text.includes('if (this.huaweiAccountOpen) {\n        Column() {\n          HuaweiAccountPanel({')) {
      problems.push('phone 华为账号仍保留自绘全屏遮罩');
    }
    const options = methodText(text, '  private huaweiAccountSheetOptions(): SheetOptions {');
    if (options.length === 0) {
      problems.push('phone 缺 huaweiAccountSheetOptions（系统浮窗配置）');
    } else {
      if (!options.includes('systemMaterial: this.aboutSheetMaterial()')) {
        problems.push('phone 华为账号 Sheet 未绑定系统沉浸材质');
      }
      if (!options.includes('showClose: false, dragBar: false')) {
        problems.push('phone 华为账号 Sheet 未隐藏系统关闭/拖拽条（改用自带沉浸关闭钮）');
      }
      if (!options.includes('onDisappear: (): void => { this.huaweiAccountOpen = false; }')) {
        problems.push('phone 华为账号 Sheet 退场未收口 huaweiAccountOpen 状态');
      }
      if (!options.includes('SheetType.CENTER : SheetType.BOTTOM')) {
        problems.push('phone 华为账号 Sheet 未适配底部/居中系统转场');
      }
    }
    const builder = methodText(text, '  HuaweiAccountSheet() {');
    if (builder.length === 0) {
      problems.push('phone 缺 HuaweiAccountSheet 构建器');
    } else {
      for (const needle of ['sheetMode: true',
        "sheetTitle: $r('app.string.mobile_sheet_account')",
        "sheetSubtitle: $r('app.string.mobile_sheet_account_subtitle')",
        "sheetCloseLabel: $r('app.string.chat_close')",
        'dragHandle: this.aboutSheetIsBottom()',
        'solidSurface: this.aboutSheetMaterial() === undefined', 'themeDark: this.aboutSheetDark()',
        'bottomInset: this.aboutSheetIsBottom() ? this.bottomInsetVp : 0',
        'onClose: (): void => { this.huaweiAccountOpen = false; }']) {
        if (!builder.includes(needle)) problems.push('phone HuaweiAccountSheet 未传 ' + needle);
      }
    }
  } else {
    /* entry/tablet 维持共享默认自绘路径。 */
    if (!text.includes('if (this.huaweiAccountOpen)')) problems.push(`${label} 未挂载华为账号中心浮层`);
    const call = text.slice(text.indexOf('HuaweiAccountPanel({'), text.indexOf('})', text.indexOf('HuaweiAccountPanel({')) + 2);
    if (call.includes('sheetMode:')) problems.push(`${label} 共享账号面板误启用手机 sheet 默认路径`);
  }
}

function judgeNativeMenu(text, label, problems) {
  if (!text.includes("label: '华为账号'")) problems.push(`${label} 原生账号菜单缺「华为账号」入口`);
  if (!text.includes('accountMenuUserIcon()')) problems.push(`${label} 华为账号菜单项缺图标`);
}

function judgeBack(s, problems) {
  const phoneTick = methodText(s.phoneWeb, '  private onBackTickRequest(): void {');
  const harmonyAt = phoneTick.indexOf("if (this.uiStyle === 'harmony')");
  const accountBack = '    if (this.huaweiAccountOpen) {\n      this.closeHuaweiAccountPanelForBack();\n      return;\n    }\n';
  const cloudBack = '    if (this.cloudSyncOpen) {\n      this.closeCloudSyncPanelForBack();\n      return;\n    }\n';
  const accountAt = phoneTick.indexOf(accountBack);
  const cloudAt = phoneTick.indexOf(cloudBack);
  const consumeAt = phoneTick.indexOf('this.consumeWebBack()');
  if (harmonyAt < 0 || accountAt < 0 || cloudAt < 0 || accountAt < harmonyAt || cloudAt < harmonyAt
    || accountAt > consumeAt || cloudAt > consumeAt) {
    problems.push('phone dsh 返回未优先关闭华为账号/云同步面板或与 harmony 返回重复处理');
  }
  const phoneClose = methodText(s.phoneWeb, '  private closeHuaweiAccountPanelForBack(): void {');
  if (!phoneClose.includes('this.huaweiAccountOpen = false;') || !phoneClose.includes('this.backInFlight = true;')
    || !phoneClose.includes('setTimeout(')) {
    problems.push('phone 返回关闭华为账号面板缺少状态清理或返回锁');
  }
  const phoneCloudClose = methodText(s.phoneWeb, '  private closeCloudSyncPanelForBack(): void {');
  if (!phoneCloudClose.includes('this.cloudSyncOpen = false;') || !phoneCloudClose.includes('this.backInFlight = true;')
    || !phoneCloudClose.includes('setTimeout(')) {
    problems.push('phone 返回关闭云同步/云备份浮窗缺少状态清理或返回锁');
  }
  if (!s.phoneWeb.includes('huaweiAccountOpen: this.huaweiAccountOpen,')
    || !s.phoneWeb.includes('onCloseHuaweiAccount: (): void => {\n            this.huaweiAccountOpen = false;\n          },')) {
    problems.push('phone WebApp 未向 MobileShell 同步华为账号面板状态与关闭回调');
  }
  if (!s.phoneWeb.includes('cloudSyncOpen: this.cloudSyncOpen,')
    || !s.phoneWeb.includes('onCloseCloudSync: (): void => {\n            this.cloudSyncOpen = false;\n          },')) {
    problems.push('phone WebApp 未向 MobileShell 同步云同步浮窗状态与关闭回调');
  }
  const shellTick = methodText(s.mobileShell, '  private onShellBackTick(): void {');
  const shellAccountBlock = '    if (this.huaweiAccountOpen) {\n      this.onCloseHuaweiAccount();\n      return;\n    }';
  const shellCloudBlock = '    if (this.cloudSyncOpen) {\n      this.onCloseCloudSync();\n      return;\n    }';
  const shellPanelAt = shellTick.indexOf(shellAccountBlock);
  const shellCloudAt = shellTick.indexOf(shellCloudBlock);
  const hasAccountProp = /@Prop(?:\s+@Watch\('onPendingGuardChanged'\))?\s+huaweiAccountOpen: boolean = false;/.test(s.mobileShell);
  const hasCloudProp = /@Prop(?:\s+@Watch\('onPendingGuardChanged'\))?\s+cloudSyncOpen: boolean = false;/.test(s.mobileShell);
  if (!hasAccountProp
    || !hasCloudProp
    || !s.mobileShell.includes('onCloseHuaweiAccount: () => void')
    || !s.mobileShell.includes('onCloseCloudSync: () => void')
    || shellPanelAt < 0 || shellCloudAt < 0
    || shellPanelAt > shellTick.indexOf('this.cancelDictation()')
    || shellCloudAt > shellTick.indexOf('this.cancelDictation()')
    || shellPanelAt > shellTick.indexOf('this.closeSheet()')
    || shellCloudAt > shellTick.indexOf('this.closeSheet()')
    || shellPanelAt > shellTick.indexOf('this.closeDetail()')
    || shellCloudAt > shellTick.indexOf('this.closeDetail()')
    || shellPanelAt > shellTick.indexOf('moveAbilityToBackground')
    || shellCloudAt > shellTick.indexOf('moveAbilityToBackground')) {
    problems.push('phone MobileShell 系统返回未优先关闭华为账号/云同步浮窗');
  }
  const shellPendingGuard = '    this.syncPendingSheet();\n    if (this.pendingSheetVisible) {\n      return;\n    }\n';
  const shellPendingAt = shellTick.indexOf(shellPendingGuard);
  if (shellPendingAt < 0 || shellPendingAt > shellPanelAt || shellPendingAt > shellCloudAt
    || shellPendingAt > shellTick.indexOf('this.closeDetail()')) {
    problems.push('phone MobileShell 返回未先处理待答/授权浮窗守卫或未置于账号/云同步之前');
  }
  const pendingAllowed = methodText(s.mobileShell, '  private pendingSheetAllowed(): boolean {');
  const pendingFalseGuards = pendingAllowed.match(/if \([\s\S]*?\)\s*\{\s*return false;\s*\}/g) || [];
  if (!pendingFalseGuards.some((guard) => guard.includes('this.huaweiAccountOpen'))
    || !pendingFalseGuards.some((guard) => guard.includes('this.cloudSyncOpen'))) {
    problems.push('phone pendingSheetAllowed 未明确排除华为账号/云同步浮窗');
  }
  for (const [key, label] of [['entryWeb', 'entry'], ['tabletWeb', 'tablet']]) {
    const tick = methodText(s[key], '  private onBackTickRequest(): void {');
    const press = methodText(s[key], '  onBackPress(): boolean {');
    if (!tick.includes('if (this.huaweiAccountOpen)')
      || !tick.includes('this.closeHuaweiAccountPanelForBack();')
      || tick.indexOf('if (this.huaweiAccountOpen)') > tick.indexOf('this.consumeWebBack()')
      || !press.includes('if (this.huaweiAccountOpen)')
      || !press.includes('this.closeHuaweiAccountPanelForBack();')) {
      problems.push(`${label} WebApp 返回未优先关闭华为账号面板`);
    }
  }
}

/** 手机「我的」页卡片入口与独立资源文案；entry/tablet/Web 兜底仍共用原有入口。 */
function judgeCardEntry(s, problems) {
  if (s.phoneWeb.includes('onOpenHuaweiAccount:') || s.mobileShell.includes('onOpenHuaweiAccount')
      || s.mobileShell.includes("Text('华为账号')")) {
    problems.push('phone「我的」不得保留额外的华为账号登录行');
  }
  if (!/onOpenCloudSync: \(\): void => \{\s*this\.cloudSyncAutoLogin = false;\s*this\.openCloudSyncPanel\(\);/.test(s.phoneWeb)) {
    problems.push('phone「我的」应打开标准云备份面板并禁用自动登录');
  }
  if (!s.mobileShell.includes('onOpenCloudSync: () => void')) problems.push('phone MobileShell 缺 onOpenCloudSync 属性');
  if (!s.mobileShell.includes('this.onOpenCloudSync()')) problems.push('phone「我的」页缺云同步与云备份入口');
  if (!/PressSurface\(\{[\s\S]{0,220}this\.onOpenCloudSync\(\);/.test(s.mobileShell)) {
    problems.push('phone「我的」页云同步与云备份入口未走卡片按压面');
  }
  if (!s.mobileShell.includes("Text($r('app.string.mobile_account_cloud_sync'))")) {
    problems.push('phone 云备份卡片未引用独立资源文案 mobile_account_cloud_sync');
  }
  const cardAt = s.mobileShell.indexOf("Text($r('app.string.mobile_account_cloud_sync'))");
  const cardWindow = cardAt >= 0 ? s.mobileShell.slice(Math.max(0, cardAt - 400), cardAt + 300) : '';
  if (/Text\('云同步与云备份'\)/.test(cardWindow)) {
    problems.push('phone 云备份卡片文案硬编码在 MobileShell，必须放独立资源 json');
  }
  let parsed = null;
  try {
    parsed = JSON.parse(s.accountCard);
  } catch (e) {
    problems.push('phone 云备份文案独立资源 json 无法解析');
  }
  if (parsed !== null) {
    const list = Array.isArray(parsed.string) ? parsed.string : [];
    const findEntry = (name) => list.find((item) => item !== null && typeof item === 'object' && item.name === name);
    const required = ['mobile_account_cloud_sync', 'mobile_sheet_account', 'mobile_sheet_account_subtitle',
      'mobile_sheet_cloud_subtitle', 'mobile_sheet_plugins', 'mobile_sheet_plugins_subtitle'];
    for (const name of required) {
      const hit = findEntry(name);
      if (hit === undefined) {
        problems.push('独立资源 json 缺 ' + name);
      } else if (typeof hit.value !== 'string' || hit.value.length === 0) {
        problems.push('独立资源 json 的 ' + name + ' 文案为空');
      }
    }
    const cardHit = findEntry('mobile_account_cloud_sync');
    if (cardHit !== undefined && cardHit.value !== '云同步与云备份') {
      problems.push('独立资源 json 的 mobile_account_cloud_sync 文案不是「云同步与云备份」');
    }
  }
}

function judgeAll(s) {
  const problems = [];
  judgeModuleClientId(s.entryModule, 'entry', problems);
  judgeModuleClientId(s.tabletModule, 'tablet', problems);
  judgeModuleClientId(s.phoneModule, 'phone', problems);
  judgeBuildBeta(s.buildBeta, problems);
  judgePanel(s.panel, problems);
  judgeSheetHeader(s.accountHeader, problems);
  if (!s.platformIndex.includes('HuaweiAccountPanel')) problems.push('platform Index 未导出 HuaweiAccountPanel');
  judgeShell(s.entryWeb, 'entry', problems);
  judgeShell(s.tabletWeb, 'tablet', problems);
  judgeShell(s.phoneWeb, 'phone', problems);
  judgeNativeMenu(s.entryWeb, 'entry', problems);
  judgeNativeMenu(s.tabletWeb, 'tablet', problems);
  judgeBack(s, problems);
  judgeCardEntry(s, problems);
  if (!s.accountMenu.includes('function addHuaweiAccount') || !s.accountMenu.includes('b.openHuaweiAccount()')) {
    problems.push('Web 账号菜单兜底缺华为账号入口');
  }
  if (!s.accountMenu.includes('if (!accepted) { addAbout(trigger, menu); addHuaweiAccount(trigger, menu);')
    || !s.accountMenu.includes('addHuaweiAccount(entry.trigger, entry.menu)')
    || !s.accountMenu.includes('addHuaweiAccount(entry.trigger, menu)')) {
    problems.push('Web 菜单兜底调用链未接入 addHuaweiAccount');
  }
  if (!s.entryWeb.includes("'openHuaweiAccount': (): string => this.openHuaweiAccountPanel()") ||
    !s.entryWeb.includes('if (!this.isTrustedBridgeCaller())')) {
    problems.push('entry openHuaweiAccount 入口缺可信调用方校验');
  }
  return problems;
}

const sources = load();
const problems = judgeAll(sources);
if (problems.length > 0) {
  console.error('❌ 华为账号门禁失败：');
  for (const p of problems) console.error('  · ' + p);
  process.exit(1);
}

if (process.argv.includes('--self-test')) {
  const mutants = [
    ['entry 缺 client_id', { ...sources, entryModule: sources.entryModule.replace('"name": "client_id"', '"name": "client_id_removed"') }],
    ['build-beta 漏 entry 替换', { ...sources, buildBeta: sources.buildBeta.replace("rel === 'entry/src/main/module.json5' || ", '') }],
    ['账号中心缺确认框', { ...sources, panel: sources.panel.replace('showAlertDialog(', 'showSheet(') }],
    ['账号中心显示 maskedUnionId', { ...sources, panel: sources.panel.replace('this.engineState.accountLabel', 'this.engineState.maskedUnionId') }],
    ['entry 菜单漏华为账号', { ...sources, entryWeb: sources.entryWeb.replace("label: '华为账号',", "label: '账号中心',") }],
    ['tablet 桥漏 methodList', { ...sources, tabletWeb: sources.tabletWeb.replace("'openHuaweiAccount', ", '') }],
    ['phone 我的页重复账号入口', { ...sources, mobileShell: sources.mobileShell + "Text('华为账号')" }],
    ['Web 菜单兜底漏调用', { ...sources, accountMenu: sources.accountMenu.replace('if (!accepted) { addAbout(trigger, menu); addHuaweiAccount(trigger, menu);', 'if (!accepted) { addAbout(trigger, menu);') }],
    ['phone dsh 返回漏关账号面板', { ...sources, phoneWeb: sources.phoneWeb.replace('    if (this.huaweiAccountOpen) {\n      this.closeHuaweiAccountPanelForBack();\n      return;\n    }\n', '') }],
    ['phone harmony 返回误重复处理', { ...sources, phoneWeb: sources.phoneWeb.replace('  private onBackTickRequest(): void {\n    if (this.uiStyle === \'harmony\') {\n      return;\n    }\n', '  private onBackTickRequest(): void {\n') }],
    ['phone MobileShell 返回漏关账号面板', { ...sources, mobileShell: sources.mobileShell.replace('    if (this.huaweiAccountOpen) {\n      this.onCloseHuaweiAccount();\n      return;\n    }\n', '') }],
    ['phone MobileShell 返回漏待答守卫', { ...sources, mobileShell: sources.mobileShell.replace('    this.syncPendingSheet();\n    if (this.pendingSheetVisible) {\n      return;\n    }\n', '') }],
    ['phone pendingSheetAllowed 未排除账号浮窗', { ...sources, mobileShell: sources.mobileShell.replace('this.huaweiAccountOpen || this.cloudSyncOpen ||', 'this.cloudSyncOpen ||') }],
    ['phone pendingSheetAllowed 未排除云同步浮窗', { ...sources, mobileShell: sources.mobileShell.replace('this.huaweiAccountOpen || this.cloudSyncOpen ||', 'this.huaweiAccountOpen ||') }],
    ['phone 未同步账号关闭回调', { ...sources, phoneWeb: sources.phoneWeb.replace('          onCloseHuaweiAccount: (): void => {\n            this.huaweiAccountOpen = false;\n          },\n', '') }],
    ['entry 返回漏关账号面板', { ...sources, entryWeb: sources.entryWeb.replace('    if (this.huaweiAccountOpen) {\n      this.closeHuaweiAccountPanelForBack();\n      return true;\n    }\n', '') }],
    ['tablet 返回漏关账号面板', { ...sources, tabletWeb: sources.tabletWeb.replace('    if (this.huaweiAccountOpen) {\n      this.closeHuaweiAccountPanelForBack();\n      return true;\n    }\n', '') }],
    ['phone 华为账号浮窗未挂系统 Sheet', { ...sources, phoneWeb: sources.phoneWeb.replace('.bindSheet($$this.huaweiAccountOpen, this.HuaweiAccountSheet(), this.huaweiAccountSheetOptions())', ".id('dshm-huawei-account-anchor')") }],
    ['phone 华为账号浮窗缺系统材质', { ...sources, phoneWeb: sources.phoneWeb.replace('      showClose: false, dragBar: false,\n      systemMaterial: this.aboutSheetMaterial(),\n      onDisappear: (): void => { this.huaweiAccountOpen = false; }', '      showClose: false, dragBar: false,\n      onDisappear: (): void => { this.huaweiAccountOpen = false; }') }],
    ['phone 华为账号浮窗退场未收口状态', { ...sources, phoneWeb: sources.phoneWeb.replace('onDisappear: (): void => { this.huaweiAccountOpen = false; }', 'onDisappear: (): void => {}') }],
    ['phone HuaweiAccountSheet 未启用 sheetMode', { ...sources, phoneWeb: sources.phoneWeb.replace('      HuaweiAccountPanel({\n        sheetMode: true,', '      HuaweiAccountPanel({\n        sheetMode: false,') }],
    ['手机账号面板关闭钮丢系统材质绑定', { ...sources, accountHeader: sources.accountHeader.replace("tintedMaterial('thick', true", "tintedMaterial('thin', false") }],
    ['手机账号面板关闭钮脱离 HdsTabs 承载', { ...sources, accountHeader: sources.accountHeader.replace('.tabBar(this.SheetCloseTabBar())', '') }],
    ['共享账号浮窗标题组件未导出', { ...sources, accountHeader: sources.accountHeader.replace('export struct AccountSheetHeader', 'struct AccountSheetHeader') }],
    ['共享账号面板未接系统标题组件', { ...sources, panel: sources.panel.replace('AccountSheetHeader({', 'Column({') }],
    ['共享账号面板默认标题参数被改', { ...sources, panel: sources.panel.replace("@Prop sheetTitle: ResourceStr = '';", "@Prop sheetTitle: ResourceStr = '华为账号';") }],
    ['phone 账号浮窗丢 sheet 标题资源', { ...sources, phoneWeb: sources.phoneWeb.replace("        sheetTitle: $r('app.string.mobile_sheet_account'),\n", '') }],
    ['独立资源缺 sheet 文案键', { ...sources, accountCard: sources.accountCard.replace('mobile_sheet_cloud_subtitle', 'mobile_sheet_cloud_subtitle_x') }],
    ['账号面板登录按钮绕过确认框', { ...sources, panel: sources.panel.replace('            this.confirmSignIn();\n          })', '            this.signIn();\n          })') }],
    ['账号确认框点登录后未发起登录', { ...sources, panel: sources.panel.replace('          this.signIn();\n        }\n      }\n    });', '        }\n      }\n    });') }],
    ['共享账号面板默认路径被改（sheetMode=true）', { ...sources, panel: sources.panel.replace('@Prop sheetMode: boolean = false;', '@Prop sheetMode: boolean = true;') }],
    ['共享账号面板非 sheet 遮罩丢失', { ...sources, panel: sources.panel.replace('#4D000000', '#00000000') }],
    ['共享账号面板非 sheet 返回按钮丢失', { ...sources, panel: sources.panel.replace("Button('‹ 返回')", "Button('返回')") }],
    ['phone 我的页漏云备份卡片', { ...sources, mobileShell: sources.mobileShell.replace(/onTap: \(\) => \{\s*this\.onOpenCloudSync\(\);\s*\}/, 'onTap: () => {}') }],
    ['phone 云备份卡片文案硬编码', { ...sources, mobileShell: sources.mobileShell.replace("Text($r('app.string.mobile_account_cloud_sync'))", "Text('云同步与云备份')") }],
    ['独立云备份资源文案被改', { ...sources, accountCard: sources.accountCard.replace('云同步与云备份', '云备份') }],
    ['phone 未传 onOpenCloudSync 回调', { ...sources, phoneWeb: sources.phoneWeb.replace('          onOpenCloudSync: (): void => {\n            this.cloudSyncAutoLogin = false;\n            this.openCloudSyncPanel();\n          },\n', '') }],
    ['phone dsh 返回漏关云同步浮窗', { ...sources, phoneWeb: sources.phoneWeb.replace('    if (this.cloudSyncOpen) {\n      this.closeCloudSyncPanelForBack();\n      return;\n    }\n', '') }],
    ['phone 未同步云同步关闭回调', { ...sources, phoneWeb: sources.phoneWeb.replace('          onCloseCloudSync: (): void => {\n            this.cloudSyncOpen = false;\n          },\n', '') }],
    ['phone MobileShell 返回漏关云同步浮窗', { ...sources, mobileShell: sources.mobileShell.replace('    if (this.cloudSyncOpen) {\n      this.onCloseCloudSync();\n      return;\n    }\n', '') }],
  ];
  let failed = 0;
  for (const [name, mutated] of mutants) {
    if (judgeAll(mutated).length === 0) {
      failed++;
      console.error('自检变异漏检：' + name);
    }
  }
  assert.equal(failed, 0, `${failed} 个变异体未被检出`);
  console.log(`HuaweiAccount --self-test：OK（${mutants.length} 个变异体全判红）`);
}

console.log('✅ 通过：三端 client_id、beta 替换/校验、账号中心确认登录、菜单/桥/Web 兜底全部接线。');
