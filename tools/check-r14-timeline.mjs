#!/usr/bin/env node
// R14 任务 2 门禁：Timeline / Workspace / Schedule 的 R13 修复项 + R15/R16 回归项。
// 只读源码与资源；--self-test 对每个锚点做变异并确认判红。
//
// 覆盖：
//   V-01  Timeline 任务树根层无缩进/无竖线，横杈 12.5+24.5*(depth-1)
//   V-04  TimelineSettings 保存钮 .timeline-primary；discard ghost md
//   V-15-01 ReportDetail 单卡包住 DetailHeader + 可滚正文 + 页脚（顶部恒 3px 等级色条、元信息 gap 16/6）
//   V-15-03 TimelineSettings 保存行 gap 10 / discard hover / Save h36
//   V-17  ReportDetail 卡片 + 顶部 3px 等级色条；uncertainties/userActions 强调条
//   V-19  TimelineSettings add-level 虚线容器
//   D15-07 TimelineRuler 发丝线走 desktop_hairline_l2
//   R-04 / P-07  移除共享 reportRowHeight 与每行 onAreaChange
//   P-10  Workspace resume 正则提升 + 快照/分组缓存 + 未变跳过保存
//   P-12  Schedule 行 key/nextTime 预计算缓存
//   a11y  隐藏标尺 enabled(false) + no-hide-descendants；F1/F2 Workspace 隐藏坞页签/会话主列不可聚焦读屏
//   LOC-15/22/23  Workspace 文案资源化与 Timeline 两键真源一致
//   LOC15-01 Workspace 聊天哨兵统一按 chat 资源键比较
//   LOC15-06 WorkspaceData / ScheduleCatalog 数据层文案资源化
//   F-04  DesktopShortcuts 走 desktopPreferences 缓存
//   LOC-18 Shortcuts occupiedBy 语言无关 + 8 语言问题文案
//   LOC-19 WorkspaceHandoff 插件入口 8 语言识别
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  timeline: 'entry/src/main/ets/desktop/DesktopTimelinePane.ets',
  ruler: 'entry/src/main/ets/desktop/DesktopTimelineRuler.ets',
  settings: 'entry/src/main/ets/desktop/DesktopTimelineSettings.ets',
  schedule: 'entry/src/main/ets/desktop/DesktopSchedulePane.ets',
  workspace: 'entry/src/main/ets/pages/DesktopWorkspace.ets',
  workspaceData: 'entry/src/main/ets/desktop/DesktopWorkspaceData.ets',
  scheduleCatalog: 'entry/src/main/ets/desktop/DesktopScheduleCatalog.ets',
  shortcuts: 'entry/src/main/ets/desktop/DesktopShortcuts.ets',
  handoff: 'entry/src/main/ets/desktop/DesktopWorkspaceHandoff.ets',
  r12Base: 'entry/src/main/resources/base/element/desktop_visual_followup_r12.json',
  r12En: 'entry/src/main/resources/en_US/element/desktop_visual_followup_r12.json',
  r14Base: 'entry/src/main/resources/base/element/desktop_workspace_r14.json',
  r14En: 'entry/src/main/resources/en_US/element/desktop_workspace_r14.json',
  r16Base: 'entry/src/main/resources/base/element/desktop_workspace_r16.json',
  r16En: 'entry/src/main/resources/en_US/element/desktop_workspace_r16.json',
  stringsBase: 'entry/src/main/resources/base/element/string.json',
  stringsEn: 'entry/src/main/resources/en_US/element/string.json',
  taskMetrics: 'entry/src/main/ets/desktop/DesktopTimelineTaskMetrics.ets',
  baseColor: 'entry/src/main/resources/base/element/color.json',
  darkColor: 'entry/src/main/resources/dark/element/color.json',
};

function read(rel) {
  const abs = join(ROOT, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') : '';
}
function load() {
  const texts = {};
  for (const key of Object.keys(FILES)) texts[key] = read(FILES[key]);
  return texts;
}
function strings(text, problems, label) {
  const map = new Map();
  if (!text) { problems.push(`✗ 缺少资源 JSON：${label}`); return map; }
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) {
    problems.push(`✗ ${label} 不是合法 JSON：${err.message}`);
    return map;
  }
  for (const row of parsed?.string ?? []) {
    if (row && typeof row.name === 'string' && typeof row.value === 'string') {
      if (map.has(row.name)) problems.push(`✗ ${label} 重复键 ${row.name}`);
      map.set(row.name, row.value);
    }
  }
  return map;
}

// Exercise the production mappings separately: a task and a control receipt
// have different status vocabularies even though both use TimelineTagBadge.
function verifyTimelineTones(src, problems) {
  const read = (record, key) => record?.[key] ?? undefined;
  const method = (name) => {
    const body = src.match(new RegExp('^( *)' + '(?:private |function )' + name +
      '\\(\\w+: (?:string|Object)\\): string \\{\\n([\\s\\S]*?)^\\1\\}', 'm'));
    if (!body) throw new Error('missing ' + name);
    const arg = name === 'timelineStatusTone' ? 'status' : name === 'annotationTone' ? 'entry' : 'row';
    return new Function('getRecord', 'getString', arg, body[2]).bind(null, read, read);
  };
  try {
    const task = method('timelineStatusTone'), revision = method('revisionStatus'), note = method('annotationTone');
    const expect = (got, expected, subject) => {
      if (got !== expected) problems.push(`✗ Timeline tone ${subject}: ${got} ≠ ${expected}`);
    };
    expect(revision({}), 'pending', 'revision fallback');
    for (const [status, tone] of Object.entries({
      pending: 'neutral', active: 'info', paused: 'neutral', blocked: 'warning', done: 'success', retired: 'quiet'
    })) expect(task(revision({ status })), tone, status);
    for (const [status, tone] of Object.entries({
      applied: 'success', completed: 'success', superseded: 'neutral', unavailable: 'warning', answered: 'warning'
    })) expect(note({ control: { outcome: { status } } }), tone, status);
    expect(note({ control: {} }), 'info', 'waiting');
    expect(note({ control: { delivery: 'unknown' } }), 'warning', 'unknown');
    expect(note({ reply: null }), 'info', 'request');
    expect(note({ reply: {} }), 'success', 'reply');
  } catch (error) {
    problems.push('✗ Timeline tone replay: ' + error.message);
  }
}

