#!/usr/bin/env node
/**
 * 门禁：entry / phone 两套原生壳对 WebUI 暴露的**桥能力必须对齐**。
 *
 * 【为什么要有这一条】WebUI 是同一份前端包，两个壳各自注册
 * `javaScriptProxy({ object: __DSHM_BRIDGES__, methodList: [...] })`。垫片调用方式统一是
 * `typeof b.xxx === 'function' ? b.xxx() : 退化路径`，所以**少登记一个方法不会报错**，
 * 只会让某个能力在某一端悄悄失效（真机先例：entry 漏 `platformPcMode`，侧栏每 300ms
 * 打一次 "native proxy object not found"，见 tools/check-bridge-methodlist.mjs 头注）。
 *
 * 【判据（三层）】
 *  ① 单文件自洽：`b.x(` 调用 ⊆ methodList；methodList ⊆ bridge 定义（'x': ( / function / async）。
 *  ② 跨端对齐：**任一端的垫片会调用**的方法，两端都必须**登记**。
 *     例外必须写进 `DEVICE_ONLY`（带理由），否则判红 —— 让"这台设备确实做不到"成为
 *     显式决定，而不是迁移时漏掉。
 *  ③ 反向：一端登记而另一端没有的，同样按 ② 处理（登记多不报错，但说明两端能力面不一致）。
 *
 * 退出码：0 通过；1 有未登记的差异；3 环境受阻（文件缺失）。
 *
 * 用法：
 *   node tools/check-bridge-parity.mjs            # 打印矩阵并判定
 *   node tools/check-bridge-parity.mjs --matrix   # 只打印矩阵
 *   node tools/check-bridge-parity.mjs --self-test  # 注入变异体，必须判红
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHELLS = {
  entry: 'entry/src/main/ets/pages/WebApp.ets',
  phone: 'phone/src/main/ets/pages/WebApp.ets'
};

/**
 * 允许只在一端存在的能力。
 *
 * 写法：方法名 → { side: 'entry' | 'phone', reason: '...' }
 * 只放**设备能力本身就不存在**的项；"还没实现"必须补，不要塞进来。
 *
 * 当前 entry-only 的四项都是「原生面板」类：手机壳没有对应的原生选择器 / 动作菜单 / 云同步入口，
 * WebUI 在手机上走自身控件（降级但不失效）。要做成两端一致，需要在 phone 壳补
 * DesktopWebPicker / WebActionMenu 的等价实现 —— 那是功能项，不在本门禁的豁免范围之外。
 */
const DEVICE_ONLY = {
  startScan: { side: 'phone', reason: '扫码入口只在手机壳（相机扫码）；平板/PC 用系统文件或文本粘贴' },
  platformSingleScreen: { side: 'phone', reason: '折叠屏单屏判定只与手机壳相关；entry 侧 tablet/PC 恒为多屏口径' },
  openWebPicker: { side: 'entry', reason: '桌面壳的原生目录选择面板；手机壳没有对应面板，WebUI 走自身控件' },
  updateWebPicker: { side: 'entry', reason: '同上：只在原生目录选择面板打开时更新' },
  closeWebPicker: { side: 'entry', reason: '同上：只在原生目录选择面板打开时关闭' },
  openWebActionMenu: { side: 'entry', reason: '桌面壳的原生动作菜单面板；手机壳走 WebUI 自身菜单' },
  openCloudSync: { side: 'entry', reason: '云同步管理入口在桌面壳打开；手机壳用 cloudSyncState/Action 两个业务桥' },
  writeGlassDiag: { side: 'entry', reason: '沉浸材质诊断写盘只在桌面壳（docs/280 的排查钩子）' }
};

