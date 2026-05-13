// background.js - Tweet to Obsidian (Markdown 保存版 + PicGo 图床版)
importScripts('constants.js', 'markdown.js');
console.log('Tweet to Obsidian background script loaded');

// ==================== Content Script 复活机制 ====================

/**
 * 检测 tab 中的 content script 是否存活，不响应时自动重新注入
 */
async function reviveContentScriptInTab(tab) {
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { action: "ping" });
    if (response?.status !== 'pong') {
      throw new Error("Invalid pong response");
    }
  } catch (e) {
    debug('Content script in tab ' + tab.id + ' is not responding, injecting...');
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js'],
      });
      debug('Successfully injected content script into tab ' + tab.id);
    } catch (injectionError) {
      console.error('Failed to inject script into tab ' + tab.id + ':', injectionError);
    }
  }
}

async function reviveAllContentScripts() {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://twitter.com/*", "https://x.com/*"] });
    for (const tab of tabs) {
      setTimeout(() => reviveContentScriptInTab(tab), 100);
    }
  } catch (e) {
    console.error("Error reviving content scripts:", e);
  }
}

// Service worker 启动时复活所有 Twitter tab 的 content script
reviveAllContentScripts();

// ==================== 消息监听器 ====================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  debug('Background received message:', message.action);

  if (message.action === "saveToObsidian") {
    debug('Processing saveToObsidian request');

    saveToObsidian(message.tweet, message.apiKey, message.savePath, message.imagePath, message.picGoConfig, message.comments)
      .then(result => {
        debug('Save successful, sending response');
        sendProgressToAll('saveComplete', { success: true, filePath: result.filePath });
        sendResponse({ success: true, data: result });
      })
      .catch(error => {
        console.error('Save failed:', error);
        sendProgressToAll('saveComplete', { success: false, error: error.message });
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
        sendProgressToAll('saveComplete', { success: true, filePath: result.filePath });
        sendResponse({ success: true, data: result });
      })
      .catch(error => {
        console.error('Thread save failed:', error);
        sendProgressToAll('saveComplete', { success: false, error: error.message });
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

  if (message.action === "batchSaveSingleTweet") {
    handleBatchSaveSingle(message.tweet, message.savePath, message.options)
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  // content script 收集完 URL 后，发给 background 逐条在前台 tab 中导航提取
  if (message.action === "startBatchExtract") {
    processBatchExtract(message.tweetUrls, message.savePath, message.options, sender.tab ? sender.tab.id : null);
    sendResponse({ success: true });
    return false;
  }

  // 批量停止
  if (message.action === "stopBatchExtract") {
    _batchExtract.running = false;
    sendResponse({ success: true });
    return false;
  }

  // Forward batch progress from content script to popup
  if (message.action === "batchProgress") {
    // Broadcast to all extension pages (popup), ignore if popup is closed
    try { chrome.runtime.sendMessage(message).catch(function() {}); } catch(e) {}
    // 批量完成或停止时清理去重缓存
    if (message.data && (message.data.status === 'done' || message.data.status === 'stopped')) {
      clearUrlIndex();
    }
    return false;
  }
});

// ==================== 扩展安装事件 ====================
chrome.runtime.onInstalled.addListener(() => {
  console.log('Tweet to Obsidian extension installed');
});

// ==================== 统一 URL 索引（去重 + 查找） ====================

// URL → filePath 映射缓存，避免每次逐文件读取
var _urlIndex = null;       // Map<string, string>: source_url → vault filePath
var _urlIndexCachePath = null; // 当前缓存对应的 savePath

/**
 * 确保 URL 索引已加载。首次调用时扫描目录下所有 .md 文件的 frontmatter，
 * 提取 source_url 建立索引。后续调用直接使用缓存。
 */
async function ensureUrlIndex(savePath, apiKey) {
  if (_urlIndex && _urlIndexCachePath === savePath) return;
  _urlIndex = new Map();
  _urlIndexCachePath = savePath;

  var cleanPath = sanitizeDownloadPath(savePath);
  if (!cleanPath) return;

  try {
    var listUrl = `${OBSIDIAN_API_BASE}/vault/${cleanPath}`;
    var listResp = await fetch(listUrl, {
      headers: { 'Authorization': `Bearer ${apiKey}` }
    });
    if (!listResp.ok) return;

    var json = await listResp.json();
    var files = Array.isArray(json) ? json : (json.files || []);
    var mdFiles = files
      .filter(function(f) {
        var name = typeof f === 'string' ? f : (f.name || f.path || '');
        return name.endsWith('.md');
      })
      .map(function(f) { return typeof f === 'string' ? f : (f.name || f.path || ''); });

    debug('URL index: scanning ' + mdFiles.length + ' files');

    // 并行读取所有文件，提取 source_url（限制并发避免过载）
    var BATCH_SIZE = 10;
    for (var i = 0; i < mdFiles.length; i += BATCH_SIZE) {
      var batch = mdFiles.slice(i, i + BATCH_SIZE);
      var promises = batch.map(async function(fileName) {
        var filePath = cleanPath + '/' + fileName;
        try {
          var resp = await fetch(`${OBSIDIAN_API_BASE}/vault/${filePath}`, {
            headers: { 'Authorization': `Bearer ${apiKey}` }
          });
          if (!resp.ok) return;
          var content = await resp.text();
          // 快速提取 source_url（只读 frontmatter，不用解析全部内容）
          var fmEnd = content.indexOf('\n---', 4);
          if (fmEnd === -1) return;
          var frontmatter = content.substring(0, fmEnd);
          var match = frontmatter.match(/source_url:\s*["']([^"']+)["']/);
          if (match && match[1]) {
            _urlIndex.set(match[1], filePath);
          }
        } catch (e) { /* skip */ }
      });
      await Promise.all(promises);
    }

    debug('URL index: loaded ' + _urlIndex.size + ' entries');

  } catch (e) {
    debug('URL index error:', e.message);
  }
}

/**
 * 向索引中添加一条记录（保存成功后调用）
 */
function addUrlToIndex(sourceUrl, filePath) {
  if (_urlIndex && sourceUrl) {
    _urlIndex.set(sourceUrl, filePath);
  }
}

/**
 * 通过索引快速查找已保存的推文文件
 * @returns {string|null} 已存在的文件路径，null 表示未保存过
 */
function lookupUrlIndex(sourceUrl) {
  if (_urlIndex && sourceUrl) {
    return _urlIndex.get(sourceUrl) || null;
  }
  return null;
}

/**
 * 清除 URL 索引缓存（批量操作完成后调用）
 */
function clearUrlIndex() {
  _urlIndex = null;
  _urlIndexCachePath = null;
}

// 批量提取状态（支持多页面并行，按 sourceTabId 分组）
var _batchExtracts = new Map(); // sourceTabId → batchState

/**
 * 获取某个 tab 对应的 batch 状态
 */
function getBatchForTab(tabId) {
  return _batchExtracts.get(tabId) || null;
}

/**
 * 获取所有正在运行的 batch 的聚合统计
 */
function getAggregateStats() {
  var total = { success: 0, failed: 0, skipped: 0, running: 0 };
  _batchExtracts.forEach(function(batch) {
    if (batch.running) {
      total.running++;
      total.success += batch.stats.success;
      total.failed += batch.stats.failed;
      total.skipped += batch.stats.skipped;
    }
  });
  return total;
}

/**
 * 处理批量保存中的单条推文
 */
async function handleBatchSaveSingle(tweet, savePath, options) {
  try {
    var data = await chrome.storage.local.get(['obsidianApiKey', 'imagePath', 'picGoEnabled', 'picGoUrl']);
    var apiKey = data.obsidianApiKey;
    var imagePath = data.imagePath || '';
    var picGoConfig = data.picGoEnabled
      ? { enabled: true, url: data.picGoUrl || 'http://127.0.0.1:36677' }
      : { enabled: false, url: null };

    if (!apiKey) {
      return { success: false, error: 'Obsidian API Key not configured' };
    }

    await ensureUrlIndex(savePath, apiKey);

    if (lookupUrlIndex(tweet.url)) {
      debug('Batch: skipping duplicate tweet:', tweet.url);
      return { success: false, skipped: true, error: 'Already saved' };
    }

    var result = await saveToObsidian(tweet, apiKey, savePath, imagePath, picGoConfig, [], true);

    // saveToObsidian 内部已更新索引

    return { success: true, data: result };

  } catch (error) {
    if (error.message && error.message.indexOf('该推文已保存') !== -1) {
      return { success: false, skipped: true, error: error.message };
    }
    console.error('Batch save error:', error);
    return { success: false, error: error.message };
  }
}

// ==================== 方案 B：逐条打开 tab 提取 ====================

/**
 * 主入口：接收收集好的推文 URL 列表，逐条打开 tab 提取并保存
 */
async function processBatchExtract(tweetUrls, savePath, options, sourceTabId) {
  // 允许多个批量同时运行（双页面并行）

  var data = await chrome.storage.local.get(['obsidianApiKey']);
  if (!data.obsidianApiKey) {
    sendBatchProgressToAll({ status: 'error', message: 'Obsidian API Key not configured' });
    return;
  }

  // 构建 URL 索引（用于去重）
  await ensureUrlIndex(savePath, data.obsidianApiKey);

  var repairMode = options.repairMode || false;

  // 过滤已保存过的 URL（修复模式下不过滤，让所有 URL 都走一遍更新流程）
  var urlsToProcess = tweetUrls;
  if (!repairMode && _urlIndex && _urlIndex.size > 0) {
    urlsToProcess = tweetUrls.filter(function(url) { return !_urlIndex.has(url); });
    var skippedCount = tweetUrls.length - urlsToProcess.length;
    if (skippedCount > 0) {
      debug('Batch: skipping ' + skippedCount + ' already saved URLs');
    }
  }

  _batchExtract = {
    running: true,
    tweetUrls: urlsToProcess,
    totalOriginal: tweetUrls.length,
    currentIndex: 0,
    savePath: savePath,
    options: options || {},
    stats: { success: 0, failed: 0, skipped: tweetUrls.length - urlsToProcess.length },
    sourceTabId: sourceTabId
  };

  sendBatchProgressToAll({
    status: 'extracting',
    message: (repairMode ? '🔧 修复模式 ' : '') + '开始逐条提取 (' + urlsToProcess.length + ' 条待处理)...',
    current: 0,
    total: urlsToProcess.length,
    stats: _batchExtract.stats,
    batchId: sourceTabId
  });

  processNextBatchTweet();
}

/**
 * 处理下一条推文：单 Tab 顺序执行
 */
async function processNextBatchTweet() {
  if (!_batchExtract.running) return;

  if (_batchExtract.currentIndex >= _batchExtract.tweetUrls.length) {
    _batchExtract.running = false;
    clearUrlIndex();
    sendBatchProgressToAll({
      status: 'done',
      message: '批量提取完成！',
      stats: _batchExtract.stats,
      batchId: _batchExtract.sourceTabId
    });
    return;
  }

  var tweetUrl = _batchExtract.tweetUrls[_batchExtract.currentIndex];
  var current = _batchExtract.currentIndex + 1;
  var total = _batchExtract.tweetUrls.length;

  sendBatchProgressToAll({
    status: 'extracting',
    message: '正在提取 (' + current + '/' + total + ')...',
    current: current,
    total: total,
    stats: _batchExtract.stats,
    batchId: _batchExtract.sourceTabId
  });

  try {
    // 1. 导航到推文页面
    await chrome.tabs.update(_batchExtract.sourceTabId, { url: tweetUrl });
    await waitForTabLoad(_batchExtract.sourceTabId, 15000);
    await delay(3000);

    // 2. 提取推文数据
    var tweetData = await extractTweetViaMessage(_batchExtract.sourceTabId);

    if (!tweetData || !tweetData.url) {
      _batchExtract.stats.failed++;
      debug('Batch extract: no data for', tweetUrl);
    } else {
      // 3. 提取评论
      var commentResult = await triggerCommentLoad(_batchExtract.sourceTabId);
      var comments = commentResult.comments || [];

      // 4. 保存或更新到 Obsidian
      try {
        var configData = await chrome.storage.local.get(['obsidianApiKey', 'imagePath', 'picGoEnabled', 'picGoUrl']);
        var picGoConfig = configData.picGoEnabled
          ? { enabled: true, url: configData.picGoUrl || 'http://127.0.0.1:36677' }
          : { enabled: false, url: null };

        var existingFile = await findExistingTweetFile(_batchExtract.savePath, tweetData.url, configData.obsidianApiKey);

        if (existingFile) {
          var updated = await updateExistingTweetFile(
            existingFile, tweetData, comments, configData.obsidianApiKey,
            _batchExtract.savePath, configData.imagePath || '', picGoConfig
          );
          if (updated) {
            _batchExtract.stats.success++;
            debug('Batch extract: updated', tweetUrl);
          } else {
            _batchExtract.stats.skipped++;
            debug('Batch extract: no update needed', tweetUrl);
          }
        } else {
          await saveToObsidian(
            tweetData, configData.obsidianApiKey, _batchExtract.savePath,
            configData.imagePath || '', picGoConfig, comments, true
          );
          _batchExtract.stats.success++;
          debug('Batch extract: saved new', tweetUrl);
        }
      } catch (saveError) {
        _batchExtract.stats.failed++;
        debug('Batch extract: save failed for', tweetUrl, saveError.message);
      }
    }

  } catch (error) {
    _batchExtract.stats.failed++;
    debug('Batch extract: error processing', tweetUrl, error.message);
  }

  _batchExtract.currentIndex++;

  sendBatchProgressToAll({
    status: 'extracting',
    current: _batchExtract.currentIndex,
    total: _batchExtract.tweetUrls.length,
    stats: _batchExtract.stats,
    message: '进度: ' + _batchExtract.currentIndex + '/' + _batchExtract.tweetUrls.length,
    batchId: _batchExtract.sourceTabId
  });

  if (_batchExtract.running) {
    setTimeout(processNextBatchTweet, 2000);
  }
}

/**
 * 更新已存在的推文文件：补充缺失的图片和评论
 * @returns {boolean} 是否有更新
 */
async function updateExistingTweetFile(filePath, tweetData, comments, apiKey, savePath, imagePath, picGoConfig) {
  try {
    // 1. 读取现有文件
    var fileUrl = OBSIDIAN_API_BASE + '/vault/' + filePath.replace(/^\/+/, '');
    var response = await fetch(fileUrl, {
      headers: { 'Authorization': 'Bearer ' + apiKey }
    });
    if (!response.ok) return false;

    var existingContent = await response.text();
    var updated = false;
    var newContent = existingContent;

    // 2. 修复损坏的 frontmatter
    var fmRepair = repairFrontmatter(existingContent, tweetData);
    if (fmRepair.fixed) {
      newContent = fmRepair.content;
      updated = true;
      debug('修复 frontmatter: ' + filePath);
    }

    // 3. 检查并补充图片
    var hasImages = existingContent.includes('![](');
    if (!hasImages && tweetData.contentBlocks) {
      var imageBlocks = tweetData.contentBlocks.filter(function(b) { return b.type === 'image'; });
      if (imageBlocks.length > 0) {
        debug('补充 ' + imageBlocks.length + ' 张图片到 ' + filePath);

        var notePath = sanitizeDownloadPath(savePath);
        var imageFolderPath = sanitizeDownloadPath(imagePath);
        var imageResult = await downloadAllImages(tweetData.contentBlocks, imageFolderPath, notePath, apiKey, picGoConfig);
        var imageMap = imageResult.imageMap;

        var imageMarkdown = '';
        imageBlocks.forEach(function(block) {
          var localPath = imageMap[block.url];
          if (localPath && localPath !== block.url) {
            imageMarkdown += '![](' + localPath + ')\n\n';
          } else {
            imageMarkdown += '![](' + block.url + ')\n\n';
          }
        });

        var authorLineIndex = newContent.indexOf('**作者**:');
        if (authorLineIndex === -1) authorLineIndex = newContent.indexOf('**作者**：');
        if (authorLineIndex > 0) {
          newContent = newContent.substring(0, authorLineIndex) + imageMarkdown + '\n' + newContent.substring(authorLineIndex);
        } else {
          var footerIndex = newContent.indexOf('---\n\n*通过 Tweet');
          if (footerIndex > 0) {
            newContent = newContent.substring(0, footerIndex) + imageMarkdown + '\n' + newContent.substring(footerIndex);
          }
        }
        updated = true;
      }
    }

    // 4. 检查并补充引用推文 URL（修复旧版丢失的引用推文链接）
    if (tweetData.contentBlocks) {
      var quotedBlocks = tweetData.contentBlocks.filter(function(b) { return b.type === 'quoted_tweet'; });
      quotedBlocks.forEach(function(block) {
        if (block.url && !existingContent.includes(block.url)) {
          // 文件中没有这个引用推文 URL → 在 footer 之前插入
          var quoteAuthor = block.author ? ' @' + block.author : '';
          var quoteMarkdown = '\n🔁 引用推文' + quoteAuthor + '\n[查看原文](' + block.url + ')\n\n';
          var footerIdx = newContent.indexOf('---\n\n*通过 Tweet');
          if (footerIdx > 0) {
            newContent = newContent.substring(0, footerIdx) + quoteMarkdown + newContent.substring(footerIdx);
          } else {
            newContent += quoteMarkdown;
          }
          updated = true;
          debug('补充引用推文链接: ' + block.url);
        }
      });
    }

    // 5. 替换评论区（用重新抓取的完整评论覆盖旧的不完整评论）
    if (comments && comments.length > 0) {
      var mainAuthorHandle = tweetData.metadata ? tweetData.metadata.authorHandle : '';
      var newCommentsMarkdown = buildCommentsMarkdown(comments, mainAuthorHandle);

      if (newCommentsMarkdown) {
        var existingCommentIdx = newContent.indexOf('## 评论区');
        var footerIdx2 = newContent.indexOf('---\n\n*通过 Tweet');

        if (existingCommentIdx > 0) {
          // 已有评论区 → 替换整个评论区（从 "## 评论区" 到 footer 之前）
          var beforeComments = newContent.substring(0, existingCommentIdx);
          var afterComments = footerIdx2 > existingCommentIdx ? newContent.substring(footerIdx2) : '';
          newContent = beforeComments + newCommentsMarkdown + '\n' + afterComments;
          debug('替换评论区 (' + comments.length + ' 条)');
        } else {
          // 没有评论区 → 新增
          if (footerIdx2 > 0) {
            newContent = newContent.substring(0, footerIdx2) + newCommentsMarkdown + '\n' + newContent.substring(footerIdx2);
          } else {
            newContent += newCommentsMarkdown;
          }
          debug('新增评论区 (' + comments.length + ' 条)');
        }
        updated = true;
      }
    }

    // 6. 如果有更新，保存回 Obsidian
    if (updated) {
      await obsidianRestPut(filePath, newContent, 'text/markdown;charset=utf-8', apiKey);
      debug('Updated file: ' + filePath);
    }

    return updated;

  } catch (error) {
    debug('updateExistingTweetFile error:', error.message);
    return false;
  }
}

/**
 * 持续滚动页面直到所有评论加载完成
 * 新版：滚动结束时直接在当前位置提取评论并返回
 * @returns {Promise<{commentCount: number, comments: Array}>}
 */
async function triggerCommentLoad(tabId) {
  try {
    var result = await new Promise(function(resolve) {
      chrome.tabs.sendMessage(tabId, { action: 'scrollForComments' }, function(response) {
        if (chrome.runtime.lastError) resolve({ commentCount: 0, comments: [] });
        else resolve(response || { commentCount: 0, comments: [] });
      });
    });
    debug('Comment scroll result:', result.commentCount, 'comments, extracted', result.comments ? result.comments.length : 0, 'items');
    return result;
  } catch (e) {
    debug('triggerCommentLoad error:', e.message);
    return { commentCount: 0, comments: [] };
  }
}

/**
 * 向 content script 发消息获取推文数据，带重试
 */
function extractTweetViaMessage(tabId) {
  return new Promise(function(resolve) {
    var attempts = 0;
    var maxAttempts = 5;

    function tryExtract() {
      attempts++;
      chrome.tabs.sendMessage(tabId, { action: 'getTweetContext' }, function(response) {
        if (chrome.runtime.lastError || !response) {
          if (attempts < maxAttempts) {
            debug('Content script not ready, retry ' + attempts + '/' + maxAttempts);
            setTimeout(tryExtract, 1500);
          } else {
            debug('Content script failed to respond after ' + maxAttempts + ' attempts');
            resolve(null);
          }
          return;
        }
        resolve(response.mainTweetData || null);
      });
    }

    tryExtract();
  });
}

/**
 * 从 content script 提取评论
 */
function extractCommentsViaMessage(tabId) {
  return new Promise(function(resolve) {
    chrome.tabs.sendMessage(tabId, { action: 'extractCommentsAndChains' }, function(response) {
      if (chrome.runtime.lastError || !response) {
        resolve([]);
        return;
      }
      resolve(Array.isArray(response) ? response : []);
    });
  });
}

/**
 * 等待 tab 加载完成
 */
function waitForTabLoad(tabId, timeout) {
  return new Promise(function(resolve) {
    var resolved = false;
    var timer = null;

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === 'complete') {
        if (!resolved) {
          resolved = true;
          chrome.tabs.onUpdated.removeListener(listener);
          if (timer) clearTimeout(timer);
          resolve();
        }
      }
    }

    chrome.tabs.onUpdated.addListener(listener);

    // 超时保底
    timer = setTimeout(function() {
      if (!resolved) {
        resolved = true;
        chrome.tabs.onUpdated.removeListener(listener);
        debug('Tab load timeout for', tabId);
        resolve();
      }
    }, timeout);
  });
}

