// 第 23 轮任务 15 门禁：Schedule 两栏条件（P1）+ 详情开/关焦点管理（P2）。
// 只读源码，不修改任何文件；--self-test 对关键锚点做变异并确认判红。
//
// R812 追加：自动化任务切换项目后的预设继承（对齐 WebUI TaskEditorFields.tsx draftTarget）。
//   · 编辑已有任务：非空 agentPreset 只在原目录与当前目录相同时随原记录保留；切到别的项目清掉
//     原项目预设并同步清空预设输入框，切回原目录恢复原记录预设；同目录重复选择不覆盖刚改的预设。
//   · 新建任务：当前项目下显式输入的预设随该目标提交，切换项目后旧项目预设不带过去。
//   · 会话目标不写 create/agentPreset；只改标题等不换项目时 targetChanged() 为 false，不重写原目标。
//
// R813 追加：自动化任务一次性时间的本地时区（对齐 WebUI editor-timing.ts defaultTiming / timingFromRecord）。
//   · 新建「仅一次」默认使用本机 IANA 时区与本地当前时间 +1 小时（秒归零），取不到本机时区时安全回退 UTC。
//   · 编辑已有 at/after 记录按本机时区显示 scheduledAt；本地墙钟无法精确回代到同一秒（如 DST 重叠的
//     较晚一次）时退回 UTC，与 WebUI resolveLocalInstant(disambiguation: 'earlier') 一致。
//   · 保存 payload 的 time_zone 与编辑显示时区一致（本地优先 / UTC 回退），不再写死 UTC。
//
// WebUI 真源：
//   1) TaskManagerPage.module.css:505-511 `.detailPane{flex:0 0 47%}` / `.listPane{flex:1}`，
//      :1403-1416 `@media (max-width:760px){ .hasDetails .listPane{display:none} .detailPane{flex-basis:100%} }`：
//      宽窗 53% 列表 + 47% 详情并存；窄窗（≤760）打开详情时卸载列表、只留详情。
//      旧实现把 splitPane 条件写反：宽窗 `if (!splitPane()) List()` 卸载列表，窄窗 List 100% 挤掉详情。
//   2) 详情开/关焦点管理（对照 DesktopTimelinePane R22 的逐帧归还模式）：
//      行/详情稳定 .id；打开详情焦点进入关闭钮；Escape/关闭/取消后回原任务行；
//      原行在虚拟列表未挂载时等待滚动恢复并 scrollToIndex 后逐帧重试；行已删除/筛选掉回退列表容器；
//      关闭时恢复列表滚动位置。
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  frequency: 'entry/src/main/ets/desktop/DesktopScheduleFrequency.ets',
  schedule: 'entry/src/main/ets/desktop/DesktopSchedulePane.ets',
  catalog: 'entry/src/main/ets/desktop/DesktopScheduleCatalog.ets',
  stringsBase: 'entry/src/main/resources/base/element/desktop_schedule_search.json',
  stringsEn: 'entry/src/main/resources/en_US/element/desktop_schedule_search.json',
};

function slice(text, start, ends) {
  const from = text.indexOf(start);
  if (from < 0) return undefined;
  let to = text.length;
  for (const end of ends) {
    const at = text.indexOf(end, from + start.length);
    if (at >= 0 && at < to) to = at;
  }
  return text.slice(from, to);
}