function readShell(file) {
  const path = join(ROOT, file);
  if (!existsSync(path)) { return undefined; }
  const source = readFileSync(path, 'utf8');
  const listMatch = source.match(/methodList:\s*\[([\s\S]*?)\]/);
  const list = listMatch === null ? [] :
    Array.from(listMatch[1].matchAll(/'([A-Za-z0-9_]+)'/g), (match) => match[1]);
  const defs = new Set(Array.from(
    source.matchAll(/'([A-Za-z0-9_]+)'\s*:\s*(?:\(|function|async|new\s)/g), (match) => match[1]));
  const calls = new Set(Array.from(
    source.matchAll(/\bb\.([A-Za-z0-9_]+)\s*\(/g), (match) => match[1]));
  return { name: file, list, set: new Set(list), defs, calls };
}

function analyse(shell) {
  const problems = [];
  for (const called of shell.calls) {
    if (!shell.set.has(called)) {
      problems.push(`${shell.name}：垫片调用了未登记的桥方法 ${called}`);
    }
  }
  for (const registered of shell.list) {
    if (!shell.defs.has(registered)) {
      problems.push(`${shell.name}：methodList 登记了但 bridges 里没有定义 ${registered}`);
    }
  }
  return problems;
}

function parity(shells) {
  const problems = [];
  const union = new Set();
  for (const shell of Object.values(shells)) {
    for (const name of shell.calls) { union.add(name); }
    for (const name of shell.list) { union.add(name); }
  }
  const rows = [];
  for (const name of Array.from(union).sort()) {
    const row = { name, entry: ' ', phone: ' ' };
    for (const [side, shell] of Object.entries(shells)) {
      const registered = shell.set.has(name);
      const called = shell.calls.has(name);
      row[side] = registered ? (called ? 'RC' : 'R-') : (called ? '?C' : '--');
    }
    rows.push(row);
    if (row.entry === row.phone) { continue; }
    const declared = DEVICE_ONLY[name];
    if (declared !== undefined) {
      const onlyOn = row.entry === '--' ? 'phone' : (row.phone === '--' ? 'entry' : '');
      if (onlyOn !== '' && declared.side === onlyOn) { continue; }
      problems.push(`${name}：DEVICE_ONLY 声明与实测不符（声明 ${declared.side}，实测 entry=${row.entry} phone=${row.phone}）`);
      continue;
    }
    problems.push(`${name}：两端能力不一致（entry=${row.entry} phone=${row.phone}），未在 DEVICE_ONLY 里声明`);
  }
  return { rows, problems };
}

function main(argv) {
  if (argv.includes('--self-test')) { return selfTest(); }
  const shells = {};
  for (const [side, file] of Object.entries(SHELLS)) {
    const shell = readShell(file);
    if (shell === undefined) {
      console.error(`环境受阻：找不到 ${file}`);
      return 3;
    }
    shells[side] = shell;
  }
  console.log('# 桥能力矩阵（R=已登记 C=垫片会调用 ·=缺失 ?=调用了却没登记）');
  console.log('方法名'.padEnd(28) + 'entry  phone');
  const { rows, problems } = parity(shells);
  if (argv.includes('--matrix')) {
    for (const row of rows) {
      console.log(row.name.padEnd(28) + row.entry.padEnd(7) + row.phone);
    }
  }
  const localProblems = Object.values(shells).flatMap(analyse);
  const all = [...localProblems, ...problems];
  console.log(`\n方法总数 ${rows.length} · entry ${shells.entry.list.length} · phone ${shells.phone.list.length}` +
    ` · DEVICE_ONLY ${Object.keys(DEVICE_ONLY).length}`);
  if (all.length === 0) {
    console.log('✅ 通过：两端桥能力对齐（单端差异都已在 DEVICE_ONLY 里声明）。');
    return 0;
  }
  console.error('❌ 桥能力不一致：');
  for (const problem of all) { console.error('  · ' + problem); }
  return 1;
}

/**
 * 判定器自检：
 *  ① 把 entry 的 methodList 里删掉一个（phone 仍在用的）方法 → 矩阵必须判红；
 *  ② 给 phone 塞一个两端都没有的登记名 → 必须判红（未声明的单端能力）；
 *  ③ 构造一次"调用了却没登记" → 单文件自洽检查必须判红。
 */
function selfTest() {
  const entry = readShell(SHELLS.entry);
  const phone = readShell(SHELLS.phone);
  if (entry === undefined || phone === undefined) {
    console.error('自检失败：读不到两个 WebApp.ets');
    return 1;
  }
  const dropped = { ...entry, list: entry.list.filter((name) => name !== 'platformViewWidth') };
  dropped.set = new Set(dropped.list);
  const caughtDrop = parity({ entry: dropped, phone }).problems.some((problem) => problem.includes('platformViewWidth'));
  if (!caughtDrop) {
    console.error('自检失败：删掉一端的方法后矩阵没有判红');
    return 1;
  }
  const extra = { ...phone, list: [...phone.list, 'fakePhoneOnly'] };
  extra.set = new Set(extra.list);
  const caughtExtra = parity({ entry, phone: extra }).problems.some((problem) => problem.includes('fakePhoneOnly'));
  if (!caughtExtra) {
    console.error('自检失败：未声明的单端能力没有判红');
    return 1;
  }
  const ghost = { ...entry, calls: new Set([...entry.calls, 'ghostMethod']) };
  const caughtGhost = analyse(ghost).some((problem) => problem.includes('ghostMethod'));
  if (!caughtGhost) {
    console.error('自检失败：调用了未登记的方法没有判红');
    return 1;
  }
  console.log('✅ 自检通过：删一端方法 / 未声明的单端能力 / 调用未登记 都会判红。');
  return 0;
}

process.exit(main(process.argv.slice(2)));
