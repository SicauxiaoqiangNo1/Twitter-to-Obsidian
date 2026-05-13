# Tweet to Obsidian 工作流程

从点击扩展图标到 Markdown 笔记出现在 Obsidian vault 中的完整数据链路。

---

## 一、整体架构

```
┌─────────────────────────────────────────────────────┐
│                   Chrome Extension                   │
│  ┌──────────┐  ┌──────────┐  ┌───────────────────┐ │
│  │ popup.js  │  │content.js│  │  background.js     │ │
│  │ UI + 配置  │  │ DOM 提取  │  │ 业务逻辑 + API 调用  │ │
│  └──────────┘  └──────────┘  └───────────────────┘ │
└─────────────────────────────────────────────────────┘
        │                │                  │
        ▼                ▼                  ▼
┌───────────┐   ┌───────────────┐   ┌──────────────┐
│ Obsidian   │   │   PicGo HTTP   │   │   Twitter     │
│ REST API   │   │   Server       │   │   DOM / CDN   │
│ :27123     │   │   :36677       │   │               │
└───────────┘   └───────────────┘   └──────────────┘
                        │
                        ▼
               ┌───────────────┐
               │  GitHub Repo   │
               │  + jsDelivr    │
               │  CDN           │
               └───────────────┘
```

---

## 二、用户操作流程

### 第一步：配置（仅首次）

用户在 popup 中填写四项信息：

| 配置项 | 说明 | 示例 |
|--------|------|------|
| Obsidian API Key | Obsidian Local REST API 插件提供的密钥 | `sk-xxxxxxxxxxx` |
| Save Folder | vault 内保存笔记的相对路径 | `00 Inbox/Tweets` |
| PicGo + GitHub | 开关，决定图片存放策略 | 开 / 关 |
| Categories | 用空格分隔的标签，保存时可选 | `交易 DeFi 新闻 教育` |

PicGo 关闭时：
- 图片保存到 vault 的 Image Folder（如 `assets/tweets`）
- Markdown 使用 vault 本地相对路径引用图片

PicGo 开启时：
- 图片上传到 GitHub 图床
- Markdown 使用 jsDelivr CDN 链接引用图片
- Image Folder 配置被忽略

### 第二步：浏览推文

用户打开 Twitter/X 上任意推文页面（`twitter.com/*` 或 `x.com/*`），点击扩展图标。

popup 自动检测当前页面是否为推文：
- 是推文 → 显示 Tweet Editor（标题、作者/日期、Thread/评论勾选、标签药丸、保存按钮）
- 不是推文 → 显示 "Navigate to a Twitter/X post to save"

### 第三步：编辑并保存

用户可以在 popup 中：
- 修改笔记标题（默认取推文正文前 20 字）
- 勾选 "Save entire thread"（检测到 Thread 时自动显示并默认勾选）
- 勾选 "Save comments"（提取评论区内容）
- 点击标签药丸选择分类（多选，选中后背景变色）

点击 "Save to Obsidian" 后，进入后台流程。

---

## 三、后台处理流程

### 3.1 消息路由

popup.js 通过 `chrome.runtime.sendMessage` 向 background.js 发送请求：

```
popup.js → background.js
  ├── saveToObsidian       （单条推文）
  ├── saveThreadToObsidian （Thread 多推文）
  ├── checkObsidian        （健康检查）
  ├── checkPicGo           （PicGo 连通性测试）
  ├── reuploadFailedImages （重新上传失败的图片）
  └── scanVaultForFailedImages（扫描历史失败图片）
```

### 3.2 单条推文保存流程（saveToObsidian）

```
1. 参数校验
   └── apiKey、savePath 是否为空

2. 图片处理（见 §四）
   └── downloadAllImages(contentBlocks, imagePath, notePath, apiKey, picGoConfig)
   └── 返回 imageMap（原始 URL → 最终 URL 的映射）

3. 生成 Markdown
   ├── buildFrontmatter(tweet, types)
   │   └── YAML frontmatter: title, author, author_handle, source_url, post_date, save_date, tags
   ├── buildTweetMarkdown(tweet, index, imageMap)
   │   └── 遍历 contentBlocks：文本 → Markdown，图片 → ![链接]，视频 → 链接，引用推文 → 引用
   ├── buildCommentsMarkdown(comments)（如果有评论）
   │   └── 每条评论以 Blockquote 格式嵌入，标注博主身份
   └── buildFooter()
       └── 保存时间戳

4. 去重检查
   └── findExistingTweetFile(savePath, tweet.url, apiKey)
   └── 扫描 vault 目录中所有 .md 文件
   └── 读取 frontmatter，比对 source_url 字段
   └── 匹配到 → 拒绝保存，提示"该推文已保存"
   └── 未匹配 → 继续

5. 写入 Obsidian
   └── obsidianRestPut(downloadPath, content, 'text/markdown', apiKey)
   └── PUT http://127.0.0.1:27123/vault/{savePath}/{filename}.md

6. 记录失败图片（供后续 Re-upload 使用）
   └── recordFailedImages(filePath, vaultPath, failedImages)
   └── 存入 chrome.storage.local.failedImageFiles
```

