// What people call an app → the name macOS knows it by. On a Chinese system Finder shows as 访达
// and lives outside /Applications, so "打开文件夹" or "打开 finder" found nothing.

const ALIASES: Record<string, string> = {
  文件夹: 'Finder', 访达: 'Finder', finder: 'Finder', 资源管理器: 'Finder', 文件管理器: 'Finder', 我的电脑: 'Finder',
  设置: 'System Settings', 系统设置: 'System Settings', 系统偏好设置: 'System Settings', 偏好设置: 'System Settings',
  'system preferences': 'System Settings', 'system settings': 'System Settings', settings: 'System Settings',
  终端: 'Terminal', 命令行: 'Terminal', terminal: 'Terminal',
  计算器: 'Calculator', 备忘录: 'Notes', 笔记: 'Notes', 日历: 'Calendar', 邮件: 'Mail', 邮箱: 'Mail', 信息: 'Messages', 短信: 'Messages',
  照片: 'Photos', 相册: 'Photos', 音乐: 'Music', 地图: 'Maps', 提醒事项: 'Reminders', 提醒: 'Reminders', 通讯录: 'Contacts',
  预览: 'Preview', 文本编辑: 'TextEdit', 活动监视器: 'Activity Monitor', 任务管理器: 'Activity Monitor', 应用商店: 'App Store',
  天气: 'Weather', 时钟: 'Clock', 图书: 'Books', 播客: 'Podcasts', 截图: 'Screenshot', 快捷指令: 'Shortcuts', 浏览器: 'Safari',
  谷歌浏览器: 'Google Chrome', chrome: 'Google Chrome', 微信: 'WeChat', 钉钉: 'DingTalk', 飞书: 'Lark', 企业微信: 'WeCom'
}

export function canonicalApp(name: string): string {
  const key = name.trim().toLowerCase()
  return ALIASES[key] ?? ALIASES[name.trim()] ?? name.trim()
}
