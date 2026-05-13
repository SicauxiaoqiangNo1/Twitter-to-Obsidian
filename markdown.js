// markdown.js - Pure utility and markdown generation functions
// No Chrome API dependencies. Loaded via importScripts.

// ==================== 路径工具函数 ====================

function sanitizeDownloadPath(path) {
  if (!path) return '';
  return path
    .replace(/\\/g, '/')
    .replace(/\.\./g, '')
    .replace(/[:*?"<>|]/g, '')
    .replace(/\/+/g, '/')
    .replace(/^\//, '')
    .replace(/\/$/, '')
    .trim();
}

function splitVaultPath(path) {
  const sanitized = sanitizeDownloadPath(path);
  return sanitized ? sanitized.split('/') : [];
}

function getRelativeVaultPath(fromPath, toPath) {
  const fromSegments = splitVaultPath(fromPath);
  const toSegments = splitVaultPath(toPath);

  if (toSegments.length === 0) {
    return '';
  }

  if (fromSegments.length === 0) {
    return toSegments.join('/');
  }

  let sharedIndex = 0;
  while (
    sharedIndex < fromSegments.length &&
    sharedIndex < toSegments.length &&
    fromSegments[sharedIndex] === toSegments[sharedIndex]
  ) {
    sharedIndex++;
  }

  const upwardMoves = fromSegments.length - sharedIndex;
  const relativeSegments = [
    ...Array(upwardMoves).fill('..'),
    ...toSegments.slice(sharedIndex)
  ];

  return relativeSegments.join('/');
}

function buildRelativeMediaPath(notePath, mediaPath, filename) {
  const relativeDir = getRelativeVaultPath(notePath, mediaPath);
  if (!relativeDir || relativeDir === '.') {
    return filename;
  }

  return `${relativeDir}/${filename}`;
}

// ==================== 文件名工具函数 ====================

function sanitizeFilename(name) {
  if (!name) return FALLBACK_FILENAME;
  return name
    .replace(/[​-‍﻿ ]/g, '')
    .replace(/[^\w一-鿿㐀-䶿\s\-_.]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[.\-_]+|[.\-_]+$/g, '')
    .trim()
    .substring(0, MAX_FILENAME_LENGTH)
    || FALLBACK_FILENAME;
}

function extractStatusId(url) {
  const match = url?.match(/\/status\/(\d+)/);
  return match ? match[1] : Date.now().toString();
}

function generateFilename(tweet) {
  const statusId = extractStatusId(tweet.url);
  const titlePart = sanitizeFilename(tweet.name || tweet.fullContent?.substring(0, 30) || FALLBACK_FILENAME);
  // 使用 status ID 保证文件名唯一，避免不同推文因标题相似而覆盖
  return `${titlePart}_${statusId}.md`;
}

function generateImageFilename(imageUrl, index) {
  const statusMatch = imageUrl.match(/media\/([^?/]+)/);
  if (statusMatch) {
    const filename = statusMatch[1];
    const ext = filename.match(/\.(jpg|jpeg|png|gif|webp|avif)$/i) ? '' :
                (imageUrl.includes('.png') ? '.png' : '.jpg');
    return filename + ext;
  }
  const ext = imageUrl.includes('.png') ? '.png' : 'jpg';
  return `tweet_img_${Date.now()}_${index}.${ext}`;
}

// ==================== Markdown 生成函数 ====================

/**
 * 转义 YAML 字符串值中的特殊字符
 * 只处理会破坏 YAML 结构的字符，不改动内容语义
 */
function escapeYamlString(str) {
  if (!str) return '';
  return str
    .replace(/\\/g, '\\\\')   // 反斜杠 → 双反斜杠
    .replace(/"/g, '\\"')      // 双引号 → 转义引号
    .replace(/\n/g, ' ')       // 换行 → 空格
    .replace(/\r/g, '')        // 回车 → 删除
    .trim();
}

function buildFrontmatter(tweet, types = []) {
  const lines = ['---'];

  lines.push(`title: "${escapeYamlString(tweet.name || 'Tweet')}"`);
  lines.push(`author: "${escapeYamlString(tweet.sender || 'Unknown')}"`);

  if (tweet.metadata?.authorHandle) {
    lines.push(`author_handle: "${escapeYamlString(tweet.metadata.authorHandle)}"`);
  }

  // URL 单独处理：只清理换行和引号，保留 URL 结构
  var cleanUrl = (tweet.url || '').replace(/[\n\r"]/g, '').trim();
  lines.push(`source_url: "${cleanUrl}"`);
  lines.push(`post_date: ${tweet.postDate || new Date().toISOString()}`);
  lines.push(`save_date: ${new Date().toISOString()}`);

  const tags = ['tweet', ...types];
  lines.push(`tags: [${tags.map(t => `"${escapeYamlString(t)}"`).join(', ')}]`);

  lines.push('---');
  lines.push('');

  return lines.join('\n');
}

function richTextToMarkdown(richTextArray) {
  if (!richTextArray || richTextArray.length === 0) return '';

  let result = '';
  richTextArray.forEach(item => {
    let text = item.text || '';

    if (item.annotations?.bold) {
      text = `**${text}**`;
    }
    if (item.annotations?.italic) {
      text = `*${text}*`;
    }

    if (item.link?.url) {
      text = `[${text}](${item.link.url})`;
    }

    result += text;
  });

  return result;
}

function buildTweetMarkdown(tweet, tweetIndex = 0, imageMap = {}) {
  let markdown = '';

  if (tweet.contentBlocks && tweet.contentBlocks.length > 0) {
    tweet.contentBlocks.forEach(block => {
      if (block.type === 'text') {
        // 标题级别前缀（长文章使用）
        const headingPrefix = block.headingLevel ? '#'.repeat(block.headingLevel) + ' ' : '';
        if (block.richText && block.richText.length > 0) {
          markdown += headingPrefix + richTextToMarkdown(block.richText);
          markdown += '\n\n';
        } else if (block.content) {
          markdown += headingPrefix + block.content + '\n\n';
        }
      } else if (block.type === 'image') {
        const localPath = imageMap[block.url];
        if (localPath) {
          const isFallback = localPath === block.url;
          if (isFallback) {
            markdown += `![](${localPath})\n`;
            markdown += `*⚠️ 图片上传失败，使用 Twitter 原始链接*\n\n`;
          } else {
            markdown += `![](${localPath})\n\n`;
          }
        } else {
          markdown += `![](${block.url})\n\n`;
        }
      } else if (block.type === 'video') {
        markdown += `📹 [查看视频](${block.url})\n\n`;
      } else if (block.type === 'quoted_tweet') {
        var quoteAuthor = block.author ? ' @' + block.author : '';
        markdown += `\n🔁 引用推文${quoteAuthor}`;
        if (block.text) {
          // 有内容预览：显示摘要 + 链接
          var preview = block.text.length > 100 ? block.text.substring(0, 100) + '...' : block.text;
          markdown += `\n> ${preview}\n`;
        }
        markdown += `[查看原文](${block.url})\n\n`;
      }
    });
  } else if (tweet.fullContent) {
    markdown += tweet.fullContent + '\n\n';
  }

  if (tweet.metadata?.authorHandle) {
    markdown += `\n**作者**: ${tweet.sender} (${tweet.metadata.authorHandle})`;
    if (tweet.metadata.authorUrl) {
      markdown += ` | [个人主页](${tweet.metadata.authorUrl})`;
    }
    markdown += '\n';
  }

  if (tweet.metadata?.metrics) {
    const m = tweet.metadata.metrics;
    markdown += `❤️ ${m.likes} | 🔄 ${m.retweets} | 💬 ${m.replies}\n`;
  }

  return markdown;
}

function buildCommentsMarkdown(items, mainAuthorHandle) {
  if (!items || items.length === 0) return '';

  let markdown = '\n---\n\n## 评论区\n\n';

  items.forEach((item, i) => {
    const isChain = Array.isArray(item);
    const tweetsToProcess = isChain ? item : [item];

    tweetsToProcess.forEach(tweet => {
      if (!tweet) return;
      const isMainAuthor = tweet.metadata?.authorHandle === mainAuthorHandle;

      if (tweet.fullContent) {
        const lines = tweet.fullContent.split('\n').map(line => `> ${line}`).join('\n');
        markdown += lines + '\n';
      }

      if (isMainAuthor) {
        markdown += `> — **${tweet.sender} (博主)** 🔵\n\n`;
      } else {
        markdown += `> — *${tweet.sender}*\n\n`;
      }
    });

    if (i < items.length - 1) {
      markdown += '---\n\n';
    }
  });

  return markdown;
}

function buildFooter() {
  return `\n---\n\n*通过 Tweet to Obsidian 扩展保存于 ${new Date().toLocaleString('zh-CN')}*\n`;
}