### 3.3 Thread 保存流程（saveThreadToObsidian）

与单条推文基本相同，区别在于：

- 遍历 Thread 中所有推文的图片，合并到一个 `allImageMap`
- 前几条推文的内容之间用 `---` 分隔 + `### Tweet N` 标题
- 去重检查只对第一条推文的 `source_url`

### 3.4 长文章（Article）处理

对于 Twitter 长文章，popup 检测到后会：
- 隐藏 "Save entire thread" 选项
- Force 单条保存模式
- content.js 提取长文章结构标题（heading level）并在 Markdown 中体现

---

## 四、图片处理分叉

```
图片 URL（Twitter CDN）
  │
  ├── PicGo 模式（picGoConfig.enabled = true）
  │   │
  │   ├── 4.1 从 Twitter CDN 下载图片 Blob
  │   └── 4.2 上传到 PicGo HTTP Server
  │       │
  │       ├── 方案 A：FormData（field name = "files"）
  │       │   └── POST http://127.0.0.1:36677/upload
  │       └── 方案 B：base64 data URL → JSON
  │           └── POST http://127.0.0.1:36677/upload
  │           └── Body: { "files": ["data:image/jpeg;base64,..."] }
  │       │
  │       ├── 成功 → 拿到 GitHub raw URL
  │       └── 4.3 URL 转换
  │           └── rawGitHubToJsdelivr(url)
  │           └── raw.githubusercontent.com/user/repo/branch/path/file.png
  │           └── → cdn.jsdelivr.net/gh/user/repo@branch/path/file.png
  │       │
  │       └── 失败（重试 2 次后仍失败）
  │           └── Fallback 到 Twitter 原始 URL
  │           └── Markdown 中标注 "⚠️ 图片上传失败"
  │
  └── Vault 模式（picGoConfig.enabled = false）
      │
      ├── 从 Twitter CDN 下载图片 Blob
      └── PUT http://127.0.0.1:27123/vault/{imagePath}/{filename}
      └── Markdown 使用 vault 内相对路径引用
```

### 4.1 URL 转换细节

PicGo 上传到 GitHub 后返回的原始 URL 格式：
```
https://raw.githubusercontent.com/{user}/{repo}/{branch}/{path}/{file}
```

`rawGitHubToJsdelivr()` 将其转换为 jsDelivr CDN 链接：
```
https://cdn.jsdelivr.net/gh/{user}/{repo}@{branch}/{path}/{file}
```

jsDelivr 的优势：全球 CDN 加速，无 raw.githubusercontent.com 的访问限制。

### 4.2 重试机制

图片下载和上传均支持最多 2 次重试，使用指数退避（1s → 2s）。全部重试失败后，使用 Twitter 原始链接作为 fallback，确保笔记不会因为图片问题而整体保存失败。

---

## 五、去重机制

### 5.1 实现原理

不是根据文件名去重，而是扫描 vault 目标目录中所有 `.md` 文件，读取其 YAML frontmatter，比对 `source_url` 字段。

```javascript
async function findExistingTweetFile(vaultPath, sourceUrl, apiKey) {
  // 1. GET /vault/{vaultPath} 获取目录文件列表
  // 2. 过滤 .md 文件
  // 3. 逐个 GET 文件内容
  // 4. 检查 frontmatter 中的 source_url
  //    匹配 'source_url: "https://x.com/.../status/123"' 或单引号版本
  // 5. 匹配到 → 返回文件路径
  //    未匹配 → 返回 null
}
```

### 5.2 为什么不用文件名？

- 用户可能修改标题（文件名随标题生成）
- 同一推文可能用不同标题保存
- `source_url` 中 `status/{id}` 是推文的唯一标识

---

## 六、图片失败补救

### 6.1 记录机制

保存笔记时，如果某张图片上传 PicGo 失败（fallback 到 Twitter 原始 URL），后台会调用 `recordFailedImages()` 将失败信息存入 `chrome.storage.local`：

```json
{
  "failedImageFiles": [
    {
      "filePath": "00 Inbox/Tweets/xxx.md",
      "vaultPath": "00 Inbox/Tweets",
      "originalUrls": ["https://pbs.twimg.com/media/xxx?format=jpg&name=large"],
      "savedAt": "2026-05-02T..."
    }
  ]
}
```