function judge(t) {
  const problems = [];
  verifyTimelineTones(t.timeline, problems);
  const need = (key, needle, label) => {
    if (!t[key].includes(needle)) problems.push(`✗ ${key}: ${label}`);
  };
  const absent = (key, needle, label) => {
    if (t[key].includes(needle)) problems.push(`✗ ${key}: ${label}`);
  };
  const count = (text, needle) => text.split(needle).length - 1;

  // ── V-01 / R-04 / P-07 / a11y 标尺 / V-17 TimelinePane ─────────────────────
  {
    need('timeline', 'const DESKTOP_TL_TREE_CONTENT_BASE = 4;', 'V-01 内容基线 4');
    need('timeline', 'for (let index = 0; index < level; index++) { guides.push(index); }', 'V-01 竖线仅嵌套层级');
    need('timeline', 'x: DESKTOP_TL_TREE_BRANCH_BASE + (this.taskIndentLevel(task.depth) - 1) * DESKTOP_TL_TREE_STEP, y: 26',
      'V-01 横杈起点 12.5+24.5*(depth-1)');
    absent('timeline', 'reportRowHeight', 'R-04/P-07 不得残留共享 reportRowHeight');
    absent('timeline', 'this.reportRowHeight = Number(area.height);', 'R-04/P-07 不得逐行 onAreaChange');
    need('timeline', 'this.hoveredReport === report.id ? this.levelHover(report.level) : this.levelBackground(report.level)',
      'R-04/P-07 hover 改为按钮自身换底');
    need('timeline', 'private ReportRow(report: DesktopTimelineReport, key: string) {\n    this.ReportLinkBody(report, key)\n  }',
      'R-04/P-07 ReportRow 单层直出');
    need('timeline', '.enabled(this.rulerShown())\n          .accessibilityLevel(this.rulerShown() ? \'auto\' : \'no-hide-descendants\')',
      'a11y 隐藏标尺禁用并隐藏无障碍子树');
    need('timeline', '.padding(16).borderRadius(Radius.M)', 'V-17 ReportDetail 卡片 padding 16 / r12');
    // R15 V15-01：`.timeline-summary` 单卡包住 DetailHeader + Scroll + EditFooter，顶边恒 3px 等级色条（空态同样 3px）。
    need('timeline', 'Column() {\n            this.ReportDetailHeader()\n            List({ space: 8, scroller: this.scroll }) {',
      'V15-01 ReportDetail 单卡包住 DetailHeader + 可滚正文列表');
    need('timeline', 'width: { top: 3, left: 0.5, right: 0.5, bottom: 0.5 },',
      'V15-01 卡片顶边恒 3px 等级色条');
    need('timeline', 'top: this.levelColor(this.report(this.target()?.id ?? \'\')?.level ?? 0),',
      'V15-01 空态顶部色条回落 levelColor(0)');
    need('timeline', '.padding({ left: 2, right: 2, bottom: 12 })', 'V15-01 可滚正文左右 2 / 底 12 内距');
    need('timeline', 'Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(16), cross: LengthMetrics.vp(6) } }) {',
      'V15-01 元信息 gap 16/6 可换行 Flex');
    absent('timeline', "Text(' · ').fontSize(DESKTOP_TL_META_FONT)", 'V15-01 元信息不得再用 · 文本分隔');
    need('timeline', 'padding({ top: 12 }).alignItems(HorizontalAlign.Start)\n        // WebUI .timeline-detail-actions：padding-top 12、0.5px border-l1（R15 V15-01 / D15-07 发丝线走语义令牌）。\n        .borderWidth({ top: 0.5 }).borderColor($r(\'app.color.desktop_hairline_l1\'))',
      'V15-01 EditFooter 页脚上 12 / 0.5 hairline-l1');
    need('timeline', "Text($r('app.string.desktop_workspace_r16_timeline_details'))", 'V15-01 空态 Title 走 Details 资源');
    need('timeline', "this.ReportSection($r('app.string.desktop_timeline_report_progress'), report.progress, '')",
      'V-17 progress 无强调条');
    need('timeline', "this.ReportSection($r('app.string.desktop_timeline_report_unknowns'), report.uncertainties, 'warn')",
      'V-17 uncertainties warn 强调条');
    need('timeline', "this.ReportSection($r('app.string.desktop_timeline_report_actions'), report.actions, 'business')",
      'V-17 userActions business 强调条');
    need('timeline', '.backgroundColor(accent === \'warn\' ? $r(\'app.color.desktop_state_warn_primary\') :\n                $r(\'app.color.desktop_state_business_primary\'))',
      'V-17 强调条走 warn/business 语义令牌');
    need('timeline', '.padding({ left: 20 })', 'V-17 小节列表左缩进 20 保留');
  }

  // ── V-04 / V-19 TimelineSettings ──────────────────────────────────────────
  {
    need('settings', 'private saveEnabled(): boolean {\n    return this.canEdit() && this.dirty() && this.valid() && !this.conflict;\n  }',
      'V-04 保存可用条件提取');
    need('settings', "type: ButtonType.Normal, buttonStyle: ButtonStyleMode.NORMAL\n          }).key('desktopTimelineSave').enabled(this.saveEnabled())",
      'V-04 保存钮 NORMAL 样式');
    need('settings', '.height(36).padding({ left: 14, right: 14 }).borderRadius(Radius.M)\n            .fontSize(Fs.SECONDARY)\n            .backgroundColor(this.hoveredSave && this.saveEnabled() ? $r(\'app.color.desktop_approval_primary_hover\') :\n              $r(\'app.color.desktop_action_fill\'))',
      'V-04 保存钮 pad 8 14 / label-primary 底 / r12 / hover');
    need('settings', '.fontColor($r(\'app.color.desktop_surface_label_primary_foreground\'))\n            .opacity(this.saveEnabled() ? 1 : 0.4)',
      'V-04 保存钮 bg-base 字 / disabled .4');
    need('settings', ".height(36).padding({ left: 14, right: 14 }).borderRadius(Radius.M)\n            .fontSize(Fs.SECONDARY).fontColor($r('app.color.desktop_surface_label_primary'))",
      'V-04 discard ghost md（h36 / pad 0 14 / r12）');
    // R15 V15-03：保存行 gap 10、discard ghost hover 底、Save h36。
    need('settings', 'Row({ space: 10 }) {\n        Text($r(\'app.string.desktop_timeline_settings\'))',
      'V15-03 保存行 gap 10');
    need('settings', '@State private hoveredDiscard: boolean = false;', 'V15-03 discard 受控 hover 状态');
    need('settings', '.backgroundColor(this.hoveredDiscard ? $r(\'app.color.desktop_surface_hover\') : Color.Transparent)\n            .onHover((hovered: boolean): void => { this.hoveredDiscard = hovered; })\n            .focusBox(desktopFocusBox()).focusOnTouch(false)\n            .onClick((): void => { this.discard(); }).hoverEffect(HoverEffect.None)',
      'V15-03 discard ghost hover 底 + 无系统 hover');
    need('settings', ".key('desktopTimelineSave').enabled(this.saveEnabled())\n            .height(36)", 'V15-03 Save 高度 36');
    need('settings', '.width(\'100%\').constraintSize({ minHeight: 52 }).padding({ left: 12, right: 12 }).borderRadius(Radius.M)',
      'V-19 add-level 全宽 min-height 52 / r12');
    need('settings', '.border({\n            width: 1.5, style: BorderStyle.Dashed,', 'V-19 add-level 1.5 虚线描边');
    need('settings', 'this.hoveredAddPeriod = hovered && this.canEdit() && this.canAddPeriod();',
      'V-19 add-level 受控 hover');
  }

  // ── P-12 Schedule ─────────────────────────────────────────────────────────
  {
    need('schedule', 'private rowKeys: Map<Object, string> = new Map<Object, string>();',
      'P-12 行 key 缓存字段');
    need('schedule', 'this.rowKeys.set(row, (getString(row, \'id\') ?? \'\') + \':\' + (getString(row, \'updatedAt\') ?? \'\') + \':\' +\n          (getString(row, \'status\') ?? \'\') + \':\' + nextTime);',
      'P-12 key 在排序阶段预计算');
    need('schedule', '}, (row: Object): string => this.rowKeys.get(row) ?? (getString(row, \'id\') ?? \'\'))',
      'P-12 ForEach 不再逐行解析时间');
    absent('schedule', "}, (row: Object): string => (getString(row, 'id') ?? '') + ':' + (getString(row, 'updatedAt') ?? '') +",
      'P-12 旧逐行 key 已移除');
    need('schedule', 'private nextTime(row: Object): string {', 'P-12 nextTime 缓存 helper');
  }

  // ── P-10 Workspace resume ─────────────────────────────────────────────────
  {
    need('workspace', 'const DESKTOP_RESUME_TRAILING_SLASH = /[/\\\\]+$/;', 'P-10 尾斜杠正则提升');
    need('workspace', 'const DESKTOP_RESUME_PATH_SEPARATOR = /[/\\\\]/;', 'P-10 路径分隔正则提升');
    absent('workspace', "new RegExp('[/\\\\\\\\]+$')", 'P-10 构建路径不得逐次 new RegExp（尾斜杠）');
    absent('workspace', "new RegExp('[/\\\\\\\\]')", 'P-10 构建路径不得逐次 new RegExp（分隔符）');
    need('workspace', 'private resumeGroupsCache?: DesktopWorkspaceResumeGroupsCache = undefined;',
      'P-10 分组缓存字段');
    need('workspace', 'private resumeSnapshotCache?: DesktopWorkspaceResumeSnapshotCache = undefined;',
      'P-10 快照缓存字段');
    need('workspace', 'cached.origin === origin && cached.scope === this.startupLocalScope &&\n      cached.workspace === this.workspaceId && cached.session === this.sessionId &&\n      cached.savedSession === this.localResumeSavedSession && cached.groups === groups &&\n      cached.chat === snapshot && cached.transcript === snapshot?.transcript &&\n      cached.archived === this.archivedIds && cached.locale === this.sessionMenuLanguage',
      'P-10 快照按依赖引用缓存');
    need('workspace', 'if (snapshot !== this.lastSavedResumeSnapshot) {\n      saveDesktopLocalWorkspaceResume(context, snapshot);\n      this.lastSavedResumeSnapshot = snapshot;\n    }',
      'P-10 未变快照跳过重复保存');
  }

  // ── LOC-15 / LOC-22 Workspace 文案资源化 ───────────────────────────────────
  {
    const stale = [
      "return '当前会话暂不可操作'", "return '当前会话操作失败'", "return '无法打开文件选择器'",
      "return '无法读取所选文件'", "return '该子智能体会话为只读'", "return '子智能体会话支持图片附件'",
      "problems.push('请从工作区文件面板添加目录中的文件')", "return '剪贴板中没有可添加的图片或文件'",
      "return '无法读取剪贴板附件'", "return file.reason || '无法读取所选附件'", "return '当前会话暂不可导出'",
      "return '当前会话暂不可反馈'", "return '无法打开反馈弹窗'", "Promise.resolve('无法打开文件选择器')",
      "Promise.resolve('无法添加文件')", "Promise.resolve('无法读取剪贴板附件')", "Promise.resolve('会话已切换')",
      "MenuItem({ content: '‹  返回' })", "message: copied ? 'Session 已复制为 Markdown'", "=== '无法复制图片'",
      "无法复制图片' }", "'宿主未确认停止'", "'：附件上传失败'", "'剪贴板图片.png'", "'窗口标题广播失败",
    ];
    for (const text of stale) absent('workspace', text, `LOC-15/22 残留硬编码：${text}`);
    need('workspace', "this.localized($r('app.string.desktop_workspace_r14_chat_failed'))", 'LOC-15 聊天失败资源化');
    need('workspace', 'private localizedArg(key: Resource, argument: string): string {', 'LOC-15 占位符格式化 helper');
    need('workspace', "this.localized($r('app.string.desktop_dock_chat_unavailable'))", 'LOC-15 复用既有 chat unavailable 资源');
    need('workspace', "this.localized($r('app.string.desktop_dock_chat_feedback_unavailable'))", 'LOC-15 复用既有 feedback unavailable 资源');
    need('workspace', "DesktopMenuRow({\n                  label: $r('app.string.desktop_workspace_r14_menu_back'),",
      'LOC-22 菜单返回资源化（插件侧卡）');
    need('workspace', "DesktopMenuRow({\n          label: $r('app.string.desktop_workspace_r14_menu_back'),",
      'LOC-22 菜单返回资源化（根菜单）');
    need('workspace', 'private chatRefused(result: string): boolean {', 'LOC-15 聊天拒绝哨兵兼容 helper');
    need('workspace', 'private sendUnconfirmed(result: string): boolean {', 'LOC-15 未确认发送哨兵兼容 helper');
    // R15 LOC15-01：Workspace 侧必须按 chat 组同一资源键比较（en_US 与 workspace 组译文不同）。
    need('workspace', "result === this.localized($r('app.string.desktop_chat_r14_session_switched'))",
      'LOC15-01 chatRefused 比较 desktop_chat_r14_session_switched');
    need('workspace', "result === this.localized($r('app.string.desktop_chat_r14_action_unavailable'))",
      'LOC15-01 chatRefused 比较 desktop_chat_r14_action_unavailable');
    need('workspace', "result === this.localized($r('app.string.desktop_chat_r14_send_unconfirmed'))",
      'LOC15-01 sendUnconfirmed 比较 desktop_chat_r14_send_unconfirmed');
  }

  // ── R15 a11y F1/F2：Workspace 隐藏坞页签 / 全屏右坞时隐藏会话主列 ─────────────
  {
    need('workspace', '.enabled(this.rightDock.panes[index]?.active === tab.id)\n                .hitTestBehavior(this.rightDock.panes[index]?.active === tab.id ? HitTestMode.Default : HitTestMode.None)\n                .accessibilityLevel(this.rightDock.panes[index]?.active === tab.id ? \'auto\' : \'no-hide-descendants\')',
      'F1 非活动坞页签禁用/禁命中/隐藏读屏子树');
    need('workspace', '.enabled(!this.dockFullscreen())\n        .hitTestBehavior(this.dockFullscreen() ? HitTestMode.None : HitTestMode.Default)\n        .accessibilityLevel(this.dockFullscreen() ? \'no-hide-descendants\' : \'auto\')',
      'F2 全屏右坞时隐藏会话主列禁用/禁命中/隐藏读屏子树');
  }

  // ── R15 D15-07 TimelineRuler 发丝线 ─────────────────────────────────────────
  {
    absent('ruler', "sys.color.comp_divider", 'D15-07 TimelineRuler 不得残留系统 comp_divider 发丝线');
    const hairlineUses = count(t.ruler, "app.color.desktop_hairline_l2");
    if (hairlineUses < 6) problems.push(`✗ D15-07 TimelineRuler 发丝线应走 desktop_hairline_l2（至少 6 处，实际 ${hairlineUses}）`);
  }

  // ── R15 LOC15-06 数据层文案资源化 ───────────────────────────────────────────
  {
    for (const stale of ["'会话已切换'", "'无法确认会话是否正在运行'", "'宿主未确认发送'", "'无法连接工作区宿主'",
      "'请先打开会话完成迁移，再分叉'", "'会话没有可分叉的已完成回合'", "'分叉会话失败'", "'宿主未返回分叉会话'",
      "'会话已分叉，但重命名失败'", "'宿主未能保存修改'", "'宿主未能保存工作区顺序'", "'无法读取会话列表'",
      "'当前宿主协议无法读取会话列表'", "'工作区列表连接已中断'"]) {
      absent('workspaceData', stale, `LOC15-06 WorkspaceData 残留硬编码：${stale}`);
    }
    need('workspaceData', 'function desktopWorkspaceDataText(key: Resource): string {', 'LOC15-06 WorkspaceData 资源读取 helper');
    need('workspaceData', "desktopWorkspaceDataText($r('app.string.desktop_workspace_r16_session_switched'))",
      'LOC15-06 WorkspaceData 会话切换哨兵资源化');
    need('workspaceData', "desktopWorkspaceDataText($r('app.string.desktop_workspace_r16_session_list_failed'))",
      'LOC15-06 WorkspaceData 会话列表失败资源化');
    absent('scheduleCatalog', "'读取自动化任务失败'", 'LOC15-06 ScheduleCatalog 残留硬编码');
    need('scheduleCatalog', "desktopScheduleCatalogText($r('app.string.desktop_workspace_r16_schedule_read_failed'))",
      'LOC15-06 ScheduleCatalog 读取失败资源化');
  }

  // ── R15 F-04 DesktopShortcuts 偏好缓存 ──────────────────────────────────────
  {
    need('shortcuts', "import { desktopPreferences } from './DesktopPreferencesCache';", 'F-04 Shortcuts 导入偏好缓存层');
    need('shortcuts', 'return desktopPreferences(context, PREFS);', 'F-04 Shortcuts 走 desktopPreferences 缓存');
    absent('shortcuts', 'preferences.getPreferencesSync(', 'F-04 Shortcuts 不得残留直接 getPreferencesSync');
  }

  // ── 资源文件 ───────────────────────────────────────────────────────────────
  {
    const r12Base = strings(t.r12Base, problems, FILES.r12Base);
    const r12En = strings(t.r12En, problems, FILES.r12En);
    if (r12Base.get('desktop_visual_followup_r12_timeline_rollup_level') !== '报告 · 层级 %1$d') {
      problems.push('✗ LOC-23 rollup 模板应为「报告 · 层级 %1$d」');
    }
    if (r12Base.get('desktop_visual_followup_r12_timeline_child_reports_count') !== '包含的报告 · %1$d') {
      problems.push('✗ LOC-23 子报告计数模板应为「包含的报告 · %1$d」');
    }
    if (r12En.get('desktop_visual_followup_r12_timeline_rollup_level') !== 'Report · Level %1$d' ||
      r12En.get('desktop_visual_followup_r12_timeline_child_reports_count') !== 'Included reports · %1$d') {
      problems.push('✗ LOC-23 en_US 模板不匹配');
    }
    const base = strings(t.r14Base, problems, FILES.r14Base);
    const en = strings(t.r14En, problems, FILES.r14En);
    if (base.size === 0) problems.push('✗ desktop_workspace_r14.json base 为空');
    if (en.size === 0) problems.push('✗ desktop_workspace_r14.json en_US 为空');
    for (const key of base.keys()) {
      if (!en.has(key)) problems.push(`✗ en_US 缺少键 ${key}`);
      else if (/[\u4e00-\u9fff]/.test(en.get(key))) problems.push(`✗ en_US ${key} 含中文`);
    }
    for (const key of en.keys()) if (!base.has(key)) problems.push(`✗ base 缺少键 ${key}`);
    for (const value of base.values()) {
      const refs = count(value, '%1$s');
      if (refs > 0) {
        const key = [...base.entries()].find(([, v]) => v === value)?.[0];
        if (count(en.get(key) ?? '', '%1$s') !== refs) problems.push(`✗ 占位符数量不一致：${key}`);
      }
    }
    const needed = ['chat_failed', 'session_switched', 'switched', 'send_unconfirmed', 'stop_unconfirmed',
      'export_unavailable', 'open_feedback_failed', 'file_picker_unavailable', 'read_selected_file_failed',
      'child_readonly', 'child_image_only', 'folder_file_hint', 'clipboard_image_name', 'clipboard_image_read_failed',
      'clipboard_empty', 'clipboard_read_failed', 'attachment_read_failed', 'attachment_upload_failed',
      'copied_markdown', 'clipboard_write_failed', 'save_file_failed', 'copy_image_failed', 'add_file_failed',
      'menu_back'];
    for (const suffix of needed) {
      if (!base.has(`desktop_workspace_r14_${suffix}`)) problems.push(`✗ base 缺少 desktop_workspace_r14_${suffix}`);
    }
    for (const name of base.keys()) {
      if (!t.workspace.includes(`app.string.${name}`)) problems.push(`✗ 资源未被 DesktopWorkspace 引用：${name}`);
    }
    // R16 任务专用资源：base/en_US 键集合一致、en 无中文、占位符一致；所有键在当前任务文件有引用。
    const r16Base = strings(t.r16Base, problems, FILES.r16Base);
    const r16En = strings(t.r16En, problems, FILES.r16En);
    if (r16Base.size === 0) problems.push('✗ desktop_workspace_r16.json base 为空');
    if (r16En.size === 0) problems.push('✗ desktop_workspace_r16.json en_US 为空');
    for (const key of r16Base.keys()) {
      if (!r16En.has(key)) problems.push(`✗ en_US 缺少 r16 键 ${key}`);
      else if (/[\u4e00-\u9fff]/.test(r16En.get(key))) problems.push(`✗ en_US r16 ${key} 含中文`);
    }
    for (const key of r16En.keys()) if (!r16Base.has(key)) problems.push(`✗ base 缺少 r16 键 ${key}`);
    const r16Needed = ['timeline_details', 'session_switched', 'session_running_unknown', 'send_unconfirmed',
      'host_unavailable', 'fork_migration_required', 'fork_no_completed_turn', 'fork_failed', 'fork_no_id',
      'fork_rename_failed', 'host_save_failed', 'host_save_order_failed', 'session_list_failed',
      'session_list_protocol_unsupported', 'workspace_stream_ended', 'schedule_read_failed'];
    for (const suffix of r16Needed) {
      if (!r16Base.has(`desktop_workspace_r16_${suffix}`)) problems.push(`✗ base 缺少 desktop_workspace_r16_${suffix}`);
    }
    const r16Sources = t.workspace + '\n' + t.workspaceData + '\n' + t.timeline + '\n' + t.scheduleCatalog;
    for (const name of r16Base.keys()) {
      if (!r16Sources.includes(`app.string.${name}`)) problems.push(`✗ r16 资源未被任务文件引用：${name}`);
    }
  }

  // ── LOC-18 Shortcuts ──────────────────────────────────────────────────────
  {
    absent('shortcuts', "'桌面字号'", 'LOC-18 occupiedBy 不得存中文硬编码');
    need('shortcuts', "const DESKTOP_SHORTCUT_FONT_OWNER = 'font-size';", 'LOC-18 字号占用者语言无关标识');
    need('shortcuts', 'occupiedBy: reserved ? DESKTOP_SHORTCUT_FONT_OWNER : (owner?.label ?? \'\')', 'LOC-18 occupiedBy 使用标识');
    for (const key of ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
      need('shortcuts', `const SHORTCUT_MESSAGE_TEXT: Record<string, string> = {`, 'LOC-18 问题文案表为单层 Record（ArkTS 无嵌套无类型字面量）');
      for (const msg of ['modifier-required', 'same-key', 'reserved', 'unsupported-key', 'read-failed',
        'not-ready', 'saving', 'write-failed', 'save-failed']) {
        need('shortcuts', `  '${key}.${msg}': `, `LOC-18 问题文案 ${key} 语言 / ${msg}`);
      }
    }
    for (const zh of ["'zh.modifier-required': '请同时按下 Ctrl 或 Alt 修饰键。'", "'zh.same-key': '两个主键不能相同。'",
      "'zh.reserved': '此组合由系统或文本编辑操作保留。'", "'zh.unsupported-key': '暂不支持这个按键。'",
      "'zh.read-failed': '无法读取快捷键配置，当前使用默认键位。'", "'zh.not-ready': '快捷键尚未准备好，请稍后重试。'",
      "'zh.write-failed': '保存失败。原快捷键已保留，请重试。'"]) {
      need('shortcuts', zh, `LOC-18 中文真源文案保持：${zh}`);
    }
    need('shortcuts', 'SHORTCUT_MESSAGE_TEXT[`${shortcutLanguage(locale)}.${key}`] ?? \'\'', 'LOC-18 文案查表按 语言.键');
    need('shortcuts', 'return shortcutMessage(\'modifier-required\');', 'LOC-18 issue 走资源化 helper');
    need('shortcuts', 'problem: shortcutMessage(\'read-failed\')', 'LOC-18 read problem 资源化');
    need('shortcuts', 'problem: shortcutMessage(\'not-ready\')', 'LOC-18 not-ready 资源化');
    need('shortcuts', 'problem: shortcutMessage(\'saving\')', 'LOC-18 saving 资源化');
    need('shortcuts', 'problem: shortcutMessage(\'write-failed\')', 'LOC-18 write-failed 资源化');
    need('shortcuts', 'problem: shortcutMessage(\'save-failed\')', 'LOC-18 save problem 资源化');
    absent('shortcuts', "problem: '无法读取快捷键配置", 'LOC-18 旧硬编码 problem 已移除');
  }

  // ── LOC-19 WorkspaceHandoff ───────────────────────────────────────────────
  {
    need('handoff', 'const DESKTOP_PLUGIN_ENTRY_LABELS: string[] = [\n  \'插件\', \'Plugins\', \'プラグイン\', \'Complementos\', \'Плагины\', \'Plug-ins\'\n];',
      'LOC-19 插件入口 8 语言标签表');
    const uses = count(t.handoff, 'JSON.stringify(DESKTOP_PLUGIN_ENTRY_LABELS)');
    if (uses !== 1) problems.push(`✗ LOC-19 标签表应在脚本头部注入一次（实际 ${uses}）`);
    need('handoff', 'labels.includes(el.getAttribute(\'aria-label\'))', 'LOC-19 导航按钮按标签表匹配');
    need('handoff', "labels.includes((el.textContent || '').trim())", 'LOC-19 菜单项按标签表匹配');
    absent('handoff', "['插件', 'Plugins']", 'LOC-19 不得残留双语硬编码');
  }

  // ── R785 Timeline 静态视觉对齐（r779 修订：布局/状态标签/圆角/字重/details marker）──
  {
    need('timeline', 'private taskStatusInk(status: string): Resource {', 'R785 任务行状态字色 helper 保留');
    need('timeline', 'return timelineToneInk(this.taskStatusTone(status));', 'R785 任务行状态字色走共享 tone');
    need('timeline', 'return timelineToneFill(this.taskStatusTone(status));', 'R785 任务行状态底走共享 tone');
    need('timeline', 'private taskStatusTone(status: string): string {\n    return timelineStatusTone(status);\n  }', 'R785 taskStatusTone 委托共享状态映射');
    need('timeline', '@Builder\nfunction TimelineTagBadge(text: ResourceStr, tone: string, key: string) {', 'R785 共享 TagBadge 11/17 药丸');
    need('timeline', '.fontWeight(FontWeight.Medium).fontColor(timelineToneInk(tone))', 'R785 TagBadge 500 + tone 字色');
    need('timeline', '.borderRadius(Radius.PILL).backgroundColor(timelineToneFill(tone)).key(key)', 'R785 TagBadge PILL 圆角 + key');
    need('timeline', "if (tone === 'warning') { return $r('app.color.desktop_surface_warn_tint'); }", 'R785 Tag warning 12% warn');
    need('timeline', "if (status === 'done') { return $r('app.color.desktop_state_success_primary'); }", 'R785 叶子 done 对勾色=state-success-primary（timeline.css:51,158）');
    need('timeline', "TimelineTagBadge(desktopTimelineStatus(status), timelineStatusTone(status),\n              'desktopTimelineTaskDetailStatus')", 'R785 任务详情状态用共享 Tag 徽章');
    need('timeline', 'Text(task.title).layoutWeight(1).fontSize(DESKTOP_TL_H2_FONT).fontWeight(FontWeight.Medium)', 'R785 任务详情标题 1.05em (13.65) 对齐 DetailHeader h2');
    need('timeline', 'TimelineTagBadge(this.annotationStatus(entry), this.annotationTone(entry), this.annotationStatusKey(entry))', 'R785 讨论条目状态复用共享 Tag');
    need('timeline', "Text(this.annotationTargetLabel(entry)).width('100%').fontSize(DESKTOP_TL_ANNOTATION_FONT).fontWeight(FontWeight.Medium)", 'R785 讨论目标 .85em');
    need('timeline', 'private DiscussionRows(entries: Object[], withTarget: boolean) {\n    Column({ space: 12 }) {', 'R785 讨论列表 gap 12');
    need('timeline', '.padding({ left: 12, right: 12, top: 10, bottom: 10 })', 'R785 讨论回复 10/12 内距');
    need('timeline', ".border({ width: { left: 2 }, color: $r('app.color.desktop_state_success_primary') })", 'R785 讨论回复左边=state-success-primary');
    need('timeline', "Text(this.time(getNumber(row, 'at') ?? 0)).fontSize(DESKTOP_TL_ANNOTATION_TIME_FONT)", 'R785 历史条目时间 .85em*.9em');
    need('timeline', 'private revisionStatus(row: Object): string {', 'R785 历史状态读取 helper');
    need('timeline', "TimelineTagBadge(desktopTimelineStatus(this.revisionStatus(row)), timelineStatusTone(this.revisionStatus(row)),\n          'desktopTimelineTaskHistoryStatus-' + index)", 'R785 历史条目状态复用共享 Tag');
    need('timeline', '.padding(12).margin({ right: 8, bottom: 8 }).constraintSize({ minWidth: DESKTOP_TL_METRIC_MIN_WIDTH })', 'R785 历史指标块 padding 12 / gap 8 / 9em');
    need('timeline', 'Text(String(this.count)).fontSize(DESKTOP_TL_TAB_COUNT_FONT).lineHeight(DESKTOP_TL_TAB_COUNT_LINE)', 'R785 任务历史计数用 tab-count 药丸');
    need('timeline', 'const DESKTOP_TL_TAB_COUNT_RADIUS: number = 5;', 'R785 tab-count 圆角带类型常量');
    need('timeline', '.padding({ left: 5, right: 5, top: 3, bottom: 3 }).borderRadius(DESKTOP_TL_TAB_COUNT_RADIUS)', 'R785 tab-count 圆角走常量');
    const exemptMark = ['// token', 'exempt:'].join('-');
    if (count(t.timeline, exemptMark) !== 29) {
      problems.push('✗ timeline: 不得新增豁免（应保持 29 处存量）');
    }
    if (count(t.taskMetrics, exemptMark) !== 0) {
      problems.push('✗ taskMetrics: 不得新增豁免');
    }
    need('timeline', ".border({ width: { top: 1 }, color: $r('app.color.desktop_timeline_border') })", 'R785 任务历史顶边 1px timeline-border');
    need('timeline', "this.hoveredTaskHistory ? $r('app.color.desktop_surface_hover') : Color.Transparent", 'R785 任务历史摘要 hover = interactive-bg-hover');
    need('timeline', "TimelineHistoryLabel({ expanded: this.historyKey === key, hovered: this.hoveredTaskHistory,\n          count: task.history.length })", 'R785 任务历史 summary 默认三角 marker');
    need('timeline', "TimelineHistoryLabel({ discussion: true, expanded: this.browse.discussionOpen,\n            hovered: this.hoveredDiscussionHistory, count: this.controlAnnotations().length })", 'R785 会话讨论 summary 默认三角 marker');
    need('timeline', "Text(this.expanded ? '▾' : '▸').fontSize(Fs.CAPTION).constraintSize({ minWidth: 10 }).textAlign(TextAlign.Center)\n        .fontColor(this.hovered ? $r('sys.color.font_primary') : $r('sys.color.font_secondary'))\n        .accessibilityLevel('no')", '讨论折叠 可放大的折叠三角及读屏隔离');
    need('timeline', "Text(this.discussion ? $r('app.string.desktop_timeline_discussion_history') : $r('app.string.desktop_timeline_task_history'))\n        .fontSize(Fs.COMPACT).flexShrink(1)\n        .fontColor(this.hovered ? $r('sys.color.font_primary') : $r('sys.color.font_secondary'))", '讨论折叠 标题 hover 与换行');
    need('timeline', "private SessionDiscussions(reportRoot: boolean) {\n    if (this.controlAnnotations().length > 0) {\n      Column({ space: 12 }) {", '讨论折叠 展开间距');
    need('timeline', ".margin({ top: reportRoot ? 20 : 19 }).padding({ top: 10 })\n        .border({ width: { top: 2 }, color: $r('app.color.desktop_timeline_border') })", '讨论折叠 讨论历史上距和顶边');
    need('timeline', ".accessibilityStateDescription(this.browse.discussionOpen ?\n            $r('app.string.desktop_a11y_section_expanded') : $r('app.string.desktop_a11y_section_collapsed'))", '讨论折叠 讨论历史读屏状态');
    need('timeline', ".backgroundColor(this.hoveredDiscussionHistory ? $r('app.color.desktop_surface_hover') : Color.Transparent)\n          .onHover((hovered: boolean): void => { this.hoveredDiscussionHistory = hovered; }).hoverEffect(HoverEffect.None)", '讨论折叠 讨论历史悬停铺底');
    need('timeline', ".key('desktopTimelineTaskHistoryToggle').borderRadius(Radius.M).height(34)", '讨论折叠 保持任务历史命中高度');
    need('timeline', "ForEach([task.status], (status: string): void => {\n            TimelineTagBadge(", '讨论折叠 状态单独刷新');
    need('timeline', "case 'completed': return $r('app.string.desktop_timeline_control_completed');", '讨论折叠 控制回执文案');
    for (const [key, title, completed] of [['stringsBase', '本会话的全部讨论', '已完成'],
      ['stringsEn', 'All discussions in this session', 'Completed']]) {
      const copy = strings(t[key], problems, key);
      if (copy.get('desktop_timeline_discussion_history') !== title ||
        copy.get('desktop_timeline_control_completed') !== completed) {
        problems.push('✗ 讨论折叠 本地化标题不含计数，控制回执独立文案');
      }
    }
    need('timeline', "Text(this.subReportsOpen ? '▾' : '▸').fontSize(Fs.CAPTION).constraintSize({ minWidth: 10 }).textAlign(TextAlign.Center)", 'R785 子报告 summary 默认三角 marker');
    need('timeline', "Text($r('app.string.desktop_visual_followup_r12_timeline_child_reports_count', report.children.length))\n                .fontSize(Fs.COMPACT)", 'R785 子报告 summary 13px');
    absent('timeline', 'rotate({ angle: this.subReportsOpen ? 90 : 0 })', 'R785 子报告 summary 不再旋转 chevron 近似 marker');
    absent('timeline', 'rotate({ angle: this.historyKey === key ? 90 : 0 })', 'R785 任务历史 summary 不再旋转 chevron');
    absent('timeline', 'rotate({ angle: this.browse.discussionOpen ? 90 : 0 })', 'R785 会话讨论 summary 不再旋转 chevron');
    absent('timeline', 'private TagBadge(text: ResourceStr, tone: string) {', 'R785 不再有结构内重复 TagBadge');
    absent('timeline', 'Text(this.annotationStatus(entry)).fontSize(DESKTOP_TL_TAG_FONT)', 'R785 讨论状态标签不再内联复制 Tag 样式');
    absent('timeline', "Text(desktopTimelineStatus(getString(row, 'status') ?? 'pending')).fontSize(DESKTOP_TL_TAG_FONT)", 'R785 历史状态标签不再内联复制 Tag 样式');
    absent('timeline', 'const DESKTOP_TL_METRIC_VALUE_FONT = 14.3;', 'R785 指标字号常量单点导出（不在 Pane 复制）');
    if ((t.timeline.match(/private RevisionMetric\(label: Resource, value: string, id: string\)/g) || []).length !== 1) {
      problems.push('✗ timeline: RevisionMetric 应仅在 TimelineTaskHistoryList 保留 1 份（Pane 死副本删除）');
    }
    need('taskMetrics', 'export const DESKTOP_TL_METRIC_LABEL_FONT: number = 10.4;', 'R785 指标 dt 常量导出');
    need('taskMetrics', 'export const DESKTOP_TL_METRIC_VALUE_FONT: number = 14.3;', 'R785 指标 dd 常量导出');
    need('taskMetrics', 'export const DESKTOP_TL_METRIC_VALUE_LINE: number = 19.3;', 'R785 指标 dd 行高常量导出');
    need('taskMetrics', 'export const DESKTOP_TL_METRIC_MIN_WIDTH: number = 117;', 'R785 指标 minWidth 常量导出');
    need('taskMetrics', 'Text(label).fontSize(DESKTOP_TL_METRIC_LABEL_FONT)', 'R785 指标 dt .8em');
    need('taskMetrics', 'Text(value).fontSize(DESKTOP_TL_METRIC_VALUE_FONT).lineHeight(DESKTOP_TL_METRIC_VALUE_LINE)', 'R785 指标 dd 1.1em / 1.35');
    need('taskMetrics', '.borderRadius(Radius.M).constraintSize({ minWidth: DESKTOP_TL_METRIC_MIN_WIDTH }).margin({ right: 8, bottom: 8 })', 'R785 任务指标块 r12 / 9em / gap 8');
    need('taskMetrics', ".backgroundColor($r('app.color.desktop_surface_layer1'))", 'R785 任务指标块 bg-layer-1');
    need('taskMetrics', ".border({ width: 0.5, color: $r('app.color.desktop_hairline_l1') })", 'R785 任务指标块 0.5 border-l1');
    need('baseColor', '"name": "desktop_timeline_border",\n      "value": "#605A5F64"', 'R785 base timeline-border = label-secondary 35% + border-l1');
    need('darkColor', '"name": "desktop_timeline_border",\n      "value": "#63D4D7DA"', 'R785 dark timeline-border');
    need('baseColor', '"name": "desktop_timeline_reply_background",\n      "value": "#0A22C55E"', 'R785 base 回复 4% success 底');
    need('darkColor', '"name": "desktop_timeline_reply_background",\n      "value": "#0A22C55E"', 'R785 dark 回复 4% success 底');
  }
  return problems;
}

