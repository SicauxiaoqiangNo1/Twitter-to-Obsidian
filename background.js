// background.js - Tweet to Obsidian (Markdown 保存版)
console.log('Tweet to Obsidian background script loaded');

// ==================== 消息监听器 ====================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('Background received message:', message.action);
  
  if (message.action === "saveToObsidian") {
    console.log('Processing saveToObsidian request');
    
    saveToObsidian(message.tweet, message.apiKey, message.savePath, message.imagePath, message.comments)
      .then(result => {
        console.log('Save successful, sending response');
        sendResponse({ success: true, data: result });
      })
      .catch(error => {
        console.error('Save failed:', error);
        sendResponse({ success: false, error: error.message });
      });
    
    return true;
  }
  
  if (message.action === "saveThreadToObsidian") {
    console.log(`Processing saveThreadToObsidian for ${message.thread.length} tweets`);
    
    saveThreadToObsidian(
      message.thread,
      message.title,
      message.types,
      message.apiKey,
      message.savePath,
      message.imagePath,
      message.comments
    )
      .then(result => {
        console.log('Thread save successful, sending response');
        sendResponse({ success: true, data: result });
      })
      .catch(error => {
        console.error('Thread save failed:', error);
        sendResponse({ success: false, error: error.message });
      });
      
    return true;
  }
});

// ==================== 扩展安装事件 ====================
chrome.runtime.onInstalled.addListener(() => {
  console.log('Tweet to Obsidian extension installed');
});

// ==================== 工具函数 ====================

/**
 * 清理下载路径，确保 Chrome Downloads API 接受
 */
