window.__ModuleLoader__.load({
  id: '@deepseek-ai/dshm-device-control-tools',
  factory(require) {
    const React = require('react');

    function Receipt({ useChat, turn }) {
      const count = useChat(snapshot => {
        for (const key of snapshot.locations.getTurn(turn.turn)) {
          const node = snapshot.nodes.get(key);
          const tool = node?.kind === 'tool-call' && node.data.root;
          const value = tool?.meta?.dshmDeviceReceipt;
          if (tool?.kind === 'tool-result' && tool.name === 'device_browse_feed' && !tool.isError &&
              Number.isInteger(value) && value > 0 && value <= 10) return value;
        }
        return null;
      });
      if (count === null) return null;
      return React.createElement('p', {
        'data-dshm-device-receipt': '',
        style:{ margin:'0 0 8px', lineHeight:1.6 },
      }, `已确认换页 ${count} 次`);
    }

    function apply(ctx) {
      ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
        name:'conversation.chat.turnTail', id:'dshm-device-receipt',
      }, Receipt));
    }

    return { apply, inject:['slots'] };
  },
});
