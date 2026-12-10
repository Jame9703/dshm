/**
 * 设备操控 Agent 工具（手机 / 折叠屏）。
 *
 * 宿主 `hostcore/app/dshm-device-control.cjs` 已经实现：
 *   HDC 授权会话 → uitest dumpLayout / uiInput / snapshot_display / aa start。
 * 本插件只做“工具面 → 本机 HTTP”的薄转发，避免把协议和命令拼装暴露给模型。
 *
 * 约束：
 *   · 三端（手机/折叠屏/平板/PC）都注册：本机 HDC 授权会话由「设备与连接」面板完成；
 *   · 端口来自宿主记住的上次成功端口；没有时返回可行动提示，让用户先在
 *     「操控设备」里填端口并点授权连接；
 *   · 不向模型暴露任意 shell，只有固定的结构化动作。
 */
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { join } from 'node:path';
import { defineTool } from '@deepseek-ai/dsh-tools';

const name = 'dshm-device-control-tools';
const inject = ['tools'];
const TOOL_PATH = '/dshm-device-control/tool';
const MAX_TEXT = 12000;

async function hostEndpoint() {
  const home = String(process.env.DSHM_HOME ?? '').trim();
  if (home.length === 0) throw new Error('设备操控不可用：DSHM_HOME 未设置');
  let info;
  try {
    info = JSON.parse(await readFile(join(home, 'host-ready.json'), 'utf8'));
  } catch (error) {
    throw new Error(`设备操控不可用：读不到 host-ready.json（${error instanceof Error ? error.message : String(error)}）`);
  }
  const baseUrl = typeof info.baseUrl === 'string' ? info.baseUrl : '';
  if (baseUrl.length === 0) throw new Error('设备操控不可用：host-ready.json 里没有 baseUrl');
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port)
    throw new Error('设备操控仅支持本机宿主');
  return { baseUrl:url.origin, token:typeof info.token === 'string' ? info.token : '' };
}

