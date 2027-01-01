// The tool registry and the sidebar assign different IDs. Capture both during
// the successful call while the registry can still verify its exact owner.
// This helper is embedded into the staged dsh-tool-terminal module.
function withTerminalLinks(options, ctx) {
  const pending = new WeakMap();
  const original = options.output.presentationMeta;
  return {
    ...options,
    async execute(args, exec) {
      const value = await options.execute(args, exec);
      const ids = options.name === 'terminal_list' ? value.map(row => row.sessionId) :
        [options.name === 'terminal_open' ? value.sessionId : args.sessionId];
      const links = [];
      if (ids.length <= 64) for (const sessionId of ids) {
        if (!/^pty-[1-9]\d*$/.test(sessionId)) continue;
        try {
          const record = ctx.terminals.expectOwned(exec.agent, sessionId);
          const info = record.session.terminal?.info;
          if (info?.origin === 'agent' && info.state === 'running' &&
              /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(info.id)) {
            links.push({ sessionId, id: info.id });
          }
        } catch {
          // The process may already have exited. Keep the original receipt.
        }
      }
      pending.set(args, links);
      return value;
    },
    output: {
      ...options.output,
      presentationMeta(args, value) {
        const prior = original ? original(args, value) : null;
        const links = pending.get(args);
        pending.delete(args);
        return links?.length ? { ...prior, dshmTerminalLinks: links } : prior;
      }
    }
  };
}

export function patchTerminalLinks(source) {
  const helper = withTerminalLinks.toString();
  const head = 'function apply(ctx, config = {}) {';
  const register = 'ctx.tools.register(defineTool({';
  const wrapper = 'const linkedTool = options => defineTool(withTerminalLinks(options, ctx));';
  const linked = 'ctx.tools.register(linkedTool({';
  const names = ['terminal_open', 'terminal_send', 'terminal_read', 'terminal_list'];
  const done = source.includes('function withTerminalLinks(');
  const anchor = done ? linked : register;
  const once = part => {
    if (source.split(part).length !== 2) throw new Error('终端工具展示字段补丁锚点变化 ' + part.slice(0, 80));
  };
  once(head);
  if (done) {
    once(helper);
    once(wrapper);
  }
  for (const name of names) {
    const line = anchor + '\n\t\tname: "' + name + '"';
    once(line);
    if (!done) source = source.replace(line, linked + line.slice(register.length));
  }
  return done ? source : source.replace(head, () => helper + '\n\n' + head + '\n\t' + wrapper);
}
