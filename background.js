// background.js - Tweet to Obsidian (Markdown 保存版 + PicGo 图床版)
importScripts('constants.js', 'markdown.js');
console.log('Tweet to Obsidian background script loaded');

// ==================== 消息监听器 ====================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  debug('Background received message:', message.action);

  if (message.action === "saveToObsidian") {
    debug('Processing saveToObsidian request');

    saveToObsidian(message.tweet, message.apiKey, message.savePath, message.imagePath, message.picGoConfig, message.comments)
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
      message.picGoConfig,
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

  if (message.action === "checkPicGo") {
    checkPicGoHealth(message.picGoUrl)
      .then(reachable => sendResponse({ success: true, reachable: reachable }))
      .catch(() => sendResponse({ success: true, reachable: false }));
    return true;
  }

  if (message.action === "reuploadFailedImages") {
    reuploadFailedImages(message.apiKey, message.savePath, message.picGoConfig)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "getFailedImageCount") {
    getFailedImageCount()
      .then(count => sendResponse({ success: true, count: count }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "scanVaultForFailedImages") {
    scanVaultForFailedImages(message.apiKey, message.savePath)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(error => sendResponse({ success: false, error: error.message }));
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
    } catch (e) {}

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
      headers: { 'Authorization': `Bearer ${apiKey}` }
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

// ==================== PicGo 图床上传 ====================

/**
 * 检查 PicGo 服务是否可访问
 * 尝试多种方式：先 GET /，再尝试 POST /upload 拿错误响应（只要能连上就算通）
 */
async function checkPicGoHealth(picGoUrl) {
  const baseUrl = (picGoUrl || PICGO_API_BASE).replace(/\/$/, '');

  // 方式 1: GET 根路径
  try {
    const response = await fetch(baseUrl, { method: 'GET' });
    if (response.ok) {
      debug('PicGo health check: GET OK');
      return true;
    }
  } catch (e) {
    debug('PicGo GET check failed:', e.message);
  }

  // 方式 2: 尝试 POST /upload（不带文件，预期返回错误但能连通就说明服务在线）
  try {
    const uploadUrl = baseUrl + PICGO_UPLOAD_ENDPOINT;
    const response = await fetch(uploadUrl, { method: 'POST' });
    // PicGo 会对空请求返回错误响应，但只要不是网络错误就说明服务在运行
    debug('PicGo health check: POST responded with', response.status);
    return true;
  } catch (e) {
    debug('PicGo POST check failed:', e.message);
  }

  return false;
}

/**
 * 通过 PicGo 上传单张图片到 GitHub 图床
 * @param {Blob} imageBlob - 从 Twitter 下载的图片 blob
 * @param {string} imageUrl - Twitter 原始图片 URL（用于生成文件名）
 * @param {string} picGoUrl - PicGo 服务地址
 * @returns {Promise<{success: boolean, cdnUrl: string|null, error: string|null}>}
 */
async function uploadImageToPicGo(imageBlob, imageUrl, picGoUrl) {
  var baseUrl = picGoUrl || PICGO_API_BASE;
  var uploadUrl = baseUrl.replace(/\/$/, '') + PICGO_UPLOAD_ENDPOINT;

  console.log('📤 PicGo upload start, url:', uploadUrl);
  console.log('📤 Blob size:', imageBlob.size, 'bytes, type:', imageBlob.type);

  var extMatch = imageUrl.match(/\.(jpg|jpeg|png|gif|webp)/i);
  var ext = extMatch ? extMatch[1] : 'jpg';
  var filename = generateImageFilename(imageUrl, Date.now());
  var mimeType = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';

  // 方案 A: FormData + blob，不手动设 Content-Type（让浏览器自动生成 boundary）
  try {
    var formData = new FormData();
    formData.append('files', imageBlob, filename);

    console.log('📤 Trying FormData (field=image)...');
    var response = await fetch(uploadUrl, {
      method: 'POST',
      body: formData
      // 不设置 Content-Type，浏览器会自动加 multipart/form-data; boundary=...
    });
    console.log('📤 FormData response:', response.status, response.statusText);

    if (response.ok) {
      var result = await response.json();
      console.log('📤 FormData result:', JSON.stringify(result));
      if (result.success) {
        var uploadedUrl = Array.isArray(result.result) ? result.result[0] : result.result;
        if (uploadedUrl) {
          var cdnUrl = rawGitHubToJsdelivr(uploadedUrl);
          console.log('✅ PicGo uploaded (FormData):', uploadedUrl, '→', cdnUrl);
          return { success: true, cdnUrl: cdnUrl, error: null };
        }
      }
      console.log('📤 FormData: success=false or no result URL');
    }
    var errorBody = '';
    try { errorBody = await response.text(); } catch(e) {}
    console.log('📤 FormData error body:', errorBody.substring(0, 500));

  } catch (e) {
    console.log('📤 FormData exception:', e.message);
  }

  // 方案 B: base64 data URL → JSON（使用 files 字段名）
  try {
    var dataUrl = await blobToDataUrl(imageBlob);
    console.log('📤 Trying JSON (data URL, length=' + dataUrl.length + ')...');

    var response = await fetch(uploadUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: [dataUrl] })
    });
    console.log('📤 JSON response:', response.status, response.statusText);

    if (response.ok) {
      var result = await response.json();
      console.log('📤 JSON result:', JSON.stringify(result));
      if (result.success) {
        var uploadedUrl = Array.isArray(result.result) ? result.result[0] : result.result;
        if (uploadedUrl) {
          var cdnUrl = rawGitHubToJsdelivr(uploadedUrl);
          console.log('✅ PicGo uploaded (JSON):', uploadedUrl, '→', cdnUrl);
          return { success: true, cdnUrl: cdnUrl, error: null };
        }
      }
    }
  } catch (e) {
    console.log('📤 JSON exception:', e.message);
  }

  throw new Error('All PicGo upload methods failed (FormData, JSON). Check PicGo server logs.');
}

