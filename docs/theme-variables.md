# 日常和工作界面的主题变量

打开对应项目的插件管理，导入 [墨青示例](examples/workbench-theme.json)，检查 `ui.customization` 权限后应用。也可以在外观编辑器的 **CSS · JSON** 区域填写下面这一段。编辑完整清单时，把这段放在 `customization.variables` 中。保留 `api: 1`、`permission: "ui.customization"` 和 `tools: []`。

```json
{
  "common": {
    "--sans": "\"Microsoft YaHei UI\", sans-serif",
    "--text-chat": "17px",
    "--radius-lg": "16px",
    "--radius-composer": "18px",
    "--space-3": "14px"
  },
  "light": { "--accent": "#126757", "--bubble-bg": "#e0f1ec" },
  "dark": { "--accent": "#8cdec7", "--bubble-bg": "#264039" }
}
```

当前项目可选择一个外观主题。切换内核、项目、深浅色或停用插件时会撤销旧变量，再计算新值。未填写的属性沿用内置主题和原有配色、字体、密度、圆角预设。相同变量按通用值、当前明暗模式的顺序覆盖。拖动侧栏或检查器后，设备上保存的手动宽度优先于主题默认宽度。已单独授权的组件样式仍优先作用于对应组件。调整 `--accent` 时会自动推导按钮文字对比色，也可以用 `--accent-ink` 覆盖。

颜色采用十六进制。尺寸和时长要带单位，数字也写成字符串。字体从设备上的字体族中选择。插件提供变量值，编辑器与服务端共同校验名称和取值。外部链接、样式规则、任意表达式和未知变量会被拒绝。关闭动效和系统减少动态效果的设置优先。图片、文档原始排版、独立网页、系统窗口控件和隔离的第三方小组件有各自的样式边界。

## 可用变量

下表与 `src/shared/theme-variables.ts` 的校验规则对应。默认值和变量间的引用可在 `src/renderer/theme.css` 中查看。

| 取值 | 变量 |
| --- | --- |
| #RRGGBB | `--canvas`、`--surface`、`--surface-soft`、`--surface-hover`、`--ink`、`--ink-soft`、`--muted`、`--faint`、`--line`、`--line-strong`、`--accent`、`--accent-strong`、`--accent-text`、`--accent-ink`、`--accent-soft`、`--warning`、`--warning-soft`、`--error`、`--error-soft`、`--error-ink`、`--success`、`--success-soft`、`--focus`、`--selection`、`--brand-surface`、`--brand-ink`、`--diff-add`、`--diff-remove`、`--paper`、`--pet-body`、`--pet-edge`、`--pet-eye`、`--bubble-bg`、`--bubble-ink`、`--bubble-border`、`--composer-bg`、`--composer-ink`、`--composer-border`、`--chat-ink`、`--send-bg`、`--send-ink`、`--send-hover`、`--error-border`、`--error-hover`、`--warning-border`、`--warning-border-soft`、`--warning-border-strong` |
| 附加透明度可选，#RRGGBB 或 #RRGGBBAA | `--overlay-bg`、`--scrim-bg`、`--backdrop-bg` |
| 本地字体族列表，逗号分隔 | `--sans`、`--mono`、`--display`、`--font-chat`、`--font-composer` |
| 9–56px | `--text-xs`、`--text-sm`、`--text-md`、`--text-lg`、`--text-xl`、`--text-2xl`、`--text-meta`、`--text-label`、`--text-body`、`--text-chat`、`--text-composer`、`--text-code`、`--text-h1`、`--text-h2`、`--text-heading`、`--text-welcome`、`--text-intro` |
| 100–900 | `--weight-regular`、`--weight-medium`、`--weight-label`、`--weight-semibold`、`--weight-strong`、`--weight-bold` |
| 1–2.6 | `--leading-flat`、`--leading-tight`、`--leading-heading`、`--leading-label`、`--leading-control`、`--leading-compact`、`--leading-body`、`--leading-copy`、`--leading-composer`、`--leading-code`、`--leading-block`、`--leading-prose`、`--leading-pre`、`--leading-chat` |
| −0.1–0.3em | `--tracking-tight`、`--tracking-heading`、`--tracking-label`、`--tracking-body`、`--tracking-wide`、`--tracking-caps`、`--tracking-kicker` |
| 0–80px | `--radius-none`、`--radius-xs`、`--radius-sm`、`--radius-md`、`--radius-lg`、`--radius-control`、`--radius-panel`、`--radius-tail`、`--radius-bubble`、`--radius-composer`、`--radius-avatar`、`--radius-send`、`--radius-count`、`--radius-indicator` |
| 0–999px 或 50% | `--radius-pill`、`--radius-full` |
| 0–5px | `--stroke`、`--stroke-strong`、`--stroke-marker` |
| 0–64px | `--space-1`、`--space-2`、`--space-3`、`--space-4`、`--space-5`、`--space-6` |
| 24–64px | `--row-h`、`--control-h`、`--control-h-lg`、`--control-h-sm`、`--send-size`、`--window-bar-height` |
| 16–44px | `--avatar-size` |
| 128–400px | `--model-width` |
| 80–156px | `--effort-width` |
| 12–28px | `--icon-size` |
| 44–88px | `--activity-width` |
| 200–360px | `--sidebar-width` |
| 300–720px | `--inspector-width` |
| 0–100px | `--reading-gutter` |
| 320–2560px 或 100% | `--reading-width`、`--conversation-width` |
| 0.2–1 | `--opacity-disabled`、`--opacity-action`、`--opacity-muted`、`--opacity-hint`、`--opacity-brand`、`--opacity-preview` |
| 0–1 | `--opacity-background`、`--opacity-daily`、`--opacity-banner` |
| 0–2000ms | `--motion-fast`、`--motion-base`、`--motion-slow`、`--motion-nod`、`--motion-arrive`、`--motion-wave`、`--motion-stretch` |
| 100–20000ms | `--motion-loop`、`--motion-idle` |
| linear、ease、ease-in、ease-out 或 ease-in-out | `--ease`、`--motion-enter`、`--motion-slide`、`--motion-exit` |
| none 或 2–4 个像素值加颜色，如 0 4px 18px #1031261a | `--shadow-popover`、`--shadow-overlay`、`--focus-ring`、`--composer-focus` |
