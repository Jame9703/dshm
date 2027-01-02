/** Built-in schedule recommendations shown under an empty Host task catalog (mirrors Web ScheduleRecommendations). */
export interface SchedulePreset {
  title: string;
  description: string;
  scheduleText: string;
  prompt: string;
  mode: string;
  clock: string;
  weekdayMask: number;
}

export const SCHEDULE_PRESETS: SchedulePreset[] = [
  {
    title: '每日简报',
    description: '汇总工作区最近的变化和待跟进的事，列出今天先做什么。',
    scheduleText: '工作日 9:00',
    prompt: '创建一个名为「每日简报」的自动化任务：每个工作日 9:00 查看当前工作区过去 24 小时的变化，列出需要我跟进的事和今天先做的事；工作区是代码仓库时，也看新提交、待我评审的 PR 和失败的 CI。',
    mode: 'weekly', clock: '09:00', weekdayMask: 31
  },
  {
    title: '每周回顾',
    description: '回顾自己这周在工作区做的事，列出没收尾的事和下周先做什么。',
    scheduleText: '周五 16:00',
    prompt: '创建一个名为「每周回顾」的自动化任务：每周五 16:00 回顾我这一周在当前工作区做了什么，列出还没收尾的事和下周先做的事；工作区是代码仓库时，只看我这周的提交，以及我提的、这周合入或还开着的 PR。只在这里汇总，不改工作区里的文件。',
    mode: 'weekly', clock: '16:00', weekdayMask: 16
  },
  {
    title: 'Issue 扫描',
    description: '把新开的 issue 分成 bug、需求、提问，标出重复的和需要回复的。',
    scheduleText: '工作日 10:00',
    prompt: '创建一个名为「Issue 扫描」的自动化任务：每个工作日 10:00 扫描当前工作区仓库新开的 issue，分成 bug、需求、提问，标出重复的和需要我回复的，只在这里汇总，不在 GitHub 上回复。',
    mode: 'weekly', clock: '10:00', weekdayMask: 31
  },
  {
    title: '插件兼容检查',
    description: 'DSH 出新版本时，检查已装的插件和自己做的插件要不要改。',
    scheduleText: '每天 10:00',
    prompt: '创建一个名为「插件兼容检查」的自动化任务：每天 10:00 检查 DSH 有没有新版本；有的话读这个版本的升级指引，逐个检查我装的非官方插件和自己做的插件会不会受影响，列出要改的地方和改法。',
    mode: 'daily', clock: '10:00', weekdayMask: 0
  },
  {
    title: '主题和论文追踪',
    description: '搜索关注主题的新消息和 arXiv 新论文，各列几条要点。',
    scheduleText: '每天 9:00',
    prompt: '创建一个名为「主题和论文追踪」的自动化任务：每天 9:00 搜索我关注主题的新消息和 arXiv 新论文，各列几条要点。创建前先问我主题、关键词和来源。',
    mode: 'daily', clock: '09:00', weekdayMask: 0
  },
  {
    title: '分支和 worktree 清理',
    description: '列出 PR 已合并或关闭的本地分支和 worktree，确认后再删。',
    scheduleText: '周五 17:00',
    prompt: '创建一个名为「分支和 worktree 清理」的自动化任务：每周五 17:00 列出当前工作区里 PR 已合并或关闭的本地分支和 worktree，我确认后再删。',
    mode: 'weekly', clock: '17:00', weekdayMask: 16
  },
  {
    title: '天气和出行',
    description: '今天和接下来三天的天气，要带伞或加衣时提一句。',
    scheduleText: '每天 7:30',
    prompt: '创建一个名为「天气和出行」的自动化任务：每天 7:30 告诉我所在城市今天和接下来三天的天气，要带伞、加衣或出行受影响时单独提一句。创建前先问我城市。',
    mode: 'daily', clock: '07:30', weekdayMask: 0
  },
  {
    title: '一周运动计划',
    description: '按目标和每周能练的日子排好下周的运动计划。',
    scheduleText: '周日 20:00',
    prompt: '创建一个名为「一周运动计划」的自动化任务：每周日 20:00 按我的目标和每周能练的日子排好下周的运动计划，运行时不再问我。创建前先问我目标、每周能练几天、哪几天有空、在哪练。',
    mode: 'weekly', clock: '20:00', weekdayMask: 64
  }
];