/**
 * 将 Blob 转换为 base64 data URL
 */
function blobToDataUrl(blob) {
  return new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onload = function() { resolve(reader.result); };
    reader.onerror = function() { reject(new Error('FileReader failed')); };
    reader.readAsDataURL(blob);
  });
}

// ==================== 图片处理（统一入口） ====================

/**
 * 处理单张图片：下载 → 上传到 PicGo（或 Obsidian vault）
 * 支持重试，失败后返回 Twitter 原始 URL 作为 fallback
 * @param {string} imageUrl - Twitter 图片 URL
 * @param {number} index - 图片在推文中的序号
 * @param {string} imagePath - vault 中图片存储路径（仅 vault 模式使用）
 * @param {string} apiKey - Obsidian API Key（仅 vault 模式使用）
 * @param {object|null} picGoConfig - { enabled: boolean, url: string }
 * @returns {Promise<{url: string, localFilename: string|null, fallback: boolean}>}
 */
async function processImage(imageUrl, index, imagePath, apiKey, picGoConfig) {
  var usePicGo = picGoConfig && picGoConfig.enabled;
  var picGoUrl = picGoConfig ? picGoConfig.url : null;
  var maxRetries = PICGO_MAX_RETRIES;
  var delay = function(ms) { return new Promise(function(r) { return setTimeout(r, ms); }); };

  for (var attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      debug('📸 Fetching image from Twitter:', imageUrl);

      var response = await fetch(imageUrl);
      if (!response.ok) throw new Error('Failed to fetch image: ' + response.statusText);
      var blob = await response.blob();

      if (usePicGo) {
        // PicGo 模式：上传到 GitHub 图床
        var picGoResult = await uploadImageToPicGo(blob, imageUrl, picGoUrl);
        return {
          url: imageUrl,
          localFilename: picGoResult.cdnUrl,
          fallback: false
        };
      } else {
        // Vault 模式：存入 Obsidian vault
        var filename = generateImageFilename(imageUrl, index);
        var downloadPath = sanitizeDownloadPath(imagePath ? imagePath + '/' + filename : filename);
        debug('📤 Uploading image to Obsidian vault:', downloadPath);
        await obsidianRestPut(downloadPath, blob, blob.type, apiKey);
        return {
          url: imageUrl,
          localFilename: filename,
          fallback: false
        };
      }

    } catch (error) {
      console.error('Image processing attempt ' + (attempt + 1) + ' failed:', error);

      if (attempt < maxRetries) {
        await delay(1000 << attempt); // 1s, 2s 指数退避
      }
    }
  }

  // 全部重试失败 → fallback 到 Twitter 原始 URL
  console.warn('All retries failed for image, using Twitter fallback URL:', imageUrl);
  return {
    url: imageUrl,
    localFilename: null,
    fallback: true
  };
}