function sanitizeDownloadPath(path) {
  if (!path) return '';
  return path
    .replace(/\\/g, '/')          // 反斜杠转正斜杠
    .replace(/\.\./g, '')         // 移除上级目录引用 (Chrome 禁止 back-references)
    .replace(/[:*?"<>|]/g, '')    // 移除 Windows 和 Chrome 非法的路径字符（去除冒号防止变成绝对路径）
    .replace(/\/+/g, '/')         // 合并多余斜杠
    .replace(/^\//, '')           // 移除开头斜杠
    .replace(/\/$/, '')           // 移除结尾斜杠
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

/**
 * 封装向 Obsidian Local REST API 的请求
 */
async function obsidianRestPut(path, content, contentType, apiKey) {
  // 默认尝试使用 Local REST API 的非安全(HTTP)端口 27123
  // 需在 Obsidian 插件设置中开启 "Enable Non-Crypto (HTTP) Server"
  const url = `http://127.0.0.1:27123/vault/${path.replace(/^\/+/, '')}`;
  console.log(`📡 PUT request to Obsidian: ${url}`);
  
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': contentType,
      'Accept': 'application/vnd.obsidian.draft+json'
    },
    body: content
  });

  if (!response.ok) {
    let errorMsg = response.statusText;
    try {
      const errorData = await response.json();
      errorMsg = errorData.message || errorData.error || errorMsg;
    } catch (e) {} // 忽略JSON解析错误
    
    if (response.status === 401) {
      throw new Error("Obsidian API Key 错误或未授权");
    } else if (response.status === 404) {
      throw new Error(`找不到路径: ${path}`);
    }
    
    throw new Error(`Obsidian API Error (${response.status}): ${errorMsg}`);
  }
  
  return true;
}

/**
 * 将文本内容保存为 Markdown
 */
async function saveContentAsFile(content, downloadPath, filename, apiKey) {
  await obsidianRestPut(downloadPath, content, 'text/markdown;charset=utf-8', apiKey);
  console.log(`✅ Markdown saved to vault: ${downloadPath}`);
  return { filePath: downloadPath, filename: filename };
}

/**
 * 清理文件名，只保留安全字符
 * Chrome Downloads API 对文件名要求严格
 */
function sanitizeFilename(name) {
  if (!name) return 'tweet';
  return name
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')           // 移除零宽字符
    .replace(/[^\w\u4e00-\u9fff\u3400-\u4dbf\s\-_.]/g, '')  // 只保留字母数字中文空格和 -_.
    .replace(/\s+/g, '_')                                    // 空格转下划线
    .replace(/_+/g, '_')                                     // 合并连续下划线
    .replace(/^[.\-_]+|[.\-_]+$/g, '')                       // 移除首尾 .-_
    .trim()
    .substring(0, 60)                                        // 限制长度
    || 'tweet';                                              // 如果为空则用默认值
}

/**
 * 从推文 URL 提取唯一的 status ID
 */
function extractStatusId(url) {
  const match = url?.match(/\/status\/(\d+)/);
  return match ? match[1] : Date.now().toString();
}

/**
 * 生成文件名
 * 格式: {作者}_{日期}_{标题}.md
 */
function generateFilename(tweet) {
  const author = sanitizeFilename(tweet.sender || 'Unknown');
  const date = tweet.postDate ? new Date(tweet.postDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  const titlePart = sanitizeFilename(tweet.name || tweet.fullContent?.substring(0, 20) || 'tweet');
  const statusId = extractStatusId(tweet.url);
  
  // 确保文件名不为空
  const filename = `${author}_${date}_${titlePart}_${statusId}`.substring(0, 120);
  
  console.log('📁 Generated filename:', filename, 'from:', {
    sender: tweet.sender,
    name: tweet.name,
    statusId: statusId
  });
  
  return `${filename}.md`;
}

/**
 * 生成图片文件名
 */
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
 * 生成 YAML frontmatter
 */
function buildFrontmatter(tweet, types = []) {
  const lines = ['---'];
  
  lines.push(`title: "${(tweet.name || 'Tweet').replace(/"/g, '\\"')}"`);
  lines.push(`author: "${(tweet.sender || 'Unknown').replace(/"/g, '\\"')}"`);
  
  if (tweet.metadata?.authorHandle) {
    lines.push(`author_handle: "${tweet.metadata.authorHandle}"`);
  }
  
  lines.push(`source_url: "${tweet.url || ''}"`);
  lines.push(`post_date: ${tweet.postDate || new Date().toISOString()}`);
  lines.push(`save_date: ${new Date().toISOString()}`);
  
  // 标签
  const tags = ['tweet', ...types];
  lines.push(`tags: [${tags.map(t => `"${t}"`).join(', ')}]`);
  
  lines.push('---');
  lines.push('');
  
  return lines.join('\n');
}

/**
 * 将富文本数组转为 Markdown 文本
 */
function richTextToMarkdown(richTextArray) {
  if (!richTextArray || richTextArray.length === 0) return '';
  
  let result = '';
  richTextArray.forEach(item => {
    let text = item.text || '';
    
    // 处理格式
    if (item.annotations?.bold) {
      text = `**${text}**`;
    }
    if (item.annotations?.italic) {
      text = `*${text}*`;
    }
    
    // 处理链接
    if (item.link?.url) {
      // 如果文本本身就是 URL 或者以 @ # 开头，直接用链接包裹
      text = `[${item.text}](${item.link.url})`;
    }
    
    result += text;
  });
  
  return result;
}

/**
 * 构建单条推文的 Markdown 内容
 * @param {Object} tweet - 推文数据
 * @param {number} tweetIndex - 推文索引（用于 Thread）
 * @param {Object} imageMap - URL → 本地路径的映射
 * @returns {string} Markdown 文本
 */
function buildTweetMarkdown(tweet, tweetIndex = 0, imageMap = {}) {
  let markdown = '';

  if (tweet.contentBlocks && tweet.contentBlocks.length > 0) {
    tweet.contentBlocks.forEach(block => {
      if (block.type === 'text') {
        if (block.richText && block.richText.length > 0) {
          markdown += richTextToMarkdown(block.richText);
          markdown += '\n\n';
        } else if (block.content) {
          markdown += block.content + '\n\n';
        }
      } else if (block.type === 'image') {
        // 使用本地图片路径（如果已下载）或远程 URL
        const localPath = imageMap[block.url];
        if (localPath) {
          markdown += `![](${localPath})\n\n`;
        } else {
          markdown += `![](${block.url})\n\n`;
        }
      } else if (block.type === 'video') {
        markdown += `📹 [查看视频](${block.url})\n\n`;
      } else if (block.type === 'quoted_tweet') {
        markdown += `> 🔁 **引用推文**: [查看原文](${block.url})\n\n`;
      }
    });
  } else if (tweet.fullContent) {
    markdown += tweet.fullContent + '\n\n';
  }

  // 添加作者和统计信息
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

/**
 * 构建评论区 Markdown
 */
function buildCommentsMarkdown(items, mainAuthorHandle) {
  if (!items || items.length === 0) return '';

  let markdown = '\n---\n\n## 评论区\n\n';

  items.forEach((item, i) => {
    const isChain = Array.isArray(item);
    const tweetsToProcess = isChain ? item : [item];

    tweetsToProcess.forEach(tweet => {
      if (!tweet) return;
      const isMainAuthor = tweet.metadata?.authorHandle === mainAuthorHandle;
      
      // 评论内容使用引用块
      if (tweet.fullContent) {
        const lines = tweet.fullContent.split('\n').map(line => `> ${line}`).join('\n');
        markdown += lines + '\n';
      }

      // 作者信息
      if (isMainAuthor) {
        markdown += `> — **${tweet.sender} (博主)** 🔵\n\n`;
      } else {
        markdown += `> — *${tweet.sender}*\n\n`;
      }
    });

    // 对话链之间的分隔
    if (i < items.length - 1) {
      markdown += '---\n\n';
    }
  });

  return markdown;
}

/**
 * 生成页脚
 */
function buildFooter() {
  return `\n---\n\n*通过 Tweet to Obsidian 扩展保存于 ${new Date().toLocaleString('zh-CN')}*\n`;
}

// ==================== 图片下载 ====================

/**
 * 下载单张图片并通过 API 存入 Obsidian
 * @returns {Promise<{url: string, localFilename: string}>}
 */
async function downloadImage(imageUrl, index, imagePath, apiKey) {
  try {
    const filename = generateImageFilename(imageUrl, index);
    const downloadPath = sanitizeDownloadPath(imagePath ? `${imagePath}/${filename}` : filename);
    
    console.log('📸 Fetching image:', imageUrl);
    
    // 从互联网获取图片并转为 blob
    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error(`Failed to fetch image: ${response.statusText}`);
    const blob = await response.blob();
    
    console.log(`📤 Uploading image to Obsidian vault: ${downloadPath}`);
    // 发送到 Obsidian
    await obsidianRestPut(downloadPath, blob, blob.type, apiKey);
    
    return { url: imageUrl, localFilename: filename };
  } catch (error) {
    console.error('Image download/upload error:', error);
    return { url: imageUrl, localFilename: null };
  }
}

/**
 * 下载所有图片，返回 URL → 本地相对路径的映射
 */
async function downloadAllImages(contentBlocks, imagePath, notePath, apiKey) {
  const imageMap = {};
  
  if (!contentBlocks || contentBlocks.length === 0) return imageMap;
  
  const imageBlocks = contentBlocks.filter(b => b.type === 'image');
  
  for (let i = 0; i < imageBlocks.length; i++) {
    const block = imageBlocks[i];
    const result = await downloadImage(block.url, i, imagePath, apiKey);
    
    if (result.localFilename) {
      imageMap[block.url] = buildRelativeMediaPath(notePath, imagePath, result.localFilename);
    }
  }
  
  return imageMap;
}

// ==================== 主要功能函数 ====================

/**
 * 保存单条推文到 Obsidian
 */
async function saveToObsidian(tweet, apiKey, savePath, imagePath, comments = []) {
  console.log('Starting saveToObsidian with content blocks:', tweet.contentBlocks?.length);
  console.log('Save path:', savePath, 'Image path:', imagePath);
  
  try {
    const notePath = sanitizeDownloadPath(savePath);
    const imageFolderPath = sanitizeDownloadPath(imagePath);
    
    let imageMap = {};
    if (tweet.contentBlocks) {
      imageMap = await downloadAllImages(tweet.contentBlocks, imageFolderPath, notePath, apiKey);
    }
    
    // 2. 生成 Markdown
    const frontmatter = buildFrontmatter(tweet, tweet.type || []);
    const tweetContent = buildTweetMarkdown(tweet, 0, imageMap);
    
    let fullContent = frontmatter + tweetContent;
    
    // 3. 添加评论区
    if (comments && comments.length > 0) {
      fullContent += buildCommentsMarkdown(comments, tweet.metadata?.authorHandle);
    }
    
    // 4. 添加页脚
    fullContent += buildFooter();
    
    // 5. 保存 .md 文件
    const filename = generateFilename(tweet);
    const downloadPath = sanitizeDownloadPath(savePath ? `${savePath}/${filename}` : filename);
    
    console.log('📝 Saving markdown:', downloadPath);
    console.log('📊 Content stats:', {
      frontmatterLength: frontmatter.length,
      contentLength: tweetContent.length,
      totalLength: fullContent.length,
      imagesDownloaded: Object.keys(imageMap).length,
    });
    
    return await saveContentAsFile(fullContent, downloadPath, filename, apiKey);
    
  } catch (error) {
    console.error("❌ Error saving to Obsidian:", error);
    throw error;
  }
}

/**
 * 保存完整 Thread 到 Obsidian
 */
async function saveThreadToObsidian(thread, title, types, apiKey, savePath, imagePath, comments = []) {
  if (!thread || thread.length === 0) {
    throw new Error("No tweet data provided for thread");
  }

  const firstTweet = thread[0];
  
  console.log(`Starting saveThreadToObsidian: ${thread.length} tweets`);
  console.log('Save path:', savePath, 'Image path:', imagePath);
  
  try {
    const notePath = sanitizeDownloadPath(savePath);
    const imageFolderPath = sanitizeDownloadPath(imagePath);
    
    // 1. 下载所有推文中的图片
    let allImageMap = {};
    for (const tweet of thread) {
      if (tweet.contentBlocks) {
        const tweetImageMap = await downloadAllImages(tweet.contentBlocks, imageFolderPath, notePath, apiKey);
        Object.assign(allImageMap, tweetImageMap);
      }
    }
    
    // 2. 生成 Frontmatter
    const metaTweet = { ...firstTweet };
    metaTweet.name = title || firstTweet.name;
    const frontmatter = buildFrontmatter(metaTweet, types || []);
    
    let fullContent = frontmatter;
    
    // 3. 循环生成每条推文的 Markdown
    for (const [index, tweet] of thread.entries()) {
      // 从第二条推文开始添加标题分隔
      if (index > 0) {
        fullContent += `\n---\n\n### Tweet ${index + 1}\n\n`;
      }
      
      fullContent += buildTweetMarkdown(tweet, index, allImageMap);
    }
    
    // 4. 添加评论区
    if (comments && comments.length > 0) {
      fullContent += buildCommentsMarkdown(comments, firstTweet.metadata?.authorHandle);
    }
    
    // 5. 添加页脚
    fullContent += buildFooter();
    
    // 6. 保存文件
    const metaForName = { ...firstTweet, name: title || firstTweet.name };
    const filename = generateFilename(metaForName);
    const downloadPath = sanitizeDownloadPath(savePath ? `${savePath}/${filename}` : filename);
    
    console.log(`📝 Saving thread markdown: ${downloadPath}`);
    console.log('📊 Content stats:', {
      tweetsCount: thread.length,
      totalLength: fullContent.length,
      imagesDownloaded: Object.keys(allImageMap).length,
    });
    
    return await saveContentAsFile(fullContent, downloadPath, filename, apiKey);
    
  } catch (error) {
    console.error("❌ Error saving thread to Obsidian:", error);
    throw error;
  }
}