export function judge(t) {
  const problems = [];
  const need = (cond, msg) => { if (!cond) problems.push(msg); };
  const schedule = t.schedule ?? '';
  const catalog = t.catalog ?? '';
  const stringsBase = t.stringsBase ?? '';
  const stringsEn = t.stringsEn ?? '';

  // A. 两栏条件（P1）：twoPane 语义 / 列表宽度 / build 分支
  need(schedule.includes('private twoPane(): boolean { return this.hasDetail() && this.paneWidth >= 760; }'),
    '✗ 两栏：twoPane() 应保留 ≥760 宽度阈值且要求详情打开');
  need(schedule.includes('private showList(): boolean { return !this.hasDetail() || this.twoPane(); }'),
    '✗ 两栏：showList() 应为「无详情或宽窗两栏」');
  need(!schedule.includes('splitPane'),
    '✗ 两栏：残留旧 splitPane 写反条件');
  need(schedule.includes("}.width(this.twoPane() ? '53%' : '100%').height('100%')"),
    '✗ 两栏：列表宽度应为 twoPane ? 53% : 100%');
  need(schedule.includes('twoColumns: (this.twoPane() ? this.paneWidth * 0.53 : this.paneWidth) > 600,'),
    '✗ 两栏：推荐位两列宽度应按 twoPane 的 53% 计算');
  need(schedule.includes('if (this.showList()) { this.List() }\n          if (this.hasDetail()) { this.Detail() }'),
    '✗ 两栏：宽窗应列表+详情并存、窄窗打开详情时只构建详情（showList/hasDetail 分支写反）');
  need(!schedule.includes('if (!this.splitPane()) { this.List() }') &&
    !schedule.includes('if (!this.twoPane()) { this.List() }'),
    '✗ 两栏：旧写反条件（!splitPane 才建列表）回退');

  // B. 稳定 id 与滚动绑定
  need(schedule.includes("const SCHEDULE_LIST_ID = 'desktopScheduleCatalog';") &&
    schedule.includes("const SCHEDULE_DETAIL_ID = 'desktopScheduleDetail';") &&
    schedule.includes("const SCHEDULE_DETAIL_CLOSE_ID = 'desktopScheduleCloseDetail';") &&
    schedule.includes("const SCHEDULE_ROW_PREFIX = 'desktopScheduleTask-';"),
    '✗ id：缺少列表/详情/关闭钮/行 id 常量');
  need(schedule.includes("}.key('desktopScheduleTask-' + (getString(row, 'id') ?? ''))\n        .id(SCHEDULE_ROW_PREFIX + (getString(row, 'id') ?? ''))"),
    '✗ id：任务行主钮缺稳定 .id（焦点归还无法定位）');
  need(schedule.includes("}.layoutWeight(1).height('100%').key('desktopScheduleDetail').id(SCHEDULE_DETAIL_ID)"),
    '✗ id：详情根缺稳定 .id');
  need(schedule.includes("}.key('desktopScheduleCloseDetail').id(SCHEDULE_DETAIL_CLOSE_ID)"),
    '✗ id：详情关闭钮缺稳定 .id');
  need(schedule.includes(".key('desktopScheduleCatalog').id(SCHEDULE_LIST_ID).focusable(true)"),
    '✗ id：列表缺稳定 .id 或不可聚焦（删除行后无法回退到列表容器）');
  need(schedule.includes('List({ space: 2, scroller: this.listScroller }) {'),
    '✗ 滚动：列表未绑定 listScroller（无法在虚拟行未挂载时 scrollToIndex）');
  need(schedule.includes('private readonly listScroller: Scroller = new Scroller();'),
    '✗ 滚动：缺少 listScroller 字段');

  // C. 详情开/关焦点管理
  need(schedule.includes("import { StartupFrameCallback } from '../common/DesktopStartup';"),
    '✗ 焦点：缺少 StartupFrameCallback 导入（逐帧归还）');
  need(schedule.includes('private detailEscape(event: KeyEvent): boolean {') &&
    schedule.includes('return desktopDialogEscapeClose(event, (): void => { this.closeDetail(); });'),
    '✗ 焦点：详情缺少 Escape 关闭处理');
  need(schedule.includes('.onKeyPreIme((event: KeyEvent): boolean => this.detailEscape(event))'),
    '✗ 焦点：详情根未接 onKeyPreIme(Escape)');
  need(schedule.includes('private detailRowTargetId: string = \'\';') &&
    schedule.includes("if (targetId.length > 0) { ids.push(SCHEDULE_ROW_PREFIX + targetId); }") &&
    schedule.includes('ids.push(SCHEDULE_LIST_ID);'),
    '✗ 焦点：关闭详情未构造「原行 → 列表容器」归还候选');
  need(schedule.includes('this.focusAfterRender(ids);'),
    '✗ 焦点：closeDetail 未触发焦点归还');
  need(schedule.includes('if (!hadDetail || previousId !== this.detailId()) {\n      this.focusAfterRender([SCHEDULE_DETAIL_CLOSE_ID]);\n    }'),
    '✗ 焦点：打开/切换详情未把焦点送入详情关闭钮');
  need(schedule.includes('this.detailRowTargetId = rowId;'),
    '✗ 焦点：打开详情未记录原行 id');
  need(schedule.includes('private focusAfterRender(ids: string[]): void {') &&
    schedule.includes('private scheduleFocusFrame(token: number): void {') &&
    schedule.includes('this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {') &&
    schedule.includes('controller.requestFocus(id);'),
    '✗ 焦点：缺少逐帧 postFrameCallback + FocusController.requestFocus 归还框架');
  need(schedule.includes('if (this.pendingListScroll !== undefined) {\n        this.continueFocus(token, false);\n        return;\n      }'),
    '✗ 焦点：逐帧归还未等待列表滚动恢复落定');
  need(schedule.includes("if (id.startsWith(SCHEDULE_ROW_PREFIX)) { rowId = id; break; }") &&
    schedule.includes("const index = this.rows.findIndex((row: Object): boolean => getString(row, 'id') === id);"),
    '✗ 焦点：未按当前列表数据定位目标行下标');
  need(schedule.includes("if (!this.focusScrollTried && this.focusAttempts >= SCHEDULE_FOCUS_WAIT_FRAMES && this.listMeasured) {\n        this.focusScrollTried = true;\n        try { this.listScroller.scrollToIndex(index, false, ScrollAlign.CENTER); } catch (_) {}\n      }"),
    '✗ 焦点：虚拟化行未挂载时缺少 scrollToIndex(CENTER) 兜底');
  need(schedule.includes('if (index < 0) {\n        this.focusListFallback(token);\n        return;\n      }') &&
    schedule.includes('this.getUIContext().getFocusController().requestFocus(SCHEDULE_LIST_ID);'),
    '✗ 焦点：目标行已删除/被筛选掉时未回退到列表容器');
  need((schedule.match(/SCHEDULE_FOCUS_MAX_FRAMES/g) || []).length >= 4 &&
    schedule.includes('const SCHEDULE_FOCUS_MAX_FRAMES = 30;'),
    '✗ 焦点：逐帧重试缺少有界上限');
  need(schedule.includes('private stopFocusRequest(): void {') &&
    schedule.includes('this.stopFocusRequest();\n    this.pendingListScroll = undefined;'),
    '✗ 焦点：组件销毁未取消挂起焦点请求');

  // D. 列表滚动恢复
  need(schedule.includes('private recordListOffset(): void {') &&
    schedule.includes('const offset = this.listScroller.currentOffset().yOffset;'),
    '✗ 滚动：未记录列表滚动位置');
  need(schedule.includes('this.pendingListScroll = Math.max(0, this.listOffset);\n      this.listScrollRevision++;\n      this.scheduleListScrollRestore();'),
    '✗ 滚动：关闭详情未挂起并调度列表滚动恢复');
  need(schedule.includes('this.listScroller.scrollTo({ xOffset: 0, yOffset: offset, animation: false });') &&
    schedule.includes('this.pendingListScroll = undefined;'),
    '✗ 滚动：未用保存偏移恢复列表滚动');
  need(schedule.includes('this.listMeasured = Number(area.height) > 0;\n        this.scheduleListScrollRestore();'),
    '✗ 滚动：List onAreaChange 未触发滚动恢复');
  need(schedule.includes('if (this.active && this.listMeasured && this.pendingListScroll === undefined) { this.recordListOffset(); }') &&
    schedule.includes('.onDisAppear((): void => { this.listMeasured = false; })'),
    '✗ 滚动：List onDidScroll/onDisAppear 状态跟踪缺失');

  // E. 保留 R20/R21/R22 修复（虚拟化 / 差量 / 筛选 hover / List 选项 / 同步播报）
  need(schedule.includes('class ScheduleRowsSource implements IDataSource {') &&
    schedule.includes('scheduleListOperations(') && schedule.includes('onDatasetChange(operations)'),
    '✗ 保留：R22-5 差量刷新回退');
  need(schedule.includes('.cachedCount(6)') && schedule.includes('.fadingEdge(true)') &&
    schedule.includes('.scrollBar(BarState.Auto).edgeEffect(EdgeEffect.None)'),
    '✗ 保留：R20/R22 List 虚拟化/滚动选项回退');
  need(schedule.includes('this.filterHover') && schedule.includes('private syncListAnnouncement(): void {'),
    '✗ 保留：R21-2 筛选 hover / 读屏播报回退');


  // F. R794 列表页静态视觉：严格对照 TaskManagerPage.tsx TaskRow（两行：标题 + 摘要）与 module.css。
  const task = slice(schedule, 'private Task(row: Object)', ['private EmptyContent()']);
  const empty = slice(schedule, 'private EmptyContent()', ['private List()']);
  const list = slice(schedule, 'private List()', ['private DetailTab(']);
  const create = slice(schedule, 'private CreateButtons()', ['private CreationMenu()']);
  const tone = slice(schedule, 'private rowTitleColor(', ['private searchBorderColor(']);
  const fill = slice(schedule, 'private rowFill(', ['private rowTitleColor(']);
  const summaryFn = slice(schedule, 'private rowSummaryText(', ['private rowTitleText(']);
  const a11yFn = slice(schedule, 'private rowA11yDescription(', ['private nextTime(']);
  const relativeFn = slice(schedule, 'private relativeTime(', ['private rowSummaryText(']);
  need(/private rowFill\(row: Object\): ResourceColor \{[\s\S]*?desktop_surface_hover[\s\S]*?Color\.Transparent/.test(fill) &&
    task.includes('.backgroundColor(this.rowFill(row))') && !fill.includes('workspace_selection') && !task.includes('workspace_selection'),
    '✗ [R780 行底色] 任务行选中/悬停应走 desktop_surface_hover wash，不得用 workspace_selection 实底');
  need(schedule.includes('this.detailId() === (getString(row, \'id\') ?? \'\') || this.rowHovered(row)') &&
    schedule.includes("return !this.busy && this.rowHoverId.length > 0 && this.rowHoverId === (getString(row, 'id') ?? '');"),
    '✗ [R780 行悬停] rowEmphasized 需同时覆盖选中与当前 hover 行，rowHovered 在 busy 时不得残留高亮');
  need(/private rowTitleColor\(row: Object\): ResourceColor \{[\s\S]*?desktop_surface_label_primary[\s\S]*?desktop_surface_label_tertiary/.test(tone) &&
    /private rowSummaryColor\(row: Object\): ResourceColor \{[\s\S]*?desktop_surface_label_tertiary[\s\S]*?desktop_surface_label_caption/.test(tone) &&
    !tone.includes('workspace_selection'),
    '✗ [R780 结束态] 非 active 行需默认 title=tertiary / summary=caption，hover/选中恢复 primary/tertiary');
  need(schedule.includes('const SCHEDULE_TITLE_LINE = 23;') && schedule.includes('const SCHEDULE_SUMMARY_LINE = 21;') &&
    schedule.includes('const SCHEDULE_BODY_LINE = 22;') &&
    task.includes('Text(this.rowTitleText(row)).width(\'100%\').fontSize(Fs.SECONDARY).lineHeight(SCHEDULE_TITLE_LINE)') &&
    task.includes('.fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })') &&
    task.includes('Text(this.rowSummaryText(row)).width(\'100%\').fontSize(Fs.COMPACT).lineHeight(SCHEDULE_SUMMARY_LINE).maxLines(1)') &&
    task.includes('.textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor(this.rowSummaryColor(row)).margin({ top: 2 })') &&
    (task.match(/\bText\(/g) ?? []).length === 2 && !task.includes("getString(row, 'prompt')") && !task.includes("Text('·')"),
    '✗ [R794 两行布局] 任务行视觉只能有标题(14/23) + 摘要(13/21) 两行 Text；不得恢复提示词第三行或拆散元信息');
  need(summaryFn.includes("const frequency = this.frequency.format(row);") &&
    summaryFn.includes("const target = status === 'active' ? Date.parse(this.nextTime(row)) : NaN;") &&
    summaryFn.includes("absolute: Number.isFinite(target) ? this.frequency.absolute(target) : ''") &&
    summaryFn.includes("if (status !== 'active') {\n      summary.text = this.resourceText(this.statusLabel(status)) + ' · ' + summary.frequency;") &&
    summaryFn.includes("} else if (summary.absolute.length === 0) {\n      summary.text = summary.frequency;") &&
    summaryFn.includes("const prefix = this.resourceText($r('app.string.desktop_schedule_next_prefix'));") &&
    summaryFn.includes("const relative = this.relativeTime(summary.target, now);") &&
    summaryFn.includes("summary.text = summary.frequency + ' · ' + prefix + summary.absolute + ' ' + relative;"),
    '✗ [R794 状态/下次时间] 非 active 显示状态与频率；active 显示频率及有效的下次计划时间与相对时间');
  need(summaryFn.includes("const now = status === 'active' ? this.clockNow : 0;") &&
    summaryFn.includes('if (summary === undefined) {\n      const frequency = this.frequency.format(row);') &&
    summaryFn.includes('if (summary.tick === now) { return summary.text; }') &&
    schedule.includes('this.rowSummaries = new WeakMap<Object, ScheduleRowSummary>();') &&
    list.includes('this.listMounted = false;\n        this.stopClock();') &&
    schedule.includes("!this.rows.some((row: Object): boolean => getString(row, 'status') === 'active')") &&
    slice(schedule, 'aboutToDisappear(): void', ['private async ']).includes('this.stopClock();'),
    '✗ [R794 缓存与时钟] 行共享格式化结果，列表卸载或无活动行应停表');
  need(relativeFn.includes("if (difference === 0)") && relativeFn.includes("app.string.desktop_schedule_relative_now") &&
    relativeFn.includes('seconds >= 86400') && relativeFn.includes('seconds >= 3600') && relativeFn.includes('seconds >= 60') &&
    relativeFn.includes('Math.ceil(seconds / unitSeconds)') && relativeFn.includes('Math.floor(seconds / unitSeconds)') &&
    relativeFn.includes('Math.max(1,') && relativeFn.includes("return text.length > 0 ? '(' + text + ')' : '';"),
    '✗ [R794 相对时间] 相对时间需按 WebUI formatScheduleRelative：最大自然单位、未来 ceil、逾期 floor、至少 1、圆括号');
  need(schedule.includes('const SCHEDULE_CLOCK_PERIOD_MS = 30000;') && schedule.includes('this.clockTimer = setInterval(') &&
    schedule.includes('clearInterval(this.clockTimer);') && schedule.includes('this.clockTimer = -1;'),
    '✗ [R794 时钟] 相对时间需按 WebUI relative-clock 30 秒取样，组件销毁必须 clearInterval');
  need(task.includes('.accessibilityText(this.rowTitleText(row)).accessibilityDescription(this.rowA11yDescription(row))') &&
    a11yFn.includes("const prompt = getString(row, 'prompt') ?? '';") &&
    a11yFn.includes("return summary.length > 0 ? summary + '\\n' + prompt : prompt;") &&
    catalog.includes("substring: [linkedSession(row), getString(row, 'prompt') ?? '']"),
    '✗ [R794 搜索/无障碍] 提示词不占视觉第三行，但必须保留在行无障碍描述与 DesktopScheduleCatalog 搜索键中');
  need(stringsBase.includes('"desktop_schedule_next_prefix"') && stringsEn.includes('"desktop_schedule_next_prefix"') &&
    stringsBase.includes('"desktop_schedule_relative_future"') && stringsEn.includes('"desktop_schedule_relative_future"') &&
    stringsBase.includes('"desktop_schedule_relative_overdue"') && stringsEn.includes('"desktop_schedule_relative_overdue"') &&
    stringsBase.includes('"desktop_schedule_unit_day_one"') && stringsEn.includes('"desktop_schedule_unit_day_one"'),
    '✗ [R794 文案] 下次计划时间/相对时间与单位文案需在 base 和 en_US 同时存在');
  need(task.includes(".onHover((hovered: boolean): void => {") && task.includes('this.rowHoverId = id;') &&
    task.includes("this.rowHoverId = '';") && (task.match(/\.hoverEffect\(HoverEffect\.None\)/g) ?? []).length >= 3 &&
    task.includes('.width(16).height(20)'),
    '✗ [R780 行状态] 行与行内按钮 hover 均需 HoverEffect.None + 单值归属，时钟 glyph 16×20');
  need(!/\.opacity\([^)]*0\.4/.test(task) && !/\.opacity\(/.test(empty) &&
    !/\.opacity\([^)]*0\.4/.test(list) && !/\.opacity\([^)]*0\.4/.test(create),
    '✗ [R780 双重灰化] 列表/空态/新建禁用钮禁止在 .enabled(false) 上再叠 .opacity(0.4)（r749 真机双重灰化）');
  need(!list.includes('Search({ value: this.search') &&
    list.includes("Image($r('app.media.dsh_workspace_search_outline')).width(14).height(14)") &&
    list.includes("TextInput({ text: this.search, placeholder: $r('app.string.desktop_schedule_search') })") &&
    list.includes('.border({ width: 0.5, color: this.searchBorderColor() })') &&
    schedule.includes("if (this.searchFocused || this.searchClearFocused) { return $r('app.color.desktop_state_business_primary'); }") &&
    schedule.includes("this.searchHovered ? $r('app.color.desktop_hairline_l2') : $r('app.color.desktop_hairline_l3')"),
    '✗ [R780 搜索框] 搜索框应为 36/r12/0.5 自绘外壳，默认 border-l3、hover l2、输入或清除钮 focus 时 state-business-primary');
  need(schedule.includes("const SCHEDULE_SEARCH_FOCUS_ID = 'desktopScheduleSearchField';") &&
    list.includes(".key('desktopScheduleSearch').id(SCHEDULE_SEARCH_FOCUS_ID)") &&
    list.includes(".key('desktopScheduleSearchClear').width(28).height(28).padding(0).margin({ right: -6 })") &&
    list.includes("Image($r('app.media.dsh_workspace_search_clear')).width(14).height(14)") &&
    list.includes('.onFocus((): void => { this.searchClearFocused = true; })') &&
    list.includes('.onBlur((): void => { this.searchClearFocused = false; })') &&
    list.includes('.onDisAppear((): void => {') && list.includes('this.focusAfterRender([SCHEDULE_SEARCH_FOCUS_ID]);'),
    '✗ [R780 清除钮] 清除钮应 28×28/图标14 右拉-6，键盘聚焦保留 focus-within 描边，清空后焦点归还搜索框');
  need(list.includes(".key('desktopScheduleCatalogMore').width(36).height(36).padding(0)") &&
    list.includes('.border({ width: 0.5, color: $r(\'app.color.desktop_hairline_l3\') })') &&
    list.includes('this.catalogMoreHovered && !this.busy && !this.catalogLoading ?') &&
    list.includes("$r('app.color.desktop_surface_hover') : Color.Transparent") &&
    list.includes('.onHover((hovered: boolean): void => { this.catalogMoreHovered = hovered && !this.busy && !this.catalogLoading; })') &&
    list.includes('.onDisAppear((): void => { this.catalogMoreHovered = false; })'),
    '✗ [R780 图标尺寸] “更多”应 36×36 outline，hover 用 desktop_surface_hover 且受 enabled 守卫、卸载清 hover');
  need(schedule.includes('private emptyCentered(): boolean') &&
    schedule.includes('return !desktopScheduleShowsRecommendations(this.catalogReady, this.rows.length, this.search, this.filter);') &&
    empty.includes('if (this.emptyCentered())') &&
    empty.includes(".height('100%').constraintSize({ minHeight: 280 }).justifyContent(FlexAlign.Center)") &&
    empty.includes('Text(this.emptyTitle()).fontSize(Fs.SECONDARY).lineHeight(SCHEDULE_BODY_LINE)'),
    '✗ [R780 空态] 无推荐位时需吃满高度、minHeight 280 并垂直居中，标题 14/22');
  need(empty.includes('.border({ width: 0.5, color: $r(\'app.color.desktop_hairline_l3\') })') &&
    empty.includes('this.emptyActionHovered && !this.busy && !this.draftBusy ?') &&
    empty.includes("$r('app.color.desktop_surface_hover') : Color.Transparent") &&
    empty.includes('.enabled(!this.busy && !this.draftBusy)') &&
    empty.includes('.onDisAppear((): void => { this.emptyActionHovered = false; })') &&
    empty.includes('padding({ left: 14, right: 14, top: 0, bottom: 0 })'),
    '✗ [R780 空态按钮] 空态按钮需 outline(0.5 l3/透明底/0 14/hover wash guarded/禁用仅 enabled 原生单层灰化)');
  need(create.includes('Row({ space: 4 })') && create.includes('.hoverEffect(HoverEffect.None)') &&
    create.includes('.enabled(!this.busy && !this.draftBusy)') &&
    create.includes(".backgroundColor(this.createHovered ? $r('app.color.desktop_approval_primary_hover')") &&
    create.includes(".backgroundColor(this.createMoreHovered ? $r('app.color.desktop_approval_primary_hover')") &&
    create.includes('.systemMaterial(this.createMaterial)') && create.includes('.systemMaterial(this.createMoreMaterial)'),
    '✗ [R780 新建按钮] 新建 split 图标间距应为 4，保留原沉浸材质与 hover/禁用链，禁用不得叠 opacity');

  // G. R812 预设继承（对齐 WebUI draftTarget）
  const chooseWorkspace = slice(schedule, 'private chooseTargetWorkspace(', ['/** 预设触发器：']) ?? '';
  need(chooseWorkspace.length > 0, '✗ R812 预设继承：找不到 chooseTargetWorkspace');
  need(chooseWorkspace.includes('if (path.trim() === this.cwd.trim()) { return; }'),
    '✗ R812 预设继承：同一目录重复选择应直接返回，不覆盖用户刚输入或选择的预设');
  need(chooseWorkspace.includes("this.cwd = path;\n    this.preset = path.trim() === this.originalDirectory.trim() ? this.originalPreset : '';"),
    '✗ R812 预设继承：切换项目应清空原项目预设，切回原目录恢复原记录预设');
  const targetFn = slice(schedule, 'private target(): Record<string, Object> {', ['private async save(']) ?? '';
  need(targetFn.includes("if (this.preset.trim().length > 0) {\n        create['agentPreset'] = this.preset.trim();\n      }"),
    '✗ R812 预设继承：target() 的 agentPreset 只能在当前预设非空时写入 create');
  need(schedule.includes("TextInput({ text: this.preset, placeholder: $r('app.string.desktop_schedule_field_preset') })") &&
    schedule.includes('.onChange((value: string): void => { this.preset = value; })'),
    '✗ R812 预设继承：desktopSchedulePresetInput 文本输入必须回显并写回同一个 preset 字段');

  // H. R813 一次性时间本地时区（对齐 WebUI editor-timing.ts defaultTiming / timingFromRecord）
  const chooseEditor = slice(schedule, 'private chooseEditor(row?: Object): void {', ['/** R23-15：详情根节点的 Escape 关闭']) ?? '';
  const deviceZoneFn = slice(schedule, 'function deviceTimeZone(): string {', ['/**\n * 把 UTC 瞬时投影']) ?? '';
  const resolveFn = slice(schedule, 'function resolveZoneInstant(', ['/**\n * 新建「仅一次」默认值']) ?? '';
  const oneShotFn = slice(schedule, 'function oneShotDefault(): ScheduleOneShotDefault {', ['/** 恰好周一到周五']) ?? '';
  const oneShotDateFn = slice(schedule, 'private oneShotDate(): string {', ['/**\n   * 切档。']) ?? '';
  const timingFn = slice(schedule, 'private timing(): Record<string, Object> | undefined {', ['private rulePreset(']) ?? '';
  need(deviceZoneFn.includes("const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;") &&
    deviceZoneFn.includes("return typeof zone === 'string' && zone.length > 0 ? zone : 'UTC';") &&
    deviceZoneFn.includes("} catch (_) {\n    return 'UTC';\n  }"),
    '✗ R813 时区：deviceTimeZone 应读取本机时区并在 Intl 失败时安全回退 UTC');
  need(resolveFn.includes('for (const probe of [wall - 86400000, wall, wall + 86400000])') &&
    resolveFn.includes('candidate < resolved') && resolveFn.includes('wallEpoch(parts.date, parts.time) - probe'),
    '✗ R813 时区：本地墙钟往返解析应覆盖 DST 偏移并取较早瞬时（WebUI resolveLocalInstant）');
  need(oneShotFn.includes('const zone = deviceTimeZone();') &&
    oneShotFn.includes('const at = Date.now() + 3600000;') &&
    oneShotFn.includes("return { date: wall.date, time: wall.time.slice(0, 5) + ':00', zone: zone };") &&
    oneShotFn.includes("zone: 'UTC'"),
    '✗ R813 时区：默认一次性时刻应为「本机时区 + 本地当前时间一小时后」，失败回退 UTC');
  need(oneShotDateFn.includes('const wall = zoneWallTime(zone, Date.now() + 3600000);') &&
    oneShotDateFn.includes('return wall !== undefined ? wall.date : oneShotDefault().date;'),
    '✗ R813 时区：切回「仅一次」默认日期应按当前时区取一小时后');
  need(chooseEditor.includes("const fallback = oneShotDefault();\n        this.rule = fallback.date;\n        this.time = fallback.time;\n        this.zone = fallback.zone;"),
    '✗ R813 时区：新建「仅一次」应使用本机时区与本地一小时后（oneShotDefault），不得写死 UTC');
  need(chooseEditor.includes("const at = Date.parse(instant);\n        const zone = deviceTimeZone();\n        const local = Number.isNaN(at) ? undefined : zoneWallTime(zone, at);\n        if (local !== undefined && resolveZoneInstant(zone, local.date, local.time) === Math.floor(at / 1000) * 1000) {\n          this.rule = local.date;\n          this.time = local.time;\n          this.zone = zone;\n        } else {\n          const utc = Number.isNaN(at) ? undefined : zoneWallTime('UTC', at);\n          this.rule = utc !== undefined ? utc.date : instant.slice(0, 10);\n          this.time = utc !== undefined ? utc.time : instant.slice(11, 19);\n          this.zone = 'UTC';\n        }"),
    '✗ R813 时区：编辑 at/after 应优先按本机时区显示并做本地墙钟往返校验，无法往返退回 UTC');
  need(timingFn.includes('const zone = this.zone.trim();') &&
    timingFn.includes("const local: Record<string, Object> = { 'time': time, 'time_zone': zone };") &&
    !timingFn.includes("'time_zone': 'UTC'"),
    '✗ R813 时区：保存 at 的 time_zone 应取当前编辑时区（本地优先/UTC 回退），不得写死 UTC');

  return problems;
}

// 直接执行 ArkTS 的纯展示逻辑，注入合成记录和两套真实资源，不连接 Host。
function verifySummaries(sources) {
  const { schedule, frequency, catalog } = sources;
  const program = 'const SCHEDULE_CLOCK_PERIOD_MS = 30000;\n' + frequency.replace(/^import .+?;$/gm, '').replace('export class ', 'class ') +
    '\n' + slice(catalog, 'function desktopScheduleNextTime(', ['export function desktopScheduleShowsRecommendations']) +
    '\nclass TestPane {\n' +
    slice(schedule, 'private sampleClock(', ['private refilter(']) +
    slice(schedule, 'private statusLabel(', ['private hasDetail(']) +
    slice(schedule, 'private resourceText(', ['private storedTitle(']) +
    '\n}\n({ DesktopScheduleFrequency, TestPane });';
  const get = (r, k) => r[k];
  const timers = new Set();
  const { DesktopScheduleFrequency, TestPane } = runInNewContext(stripTypeScriptTypes(program), {
    setInterval(fn, ms) { assert.equal(ms, 30000); timers.add(fn); return fn; },
    clearInterval(id) { timers.delete(id); },
    getString: get, getArray: get, getNumber: get, $r: key => ({ id: key.split('.').pop() }),
  });
  const at = Date.parse('2026-06-12T00:00:00Z');
  for (const lang of ['base', 'en_US']) {
    const resources = JSON.parse(sources[lang === 'base' ? 'stringsBase' : 'stringsEn']).string;
    const common = JSON.parse(readFileSync(join(ROOT, 'entry/src/main/resources', lang, 'element/string.json'))).string;
    const dict = new Map([...resources, ...common].map(r => [r.name, r.value]));
    const getStringSync = (key, ...args) => {
      assert(dict.has(key), '缺少资源 ' + key);
      let n = 0;
      return dict.get(key).replace(/%(?:(\d+)\$)?[ds]/g, (_, i) => args[i ? i - 1 : n++]);
    };
    const pane = new TestPane();
    pane.getUIContext = () => ({ getHostContext: () => ({ resourceManager: { getStringSync } }) });
    pane.clockNow = at;
    pane.rowSummaries = new WeakMap();
    pane.rowNextTimes = new Map();
    const fmt = new DesktopScheduleFrequency(pane.resourceText.bind(pane), pane.relativeUnitLabel.bind(pane));
    pane.frequency = fmt;
    const en = lang === 'en_US';
    const locale = en ? 'en' : 'zh-CN';
    const system = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    fmt.setContext(dict.get('desktop_schedule_locale'), at);
    const once = en ? 'Once' : '仅一次';
    const custom = en ? 'Custom' : '自定义';
    const check = (row, zh, english) => assert.equal(fmt.format({ timeZone: system, ...row }), en ? english : zh);
    check({ kind: 'after' }, '仅一次', 'Once');
    check({ kind: 'every', everySeconds: 86400 }, '每 1 天', 'Every 1 day');
    check({ kind: 'every', everySeconds: 5400 }, '每 90 分钟', 'Every 90 minutes');
    check({ kind: 'every', everySeconds: 91 }, '每 91 秒', 'Every 91 seconds');
    check({ kind: 'every', everySeconds: 0 }, custom, custom);
    check({ kind: 'daily', time: '08:00:00.000' }, '每天 08:00', 'Daily at 08:00');
    check({ kind: 'weekly', time: '23:01:05', weekdays: [1, 7] }, '每周一、日 23:01:05', 'Weekly on Mon, Sun at 23:01:05');
    const anchor = 'DTSTART;TZID=' + system + ':20260612T090000\r\nRRULE:';
    const rule = text => ({ kind: 'rrule', rrule: anchor + text });
    check(rule('FREQ=DAILY;COUNT=1'), once, once);
    check(rule('FREQ=MINUTELY;INTERVAL=60'), '每 60 分钟', 'Every 60 minutes');
    check(rule('FREQ=HOURLY'), '每 1 小时', 'Every 1 hour');
    check(rule('FREQ=DAILY;BYHOUR=7;BYMINUTE=5;INTERVAL=2'), '每 2 天 07:05', 'Every 2 days at 07:05');
    check(rule('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=3'), '每 3 周的周一、三 09:00', 'Every 3 weeks on Mon, Wed at 09:00');
    check(rule('FREQ=MONTHLY;BYMONTHDAY=31,-1;BYSETPOS=1'), '每月 31 日 09:00，不足该日则月末',
      'Monthly on day 31 at 09:00, or month end');
    check(rule('FREQ=WEEKLY;BYDAY=MO;COUNT=2'), custom, custom);
    check(rule('FREQ=DAILY;BYHOUR=3,4;BYMINUTE=0'), custom, custom);
    const cron = expression => ({ kind: 'cron', expression });
    check(cron('*/15 * * * *'), '每 15 分钟', 'Every 15 minutes');
    check(cron('0 */2 * * *'), '每 2 小时', 'Every 2 hours');
    check(cron('0 9,15 * * 1-5'), '周一至周五 09:00、15:00', 'Mon–Fri at 09:00, 15:00');
    check(cron('0 9 1 * 7'), '每月 1 日或周日 09:00', 'Day 1 of every month or Sun at 09:00');
    check(cron('*/5 9-17 * * *'), '每天 09 至 17 点内每 5 分钟', 'Every day every 5 minutes during hours 09–17');
    check(cron('*/0 9 * * *'), custom, custom);
    const zone = system === 'Asia/Kathmandu' || system === 'Asia/Katmandu' ? 'Asia/Kolkata' : 'Asia/Kathmandu';
    const remote = fmt.format({ kind: 'daily', time: '08:30:00', timeZone: zone });
    assert(remote.includes('08:30') && remote.includes(zone === 'Asia/Kolkata' ? 'UTC+05:30' : 'UTC+05:45'), remote);
    assert(fmt.format({ kind: 'daily', time: '08:30:00', timeZone: 'Bad/Zone' }).includes('Bad/Zone'));
    const row = { kind: 'at', status: 'active', scheduledAt: new Date(at).toISOString(), title: 'Title', prompt: 'Search me' };
    for (const scheduledAt of ['', 'broken', undefined]) {
      assert.equal(pane.rowSummaryText({ ...row, scheduledAt }), once);
    }
    for (const status of ['paused', 'ended']) {
      const label = dict.get('desktop_schedule_' + status);
      assert.equal(pane.rowSummaryText({ ...row, status, get scheduledAt() { throw Error('非 active 读取时间'); } }),
        label + ' · ' + once);
    }
    const later = at + 61000;
    row.deliveryFloorEndsAt = new Date(later).toISOString();
    const absolute = new Intl.DateTimeFormat(locale, { ...(en ? { year: 'numeric' } : {}),
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(later);
    const prefix = once + ' · ' + dict.get('desktop_schedule_next_prefix') + absolute + ' ';
    let formats = 0;
    const format = fmt.format.bind(fmt);
    fmt.format = record => { formats++; return format(record); };
    const first = prefix + (en ? '(in 2 minutes)' : '(2分钟后)');
    assert.equal(pane.rowSummaryText(row), first);
    assert.equal(pane.rowA11yDescription(row), first + '\nSearch me');
    pane.clockNow = later;
    assert.equal(pane.rowSummaryText(row), prefix + (en ? '(Due now)' : '(现在到期)'));
    pane.clockNow += 1;
    assert.equal(pane.rowSummaryText(row), prefix + (en ? '(1 second overdue)' : '(已逾期 1秒)'));
    assert.equal(formats, 1, '读屏与后续 tick 不应重复解析同一行的规则');
    Object.assign(pane, { active: true, listMounted: false, clockTimer: -1, rows: [row] });
    pane.syncClock();
    assert.equal(timers.size, 0, '列表未挂载');
    pane.listMounted = true;
    pane.syncClock();
    pane.syncClock();
    assert.equal(timers.size, 1, '重复筛选不得重复启动时钟');
    pane.rows = [{ ...row, status: 'paused' }];
    pane.syncClock();
    assert.equal(timers.size, 0, '全为非 active 时应停表');
    pane.rows = [row];
    pane.syncClock();
    assert.equal(timers.size, 1, '切回活动行应重启');
    pane.stopClock();
    assert.equal(timers.size, 0);
  }
}

// R812：直接执行 chooseTargetWorkspace / target / targetChanged，核对切项目、切回原项目与新建任务。
function verifyPresetInheritance(sources) {
  const { schedule } = sources;
  const program = 'class TestPane {\n' +
    slice(schedule, 'private chooseTargetWorkspace(', ['/** 预设触发器：']) +
    slice(schedule, 'private target(): Record<string, Object> {', ['private async save(']) +
    slice(schedule, 'private targetChanged(): boolean {', ['private async rebaseDraft(']) +
    '\n}\nTestPane';
  const TestPane = runInNewContext(stripTypeScriptTypes(program), {});
  const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
  const edit = new TestPane();
  Object.assign(edit, {
    targetKind: 'new_once', targetSession: '', cwd: 'A', preset: 'P',
    originalTarget: 'new_once', originalSession: '', originalDirectory: 'A', originalPreset: 'P',
  });
  assert.equal(edit.targetChanged(), false, '只改标题等不换项目时 target 不应判定为变更（不重写原预设）');
  same(edit.target(), { kind: 'new_once', create: { cwd: 'A', agentPreset: 'P' } },
    '目录未变时显式提交 target 仍携带原预设');
  edit.chooseTargetWorkspace('B');
  assert.equal(edit.cwd, 'B');
  assert.equal(edit.preset, '', '切到新项目后原项目预设必须清空（预设输入框同步）');
  assert.equal(edit.targetChanged(), true);
  same(edit.target(), { kind: 'new_once', create: { cwd: 'B' } },
    '切到新项目不得把原项目 agentPreset 随新目录提交');
  edit.chooseTargetWorkspace('A');
  assert.equal(edit.preset, 'P', '切回原目录恢复原记录预设');
  assert.equal(edit.targetChanged(), false, '切回原目录后 target 恢复原状');
  same(edit.target(), { kind: 'new_once', create: { cwd: 'A', agentPreset: 'P' } });
  edit.preset = 'Q';
  edit.chooseTargetWorkspace('A');
  assert.equal(edit.preset, 'Q', '同一目录重复选择不覆盖刚改的预设');
  same(edit.target(), { kind: 'new_once', create: { cwd: 'A', agentPreset: 'Q' } });
  edit.chooseTargetWorkspace('B');
  edit.preset = 'Q';
  same(edit.target(), { kind: 'new_once', create: { cwd: 'B', agentPreset: 'Q' } },
    '切到新项目后用户显式输入的新预设按新项目提交');
  const fresh = new TestPane();
  Object.assign(fresh, {
    targetKind: 'new_once', targetSession: '', cwd: 'A', preset: '',
    originalTarget: 'new_once', originalSession: '', originalDirectory: 'A', originalPreset: '',
  });
  fresh.preset = 'P';
  same(fresh.target(), { kind: 'new_once', create: { cwd: 'A', agentPreset: 'P' } },
    '新建任务当前项目下显式输入的预设随该目标提交');
  fresh.chooseTargetWorkspace('B');
  assert.equal(fresh.preset, '');
  same(fresh.target(), { kind: 'new_once', create: { cwd: 'B' } },
    '新建任务切换项目后旧项目预设不得带到新项目');
  const session = new TestPane();
  Object.assign(session, {
    targetKind: 'session', targetSession: ' s1 ', cwd: 'A', preset: 'P',
    originalTarget: 'session', originalSession: ' s1 ', originalDirectory: '', originalPreset: '',
  });
  same(session.target(), { kind: 'session', sessionId: 's1' },
    '会话目标不写 create/agentPreset');
}

// R813：直接执行新建/编辑与 timing()，核对默认本机时区、本地一小时后、编辑本地显示、无法往返回退 UTC 与失败兜底。
function verifyOneShotTimezone(sources) {
  const { schedule } = sources;
  const program = slice(schedule, 'function padClock(', ['function clampNumber(']) +
    slice(schedule, '/** 本机 IANA 时区', ['/** 恰好周一到周五']) +
    '\nclass TestPane {\n' +
    slice(schedule, 'private chooseEditor(row?: Object): void {', ['/** R23-15：详情根节点的 Escape 关闭']) +
    slice(schedule, 'private timing(): Record<string, Object> | undefined {', ['private rulePreset(']) +
    `  hasDetail(): boolean { return false; }
  detailId(): string { return ''; }
  takePendingLocation(): void {}
  recordListOffset(): void {}
  focusAfterRender(ids: string[]): void {}
  normalizeClock(value: string): string { return value.length === 5 ? value + ':00' : value; }
}
TestPane;`;
  const code = stripTypeScriptTypes(program);
  const RealIntl = Intl;
  const create = (zone, broken) => {
    const sandboxIntl = broken
      ? { DateTimeFormat: class { constructor() { throw new Error('Intl unavailable'); } } }
      : { DateTimeFormat: class extends RealIntl.DateTimeFormat {
          resolvedOptions() { return { ...super.resolvedOptions(), timeZone: zone }; }
        } };
    const get = (record, key) => (record == null ? undefined : record[key]);
    const getRecord = (record, key) => (record != null && typeof record[key] === 'object' && record[key] !== null ? record[key] : undefined);
    return runInNewContext(code, {
      Intl: sandboxIntl, getString: get, getArray: get, getNumber: get, getRecord: getRecord,
      SCHEDULE_DETAIL_CLOSE_ID: 'desktopScheduleCloseDetail',
    });
  };
  const localWall = (zone, epoch) => {
    const parts = new RealIntl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(epoch));
    const field = type => parts.find(part => part.type === type).value;
    return [`${field('year')}-${field('month')}-${field('day')}`, `${field('hour')}:${field('minute')}:00`];
  };
  const utcWall = epoch => {
    const date = new Date(epoch);
    const pad = value => String(value).padStart(2, '0');
    return [`${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
      `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:00`];
  };
  const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

  const shanghai = create('Asia/Shanghai', false);
  const fresh = new shanghai();
  const before = Date.now();
  fresh.chooseEditor();
  const after = Date.now();
  assert.equal(fresh.kind, 'at', '新建「仅一次」档为 at');
  assert.equal(fresh.zone, 'Asia/Shanghai', '新建「仅一次」默认使用本机时区');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(fresh.rule) && /^\d{2}:\d{2}:00$/.test(fresh.time),
    '新建「仅一次」默认日期/时钟应为秒归零格式：' + fresh.rule + ' ' + fresh.time);
  const [beforeDate, beforeTime] = localWall('Asia/Shanghai', before + 3600000);
  const [afterDate, afterTime] = localWall('Asia/Shanghai', after + 3600000);
  assert((fresh.rule === beforeDate && fresh.time === beforeTime) ||
    (fresh.rule === afterDate && fresh.time === afterTime),
    `新建默认应为本地一小时后：实际 ${fresh.rule} ${fresh.time}，期望 ${beforeDate} ${beforeTime}`);
  same(fresh.timing(), { kind: 'at', at: { time: fresh.time, time_zone: 'Asia/Shanghai', date: fresh.rule } },
    '新建保存 payload 的 time_zone 应为本机时区');

  for (const kind of ['at', 'after']) {
    const edit = new shanghai();
    edit.chooseEditor({ id: 't1', kind, scheduledAt: '2026-06-12T04:00:00.000Z',
      target: { kind: 'new_once', create: { cwd: '/w' } } });
    assert.equal(edit.kind, 'at', kind + ' 记录编辑档为 at');
    assert.equal(edit.rule, '2026-06-12', kind + ' 记录应按本机时区显示日期');
    assert.equal(edit.time, '12:00:00', kind + ' 记录应按本机时区显示时钟');
    assert.equal(edit.zone, 'Asia/Shanghai', kind + ' 记录编辑显示时区应为本机时区');
    same(edit.timing(), { kind: 'at', at: { date: '2026-06-12', time: '12:00:00', time_zone: 'Asia/Shanghai' } },
      kind + ' 记录保存时按本地时区写入 payload');
  }

  const newYork = create('America/New_York', false);
  const earlier = new newYork();
  earlier.chooseEditor({ id: 't2', kind: 'at', scheduledAt: '2026-11-01T05:30:00.000Z' });
  assert.equal(earlier.zone, 'America/New_York', '夏令时重叠的较早一次应保持本地显示');
  assert.equal(earlier.rule + ' ' + earlier.time, '2026-11-01 01:30:00');
  same(earlier.timing(), { kind: 'at', at: { date: '2026-11-01', time: '01:30:00', time_zone: 'America/New_York' } });
  const later = new newYork();
  later.chooseEditor({ id: 't3', kind: 'at', scheduledAt: '2026-11-01T06:30:00.000Z' });
  assert.equal(later.zone, 'UTC', '夏令时重叠的较晚一次无法按较早瞬时往返，应退回 UTC');
  assert.equal(later.rule + ' ' + later.time, '2026-11-01 06:30:00');
  same(later.timing(), { kind: 'at', at: { date: '2026-11-01', time: '06:30:00', time_zone: 'UTC' } },
    '无法往返时保存时区也退回 UTC');

  const broken = create('Asia/Shanghai', true);
  const crashed = new broken();
  const brokenBefore = Date.now();
  crashed.chooseEditor();
  const brokenAfter = Date.now();
  assert.equal(crashed.zone, 'UTC', '取不到本机时区时新建默认安全回退 UTC');
  const [brokenDate1, brokenTime1] = utcWall(brokenBefore + 3600000);
  const [brokenDate2, brokenTime2] = utcWall(brokenAfter + 3600000);
  assert((crashed.rule === brokenDate1 && crashed.time === brokenTime1) ||
    (crashed.rule === brokenDate2 && crashed.time === brokenTime2),
    'Intl 不可用时新建默认回退 UTC 一小时后：' + crashed.rule + ' ' + crashed.time);
  const brokenEdit = new broken();
  brokenEdit.chooseEditor({ id: 't4', kind: 'after', scheduledAt: '2026-06-12T04:00:00.000Z' });
  assert.equal(brokenEdit.zone, 'UTC', 'Intl 不可用时编辑记录回退 UTC');
  assert.equal(brokenEdit.rule + ' ' + brokenEdit.time, '2026-06-12 04:00:00');
}

function load() {
  const out = {};
  for (const [key, rel] of Object.entries(FILES)) {
    out[key] = readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
  }
  return out;
}

const sources = load();
const problems = judge(sources);
verifySummaries(sources);
verifyPresetInheritance(sources);
verifyOneShotTimezone(sources);
if (problems.length) {
  for (const p of problems) console.error(p);
  console.error(`判红 ${problems.length} 条。`);
  process.exit(1);
}
console.log('PASS schedule-columns-r23（两栏 twoPane/showList 条件修正 + 行/详情 id + 详情开/关焦点归还 + 列表滚动恢复）');
console.log('PASS R794 列表页静态视觉（两行布局、频率/状态/下次时间/相对时间、搜索与无障碍保留、搜索框、空态、新建禁用态）');
console.log('PASS R812 预设继承（切项目不携带原项目 agentPreset、切回原目录恢复、同目录保持、新建任务预设归属当前项目）');
console.log('PASS R813 一次性时间本地时区（新建本机时区+本地一小时后、编辑 at/after 本机显示与往返校验、无法往返/失败回退 UTC、保存时区一致）');

if (process.argv.includes('--self-test')) {
  const S = 'schedule';
  const mutations = [
    ['旧写反：!splitPane 才建列表', S,
      (t) => t.replace('if (this.showList()) { this.List() }', 'if (!this.splitPane()) { this.List() }'), /两栏|splitPane/],
    ['旧写反：!twoPane 才建列表', S,
      (t) => t.replace('if (this.showList()) { this.List() }', 'if (!this.twoPane()) { this.List() }'), /两栏|写反/],
    ['两栏：丢 showList 定义', S,
      (t) => t.replace('private showList(): boolean { return !this.hasDetail() || this.twoPane(); }', ''), /showList/],
    ['两栏：twoPane 丢 hasDetail 条件', S,
      (t) => t.replace('return this.hasDetail() && this.paneWidth >= 760;', 'return this.paneWidth >= 760;'), /twoPane/],
    ['两栏：列表宽度写反', S,
      (t) => t.replace("}.width(this.twoPane() ? '53%' : '100%').height('100%')", "}.width(this.twoPane() ? '100%' : '53%').height('100%')"), /两栏|宽度/],
    ['两栏：推荐位宽度丢 twoPane', S,
      (t) => t.replace('twoColumns: (this.twoPane() ? this.paneWidth * 0.53 : this.paneWidth) > 600,', 'twoColumns: this.paneWidth > 600,'), /推荐位|两栏/],
    ['旧无 id：任务行缺 .id', S,
      (t) => t.replace("\n        .id(SCHEDULE_ROW_PREFIX + (getString(row, 'id') ?? ''))", ''), /任务行|id/],
    ['旧无 id：详情缺 .id', S,
      (t) => t.replace(".key('desktopScheduleDetail').id(SCHEDULE_DETAIL_ID)", ".key('desktopScheduleDetail')"), /详情根|id/],
    ['旧无 id：关闭钮缺 .id', S,
      (t) => t.replace(".key('desktopScheduleCloseDetail').id(SCHEDULE_DETAIL_CLOSE_ID)", ".key('desktopScheduleCloseDetail')"), /关闭钮|id/],
    ['旧无 id：列表缺 .id/focusable', S,
      (t) => t.replace(".key('desktopScheduleCatalog').id(SCHEDULE_LIST_ID).focusable(true)", ".key('desktopScheduleCatalog')"), /列表|id/],
    ['旧无焦点：打开详情不聚焦', S,
      (t) => t.replace('if (!hadDetail || previousId !== this.detailId()) {\n      this.focusAfterRender([SCHEDULE_DETAIL_CLOSE_ID]);\n    }', ''), /打开\/切换详情|焦点/],
    ['旧无焦点：关闭不归还', S,
      (t) => t.replace('      this.focusAfterRender(ids);\n', ''), /closeDetail|归还/],
    ['旧无焦点：Escape 不关闭', S,
      (t) => t.replace('.onKeyPreIme((event: KeyEvent): boolean => this.detailEscape(event))', ''), /Escape|onKeyPreIme/],
    ['旧无焦点：丢弃逐帧归还框架', S,
      (t) => t.replace('private focusAfterRender(ids: string[]): void {', 'private focusAfterRenderX(ids: string[]): void {'), /逐帧|focusAfterRender/],
    ['旧无焦点：不等待滚动恢复', S,
      (t) => t.replace('if (this.pendingListScroll !== undefined) {\n        this.continueFocus(token, false);\n        return;\n      }', ''), /滚动恢复|等待/],
    ['旧无焦点：虚拟行未挂载不 scrollToIndex', S,
      (t) => t.replace('try { this.listScroller.scrollToIndex(index, false, ScrollAlign.CENTER); } catch (_) {}', ''), /scrollToIndex|虚拟化行/],
    ['旧无焦点：行被删除不回退列表', S,
      (t) => t.replace('if (index < 0) {\n        this.focusListFallback(token);\n        return;\n      }', ''), /回退到列表容器|删除/],
    ['旧无滚动：关闭不保存偏移恢复', S,
      (t) => t.replace('this.pendingListScroll = Math.max(0, this.listOffset);\n      this.listScrollRevision++;\n      this.scheduleListScrollRestore();', ''), /滚动恢复|滚动/],
    ['旧无滚动：List 不绑 scroller', S,
      (t) => t.replace('List({ space: 2, scroller: this.listScroller }) {', 'List({ space: 2 }) {'), /listScroller|scroller/],
    ['旧无滚动：recordListOffset 丢失', S,
      (t) => t.replace('private recordListOffset(): void {', 'private recordListOffsetX(): void {'), /滚动位置|recordListOffset/],
    ['R780 行底回 workspace_selection', S, (t) => t.replace(
      "private rowFill(row: Object): ResourceColor {\n    return this.rowEmphasized(row) ? $r('app.color.desktop_surface_hover') : Color.Transparent;\n  }",
      "private rowFill(row: Object): ResourceColor {\n    return this.rowEmphasized(row) ? $r('app.color.workspace_selection') : Color.Transparent;\n  }"), /R780 行底色/],
    ['R780 行 hover 归属失效', S, (t) => t.replace('this.rowHoverId = id;', "this.rowHoverId = '';"), /R780 行状态/],
    ['R794 恢复提示词第三行', S, (t) => t.replace(
      "            Text(this.rowSummaryText(row)).width('100%')",
      "            Text(getString(row, 'prompt') ?? '').width('100%').maxLines(1)\n            Text(this.rowSummaryText(row)).width('100%')"), /R794 两行布局/],
    ['非 active 错显下次时间', S, t => t.replace("status === 'active' ? Date.parse(this.nextTime(row)) : NaN", 'Date.parse(this.nextTime(row))'), /R794 状态\/下次时间/],
    ['非 active 缺频率', S, t => t.replace(" + ' · ' + summary.frequency;", ';'), /R794 状态\/下次时间/],
    ['active 缺频率', S, t => t.replace("summary.frequency + ' · ' + prefix", 'prefix'), /R794 状态\/下次时间/],
    ['active 丢下次时间前缀', S, t => t.replace("const prefix = this.resourceText($r('app.string.desktop_schedule_next_prefix'));", "const prefix = '';"), /R794 状态\/下次时间/],
    ['active 丢相对时间', S, t => t.replace("summary.absolute + ' ' + relative;", 'summary.absolute;'), /R794 状态\/下次时间/],
    ['无效时间仍输出前缀', S, t => t.replace('summary.absolute.length === 0', 'false'), /R794 状态\/下次时间/],
    ['列表卸载未清时钟', S, t => t.replace('this.listMounted = false;\n        this.stopClock();', 'this.listMounted = false;'), /R794 缓存与时钟/],
    ['可视与读屏重复格式化', S, t => t.replace('if (summary.tick === now) { return summary.text; }', ''), /R794 缓存与时钟/],
    ['R794 相对时间未来错用 floor', S, (t) => t.replace(
      'Math.ceil(seconds / unitSeconds)', 'Math.floor(seconds / unitSeconds)'), /R794 相对时间/],
    ['R794 相对时间丢至少 1 保护', S, (t) => t.replace(
      'Math.max(1, difference > 0', 'Math.max(0, difference > 0'), /R794 相对时间/],
    ['R794 相对时钟不清理', S, (t) => t.replace('clearInterval(this.clockTimer);\n    this.clockTimer = -1;\n', ''), /R794 时钟/],
    ['R794 行无障碍丢提示词', S, (t) => t.replace(
      "return summary.length > 0 ? summary + '\\n' + prompt : prompt;", 'return summary;'), /R794 搜索\/无障碍/],
    ['R794 行无障碍描述丢失', S, (t) => t.replace(
      '.accessibilityText(this.rowTitleText(row)).accessibilityDescription(this.rowA11yDescription(row))',
      '.accessibilityText(this.rowTitleText(row))'), /R794 搜索\/无障碍/],
    ['R794 搜索丢提示词键', 'catalog', (t) => t.replace(
      "substring: [linkedSession(row), getString(row, 'prompt') ?? '']",
      "substring: [linkedSession(row)]"), /R794 搜索\/无障碍/],
    ['R794 英文缺下次时间文案', 'stringsEn', (t) => t.replace('"desktop_schedule_next_prefix"', '"desktop_schedule_next_prefix_missing"'), /R794 文案/],
    ['R780 行内按钮回系统 hover', S, (t) => t.replace(
      ".onClick((): void => { this.chooseEditor(row); }).hoverEffect(HoverEffect.None)",
      ".onClick((): void => { this.chooseEditor(row); }).hoverEffect(HoverEffect.Auto)"), /R780 行状态/],
    ['R780 行叠 opacity 双重灰化', S, (t) => t.replace('.backgroundColor(this.rowFill(row))',
      '.backgroundColor(this.rowFill(row))\n      .opacity(this.busy ? 0.4 : 1)'), /R780 双重灰化/],
    ['R780 空态按钮叠 opacity 双重灰化', S, (t) => t.replace(
      '.enabled(!this.busy && !this.draftBusy)\n      .focusBox(desktopFocusBox()).focusOnTouch(false)\n      .onHover((hovered: boolean): void => { this.emptyActionHovered',
      '.enabled(!this.busy && !this.draftBusy).opacity(!this.busy && !this.draftBusy ? 1 : 0.4)\n      .focusBox(desktopFocusBox()).focusOnTouch(false)\n      .onHover((hovered: boolean): void => { this.emptyActionHovered'), /R780 双重灰化/],
    ['R780 更多钮叠 opacity 双重灰化', S, (t) => t.replace(
      ".accessibilityText($r('app.string.desktop_schedule_catalog_options')).enabled(!this.busy && !this.catalogLoading)\n",
      ".accessibilityText($r('app.string.desktop_schedule_catalog_options')).enabled(!this.busy && !this.catalogLoading)\n            .opacity(!this.busy && !this.catalogLoading ? 1 : 0.4)\n"), /R780 双重灰化/],
    ['R780 新建按钮叠 opacity 双重灰化', S, (t) => t.replace(
      '.systemMaterial(this.createMaterial)\n        .enabled(!this.busy && !this.draftBusy)\n',
      '.systemMaterial(this.createMaterial)\n        .enabled(!this.busy && !this.draftBusy)\n        .opacity(this.busy || this.draftBusy ? 0.4 : 1)\n'), /R780 双重灰化/],
    ['R780 结束态摘要退回 tertiary', S, (t) => t.replace(
      "      $r('app.color.desktop_surface_label_tertiary') : $r('app.color.desktop_surface_label_caption');",
      "      $r('app.color.desktop_surface_label_tertiary') : $r('app.color.desktop_surface_label_tertiary');"), /R780 结束态/],
    ['R780 搜索框回系统 Search', S, (t) => t.replace("Row({ space: 6 }) {\n          Image($r('app.media.dsh_workspace_search_outline'))", "Search({ value: this.search })\n          Image($r('app.media.dsh_workspace_search_outline'))"), /R780 搜索框/],
    ['R780 搜索框丢清除钮 focus-within', S, (t) => t.replace('if (this.searchFocused || this.searchClearFocused)', 'if (this.searchFocused)'), /R780 搜索框/],
    ['R780 清除钮丢 onFocus', S, (t) => t.replace("\n              .onFocus((): void => { this.searchClearFocused = true; })", ''), /R780 清除钮/],
    ['R780 清除钮丢焦点归还', S, (t) => t.replace('\n                this.focusAfterRender([SCHEDULE_SEARCH_FOCUS_ID]);', ''), /R780 清除钮/],
    ['R780 搜索清除钮 35 尺寸回退', S, (t) => t.replace(".key('desktopScheduleSearchClear').width(28).height(28)", ".key('desktopScheduleSearchClear').width(35).height(35)"), /R780 清除钮|R780 图标尺寸/],
    ['R780 更多钮 35 尺寸回退', S, (t) => t.replace(".key('desktopScheduleCatalogMore').width(36).height(36)", ".key('desktopScheduleCatalogMore').width(35).height(35)"), /R780 图标尺寸/],
    ['R780 更多钮 hover 丢 disabled 守卫', S, (t) => t.replace('this.catalogMoreHovered && !this.busy && !this.catalogLoading ?', 'this.catalogMoreHovered ?'), /R780 图标尺寸/],
    ['R780 空态丢 280 居中', S, (t) => t.replace(".height('100%').constraintSize({ minHeight: 280 }).justifyContent(FlexAlign.Center)", ".height('100%').justifyContent(FlexAlign.Start)"), /R780 空态]/],
    ['R780 空态按钮回实底', S, (t) => t.replace(
      "this.emptyActionHovered && !this.busy && !this.draftBusy ?\n        $r('app.color.desktop_surface_hover') : Color.Transparent",
      "this.emptyActionHovered && !this.busy && !this.draftBusy ?\n        $r('app.color.workspace_selection') : Color.Transparent"), /R780 空态按钮/],
    ['R780 空态按钮 hover 丢 disabled 守卫', S, (t) => t.replace(
      'this.emptyActionHovered && !this.busy && !this.draftBusy ?', 'this.emptyActionHovered ?'), /R780 双重灰化|R780 空态按钮/],
    ['R780 新建图标间距回 6', S, (t) => t.replace("Row({ space: 4 }) {\n          Image($r('app.media.dsh_reference_menu_plus_inverse'))", "Row({ space: 6 }) {\n          Image($r('app.media.dsh_reference_menu_plus_inverse'))"), /R780 新建按钮/],
    ['R812 切项目仍保留原预设（回退旧实现）', S, (t) => t.replace(
      "if (path.trim() === this.cwd.trim()) { return; }\n    this.cwd = path;\n    this.preset = path.trim() === this.originalDirectory.trim() ? this.originalPreset : '';",
      'this.cwd = path;'), /R812 预设继承/],
    ['R812 切回原目录不恢复原预设', S, (t) => t.replace(
      "this.preset = path.trim() === this.originalDirectory.trim() ? this.originalPreset : '';",
      "this.preset = '';"), /R812 预设继承/],
    ['R812 同目录重复选择清掉刚改预设', S, (t) => t.replace(
      "if (path.trim() === this.cwd.trim()) { return; }\n    ", ''), /R812 预设继承/],
    ['R812 预设输入解除 preset 绑定', S, (t) => t.replace(
      "TextInput({ text: this.preset, placeholder: $r('app.string.desktop_schedule_field_preset') })",
      "TextInput({ text: '', placeholder: $r('app.string.desktop_schedule_field_preset') })"), /R812 预设继承/],
    ['R813 新建默认时区写死 UTC', S, (t) => t.replace("this.zone = fallback.zone;", "this.zone = 'UTC';"), /R813 时区/],
    ['R813 新建默认丢一小时后', S, (t) => t.replace('const at = Date.now() + 3600000;', 'const at = Date.now();'), /R813 时区/],
    ['R813 编辑禁用本机时区显示（全退 UTC）', S, (t) => t.replace(
      'const local = Number.isNaN(at) ? undefined : zoneWallTime(zone, at);', 'const local = undefined;'), /R813 时区/],
    ['R813 编辑丢本地墙钟往返校验', S, (t) => t.replace(
      'resolveZoneInstant(zone, local.date, local.time) === Math.floor(at / 1000) * 1000', 'true'), /R813 时区/],
    ['R813 编辑回退旧 UTC 切片显示', S, (t) => t.replace(
      'this.rule = local.date;\n          this.time = local.time;\n          this.zone = zone;',
      "this.rule = instant.slice(0, 10);\n          this.time = instant.slice(11, 19);\n          this.zone = 'UTC';"), /R813 时区/],
    ['R813 编辑丢无法往返的 UTC 回退', S, (t) => t.replace(
      "const utc = Number.isNaN(at) ? undefined : zoneWallTime('UTC', at);", 'const utc = undefined;'), /R813 时区/],
    ['R813 保存 payload 时区写死 UTC', S, (t) => t.replace(
      "const local: Record<string, Object> = { 'time': time, 'time_zone': zone };",
      "const local: Record<string, Object> = { 'time': time, 'time_zone': 'UTC' };"), /R813 时区/],
    ['R813 本机时区读取写死 UTC', S, (t) => t.replace(
      'const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;', "const zone = 'UTC';"), /R813 时区/],
    ['R813 切回仅一次默认日期按 UTC 取', S, (t) => t.replace(
      'const wall = zoneWallTime(zone, Date.now() + 3600000);',
      "const wall = zoneWallTime('UTC', Date.now() + 3600000);"), /R813 时区/],
  ];
  let missed = 0;
  for (const [name, key, mutate, expect] of mutations) {
    const orig = sources[key];
    const changed = mutate(orig);
    if (changed === orig) { console.error(`✗ 自检：变异锚点未命中（${name}）`); missed += 1; continue; }
    const hit = judge({ ...sources, [key]: changed }).some((p) => expect.test(p));
    if (!hit) { console.error(`✗ 自检：变异体未判红（${name} → ${expect}）`); missed += 1; }
  }
  if (missed > 0) process.exit(3);
  console.log(`自检通过：${mutations.length} 个变异体全部判红。`);
}