function delay(ms) {
  return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

/**
 * 向所有扩展页面（popup）广播进度更新
 */
function sendProgressToAll(action, data) {
  try { chrome.runtime.sendMessage({ action: action, data: data }).catch(function() {}); } catch(e) {}
}

function sendBatchProgressToAll(data) {
  sendProgressToAll('batchProgress', data);
  updateBatchBadge(data);
}

/**
 * 更新扩展图标 badge 显示批量进度
 */
function updateBatchBadge(data) {
  if (!data) return;

  if (data.status === 'done' || data.status === 'stopped') {
    // 完成/停止 → 显示结果，3 秒后清除
    var s = data.stats || {};
    chrome.action.setBadgeBackgroundColor({ color: '#2da44e' });
    chrome.action.setBadgeText({ text: '✓' + (s.success || 0) });
    setTimeout(function() {
      chrome.action.setBadgeText({ text: '' });
    }, 5000);
    return;
  }

  if (data.current && data.total) {
    // 进行中 → 显示 current/total
    var pct = Math.round((data.current / data.total) * 100);
    chrome.action.setBadgeBackgroundColor({ color: '#7c3aed' });
    chrome.action.setBadgeText({ text: data.current + '/' + data.total });
  } else if (data.stats) {
    // 没有 current/total 时显示成功数
    chrome.action.setBadgeBackgroundColor({ color: '#7c3aed' });
    chrome.action.setBadgeText({ text: '' + (data.stats.success || 0) });
  }
}

/**
 * 向特定 tab 的 content script 发送批量进度
 */
function sendBatchProgressToTab(tabId, data) {
  try {
    chrome.tabs.sendMessage(tabId, { action: 'batchProgress', data: data }).catch(function() {});
  } catch (e) {}
}

/**
 * 发送单条保存的实时进度
 */
function sendSaveProgress(message, step, totalSteps) {
  sendProgressToAll('saveProgress', {
    message: message,
    step: step,
    totalSteps: totalSteps
  });
}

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
 * 根据推文 source_url 检查是否已保存过
 * 优先使用缓存的 URL 索引（O(1)），缓存未命中时回退到逐文件扫描
 * @returns {Promise<string|null>} 已存在的文件路径，null 表示未保存过
 */
async function findExistingTweetFile(vaultPath, sourceUrl, apiKey) {
  if (!sourceUrl) return null;

  // 快速路径：使用缓存索引
  var cached = lookupUrlIndex(sourceUrl);
  if (cached) {
    debug('URL index hit:', sourceUrl, '→', cached);
    return cached;
  }

  // 索引已有但没找到 → 确实不存在
  if (_urlIndex && _urlIndexCachePath === vaultPath) {
    return null;
  }

  // 索引未初始化 → 构建索引再查找
  await ensureUrlIndex(vaultPath, apiKey);
  return lookupUrlIndex(sourceUrl);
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
 * 支持并发下载（带并发限制，避免 PicGo 过载）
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

  if (imageBlocks.length === 0) {
    return { imageMap: imageMap, failedImages: failedImages };
  }

  // 并发下载，限制最大并发数为 4（避免 PicGo 过载或浏览器连接数限制）
  var CONCURRENCY = 4;
  var index = 0;

  async function processNext() {
    while (index < imageBlocks.length) {
      var currentIndex = index++;
      var block = imageBlocks[currentIndex];
      try {
        var result = await processImage(block.url, currentIndex, imagePath, apiKey, picGoConfig);
        if (result.localFilename) {
          if (usePicGo) {
            imageMap[block.url] = result.localFilename;
          } else {
            imageMap[block.url] = buildRelativeMediaPath(notePath, imagePath, result.localFilename);
          }
        } else {
          imageMap[block.url] = block.url;
          failedImages.push({ url: block.url, reason: usePicGo ? 'PicGo upload failed' : 'Vault upload failed' });
        }
      } catch (e) {
        imageMap[block.url] = block.url;
        failedImages.push({ url: block.url, reason: e.message });
      }
    }
  }

  // 启动 CONCURRENCY 个并发 worker
  var workers = [];
  for (var w = 0; w < Math.min(CONCURRENCY, imageBlocks.length); w++) {
    workers.push(processNext());
  }
  await Promise.all(workers);

  if (failedImages.length > 0) {
    console.warn('⚠️ ' + failedImages.length + ' image(s) failed to upload, using Twitter fallback URLs');
    debug('Failed images:', failedImages);
  }

  return { imageMap: imageMap, failedImages: failedImages };
}

// ==================== 全局保存队列（防止并发写入冲突） ====================

var _saveQueue = [];
var _saveQueueRunning = false;

/**
 * 将保存操作加入队列，保证串行执行
 * 用法: await enqueueSave(function() { return obsidianRestPut(...); });
 */
function enqueueSave(fn) {
  return new Promise(function(resolve, reject) {
    _saveQueue.push({ fn: fn, resolve: resolve, reject: reject });
    processSaveQueue();
  });
}

async function processSaveQueue() {
  if (_saveQueueRunning) return;
  _saveQueueRunning = true;
  while (_saveQueue.length > 0) {
    var task = _saveQueue.shift();
    try {
      var result = await task.fn();
      task.resolve(result);
    } catch (e) {
      task.reject(e);
    }
  }
  _saveQueueRunning = false;
}

// ==================== URL 持久化到 Obsidian ====================

/**
 * 将批量抓取的 URL 列表保存到 Obsidian vault
 */
async function saveBatchUrlsToVault(savePath, folder, urls, apiKey) {
  var cleanPath = sanitizeDownloadPath(savePath);
  var filename = '_batch_' + (folder || 'urls').replace(/[@\/\\:]/g, '_') + '.md';
  var filePath = cleanPath ? cleanPath + '/' + filename : filename;

  var content = '---\ntitle: "Batch URLs - ' + (folder || 'unknown') + '"\n';
  content += 'created: ' + new Date().toISOString() + '\n';
  content += 'count: ' + urls.length + '\n---\n\n';
  content += '# Batch URLs: ' + (folder || '') + '\n\n';
  content += 'Total: ' + urls.length + ' URLs\n\n';
  urls.forEach(function(url) { content += '- ' + url + '\n'; });

  await enqueueSave(function() {
    return obsidianRestPut(filePath, content, 'text/markdown;charset=utf-8', apiKey);
  });
  debug('Saved ' + urls.length + ' URLs to vault: ' + filePath);
  return filePath;
}

/**
 * 从 Obsidian vault 加载之前保存的 URL 列表
 */
async function loadBatchUrlsFromVault(savePath, folder, apiKey) {
  var cleanPath = sanitizeDownloadPath(savePath);
  var filename = '_batch_' + (folder || 'urls').replace(/[@\/\\:]/g, '_') + '.md';
  var filePath = cleanPath ? cleanPath + '/' + filename : filename;

  try {
    var url = OBSIDIAN_API_BASE + '/vault/' + filePath;
    var resp = await fetch(url, { headers: { 'Authorization': 'Bearer ' + apiKey } });
    if (!resp.ok) return [];

    var content = await resp.text();
    var urls = [];
    content.split('\n').forEach(function(line) {
      var match = line.match(/^- (https:\/\/.+)$/);
      if (match) urls.push(match[1]);
    });
    debug('Loaded ' + urls.length + ' URLs from vault: ' + filePath);
    return urls;
  } catch (e) {
    return [];
  }
}

// ==================== Frontmatter 修复 ====================

/**
 * 检测并修复损坏的 YAML frontmatter
 * 常见问题：source_url 中含引号/方括号导致 YAML 解析失败
 * @returns {{ fixed: boolean, content: string }}
 */
function repairFrontmatter(content, tweetData) {
  // 提取 frontmatter 区域
  var fmStart = content.indexOf('---\n');
  if (fmStart !== 0) fmStart = content.indexOf('---\r\n');
  if (fmStart !== 0) return { fixed: false, content: content };

  var secondDash = content.indexOf('\n---', 4);
  if (secondDash === -1) secondDash = content.indexOf('\r\n---', 4);
  if (secondDash === -1) return { fixed: false, content: content };

  var frontmatter = content.substring(0, secondDash + 4);
  var body = content.substring(secondDash + 4);
  var needsFix = false;
  var newFm = frontmatter;

  // 检查 source_url 行是否损坏
  var urlMatch = frontmatter.match(/source_url:\s*["']?(https?:\/\/[^\s"'\]]+)/);
  if (urlMatch) {
    var currentUrl = urlMatch[1];
    // 清理 URL 中的特殊字符
    var cleanUrl = currentUrl.replace(/[\n\r"\[\]]/g, '').trim();
    if (cleanUrl !== currentUrl) {
      needsFix = true;
    }
    // 用正确的 URL 替换整行
    var escapedUrl = cleanUrl.replace(/"/g, '\\"');
    newFm = newFm.replace(/source_url:.*$/m, 'source_url: "' + escapedUrl + '"');
  }

  // 检查 title 行是否损坏（含未转义的引号）
  var titleMatch = newFm.match(/^title:\s*"(.*)"$/m);
  if (titleMatch) {
    var title = titleMatch[1];
    // 检查引号是否配对（简单检查：去掉转义的引号后，不应有裸引号）
    var unescapedQuotes = title.replace(/\\"/g, '').match(/"/g);
    if (unescapedQuotes && unescapedQuotes.length > 0) {
      needsFix = true;
      var cleanTitle = title.replace(/"/g, '\\"');
      newFm = newFm.replace(/^title:.*$/m, 'title: "' + cleanTitle + '"');
    }
  }

  // 检查 author 行
  var authorMatch = newFm.match(/^author:\s*"(.*)"$/m);
  if (authorMatch) {
    var author = authorMatch[1];
    var authorQuotes = author.replace(/\\"/g, '').match(/"/g);
    if (authorQuotes && authorQuotes.length > 0) {
      needsFix = true;
      var cleanAuthor = author.replace(/"/g, '\\"');
      newFm = newFm.replace(/^author:.*$/m, 'author: "' + cleanAuthor + '"');
    }
  }

  // 检查是否缺少开头或结尾的 ---
  if (!newFm.startsWith('---')) {
    newFm = '---\n' + newFm;
    needsFix = true;
  }
  if (!newFm.endsWith('---\n') && !newFm.endsWith('---')) {
    newFm = newFm.replace(/\n*$/, '\n---\n');
    needsFix = true;
  }

  if (!needsFix) return { fixed: false, content: content };

  return { fixed: true, content: newFm + body };
}

// ==================== 主要功能函数 ====================

/**
 * 保存单条推文到 Obsidian
 */
async function saveToObsidian(tweet, apiKey, savePath, imagePath, picGoConfig, comments, skipDuplicateCheck) {
  comments = comments || [];
  debug('Starting saveToObsidian with content blocks:', tweet.contentBlocks ? tweet.contentBlocks.length : 0);

  var imageCount = tweet.contentBlocks ? tweet.contentBlocks.filter(function(b) { return b.type === 'image'; }).length : 0;
  var usePicGo = picGoConfig && picGoConfig.enabled;
  var totalSteps = 3 + imageCount; // 检查 + 图片处理 + 生成 + 保存

  try {
    var notePath = sanitizeDownloadPath(savePath);
    var imageFolderPath = sanitizeDownloadPath(imagePath);
    var currentStep = 0;

    // Step 1: 检查重复
    if (!skipDuplicateCheck) {
      sendSaveProgress('检查是否已保存...', ++currentStep, totalSteps);
      var existingFile = await findExistingTweetFile(savePath, tweet.url, apiKey);
      if (existingFile) {
        throw new Error('该推文已保存: ' + existingFile);
      }
    }

    // Step 2: 处理图片
    var imageResult = { imageMap: {}, failedImages: [] };
    if (tweet.contentBlocks && imageCount > 0) {
      sendSaveProgress(
        usePicGo ? '上传 ' + imageCount + ' 张图片到 PicGo...' : '保存 ' + imageCount + ' 张图片...',
        ++currentStep, totalSteps
      );
      imageResult = await downloadAllImages(tweet.contentBlocks, imageFolderPath, notePath, apiKey, picGoConfig);
    } else {
      currentStep++;
    }
    var imageMap = imageResult.imageMap;
    var failedImages = imageResult.failedImages;

    // Step 3: 生成 Markdown
    sendSaveProgress('生成 Markdown...', ++currentStep, totalSteps);
    var frontmatter = buildFrontmatter(tweet, tweet.type || []);
    var tweetContent = buildTweetMarkdown(tweet, 0, imageMap);

    var fullContent = frontmatter + tweetContent;

    if (comments && comments.length > 0) {
      fullContent += buildCommentsMarkdown(comments, tweet.metadata ? tweet.metadata.authorHandle : null);
    }

    fullContent += buildFooter();

    // Step 4: 保存文件
    sendSaveProgress('保存到 Obsidian...', ++currentStep, totalSteps);
    var filename = generateFilename(tweet);
    var downloadPath = sanitizeDownloadPath(savePath ? savePath + '/' + filename : filename);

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

    // 更新 URL 索引
    addUrlToIndex(tweet.url, downloadPath);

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

  var usePicGo = picGoConfig && picGoConfig.enabled;
  var currentStep = 0;
  var totalSteps = 4; // 检查 + 图片 + 生成 + 保存

  try {
    var notePath = sanitizeDownloadPath(savePath);
    var imageFolderPath = sanitizeDownloadPath(imagePath);

    // Step 1: 检查重复
    sendSaveProgress('检查 Thread 是否已保存...', ++currentStep, totalSteps);
    var existingFile = await findExistingTweetFile(savePath, firstTweet.url, apiKey);
    if (existingFile) {
      throw new Error('该推文已保存: ' + existingFile);
    }

    // Step 2: 收集所有推文的图片块，统一并行下载
    var allImageMap = {};
    var allFailedImages = [];
    var allContentBlocks = [];
    for (var t = 0; t < thread.length; t++) {
      var tweet = thread[t];
      if (tweet.contentBlocks) {
        allContentBlocks = allContentBlocks.concat(tweet.contentBlocks);
      }
    }
    var imageCount = allContentBlocks.filter(function(b) { return b.type === 'image'; }).length;
    if (imageCount > 0) {
      sendSaveProgress(
        usePicGo ? '上传 ' + imageCount + ' 张图片到 PicGo...' : '保存 ' + imageCount + ' 张图片...',
        ++currentStep, totalSteps
      );
      var result = await downloadAllImages(allContentBlocks, imageFolderPath, notePath, apiKey, picGoConfig);
      allImageMap = result.imageMap;
      allFailedImages = result.failedImages;
    } else {
      currentStep++;
    }

    // Step 3: 生成 Markdown
    sendSaveProgress('生成 Thread Markdown (' + thread.length + ' 条)...', ++currentStep, totalSteps);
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

    // Step 4: 保存文件
    sendSaveProgress('保存 Thread 到 Obsidian...', ++currentStep, totalSteps);
    console.log('📝 Saving thread markdown:', downloadPath);

    var saveResult = await saveContentAsFile(fullContent, downloadPath, filename, apiKey);

    // 更新 URL 索引
    addUrlToIndex(firstTweet.url, downloadPath);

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