/**
 * 处理所有图片，返回 URL → 路径（CDN URL 或 vault 相对路径）的映射
 * @param {Array} contentBlocks - 推文内容块
 * @param {string} imagePath - vault 图片路径
 * @param {string} notePath - 笔记路径
 * @param {string} apiKey - Obsidian API Key
 * @param {object|null} picGoConfig - PicGo 配置
 * @returns {Promise<{imageMap: object, failedImages: Array}>}
 */
async function downloadAllImages(contentBlocks, imagePath, notePath, apiKey, picGoConfig) {
  var imageMap = {};
  var failedImages = [];
  var usePicGo = picGoConfig && picGoConfig.enabled;

  if (!contentBlocks || contentBlocks.length === 0) {
    return { imageMap: imageMap, failedImages: failedImages };
  }

  var imageBlocks = contentBlocks.filter(function(b) { return b.type === 'image'; });

  for (var i = 0; i < imageBlocks.length; i++) {
    var block = imageBlocks[i];
    var result = await processImage(block.url, i, imagePath, apiKey, picGoConfig);

    if (result.localFilename) {
      // 成功获取了图片路径（CDN URL 或 vault 相对路径）
      if (usePicGo) {
        // PicGo 模式：localFilename 已经是完整的 CDN URL
        imageMap[block.url] = result.localFilename;
      } else {
        // Vault 模式：需要计算相对路径
        imageMap[block.url] = buildRelativeMediaPath(notePath, imagePath, result.localFilename);
      }
    } else {
      // Fallback：使用 Twitter 原始 URL
      imageMap[block.url] = block.url;
      failedImages.push({
        url: block.url,
        reason: usePicGo ? 'PicGo upload failed' : 'Vault upload failed'
      });
    }
  }

  if (failedImages.length > 0) {
    console.warn('⚠️ ' + failedImages.length + ' image(s) failed to upload, using Twitter fallback URLs');
    debug('Failed images:', failedImages);
  }

  return { imageMap: imageMap, failedImages: failedImages };
}

// ==================== 主要功能函数 ====================

/**
 * 保存单条推文到 Obsidian
 */
async function saveToObsidian(tweet, apiKey, savePath, imagePath, picGoConfig, comments) {
  comments = comments || [];
  debug('Starting saveToObsidian with content blocks:', tweet.contentBlocks ? tweet.contentBlocks.length : 0);
  debug('Save path:', savePath, 'Image path:', imagePath);
  if (picGoConfig && picGoConfig.enabled) {
    debug('PicGo mode enabled, url:', picGoConfig.url);
  }

  try {
    var notePath = sanitizeDownloadPath(savePath);
    var imageFolderPath = sanitizeDownloadPath(imagePath);

    // 1. 处理图片（PicGo 或 Vault 模式）
    var imageResult = { imageMap: {}, failedImages: [] };
    if (tweet.contentBlocks) {
      imageResult = await downloadAllImages(tweet.contentBlocks, imageFolderPath, notePath, apiKey, picGoConfig);
    }
    var imageMap = imageResult.imageMap;
    var failedImages = imageResult.failedImages;

    // 2. 生成 Markdown
    var frontmatter = buildFrontmatter(tweet, tweet.type || []);
    var tweetContent = buildTweetMarkdown(tweet, 0, imageMap);

    var fullContent = frontmatter + tweetContent;

    // 3. 添加评论区
    if (comments && comments.length > 0) {
      fullContent += buildCommentsMarkdown(comments, tweet.metadata ? tweet.metadata.authorHandle : null);
    }

    // 4. 添加页脚
    fullContent += buildFooter();

    // 5. 保存 .md 文件
    var filename = generateFilename(tweet);
    var downloadPath = sanitizeDownloadPath(savePath ? savePath + '/' + filename : filename);

    // 检查是否已存在
    var exists = await checkFileExists(downloadPath, apiKey);
    if (exists) {
      throw new Error('文件已存在: ' + filename + '，请重命名标题后重试');
    }

    console.log('📝 Saving markdown:', downloadPath);
    console.log('📊 Content stats:', {
      frontmatterLength: frontmatter.length,
      contentLength: tweetContent.length,
      totalLength: fullContent.length,
      imagesProcessed: Object.keys(imageMap).length,
      imageSource: picGoConfig && picGoConfig.enabled ? 'PicGo (CDN)' : 'Vault (local)',
      imagesFailed: failedImages.length
    });

    var saveResult = await saveContentAsFile(fullContent, downloadPath, filename, apiKey);

    // 记录 PicGo 上传失败的图片（供后续重新上传）
    if (failedImages.length > 0) {
      await recordFailedImages(downloadPath, savePath, failedImages);
    }

    return saveResult;

  } catch (error) {
    console.error("❌ Error saving to Obsidian:", error);
    throw error;
  }
}

