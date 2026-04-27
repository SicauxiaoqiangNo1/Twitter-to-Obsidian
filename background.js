// background.js - Tweet to Obsidian (Markdown 保存版)
importScripts('constants.js', 'markdown.js');
console.log('Tweet to Obsidian background script loaded');

// ==================== 消息监听器 ====================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  debug('Background received message:', message.action);
  
  if (message.action === "saveToObsidian") {
    debug('Processing saveToObsidian request');
    
    saveToObsidian(message.tweet, message.apiKey, message.savePath, message.imagePath, message.comments)
      .then(result => {
        debug('Save successful, sending response');
        sendResponse({ success: true, data: result });
      })
      .catch(error => {
        console.error('Save failed:', error);
        sendResponse({ success: false, error: error.message });
      });
    
    return true;
  }
  
  if (message.action === "saveThreadToObsidian") {
    debug(`Processing saveThreadToObsidian for ${message.thread.length} tweets`);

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
        debug('Thread save successful, sending response');
        sendResponse({ success: true, data: result });
      })
      .catch(error => {
        console.error('Thread save failed:', error);
        sendResponse({ success: false, error: error.message });
      });

    return true;
  }

  if (message.action === "checkObsidian") {
    checkObsidianHealth(message.apiKey)
      .then(reachable => sendResponse({ success: true, reachable: reachable }))
      .catch(() => sendResponse({ success: true, reachable: false }));
    return true;
  }
});

// ==================== 扩展安装事件 ====================
chrome.runtime.onInstalled.addListener(() => {
  console.log('Tweet to Obsidian extension installed');
});

// ==================== Obsidian API 函数 ====================

/**
 * 封装向 Obsidian Local REST API 的请求
 */
async function obsidianRestPut(path, content, contentType, apiKey) {
  // 默认尝试使用 Local REST API 的非安全(HTTP)端口 27123
  // 需在 Obsidian 插件设置中开启 "Enable Non-Crypto (HTTP) Server"
  const url = `${OBSIDIAN_API_BASE}/vault/${path.replace(/^\/+/, '')}`;
  debug(`📡 PUT request to Obsidian: ${url}`);
  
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

async function checkObsidianHealth(apiKey) {
  try {
    const response = await fetch(`${OBSIDIAN_API_BASE}/`, {
      headers: { 'Authorization': `Bearer ${apiKey}` }
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function checkFileExists(path, apiKey) {
  const url = `${OBSIDIAN_API_BASE}/vault/${path.replace(/^\/+/, '')}`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey}`
      }
    });
    return response.ok;
  } catch (e) {
    return false;
  }
}

/**
 * 将文本内容保存为 Markdown
 */
async function saveContentAsFile(content, downloadPath, filename, apiKey) {
  await obsidianRestPut(downloadPath, content, 'text/markdown;charset=utf-8', apiKey);
  console.log(`✅ Markdown saved to vault: ${downloadPath}`);
  return { filePath: downloadPath, filename: filename };
}

// ==================== 图片下载 ====================

/**
 * 下载单张图片并通过 API 存入 Obsidian
 * @returns {Promise<{url: string, localFilename: string}>}
 */
async function downloadImage(imageUrl, index, imagePath, apiKey, maxRetries = 2) {
  const delay = ms => new Promise(r => setTimeout(r, ms));
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const filename = generateImageFilename(imageUrl, index);
      const downloadPath = sanitizeDownloadPath(imagePath ? `${imagePath}/${filename}` : filename);
      debug('📸 Fetching image:', imageUrl);

      const response = await fetch(imageUrl);
      if (!response.ok) throw new Error(`Failed to fetch image: ${response.statusText}`);
      const blob = await response.blob();

      debug(`📤 Uploading image to Obsidian vault: ${downloadPath}`);
      await obsidianRestPut(downloadPath, blob, blob.type, apiKey);

      return { url: imageUrl, localFilename: filename };
    } catch (error) {
      if (attempt === maxRetries) {
        console.error('Image download/upload failed after ' + (maxRetries + 1) + ' attempts:', error);
        return { url: imageUrl, localFilename: null };
      }
      await delay(1000 << attempt); // 1s, 2s exponential backoff
    }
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
  debug('Starting saveToObsidian with content blocks:', tweet.contentBlocks?.length);
  debug('Save path:', savePath, 'Image path:', imagePath);
  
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
    
    // 检查是否已存在
    const exists = await checkFileExists(downloadPath, apiKey);
    if (exists) {
      throw new Error(`文件已存在: ${filename}，请重命名标题后重试`);
    }
    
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
  
  debug(`Starting saveThreadToObsidian: ${thread.length} tweets`);
  debug('Save path:', savePath, 'Image path:', imagePath);
  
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
    
    // 检查是否已存在
    const exists = await checkFileExists(downloadPath, apiKey);
    if (exists) {
      throw new Error(`文件已存在: ${filename}，请重命名标题后重试`);
    }
    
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
