# Zotero Enter to Finish

在 Zotero 的 PDF 批注评论框中，按 Enter 即可结束编辑。侧栏会把焦点移回这条批注，浮窗会把焦点移回对应的 PDF 阅读区域。评论仍由 Zotero 原生编辑器保存。

| 按键 | 行为 |
| --- | --- |
| Enter | 结束当前评论编辑 |
| Shift + Enter | 插入换行，继续编辑 |
| 输入法组合期间的 Enter | 由输入法处理，例如确认候选词 |

适用于高亮、下划线和便笺等 PDF 批注中的可编辑评论框，包括批注侧栏与页面浮窗。

## 支持版本

安装包声明兼容 Zotero 7.0 至 10.0.x。已按 Zotero 7、8、9、10 各版随附的 Reader 源码核对评论框结构、焦点与启动方式。 [Zotero 7 插件规范](https://www.zotero.org/support/dev/zotero_7_for_developers) · [Zotero 10 版本兼容声明](https://www.zotero.org/support/dev/zotero_10_for_developers)

## 安装与卸载

1. 下载 [zotero-enter-to-finish.xpi](dist/zotero-enter-to-finish.xpi)，保留 `.xpi` 扩展名。
2. 在 Zotero 中打开 **工具 → 插件**，把 XPI 拖入插件管理器，确认安装。也可以打开右上角齿轮菜单，从文件选择安装包。 [Zotero 官方安装说明](https://www.zotero.org/support/plugins)
3. 如需卸载，在 **工具 → 插件** 中找到 **Zotero Enter to Finish**，打开该条目的菜单并选择移除。禁用也会立即恢复 Zotero 原有的按键行为。

## 自动化测试

在项目目录运行以下命令。测试使用 Node.js 内置工具，无需安装依赖。

```bash
node --test tests/keyboard.test.js
```

19 项模拟测试全部通过，覆盖两个编辑位置、原生换行路径、中文输入法事件顺序、普通输入框与笔记、空评论、长按 Enter、多 Reader、重复初始化、关闭、禁用、卸载和重载。

在 Windows 的 Zotero 7.0.32、8.0.4、9.0.6、10.0.8 隔离配置中验证 XPI 安装、重启加载、禁用、重新启用和卸载。Zotero 10.0.8 的 21 项客户端自动化检查全部通过，覆盖侧栏与浮窗的原生换行、Enter 退出与焦点转移、长按时保持浮窗关闭，以及评论持久保存。使用 Gecko 输入处理器模拟中文组合输入后，确认的中文保留在评论中，随后的普通 Enter 可以结束编辑。

## 已知限制

- 支持范围限于 PDF 批注评论框。只读评论、批注引用原文、搜索框和 Zotero 笔记沿用原有按键行为。
- 中文输入法的组合确认已通过模拟测试和真实 Gecko 编辑器中的组合输入测试。Windows 微软拼音候选窗尚未人工验证。
- 更新时手动安装新版 XPI。Zotero 安装器要求 `update_url` 是 HTTPS，清单使用 Gecko 默认拦截的本机回环端口 `127.0.0.1:1` 关闭更新请求，无需网络服务，也无需改动 Zotero 的安全设置。 [Zotero 安装器补丁](https://github.com/zotero/zotero/blob/10.0.8/app/scripts/fetch_xulrunner#L229-L247) · [Fetch 端口限制](https://fetch.spec.whatwg.org/#port-blocking)

## 实现依据

- 通过官方 `Zotero.Reader.registerEventListener('renderToolbar', …)` 发现新的 Reader 文档，通过 `_readers` 和 `_iframeWindow` 补接安装时已经打开的 PDF。监听器随 Reader 卸载和插件关闭一并清理。 [Reader 插件接口](https://www.zotero.org/support/dev/zotero_7_for_developers#custom_reader_event_handlers) · [Zotero Reader 桥接源码](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/xpcom/reader.js)
- 原生编辑器的 `input` 事件把文本交给批注保存队列。普通 Enter 转移焦点。浮窗通过 `_internalReader._updateState` 关闭，并取消该批注的选中状态。若该分栏的 PDF 视图还保留批注的键盘焦点，调用该视图的 `_clearFocus()`，避免长按 Enter 时重新打开浮窗。内部方法均在可用时调用。 [原生编辑器](https://github.com/zotero/reader/blob/c3d467bfcb9e3a8cacfbbe04c5c7fd1369030a36/src/common/components/common/editor.js) · [保存队列](https://github.com/zotero/reader/blob/c3d467bfcb9e3a8cacfbbe04c5c7fd1369030a36/src/common/annotation-manager.js) · [PDF 焦点处理](https://github.com/zotero/reader/blob/c3d467bfcb9e3a8cacfbbe04c5c7fd1369030a36/src/pdf/pdf-view.js#L954-L957)