/**
 * 保存完整 Thread 到 Obsidian
 */
async function saveThreadToObsidian(thread, title, types, apiKey, savePath, imagePath, picGoConfig, comments) {
  if (!thread || thread.length === 0) {
    throw new Error("No tweet data provided for thread");
  }

  var firstTweet = thread[0];
  comments = comments || [];

  debug('Starting saveThreadToObsidian: ' + thread.length + ' tweets');
  debug('Save path:', savePath, 'Image path:', imagePath);
  if (picGoConfig && picGoConfig.enabled) {
    debug('PicGo mode enabled, url:', picGoConfig.url);
  }

  try {
    var notePath = sanitizeDownloadPath(savePath);
    var imageFolderPath = sanitizeDownloadPath(imagePath);

    // 1. 处理所有推文中的图片
    var allImageMap = {};
    var allFailedImages = [];
    for (var t = 0; t < thread.length; t++) {
      var tweet = thread[t];
      if (tweet.contentBlocks) {
        var result = await downloadAllImages(tweet.contentBlocks, imageFolderPath, notePath, apiKey, picGoConfig);
        Object.assign(allImageMap, result.imageMap);
        allFailedImages = allFailedImages.concat(result.failedImages);
      }
    }

    // 2. 生成 Frontmatter
    var metaTweet = Object.assign({}, firstTweet);
    metaTweet.name = title || firstTweet.name;
    var frontmatter = buildFrontmatter(metaTweet, types || []);

    var fullContent = frontmatter;

    // 3. 循环生成每条推文的 Markdown
    for (var index = 0; index < thread.length; index++) {
      var tweetItem = thread[index];
      // 从第二条推文开始添加标题分隔
      if (index > 0) {
        fullContent += '\n---\n\n### Tweet ' + (index + 1) + '\n\n';
      }

      fullContent += buildTweetMarkdown(tweetItem, index, allImageMap);
    }

    // 4. 添加评论区
    if (comments && comments.length > 0) {
      fullContent += buildCommentsMarkdown(comments, firstTweet.metadata ? firstTweet.metadata.authorHandle : null);
    }

    // 5. 添加页脚
    fullContent += buildFooter();

    // 6. 保存文件
    var metaForName = Object.assign({}, firstTweet, { name: title || firstTweet.name });
    var filename = generateFilename(metaForName);
    var downloadPath = sanitizeDownloadPath(savePath ? savePath + '/' + filename : filename);

    // 检查是否已存在
    var exists = await checkFileExists(downloadPath, apiKey);
    if (exists) {
      throw new Error('文件已存在: ' + filename + '，请重命名标题后重试');
    }

    console.log('📝 Saving thread markdown:', downloadPath);
    console.log('📊 Content stats:', {
      tweetsCount: thread.length,
      totalLength: fullContent.length,
      imagesProcessed: Object.keys(allImageMap).length,
      imageSource: picGoConfig && picGoConfig.enabled ? 'PicGo (CDN)' : 'Vault (local)',
      imagesFailed: allFailedImages.length
    });

    var saveResult = await saveContentAsFile(fullContent, downloadPath, filename, apiKey);

    // 记录 PicGo 上传失败的图片（供后续重新上传）
    if (allFailedImages.length > 0) {
      await recordFailedImages(downloadPath, savePath, allFailedImages);
    }

    return saveResult;

  } catch (error) {
    console.error("❌ Error saving thread to Obsidian:", error);
    throw error;
  }
}