const texts = load();
const problems = judge(texts);
if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log('PASS R14 Timeline/Workspace/Schedule（V-01/V-04/V-17/V-19/R-04/P-07/P-10/P-12/a11y/LOC-15/18/19/22/23）');

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['timeline', t => t.replace("status === 'done') { return 'success'", "status === 'done') { return 'quiet'"), /Timeline tone done/],
    ['timeline', t => t.replace("status === 'completed') { return 'success'", "status === 'completed') { return 'warning'"), /Timeline tone applied/],
    ['timeline', t => t.replace("status === 'superseded') { return 'neutral'", "status === 'superseded') { return 'info'"), /Timeline tone superseded/],
    ['timeline', t => t.replace("getRecord(entry, 'reply') === undefined ? 'info' : 'success'", "getRecord(entry, 'reply') === undefined ? 'success' : 'info'"), /Timeline tone reply/],
    ['timeline', (t) => t.replace('const DESKTOP_TL_TREE_CONTENT_BASE = 4;', 'const DESKTOP_TL_TREE_CONTENT_BASE = 28.5;'), /V-01 内容基线 4/],
    ['timeline', (t) => t.replace('for (let index = 0; index < level; index++) { guides.push(index); }', 'for (let index = 0; index <= level; index++) { guides.push(index); }'), /V-01 竖线仅嵌套层级/],
    ['timeline', (t) => t.replace('(this.taskIndentLevel(task.depth) - 1) * DESKTOP_TL_TREE_STEP, y: 26', 'this.taskIndentLevel(task.depth) * DESKTOP_TL_TREE_STEP, y: 26'), /V-01 横杈/],
    ['timeline', (t) => t.replace('@State private hoveredDetailBack: boolean = false;', '@State private hoveredDetailBack: boolean = false;\n  @State private reportRowHeight: number = 0;'), /reportRowHeight/],
    ['timeline', (t) => t.replace('.enabled(this.rulerShown())\n          .accessibilityLevel(this.rulerShown() ? \'auto\' : \'no-hide-descendants\')', ''), /隐藏标尺/],
    ['timeline', (t) => t.replace('.padding(16).borderRadius(Radius.M)', '.padding(16)'), /V-17 ReportDetail 卡片/],
    ['timeline', (t) => t.replace('width: { top: 3, left: 0.5, right: 0.5, bottom: 0.5 },', 'width: { top: report !== undefined ? 3 : 0.5, left: 0.5, right: 0.5, bottom: 0.5 },'), /V15-01 卡片顶边恒 3px/],
    ['timeline', (t) => t.replace('Column() {\n            this.ReportDetailHeader()\n            List({ space: 8, scroller: this.scroll }) {', 'Column() {\n            List({ space: 8, scroller: this.scroll }) {'), /V15-01 ReportDetail 单卡包住 DetailHeader/],
    ['timeline', (t) => t.replace('.padding({ left: 2, right: 2, bottom: 12 })', ''), /V15-01 可滚正文/],
    ['timeline', (t) => t.replace('Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(16), cross: LengthMetrics.vp(6) } }) {', 'Flex({ wrap: FlexWrap.Wrap }) {'), /V15-01 元信息 gap/],
    ['timeline', (t) => t.replace("Text($r('app.string.desktop_workspace_r16_timeline_details'))", "Text('Details')"), /V15-01 空态 Title/],
    ['timeline', (t) => t.replace(".borderWidth({ top: 0.5 }).borderColor($r('app.color.desktop_hairline_l1'))", ".borderWidth({ top: 0.5 }).borderColor($r('sys.color.comp_divider'))"), /V15-01 EditFooter/],
    ['ruler', (t) => t.replaceAll("app.color.desktop_hairline_l2", 'sys.color.comp_divider'), /D15-07/],
    ['settings', (t) => t.replace('Row({ space: 10 }) {\n        Text($r(\'app.string.desktop_timeline_settings\'))', 'Row({ space: 8 }) {\n        Text($r(\'app.string.desktop_timeline_settings\'))'), /V15-03 保存行 gap 10/],
    ['settings', (t) => t.replace(".backgroundColor(this.hoveredDiscard ? $r('app.color.desktop_surface_hover') : Color.Transparent)", '.backgroundColor(Color.Transparent)'), /V15-03 discard ghost hover/],
    ['settings', (t) => t.replace(".key('desktopTimelineSave').enabled(this.saveEnabled())\n            .height(36)", ".key('desktopTimelineSave').enabled(this.saveEnabled())\n            .height(38)"), /V15-03 Save 高度 36/],
    ['workspace', (t) => t.replace("result === this.localized($r('app.string.desktop_chat_r14_session_switched'))", "result === this.localized($r('app.string.desktop_workspace_r14_session_switched'))"), /LOC15-01 chatRefused/],
    ['workspace', (t) => t.replace("result === this.localized($r('app.string.desktop_chat_r14_send_unconfirmed'))", "result === this.localized($r('app.string.desktop_workspace_r14_send_unconfirmed'))"), /LOC15-01 sendUnconfirmed/],
    ['workspace', (t) => t.replace('.enabled(this.rightDock.panes[index]?.active === tab.id)\n                .hitTestBehavior(this.rightDock.panes[index]?.active === tab.id ? HitTestMode.Default : HitTestMode.None)\n                .accessibilityLevel(this.rightDock.panes[index]?.active === tab.id ? \'auto\' : \'no-hide-descendants\')', ''), /F1 非活动坞页签/],
    ['workspace', (t) => t.replace('.enabled(!this.dockFullscreen())\n        .hitTestBehavior(this.dockFullscreen() ? HitTestMode.None : HitTestMode.Default)\n        .accessibilityLevel(this.dockFullscreen() ? \'no-hide-descendants\' : \'auto\')', ''), /F2 全屏右坞/],
    ['workspaceData', (t) => t.replace("desktopWorkspaceDataText($r('app.string.desktop_workspace_r16_session_list_failed'))", "'无法读取会话列表'"), /LOC15-06 WorkspaceData/],
    ['scheduleCatalog', (t) => t.replace("desktopScheduleCatalogText($r('app.string.desktop_workspace_r16_schedule_read_failed'))", "'读取自动化任务失败'"), /LOC15-06 ScheduleCatalog/],
    ['shortcuts', (t) => t.replace('return desktopPreferences(context, PREFS);', 'return preferences.getPreferencesSync(context, { name: PREFS });'), /F-04 Shortcuts/],
    ['r16En', (t) => t.replace('"Details"', '"详情"'), /en_US r16 desktop_workspace_r16_timeline_details|en_US r16 .*含中文/],
    ['r16Base', (t) => t.replace('desktop_workspace_r16_schedule_read_failed', 'desktop_workspace_r16_schedule_read_failed_x'), /base 缺少 desktop_workspace_r16_schedule_read_failed|r16 资源未被任务文件引用/],
    ['timeline', (t) => t.replace("this.ReportSection($r('app.string.desktop_timeline_report_unknowns'), report.uncertainties, 'warn')", "this.ReportSection($r('app.string.desktop_timeline_report_unknowns'), report.uncertainties, '')"), /V-17 uncertainties/],
    ['timeline', (t) => t.replace("this.ReportSection($r('app.string.desktop_timeline_report_actions'), report.actions, 'business')", "this.ReportSection($r('app.string.desktop_timeline_report_actions'), report.actions, '')"), /V-17 userActions/],
    ['settings', (t) => t.replace(".opacity(this.saveEnabled() ? 1 : 0.4)", ''), /V-04 保存钮 bg-base/],
    ['settings', (t) => t.replace("$r('app.color.desktop_action_fill'))", "$r('sys.color.brand'))"), /V-04 保存钮 pad/],
    ['settings', (t) => t.replace('.border({\n            width: 1.5, style: BorderStyle.Dashed,', '.border({\n            width: 1, style: BorderStyle.Dashed,'), /V-19 add-level 1\.5/],
    ['schedule', (t) => t.replace("}, (row: Object): string => this.rowKeys.get(row) ?? (getString(row, 'id') ?? ''))", "}, (row: Object): string => (getString(row, 'id') ?? '') + ':' + (getString(row, 'updatedAt') ?? '') + ':' + (getString(row, 'status') ?? '') + ':' + desktopScheduleNextTime(row))"), /P-12 ForEach|P-12 旧逐行 key/],
    ['workspace', (t) => t.replace('const DESKTOP_RESUME_TRAILING_SLASH = /[/\\\\]+$/;', 'const DESKTOP_RESUME_TRAILING_SLASH = /x/;'), /P-10 尾斜杠/],
    ['workspace', (t) => t.replace('if (snapshot !== this.lastSavedResumeSnapshot) {\n      saveDesktopLocalWorkspaceResume(context, snapshot);\n      this.lastSavedResumeSnapshot = snapshot;\n    }', 'saveDesktopLocalWorkspaceResume(context, snapshot);'), /P-10 未变快照/],
    ['workspace', (t) => t.replace("return this.localized($r('app.string.desktop_workspace_r14_chat_failed'));", "return '当前会话操作失败';"), /LOC-15\/22 残留硬编码|LOC-15 聊天失败/],
    ['workspace', (t) => t.replace("\n                  label: $r('app.string.desktop_workspace_r14_menu_back')", "\n                  label: '‹  返回'"), /LOC-22 菜单返回资源化（插件侧卡）/],
    ['workspace', (t) => t.replace("\n          label: $r('app.string.desktop_workspace_r14_menu_back')", "\n          label: '‹  返回'"), /LOC-22 菜单返回资源化（根菜单）/],
    ['r14En', (t) => t.replace('"The session action failed"', '"The session action failed 中"'), /en_US desktop_workspace_r14_chat_failed|en_US .*含中文/],
    ['r14Base', (t) => t.replace('desktop_workspace_r14_menu_back', 'desktop_workspace_r14_menu_back_x'), /菜单返回资源化|资源未被 DesktopWorkspace 引用|base 缺少/],
    ['r12Base', (t) => t.replace('报告 · 层级 %1$d', '报告 · 第 %1$d 级'), /LOC-23 rollup/],
    ['shortcuts', (t) => t.replace("const DESKTOP_SHORTCUT_FONT_OWNER = 'font-size';", "const DESKTOP_SHORTCUT_FONT_OWNER = '桌面字号';"), /LOC-18 occupiedBy 不得存中文/],
    ['shortcuts', (t) => t.replace("problem: shortcutMessage('not-ready')", "problem: '快捷键尚未准备好，请稍后重试。'"), /LOC-18 not-ready 资源化/],
    ['handoff', (t) => t.replace("'プラグイン', ", ''), /LOC-19 插件入口 8 语言标签表/],
    ['handoff', (t) => t.replace("labels.includes(el.getAttribute('aria-label'))", "['插件', 'Plugins'].includes(el.getAttribute('aria-label'))"), /LOC-19 导航按钮|LOC-19 不得残留/],
    ['timeline', (t) => t.replace("TimelineTagBadge(desktopTimelineStatus(status), timelineStatusTone(status),", "Text(desktopTimelineStatus(task.status))"), /R785 任务详情状态用共享 Tag 徽章/],
    ['timeline', (t) => t.replace('Text(task.title).layoutWeight(1).fontSize(DESKTOP_TL_H2_FONT)', 'Text(task.title).layoutWeight(1).fontSize(Fs.TITLE_M)'), /R785 任务详情标题/],
    ['timeline', (t) => t.replace("if (status === 'done') { return $r('app.color.desktop_state_success_primary'); }", "if (status === 'done') { return $r('app.color.desktop_timeline_done_status'); }"), /R785 叶子 done/],
    ['timeline', (t) => t.replace('private taskStatusTone(status: string): string {\n    return timelineStatusTone(status);\n  }', "private taskStatusTone(status: string): string {\n    if (status === 'active') { return 'info'; }\n    return 'neutral';\n  }"), /R785 taskStatusTone 委托共享状态映射/],
    ['timeline', (t) => t.replace('TimelineTagBadge(this.annotationStatus(entry), this.annotationTone(entry), this.annotationStatusKey(entry))', 'Text(this.annotationStatus(entry)).fontSize(DESKTOP_TL_TAG_FONT)'), /R785 讨论条目状态复用共享 Tag|R785 讨论状态标签不再内联/],
    ['timeline', (t) => t.replace("Text(this.annotationTargetLabel(entry)).width('100%').fontSize(DESKTOP_TL_ANNOTATION_FONT)", "Text(this.annotationTargetLabel(entry)).width('100%').fontSize(Fs.CAPTION)"), /R785 讨论目标/],
    ['timeline', (t) => t.replace('private DiscussionRows(entries: Object[], withTarget: boolean) {\n    Column({ space: 12 }) {', 'private DiscussionRows(entries: Object[], withTarget: boolean) {\n    Column({ space: 8 }) {'), /R785 讨论列表 gap 12/],
    ['timeline', (t) => t.replace("Text(this.subReportsOpen ? '▾' : '▸').fontSize(Fs.CAPTION).constraintSize({ minWidth: 10 }).textAlign(TextAlign.Center)", "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).rotate({ angle: this.subReportsOpen ? 90 : 0 })"), /R785 子报告 summary 默认三角 marker|不再旋转 chevron/],
    ['timeline', (t) => t.replace("Text(this.subReportsOpen ? '▾' : '▸').fontSize(Fs.CAPTION).constraintSize({ minWidth: 10 }).textAlign(TextAlign.Center)", "Text(this.subReportsOpen ? '' : '').fontSize(Fs.CAPTION).width(10).textAlign(TextAlign.Center)"), /R785 子报告 summary 默认三角 marker/],
    ['timeline', (t) => t.replace(".fontSize(Fs.COMPACT).fontColor(this.hoveredSubReports ? $r('sys.color.font_primary') :", ".fontSize(Fs.SECONDARY).fontColor(this.hoveredSubReports ? $r('sys.color.font_primary') :"), /R785 子报告 summary 13px/],
    ['timeline', (t) => t.replace("TimelineHistoryLabel({ expanded: this.historyKey === key, hovered: this.hoveredTaskHistory,\n          count: task.history.length })", "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).rotate({ angle: this.historyKey === key ? 90 : 0 })"), /R785 任务历史 summary 默认三角 marker|不再旋转 chevron/],
    ['timeline', (t) => t.replace("TimelineHistoryLabel({ discussion: true, expanded: this.browse.discussionOpen,\n            hovered: this.hoveredDiscussionHistory, count: this.controlAnnotations().length })", "Image($r('app.media.dsh_browser_chevron_right_outline')).width(12).height(12).rotate({ angle: this.browse.discussionOpen ? 90 : 0 })"), /R785 会话讨论 summary 默认三角 marker|不再旋转 chevron/],
    ['timeline', (t) => t.replace('  @Builder\n  private TaskDetail(', '  @Builder\n  private RevisionMetric(label: Resource, value: string, id: string) {}\n\n  @Builder\n  private TaskDetail('), /RevisionMetric/],
    ['timeline', (t) => t.replace('const DESKTOP_TL_META_FONT = 10.4;', 'const DESKTOP_TL_META_FONT = 10.4;\nconst DESKTOP_TL_METRIC_VALUE_FONT = 14.3;'), /指标字号常量单点/],
    ['timeline', (t) => t.replace('TimelineTagBadge(this.annotationStatus(entry), this.annotationTone(entry), this.annotationStatusKey(entry))', 'Text(this.annotationStatus(entry)).fontSize(DESKTOP_TL_TAG_FONT)'), /R785 讨论状态标签不再内联/],
    ['timeline', (t) => t.replace("Text(this.expanded ? '▾' : '▸').fontSize(Fs.CAPTION).constraintSize({ minWidth: 10 }).textAlign(TextAlign.Center)\n        .fontColor(this.hovered ? $r('sys.color.font_primary') : $r('sys.color.font_secondary'))\n        .accessibilityLevel('no')", "Text(this.expanded ? '▾' : '▸').fontSize(Fs.CAPTION).width(10)"), /讨论折叠 可放大的折叠三角及读屏隔离/],
    ['timeline', (t) => t.replace("Text(this.discussion ? $r('app.string.desktop_timeline_discussion_history') : $r('app.string.desktop_timeline_task_history'))\n        .fontSize(Fs.COMPACT).flexShrink(1)\n        .fontColor(this.hovered ? $r('sys.color.font_primary') : $r('sys.color.font_secondary'))", "Text('')"), /讨论折叠 标题 hover 与换行/],
    ['timeline', (t) => t.replace("private SessionDiscussions(reportRoot: boolean) {\n    if (this.controlAnnotations().length > 0) {\n      Column({ space: 12 }) {", "Column({ space: 8 }) {"), /讨论折叠 展开间距/],
    ['timeline', (t) => t.replace(".margin({ top: reportRoot ? 20 : 19 }).padding({ top: 10 })\n        .border({ width: { top: 2 }, color: $r('app.color.desktop_timeline_border') })", ".padding({ top: 6 })"), /讨论折叠 讨论历史上距和顶边/],
    ['timeline', (t) => t.replace(".accessibilityStateDescription(this.browse.discussionOpen ?\n            $r('app.string.desktop_a11y_section_expanded') : $r('app.string.desktop_a11y_section_collapsed'))", ""), /讨论折叠 讨论历史读屏状态/],
    ['timeline', (t) => t.replace(".backgroundColor(this.hoveredDiscussionHistory ? $r('app.color.desktop_surface_hover') : Color.Transparent)\n          .onHover((hovered: boolean): void => { this.hoveredDiscussionHistory = hovered; }).hoverEffect(HoverEffect.None)", ".hoverEffect(HoverEffect.Auto)"), /讨论折叠 讨论历史悬停铺底/],
    ['timeline', (t) => t.replace(".key('desktopTimelineTaskHistoryToggle').borderRadius(Radius.M).height(34)", ".height(30)"), /讨论折叠 保持任务历史命中高度/],
    ['timeline', (t) => t.replace("ForEach([task.status], (status: string): void => {\n            TimelineTagBadge(", "TimelineTagBadge("), /讨论折叠 状态单独刷新/],
    ['timeline', (t) => t.replace("case 'completed': return $r('app.string.desktop_timeline_control_completed');", "case 'completed': return $r('app.string.desktop_timeline_done');"), /讨论折叠 控制回执文案/],
    ['stringsEn', (t) => t.replace('"All discussions in this session"', '"All discussions in this session %1$d"'), /讨论折叠 本地化/],
    ['timeline', (t) => t.replace('Text(String(this.count)).fontSize(DESKTOP_TL_TAB_COUNT_FONT).lineHeight(DESKTOP_TL_TAB_COUNT_LINE)', 'Text(String(task.history.length)).fontSize(Fs.MICRO)'), /R785 任务历史计数/],
    ['taskMetrics', (t) => t.replace('Text(value).fontSize(DESKTOP_TL_METRIC_VALUE_FONT)', 'Text(value).fontSize(Fs.SECONDARY)'), /R785 指标 dd 1.1em/],
    ['baseColor', (t) => t.replace('"value": "#605A5F64"', '"value": "#605A5F65"'), /R785 base timeline-border/],
    ['darkColor', (t) => t.replace('"value": "#63D4D7DA"', '"value": "#63D4D7DB"'), /R785 dark timeline-border/],
    ['timeline', (t) => t.replace('const DESKTOP_TL_TAB_COUNT_RADIUS: number = 5;', 'const DESKTOP_TL_TAB_COUNT_RADIUS: number = 4;'), /tab-count 圆角带类型常量/],
    ['timeline', (t) => t.replace('.borderRadius(DESKTOP_TL_TAB_COUNT_RADIUS)', '.borderRadius(5)'), /tab-count 圆角走常量/],
    ['timeline', (t) => t.replace('const DESKTOP_TL_TAG_FONT: number = 11; // WebUI Tag 11px', 'const DESKTOP_TL_TAG_FONT: number = 11; // ' + ['token', 'exempt:'].join('-') + ' fake'), /不得新增豁免/],
    ['taskMetrics', (t) => t.replace('export const DESKTOP_TL_METRIC_LABEL_FONT: number = 10.4;', 'export const DESKTOP_TL_METRIC_LABEL_FONT: number = 10.4; // ' + ['token', 'exempt:'].join('-') + ' fake'), /taskMetrics: 不得新增豁免/],
  ];
  let missed = 0;
  for (const [key, mutate, expect] of mutations) {
    const mutated = { ...texts, [key]: mutate(texts[key]) };
    if (mutated[key] === texts[key]) {
      console.error(`✗ 自检：变异锚点未命中（${key}）`);
      missed += 1;
      continue;
    }
    if (!judge(mutated).some((p) => expect.test(p))) {
      console.error(`✗ 自检：变异体未判红（${key} ${expect}）`);
      missed += 1;
    }
  }
  if (missed > 0) process.exit(3);
  console.log(`自检通过：${mutations.length} 个变异体全部判红。`);
}
