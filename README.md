# Tweet to Obsidian

Chrome 扩展，将 X/Twitter 上的推文、线程、评论和图片保存到 Obsidian Vault 中，格式为 Markdown 笔记。

## 功能

- 保存单条推文（含图片、视频链接、引用推文）
- 保存完整 Thread（作者连续推文）
- 保存评论区（支持对话链识别）
- 自定义标题编辑
- 自定义标签 / 分类
- YAML frontmatter（标题、作者、来源链接、日期、标签）
- 图片自动下载到 Vault 本地
- 支持 Dark Mode

## 前置条件

1. **Chrome 浏览器**（支持 Manifest V3）
2. **Obsidian** 已安装 [Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) 插件
3. 在 Obsidian 插件设置中：
   - 复制 API Key
   - 开启 **Enable Non-Crypto (HTTP) Server**（端口 `27123`）

## 安装

1. Clone 或下载本项目到本地
2. 打开 Chrome，访问 `chrome://extensions`
3. 开启右上角 **Developer mode**
4. 点击 **Load unpacked**，选择本项目文件夹
5. 扩展图标出现在 Chrome 工具栏

## 配置

1. 点击扩展图标打开 Popup
2. 填入以下信息：

| 字段 | 说明 | 示例 |
|------|------|------|
| Obsidian API Key | Local REST API 生成的密钥 | `sk-xxxxxxxxxxx` |
| Save Folder | Vault 内的保存路径 | `00 Inbox/Tweets` |
| Image Folder | 图片保存路径（可选） | `assets/tweets` |
| Categories | 标签，空格分隔（可选） | `DeFi 技术 新闻` |

3. 点击 **Save Configuration**

## 使用方式

1. 打开任意 X/Twitter 推文页面
2. 点击扩展图标
3. 点击 **Save Tweet to Obsidian**
4. 在弹出对话框中：
   - 编辑标题
   - 勾选是否保存整个 Thread
   - 勾选是否保存评论
   - 选择标签
5. 点击 **保存到 Obsidian**，文件即写入 Vault

## 保存格式

生成的 Markdown 文件包含：

```markdown
---
title: "推文标题"
author: "作者名"
author_handle: "/@username"
source_url: "https://x.com/xxx/status/123456"
post_date: 2024-01-01T00:00:00.000Z
save_date: 2024-01-02T12:00:00.000Z
tags: ["tweet", "DeFi", "技术"]
---

推文正文内容...

![[../assets/tweets/img.jpg]]

**作者**: 作者名 (/@username) | [个人主页](https://twitter.com/@username)
❤️ 42 | 🔄 12 | 💬 5

---

## 评论区

> 这是评论内容
> — *评论者*

---

*通过 Tweet to Obsidian 扩展保存于 2024/1/2 12:00:00*
```

## 项目结构

```
Twitter-to-Obsidian/
├── manifest.json      # Chrome 扩展配置
├── constants.js       # 共享常量（端口、调试开关）
├── markdown.js        # Markdown 生成函数（纯函数，可测试）
├── content.js         # X/Twitter 页面 DOM 提取
├── popup.html         # 扩展 Popup 界面
├── popup.js           # Popup 逻辑（配置、保存对话框、保存编排）
├── background.js      # Service Worker（Obsidian API 通信）
├── icons/             # 扩展图标
├── test/              # 单元测试
│   └── markdown.test.js
└── package.json
```

## 开发

```bash
# 运行测试
npm test
# 或
node --test test/markdown.test.js
```

调试：在常量中将 `DEBUG` 设为 `true` 以开启详细日志。

```javascript
// constants.js
var DEBUG = true;
```

## 已知限制

- X/Twitter 的 DOM 结构变更可能导致数据提取失败
- Thread 和评论链检测基于启发式规则，非 100% 准确
- 依赖 Obsidian Local REST API 在 `http://127.0.0.1:27123` 可用
- API Key 通过非加密 HTTP 传输（仅限本地，安全风险可控）

## License

MIT