// ==================== 失败图片记录与重新上传 ====================

/**
 * 记录 PicGo 上传失败的图片，存储到 chrome.storage.local
 * @param {string} filePath - vault 中的笔记路径
 * @param {string} vaultPath - 用户配置的保存目录
 * @param {Array} failedImages - [{ url: string, reason: string }]
 */
async function recordFailedImages(filePath, vaultPath, failedImages) {
  var data = await chrome.storage.local.get(['failedImageFiles']);
  var failedFiles = data.failedImageFiles || [];

  // 去重：同一文件只保留最新记录
  failedFiles = failedFiles.filter(function(f) { return f.filePath !== filePath; });

  failedFiles.push({
    filePath: filePath,
    vaultPath: vaultPath,
    originalUrls: failedImages.map(function(img) { return img.url; }),
    savedAt: new Date().toISOString()
  });

  // 只保留最近 50 条
  if (failedFiles.length > 50) {
    failedFiles = failedFiles.slice(-50);
  }

  await chrome.storage.local.set({ failedImageFiles: failedFiles });
  console.log('📝 Recorded ' + failedImages.length + ' failed image(s) for re-upload: ' + filePath);
}

/**
 * 获取待重新上传的失败图片数量
 */
async function getFailedImageCount() {
  var data = await chrome.storage.local.get(['failedImageFiles']);
  var failedFiles = data.failedImageFiles || [];
  var totalImages = 0;
  failedFiles.forEach(function(f) { totalImages += f.originalUrls.length; });
  return { files: failedFiles.length, images: totalImages };
}

/**
 * 重新上传之前失败的图片
 * 1. 从 chrome.storage 读取失败记录
 * 2. 逐文件处理：下载 Twitter 图片 → 上传 PicGo → 替换笔记中的链接 → 保存回 vault
 * @returns {Promise<{processed: number, success: number, failed: number}>}
 */