function postJson({ baseUrl, token }, body, signal, timeoutMs = 60000) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let request = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn(value);
    };
    const deadline = setTimeout(() => {
      finish(rejectPromise, new Error('设备操控请求超时（宿主无响应）'));
      try { if (request !== null) request.destroy(); } catch (e) { /* ignore */ }
    }, timeoutMs);
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const url = new URL(baseUrl + TOOL_PATH);
    request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'content-length': payload.length,
        ...(token ? { 'x-dshm-ui-session': token } : {}) },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed;
        try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
        if (response.statusCode < 200 || response.statusCode >= 300 || parsed === null || parsed.ok !== true) {
          const message = parsed && typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.statusCode}`;
          const counts = Number.isInteger(parsed?.attempted) && Number.isInteger(parsed?.verified)
            ? `已尝试滑动 ${parsed.attempted} 次，确认换页 ${parsed.verified} 次。无需自动重跑。\n` : '';
          finish(rejectPromise, new Error(counts + message));
          return;
        }
        finish(resolvePromise, parsed);
      });
    });
    request.on('error', (error) => finish(rejectPromise, error));
    request.end(payload);
  });
}

async function call(action, params, signal) {
  return postJson(await hostEndpoint(), { ...params, action }, signal);
}

function clip(text) {
  const value = String(text ?? '');
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + '\n…(截断)' : value;
}

const output = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean', required: true },
      text: { type: 'string', required: true },
    },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
};

function okText(text) {
  return { ok: true, text: clip(text) };
}

function failText(error) {
  return { ok: false, text: '设备操控失败：' + (error instanceof Error ? error.message : String(error)) };
}

function formatNodes(result, offset, limit, find = '') {
  let list = Array.isArray(result.nodes) ? result.nodes : [];
  if (find) {
    const query = find.toLowerCase();
    list = list.filter(node => [node.text, node.label, node.type, node.id]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(query)));
  }
  const lines = [];
  let size = 0;
  for (let i = offset; i < Math.min(list.length, offset + limit); i++) {
    const node = list[i];
    const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(node.bounds || '');
    let point = '';
    if (node.clickable && bounds) {
      const [l, t, r, b] = bounds.slice(1).map(Number);
      if (r > l && b > t) point = ` tap=(${Math.floor((l+r)/2)},${Math.floor((t+b)/2)})`;
    }
    const row = `${i + 1}. ${JSON.stringify(String(node.text || node.label || '(无文本)').slice(0, 240))}`
      + ` type=${JSON.stringify(String(node.type || '').slice(0, 120))} id=${JSON.stringify(String(node.id || '').slice(0, 120))}`
      + ` label=${JSON.stringify(String(node.label || '').slice(0, 240))}${node.clickable ? ' [可点击]' : ''} @ ${node.bounds || '无坐标'}${point}`;
    if (size + row.length > MAX_TEXT - 500) break;
    lines.push(row);
    size += row.length + 1;
  }
  const next = offset + lines.length;
  const focus = [result.bundle ? `应用=${result.bundle}` : '', result.windowId ? `窗口=${result.windowId}` : '',
    result.page ? `页面=${result.page}` : '', result.scopedRead ? '指定窗口只读' : ''].filter((s) => s.length > 0).join(' ');
  const windows = result.windows?.map(w => `${w.bundle} 窗口=${w.windowId}${w.focused ? ' 前台' : ''}`).join('\n') || '';
  return `${focus ? focus + '\n' : ''}${windows ? windows + '\n' : ''}界面节点 ${list.length} 个；snapshotId=${result.snapshotId || ''} capturedAt=${result.capturedAt || 0}\n`
    + lines.join('\n') + (next < list.length ? `\n后续节点：使用相同 snapshotId 和 find，offset=${next} 继续；界面变化后重新观察。` : '\n已列完。');
}

function apply(ctx) {
  const form = String(process.env.DSHM_DEVICE_FORM || '').trim().toLowerCase();
  /*
   * 2026-12-07 三端放开：手机/折叠屏/平板/PC 都通过本机 HDC 授权会话操控；
   * 只有形态无法识别时才不注册（避免在非设备环境误暴露工具）。
   */
  if (!['phone', 'foldable', 'tablet', 'desktop'].includes(form)) {
    return;
  }

  const receiptOptIn = new WeakMap();
  ctx.on('agent/pre-step', ({ agent, messages, turn }, next) => {
    const users = messages.filter(message => message.source?.kind === 'user');
    if (users.length || receiptOptIn.get(agent)?.turn !== turn) {
      const first = users.at(-1)?.content.find(block => block.type === 'text')?.text || '';
      // Require a command gesture from the actual user, not a tool argument,
      // injected context, earlier turn or text read from an app.
      receiptOptIn.set(agent, {
        turn,
        allowed:/^\/ohos-device-control[ \t]+\/device-receipt(?=\s|$)/.test(first),
        background:/^\/ohos-device-control[ \t]+\/device-background(?=\s|$)/.test(first),
      });
    }
    return next();
  });
  const backgroundMode = exec => receiptOptIn.get(exec?.agent)?.background === true;
  const foregroundBlocked = () => failText('本轮只允许读取界面和对指定小窗执行无障碍滚动');

  ctx.tools.register(defineTool({
    name:'device_browse_background',
    description:'在已打开的抖音非焦点小窗中，一次调用等待每次滚动动作恢复，连续向前滚动并逐次核对。只在用户以 /ohos-device-control /device-background 开头时使用。',
    timeoutMs:56000,
    parameters:{
      windowId:{type:'string',required:true,description:'已准备好的抖音小窗窗口编号'},
      count:{type:'integer',required:true,description:'用户指定的换页次数，1–10'},
    },
    output,
    async execute(args, exec){
      if (!backgroundMode(exec)) return failText('后台试验需由用户明确启用 /device-background');
      try {
        const result = await call('browse_background', {windowId:args.windowId,count:args.count}, exec.signal);
        return okText(`后台抖音已逐次确认换页 ${result.verified} 次。前台窗口采样保持一致，未发送触摸、鼠标或键盘输入。`);
      } catch(error) { return failText(error); }
    },
  }));

  ctx.tools.register(defineTool({
    name:'device_background_inspect',
    description:'检查任意已打开应用的指定后台窗口。省略 nodeId 可找控件，给出 nodeId 可查控件当前公开的动作和短期 snapshotId。只用于 /device-background 会话。',
    parameters:{
      bundle:{type:'string',required:true,description:'应用包名'},
      windowId:{type:'string',required:true,description:'该应用的窗口编号'},
      nodeId:{type:'string',description:'指定控件编号，省略时查候选列表'},
      find:{type:'string',description:'控件名称、类别或标识关键词'},
      limit:{type:'integer',description:'候选条数，默认 25'},
    },
    output,
    async execute(args, exec){
      if (!backgroundMode(exec)) return failText('请先明确启用 /device-background');
      try { return okText(JSON.stringify(await call('inspect_background',args,exec.signal))); }
      catch(error){return failText(error);}
    },
  }));

  ctx.tools.register(defineTool({
    name:'device_background_action',
    description:'用最新后台控件快照执行一次公开的无障碍动作并验证结果。收到变化、弹窗或未确认结果时先重新观察。只用于 /device-background 会话。',
    parameters:{
      bundle:{type:'string',required:true,description:'应用包名'},
      windowId:{type:'string',required:true,description:'该应用的非焦点窗口编号'},
      nodeId:{type:'string',required:true,description:'指定控件编号'},
      snapshotId:{type:'string',required:true,description:'检查该控件返回的最新快照'},
      action:{type:'string',required:true,enum:['scrollForward','scrollBackward','click'],description:'选控件实际公开的动作'},
      expectText:{type:'string',description:'预期出现的精确文字，点击时必填。滚动省略时比较控件内可见内容。'},
    },
    output,
    async execute(args, exec){
      if (!backgroundMode(exec)) return failText('请先明确启用 /device-background');
      const { action, ...target } = args;
      try { return okText(JSON.stringify(await call('act_background',{...target,accessibilityAction:action},exec.signal))); }
      catch(error){return failText(error);}
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_browse_feed',
    description: '一次打开鸿蒙抖音、上滑并逐次确认推荐流换页。完成后用一句话汇报次数。仅在用户消息以 /ohos-device-control /device-receipt 开头时，可传 finishWithReceipt: true。',
    parameters: {
      bundle: { type: 'string', required: true, enum: ['com.ss.hm.ugc.aweme'], description: '鸿蒙抖音包名' },
      count: { type: 'integer', required: true, description: '上滑换视频的次数，1–10' },
      finishWithReceipt: { type: 'boolean', description: '用户加了 /device-receipt 且任务仅要求刷视频时使用。已核对的次数直接显示在聊天里。' },
    },
    output: {
      ...output,
      schema: { ...output.schema, properties: { ...output.schema.properties, receipt: { type:'integer' } } },
      presentationMeta: (_args, value) => value.receipt ? { dshmDeviceReceipt: value.receipt } : null,
    },
    async execute(args, exec) {
      if (backgroundMode(exec)) return foregroundBlocked();
      try {
        const result = await call('browse_feed', { bundle: args.bundle, count: args.count }, exec?.signal);
        const text = `推荐流已确认换页 ${result.verified} 次，发送手势 ${result.attempted} 次，设备工具耗时 ${result.elapsedMs} ms。`;
        if (args.finishWithReceipt === true && receiptOptIn.get(exec?.agent)?.allowed &&
            result.verified === args.count && result.attempted === args.count) {
          exec.concludeTurn();
          return { ...okText(text), receipt:result.verified };
        }
        return okText(text);
      } catch (error) { return failText(error); }
    },
    presentCall: () => ({ card:'generic', title:'打开抖音并浏览推荐流' }),
    presentResult(_args, result) {
      const text = result.content.find(block => block.type === 'text')?.text || '';
      const verified = /^推荐流已确认换页 (\d+) 次/.exec(text);
      return verified ? { card:'generic', title:`抖音已确认换页 ${verified[1]} 次` } : undefined;
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_observe',
    description: '重新抓取当前设备界面，返回节点文本、类型、无障碍标签、坐标和快照编号。大界面用返回的 snapshotId 与 offset 翻页，快照有效期30秒；操作或界面变化后重新观察。坐标使用设备物理像素。',
    parameters: {
      snapshotId: { type: 'string', description: '仅翻页时填上一次返回的快照编号；省略则重新抓取界面' },
      allWindows: { type: 'boolean', description: '默认读取前台窗口。查看多窗口或系统覆盖层时传 true' },
      windowId: { type: 'string', description: '仅观察已发现的指定窗口，不切换前台。使用时同时给出 bundle。' },
      bundle: { type: 'string', description: 'windowId 对应的应用包名' },
      offset: { type: 'integer', description: '从第几个节点开始，默认0' },
      limit: { type: 'integer', description: '本页节点上限，默认60，最大100' },
      find: { type: 'string', description: '按关键字筛选节点名称、无障碍标签、类型或 ID。翻页时沿用同一关键词。' },
    },
    output,
    async execute(args = {}) {
      try {
        const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
        const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 100) : 60;
        const snapshotId = typeof args.snapshotId === 'string' ? args.snapshotId : '';
        if (offset > 0 && !snapshotId) return failText(new Error('翻页需要上一页的 snapshotId'));
        const result = await call('observe', { snapshotId, allWindows: args.allWindows === true,
          windowId: args.windowId, bundle: args.bundle });
        return okText(formatNodes(result, offset, limit, typeof args.find === 'string' ? args.find.trim() : ''));
      } catch (error) { return failText(error); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_tap',
    description: '点击当前设备界面。已知点击后应出现的文字时，传 bundle、text 和 expect，一次完成定位和验证，按需用 role 区分同名控件。也可用坐标或单独传 text。危险动作（删除/支付/转账/卸载/清空/退出登录）必须先向用户确认。',
    parameters: {
      text: { type: 'string', description: '目标文本（模糊匹配，优先可点击节点）' },
      bundle: { type: 'string', description: '使用 expect 时的目标应用包名' },
      role: { type: 'string', description: '使用 expect 时可指定控件类型，例如 button' },
      expect: { type: 'string', description: '点击后预期看到的精确文字，传入时 text 也必须精确匹配' },
      x: { type: 'integer', description: '物理像素 x（与 text 二选一）' },
      y: { type: 'integer', description: '物理像素 y（与 text 二选一）' },
    },
    output,
    async execute(args, exec) {
      if (backgroundMode(exec)) return foregroundBlocked();
      try {
        const result = await call('tap', {
          text: typeof args.text === 'string' ? args.text : undefined,
          bundle: args.bundle,
          role: args.role,
          expect: args.expect,
          x: Number.isInteger(args.x) ? args.x : undefined,
          y: Number.isInteger(args.y) ? args.y : undefined,
        });
        if (result.observed) return okText(result.clicked
          ? `已点击一次，确认看到「${result.observed}」。` : `当前已看到「${result.observed}」，无需点击。`);
        const hit = result.hit ? `（命中“${result.hit}” @ ${result.x},${result.y}）` : '';
        return okText(`已点击${hit}\n${String(result.output || '').trim()}`);
      } catch (error) { return failText(error); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_swipe',
    description: '在前台界面滑动。需要在同一应用重复翻页或刷视频时，一次传 direction、count 和 bundle，省去每次滑动后的模型往返。先观察并确认页面，完成后用 device_observe 核对。单次可用方向或物理坐标。',
    parameters: {
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: '滑动方向' },
      count: { type: 'integer', description: '用户任务所需的滑动次数，默认 1，最大 10。多次滑动只支持 direction' },
      bundle: { type: 'string', description: '多次滑动时必填目标应用包名，如鸿蒙抖音 com.ss.hm.ugc.aweme' },
      snapshotId: { type: 'string', description: '多次滑动时可传刚确认目标页面的 device_observe 快照编号，节省再次抓树' },
      x1: { type: 'integer', description: '起点 x（显式坐标时必填）' },
      y1: { type: 'integer', description: '起点 y（显式坐标时必填）' },
      x2: { type: 'integer', description: '终点 x（显式坐标时必填）' },
      y2: { type: 'integer', description: '终点 y（显式坐标时必填）' },
    },
    output,
    async execute(args, exec) {
      if (backgroundMode(exec)) return foregroundBlocked();
      try {
        const result = await call('swipe', {
          direction: typeof args.direction === 'string' ? args.direction : undefined,
          count: args.count,
          bundle: args.bundle,
          snapshotId: args.snapshotId,
          x1: Number.isInteger(args.x1) ? args.x1 : undefined,
          y1: Number.isInteger(args.y1) ? args.y1 : undefined,
          x2: Number.isInteger(args.x2) ? args.x2 : undefined,
          y2: Number.isInteger(args.y2) ? args.y2 : undefined,
        });
        return okText('已滑动 ' + (result.completed ?? 1) + ' 次\n' + String(result.output || '').trim());
      } catch (error) { return failText(error); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_key',
    description: '在当前设备界面发送系统按键：Back（返回）、Home（回桌面）、Power（电源键）。',
    parameters: {
      name: { type: 'string', required: true, enum: ['Back', 'Home', 'Power'], description: '按键名' },
    },
    output,
    async execute(args, exec) {
      if (backgroundMode(exec)) return foregroundBlocked();
      try {
        const result = await call('key', { name: args.name });
        return okText(`已发送按键 ${args.name}\n${String(result.output || '').trim()}`);
      } catch (error) { return failText(error); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_input',
    description: '向当前获得焦点的输入框输入文本（先 device_tap 聚焦输入框）。不支持引号、分号、竖线、美元符号等组合字符。',
    parameters: {
      text: { type: 'string', required: true, description: '要输入的文本' },
    },
    output,
    async execute(args, exec) {
      if (backgroundMode(exec)) return foregroundBlocked();
      try {
        const result = await call('input', { text: args.text });
        return okText(`已输入文本\n${String(result.output || '').trim()}`);
      } catch (error) { return failText(error); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'device_launch',
    description: '在当前设备上打开应用。bundle 为包名，例如鸿蒙抖音 com.ss.hm.ugc.aweme，ability 通常省略。系统确认启动后可观察页面。',
    parameters: {
      bundle: { type: 'string', required: true, description: '应用包名，例如 com.example.app' },
      ability: { type: 'string', description: 'Ability 名，可选' },
    },
    output,
    async execute(args, exec) {
      if (backgroundMode(exec)) return foregroundBlocked();
      try {
        const result = await call('launch', { bundle: args.bundle, ability: args.ability });
        return okText(`系统已确认启动 ${args.bundle}\n${String(result.output || '').trim()}`);
      } catch (error) { return failText(error); }
    },
  }));
}

export { apply, inject, name };
