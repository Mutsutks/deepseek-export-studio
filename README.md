# DeepSeek Export Studio

把几个常见 AI 客户端的聊天记录，转成 **DeepSeek 历史对话导出格式**（`export_format_version: 3`），
并且用**目标导入器的规则自证**——不是"看起来像"，而是导入器不会拒。

整个工具是**一个 HTML 文件**：双击即用，不联网、不上传、不依赖任何 CLI 或服务。

[English README](README.en.md)

## 功能

| | 说明 |
|---|---|
| **① 格式转换** | RikkaHub 备份 / Cherry Studio 备份 / Gemini 导出的 md → DeepSeek 导出 |
| 输出模式 1 | **DeepSeek ZIP**：可直接导入 chat-demo（出包前自动跑结构自检） |
| 输出模式 2 | **Markdown**：还原排版后的 `.md`，用 Obsidian / Typora / VS Code 直接读 |
| **② 合并去重** | 多份数据求并集（集合语义），按「对话内容」或「会话 ID」判重 |
| 结构自检 | 逐条复刻导入器的致命规则，不通过会列出来 |

## 支持的输入

| 来源 | 形态 | 说明 |
|---|---|---|
| DeepSeek 导出 | `.zip`（manifest + chat_sessions） | 参与合并；也是校验对象 |
| RikkaHub | `.zip`（内含 `rikka_hub.db`） | 自带 SQLite 解析，取每个会话的选中分支，搬运附件 |
| Cherry Studio | `.zip`（内含 `data.json`） | 解析 topics / message_blocks / files，按块类型还原 |
| Gemini 导出 | `.md` / `.docx` | 复原 `标题 / 用户提示词 / 回答 / ---` 结构；清 UI 组件、还原排版 |

## 快速开始

1. 下载 `dist/deepseek-export-studio.html`（单文件）。
2. 用 Chrome / Edge 打开。
3. 选页签 → 拖文件 → 开始 → 下载。

## 为什么它不会像同类工具那样导入失败

DeepSeek 的导入器对 ZIP 有一批很反直觉的硬约束，踩中任何一条就是"文件格式错误"：

- `manifest.json` 必须是**第一条** entry；
- `chat_session_index.json` 必须排在**所有会话之后**（导入器一旦先解析索引，后面的会话会被当成附件而报错）；
- 附件 `*_files/` 只能出现在索引之后；非 ASCII 文件名必须带 UTF-8 flag；不能有 zip64 / data descriptor / 注释；
- 时间戳必须是 `YYYY-MM-DDTHH:MM:SS.mmmZ` 且毫秒可往返；
- 根消息必须是 `USER`，父子角色必须相反；
- `TOOL_SEARCH` 必须带 `results`，否则该片段被**静默丢弃**。

工具的做法：**契约写进代码**（`src/model` 同源逻辑在 `src/rkkconv.js` 与 `src/merge.js` 里），
**容器单独负责**（`src/zipio.js` 自己写 ZIP），**校验器独立复刻**（`src/merge.js#verifyExport`），
另有一份 Python 版交叉验证（`tools/verify_dsc.py`）。

## 已知限制

- **RikkaHub**：只保留会话当前选中的分支；`-wal` 不合并（备份时若有未落盘数据会略旧）。
- **Cherry Studio**：话题没有标题，用首条用户消息前 30 字代替；若备份里没有 `Data/Files/`，
  附件只保留文件名、不带字节；`citation` / `error` 块丢弃。
- **Gemini**：导出没有时间戳，消息时间取文件修改时间按轮次递增；会话 id 由「文件名 + 对话 URL」派生，
  因此同一段对话重复导入会被去重；原始分段边界无法完全还原，只恢复标题/列表/引用/分节线。
- 浏览器内存占用约等于「输入 + 输出」体积；几百 MB 的导出建议大内存机器，或勾掉「带上附件」。
- 不支持 zip64（>4GB 的包）。

## 开发

```bash
node build.mjs     # 打包成 dist/deepseek-export-studio.html（并做全局作用域语法检查）
node tests/run.js  # 8 个测试文件：zip / gemini / cherry / merge / pipeline / bundle …
python tools/verify_dsc.py dist/union.zip   # 独立校验器，交叉验证产物
```

目录：

```
index.html            开发页（引用 src/*.js）
src/                  全部逻辑，浏览器与 Node 通用
  zipio.js            ZIP 读写（无依赖）
  sqlite.js           SQLite b-tree 只读解析
  rkkconv.js          RikkaHub 适配 + 导出写入
  gemini.js           Gemini md/docx 适配 + 排版还原
  cherry.js           Cherry Studio 适配
  merge.js            并集去重 + 导入器规则校验
  mdout.js            Markdown 输出
  pipeline.js         整体流程（与 DOM 无关）
  ui.js               界面事件
build.mjs             打包单文件
tests/                fixtures + 测试
tools/verify_dsc.py   独立校验器
dist/                 产物（已提交，方便直接下载使用）
```

## 许可

MIT，见 [LICENSE](LICENSE)。