async function reuploadFailedImages(apiKey, savePath, picGoConfig) {
  var data = await chrome.storage.local.get(['failedImageFiles']);
  var failedFiles = data.failedImageFiles || [];

  if (failedFiles.length === 0) {
    return { processed: 0, success: 0, failed: 0, message: 'No failed images to re-upload.' };
  }

  if (!picGoConfig || !picGoConfig.enabled) {
    throw new Error('PicGo not enabled. Please enable PicGo in settings first.');
  }

  console.log('🔄 Starting re-upload of failed images: ' + failedFiles.length + ' file(s)');
  var totalSuccess = 0;
  var totalFailed = 0;
  var remainingFiles = [];

  for (var f = 0; f < failedFiles.length; f++) {
    var record = failedFiles[f];
    console.log('📄 Processing: ' + record.filePath);

    try {
      // 1. 读取 vault 中的笔记内容
      var fileUrl = OBSIDIAN_API_BASE + '/vault/' + record.filePath.replace(/^\/+/, '');
      var response = await fetch(fileUrl, {
        headers: { 'Authorization': 'Bearer ' + apiKey }
      });

      if (!response.ok) {
        console.warn('Cannot read file (may have been moved/deleted): ' + record.filePath);
        continue; // 跳过不存在的文件，不保留记录
      }

      var content = await response.text();
      var updatedContent = content;
      var fileSuccess = 0;
      var fileFailed = 0;

      // 2. 逐个处理失败图片
      var stillFailedUrls = [];
      for (var i = 0; i < record.originalUrls.length; i++) {
        var twitterUrl = record.originalUrls[i];

        try {
          // 下载图片
          var imgResponse = await fetch(twitterUrl);
          if (!imgResponse.ok) throw new Error('Twitter fetch failed: ' + imgResponse.status);
          var blob = await imgResponse.blob();

          // 上传到 PicGo
          var picGoUrl = picGoConfig.url || PICGO_API_BASE;
          var uploadResult = await uploadImageToPicGo(blob, twitterUrl, picGoUrl);
          var cdnUrl = uploadResult.cdnUrl;

          // 替换笔记内容：![](twitterUrl)\n*⚠️...* → ![](cdnUrl)
          var oldPattern = '![](' + twitterUrl + ')\n*⚠️ 图片上传失败，使用 Twitter 原始链接*';
          if (updatedContent.indexOf(oldPattern) !== -1) {
            updatedContent = updatedContent.split(oldPattern).join('![](' + cdnUrl + ')');
          } else {
            // 尝试更宽松的匹配
            var escapedUrl = twitterUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            var regex = new RegExp('!\\[\\]\\(' + escapedUrl + '\\)\\n\\*⚠️[^*]+\\*', 'g');
            updatedContent = updatedContent.replace(regex, '![](' + cdnUrl + ')');
          }

          fileSuccess++;
          totalSuccess++;
          console.log('  ✅ Re-uploaded: ' + twitterUrl.substring(0, 60) + '... → ' + cdnUrl);

        } catch (imgError) {
          console.error('  ❌ Failed to re-upload: ' + twitterUrl, imgError);
          stillFailedUrls.push(twitterUrl);
          fileFailed++;
          totalFailed++;
        }
      }

      // 3. 如果内容有变化，保存回 vault
      if (updatedContent !== content) {
        await obsidianRestPut(record.filePath, updatedContent, 'text/markdown;charset=utf-8', apiKey);
        console.log('  💾 Updated file: ' + record.filePath);
      }

      // 4. 仅保留本次仍失败的 URL（下次重试时不会重复处理已成功的）
      if (stillFailedUrls.length > 0) {
        remainingFiles.push({
          filePath: record.filePath,
          vaultPath: record.vaultPath,
          originalUrls: stillFailedUrls,
          savedAt: record.savedAt
        });
      }

    } catch (fileError) {
      console.error('Error processing file ' + record.filePath + ':', fileError);
      remainingFiles.push(record); // 保留记录供下次重试
    }
  }

  // 更新存储
  await chrome.storage.local.set({ failedImageFiles: remainingFiles });
  console.log('✅ Re-upload complete: ' + totalSuccess + ' success, ' + totalFailed + ' failed, ' + remainingFiles.length + ' files remaining');

  return {
    processed: failedFiles.length,
    success: totalSuccess,
    failed: totalFailed,
    remaining: remainingFiles.length,
    message: totalSuccess + ' image(s) re-uploaded successfully.'
      + (totalFailed > 0 ? ' ' + totalFailed + ' still failed.' : '')
      + (remainingFiles.length > 0 ? ' ' + remainingFiles.length + ' file(s) have remaining issues.' : '')
  };
}

/**
 * 扫描 vault 保存目录，找出所有包含「⚠️ 图片上传失败」标记的旧笔记
 * 将其中的 Twitter 图片 URL 提取出来，补录到 failedImageFiles
 * 用于在 PicGo 连通后补录历史遗留的失败图片
 */