最多保留最近 50 条记录。

### 6.2 重新上传（Re-upload）

用户在 popup 中看到 "Re-upload failed images (N)" 按钮后点击，后台执行：

```
1. 读取 chrome.storage.local.failedImageFiles
2. 逐个文件处理：
   ├── 从 vault 读取笔记内容
   ├── 找到 "⚠️ 图片上传失败" 标记
   ├── 重新下载 Twitter 图片
   ├── 重新上传 PicGo
   ├── 替换 Markdown 中的图片链接
   │   ![](twitter-url)
   │   *⚠️ 图片上传失败*
   │   → ![](cdn-url)
   └── 写回 vault
3. 清理已成功项的记录
```

### 6.3 历史扫描（Scan）

用户还可以点击 "Find & fix legacy failed images" 扫描 vault 目录中所有包含 `⚠️ 图片上传失败` 标记的旧笔记，将其中的 Twitter 图片 URL 提取出来并补录到 failedImageFiles 中，供 Re-upload 使用。

---

## 七、生成的文件结构

### 7.1 单条推文

```markdown
---
title: "Bitcoin is the future..."
author: "Vitalik Buterin"
author_handle: "/VitalikButerin"
source_url: "https://x.com/VitalikButerin/status/1234567890"
post_date: 2026-05-01T12:00:00.000Z
save_date: 2026-05-02T08:30:00.000Z
tags: ["tweet", "DeFi"]
---

推文正文内容，富文本转换为 Markdown 格式...

![图片描述](https://cdn.jsdelivr.net/gh/user/repo@main/img/xxx.jpg)

**作者**: Vitalik Buterin (/VitalikButerin) | [个人主页](https://twitter.com/VitalikButerin)
❤️ 1523 | 🔄 234 | 💬 89

---

通过 Tweet to Obsidian 扩展保存于 2026/5/2 08:30:00
```

### 7.2 Thread（多条推文）

```markdown
---
title: "Thread about DeFi..."
author: "Author Name"
author_handle: "/author"
source_url: "https://x.com/author/status/123"
...
---

第一条推文的内容...

![图片](https://cdn.jsdelivr.net/gh/...)

---

### Tweet 2

第二条推文的内容...

---

### Tweet 3

第三条推文的内容...

---

## 评论区

> 这是博主回复的内容
> — **Author Name (博主)** 🔵

> 这是其他人的评论
> — *Commenter Name*

---

通过 Tweet to Obsidian 扩展保存于 2026/5/2 08:30:00
```

### 7.3 文件名规则

```
{推文标题前60字符（非法字符替换为下划线）}.md
```

---

## 八、依赖与通信

### 8.1 Obsidian 端

- 需要安装并启用插件：[Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api)
- 默认监听 `http://127.0.0.1:27123`
- 需要在插件设置中生成 API Key

### 8.2 PicGo 端

- [PicGo](https://github.com/Molunerfinn/PicGo) 桌面应用
- 需要开启 PicGo Server（默认端口 36677）
- 需要配置 GitHub 图床：
  - GitHub Token
  - 仓库名（如 `username/images`）
  - 分支名（如 `main`）
  - 存储路径
  - 自定义域名（留空，由 extension 自动转换为 jsDelivr CDN）

### 8.3 通信路径

```
Chrome Extension (Manifest V3)
  │
  ├── popup.js ←→ content.js
  │   chrome.tabs.sendMessage(tabId, { action: 'getTweetContext' })
  │   → content.js 从 Twitter DOM 提取推文数据并返回
  │
  ├── popup.js ←→ background.js (Service Worker)
  │   chrome.runtime.sendMessage({ action: 'saveToObsidian', ... })
  │   → background.js 执行 HTTP 请求到 Obsidian / PicGo
  │
  └── background.js → HTTP
      ├── GET/PUT http://127.0.0.1:27123/vault/...  (Obsidian REST API)
      ├── POST http://127.0.0.1:36677/upload         (PicGo)
      └── GET https://pbs.twimg.com/media/...        (Twitter CDN 图片)
```

---

## 九、亮点设计

1. **直接保存，无中间弹窗** — popup 即是编辑器，点击即保存
2. **去重基于 source_url** — 扫描 vault 目录比对 frontmatter，不依赖文件名
3. **图片双轨策略** — PicGo CDN 模式与 Vault 本地模式自由切换
4. **容错设计** — 图片上传失败不阻塞笔记保存，fallback 到 Twitter 原始链接，支持后续批量重传
5. **历史补救** — 扫描 vault 中所有旧笔记，找出失败图片并补录到重试队列
6. **jsDelivr CDN 自动转换** — PicGo 返回 GitHub raw URL 后自动转为 CDN 链接，无需用户手动配置域名