async function scanVaultForFailedImages(apiKey, savePath) {
  var cleanPath = sanitizeDownloadPath(savePath);
  if (!cleanPath) {
    throw new Error('Save path is empty. Please configure it first.');
  }

  console.log('🔍 Scanning vault directory: ' + cleanPath);

  // 1. 列出目录中的文件
  var listUrl = OBSIDIAN_API_BASE + '/vault/' + cleanPath;
  var listResponse = await fetch(listUrl, {
    headers: { 'Authorization': 'Bearer ' + apiKey }
  });

  if (!listResponse.ok) {
    throw new Error('Cannot list directory: ' + cleanPath + ' (HTTP ' + listResponse.status + '). Make sure the path exists in your vault.');
  }

  var contentType = listResponse.headers.get('content-type') || '';
  var files = [];

  if (contentType.includes('application/json')) {
    // REST API 返回 JSON 数组
    var json = await listResponse.json();
    if (Array.isArray(json)) {
      files = json;
    } else if (json.files) {
      files = json.files;
    } else {
      throw new Error('Unexpected directory listing format. Expected a JSON array of filenames.');
    }
  } else {
    throw new Error('Directory listing returned non-JSON content. Your Obsidian REST API plugin may not support directory listing.');
  }

  // 过滤 .md 文件
  var mdFiles = files.filter(function(f) {
    var name = typeof f === 'string' ? f : (f.name || f.path || '');
    return name.endsWith('.md');
  }).map(function(f) {
    return typeof f === 'string' ? f : (f.name || f.path || '');
  });

  if (mdFiles.length === 0) {
    return { scanned: 0, found: 0, message: 'No .md files found in: ' + cleanPath };
  }

  console.log('📂 Found ' + mdFiles.length + ' .md file(s) in directory');

  // 2. 逐个读取 .md 文件，检查是否包含失败标记
  var newRecords = [];
  var scannedCount = 0;

  for (var i = 0; i < mdFiles.length; i++) {
    var fileName = mdFiles[i];
    var filePath = cleanPath + '/' + fileName;
    scannedCount++;

    try {
      var fileUrl = OBSIDIAN_API_BASE + '/vault/' + filePath;
      var fileResponse = await fetch(fileUrl, {
        headers: { 'Authorization': 'Bearer ' + apiKey }
      });

      if (!fileResponse.ok) {
        console.warn('  ⚠️ Cannot read: ' + filePath);
        continue;
      }

      var content = await fileResponse.text();

      // 检查是否包含失败标记
      if (content.indexOf('⚠️ 图片上传失败') === -1) {
        continue;
      }

      // 3. 提取 Twitter 图片 URL
      // 模式: ![](https://pbs.twimg.com/media/xxx?format=jpg&name=large)
      //        *⚠️ 图片上传失败，使用 Twitter 原始链接*
      var twitterUrls = [];
      var regex = /!\[\]\((https?:\/\/pbs\.twimg\.com\/media\/[^)]+)\)\n\*⚠️ 图片上传失败/g;
      var match;
      while ((match = regex.exec(content)) !== null) {
        twitterUrls.push(match[1]);
      }

      if (twitterUrls.length > 0) {
        newRecords.push({
          filePath: filePath,
          vaultPath: '',
          originalUrls: twitterUrls,
          savedAt: new Date().toISOString()
        });
        console.log('  📝 Found ' + twitterUrls.length + ' failed image(s) in: ' + filePath);
      }

    } catch (fileError) {
      console.warn('  ❌ Error reading: ' + filePath, fileError);
    }
  }

  // 4. 合并到现有记录（去重：同一文件用扫描结果覆盖）
  if (newRecords.length > 0) {
    var data = await chrome.storage.local.get(['failedImageFiles']);
    var existingFiles = data.failedImageFiles || [];

    var newPaths = newRecords.map(function(r) { return r.filePath; });
    existingFiles = existingFiles.filter(function(f) {
      return newPaths.indexOf(f.filePath) === -1;
    });

    var merged = existingFiles.concat(newRecords);
    if (merged.length > 50) {
      merged = merged.slice(-50);
    }

    await chrome.storage.local.set({ failedImageFiles: merged });
  }

  var totalFoundImages = newRecords.reduce(function(sum, r) { return sum + r.originalUrls.length; }, 0);
  console.log('✅ Scan complete: ' + scannedCount + ' files scanned, ' + newRecords.length + ' files with failed images, ' + totalFoundImages + ' total images');

  return {
    scanned: scannedCount,
    found: newRecords.length,
    images: totalFoundImages,
    message: 'Scanned ' + scannedCount + ' note(s). Found ' + newRecords.length + ' file(s) with ' + totalFoundImages + ' failed image(s).'
  };
}
