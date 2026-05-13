// popup.js - Tweet to Obsidian (direct save, no modal)
function initPopup() {
  debug('Popup loaded');

  document.getElementById('toggleConfigBtn').addEventListener('click', toggleConfig);
  document.getElementById('saveConfigBtn').addEventListener('click', saveConfiguration);
  document.getElementById('picGoEnabled').addEventListener('change', togglePicGoSettings);
  document.getElementById('testPicGoBtn').addEventListener('click', testPicGoConnection);
  document.getElementById('saveTweetBtn').addEventListener('click', saveCurrentTweet);
  document.getElementById('reuploadBtn').addEventListener('click', reuploadFailedImages);
  document.getElementById('scanVaultBtn').addEventListener('click', scanVaultForLegacyImages);

  // Batch mode
  document.getElementById('batchModeBtn').addEventListener('click', toggleBatchMode);
  document.getElementById('batchStartBtn').addEventListener('click', startBatchScrapeFromPopup);
  document.getElementById('batchPauseBtn').addEventListener('click', pauseBatchFromPopup);
  document.getElementById('batchStopBtn').addEventListener('click', stopBatchFromPopup);

  loadConfiguration();
  checkExistingBatch();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPopup);
} else {
  initPopup();
}

// ══════════════════════════════
// CONFIG
// ══════════════════════════════

function toggleConfig() {
  var config = document.getElementById('configBody');
  var isOpen = !config.classList.contains('collapsed');
  if (isOpen) {
    // Closing config → show editor (if tweet was detected)
    config.classList.add('collapsed');
    if (_cachedContext) {
      document.getElementById('tweetEditor').classList.remove('hidden');
    } else {
      document.getElementById('noTweetMsg').classList.remove('hidden');
    }
  } else {
    // Opening config → hide editor & messages
    config.classList.remove('collapsed');
    document.getElementById('tweetEditor').classList.add('hidden');
    document.getElementById('noTweetMsg').classList.add('hidden');
    document.getElementById('saveSuccess').classList.add('hidden');
    updateReuploadBadge();
  }
}

function loadConfiguration() {
  chrome.storage.local.get([
    'obsidianApiKey', 'vaultPath', 'imagePath', 'typeOptions',
    'picGoEnabled', 'picGoUrl'
  ], function(data) {
    if (data.obsidianApiKey) document.getElementById('obsidianApiKey').value = data.obsidianApiKey;
    if (data.vaultPath) document.getElementById('vaultPath').value = data.vaultPath;
    if (data.imagePath) document.getElementById('imagePath').value = data.imagePath;
    if (data.typeOptions) document.getElementById('typeOptions').value = data.typeOptions;
    if (data.picGoEnabled) document.getElementById('picGoEnabled').checked = true;
    if (data.picGoUrl) document.getElementById('picGoUrl').value = data.picGoUrl;

    togglePicGoSettings();

    if (data.vaultPath) {
      document.getElementById('configBody').classList.add('collapsed');
      detectCurrentTweet();
      updateReuploadBadge();
    }
  });
}

function togglePicGoSettings() {
  var enabled = document.getElementById('picGoEnabled').checked;
  var settings = document.getElementById('picGoSettings');
  var imagePathGroup = document.getElementById('imagePathGroup');
  if (settings) settings.classList.toggle('hidden', !enabled);
  if (imagePathGroup) {
    imagePathGroup.style.opacity = enabled ? '0.4' : '1';
    imagePathGroup.style.transition = 'opacity 0.2s';
  }
}

function saveConfiguration() {
  var apiKey = document.getElementById('obsidianApiKey').value.trim();
  var vaultPath = document.getElementById('vaultPath').value.trim();
  var imagePath = document.getElementById('imagePath').value.trim();
  var typeOptions = document.getElementById('typeOptions').value.trim();
  var picGoEnabled = document.getElementById('picGoEnabled').checked;
  var picGoUrl = document.getElementById('picGoUrl').value.trim() || 'http://127.0.0.1:36677';

  if (!apiKey) { showStatus('Please enter the Obsidian API Key.', 'error'); return; }
  if (!vaultPath) { showStatus('Please enter the save folder path.', 'error'); return; }

  chrome.storage.local.set({
    obsidianApiKey: apiKey, vaultPath: vaultPath, imagePath: imagePath,
    typeOptions: typeOptions, picGoEnabled: picGoEnabled, picGoUrl: picGoUrl
  }, function() {
    showStatus('Configuration saved.', 'success');
    document.getElementById('configBody').classList.add('collapsed');
    detectCurrentTweet();
    updateReuploadBadge();
  });
}

// ══════════════════════════════
// PICGO
// ══════════════════════════════

async function testPicGoConnection() {
  var btn = document.getElementById('testPicGoBtn');
  var status = document.getElementById('picGoStatus');
  var url = document.getElementById('picGoUrl').value.trim() || 'http://127.0.0.1:36677';
  btn.disabled = true; btn.textContent = 'Testing...'; status.textContent = '';

  try {
    var resp = await sendMessage('runtime', { action: 'checkPicGo', picGoUrl: url });
    status.textContent = (resp && resp.reachable) ? 'Connected' : 'Not reachable';
    status.style.color = (resp && resp.reachable) ? 'var(--success)' : 'var(--danger)';
  } catch (e) {
    status.textContent = 'Error'; status.style.color = 'var(--danger)';
  } finally {
    btn.disabled = false; btn.textContent = 'Test';
  }
}

async function getPicGoConfig() {
  return new Promise(function(resolve) {
    chrome.storage.local.get(['picGoEnabled', 'picGoUrl'], function(data) {
      resolve(data.picGoEnabled
        ? { enabled: true, url: data.picGoUrl || 'http://127.0.0.1:36677' }
        : { enabled: false, url: null });
    });
  });
}

// ══════════════════════════════
// TWEET DETECTION
// ══════════════════════════════

var _cachedContext = null;

async function detectCurrentTweet() {
  try {
    var tabs = await new Promise(function(r) { chrome.tabs.query({ active: true, currentWindow: true }, r); });
    var tab = tabs[0];
    if (!tab || !tab.id || !tab.url) { showNoTweet(); return; }
    if (!tab.url.includes('twitter.com') && !tab.url.includes('x.com')) { showNoTweet(); return; }

    var context = await sendMessage('tab', { action: 'getTweetContext' }, tab.id);
    if (!context || !context.mainTweetData) { showNoTweet(); return; }

    _cachedContext = context;
    var tweet = context.mainTweetData;
    var isThread = context.isThread;
    var isArticle = context.isArticle;
    var threadLength = context.threadLength;

    document.getElementById('noTweetMsg').classList.add('hidden');
    var editor = document.getElementById('tweetEditor');
    editor.classList.remove('hidden');
    editor.style.display = 'flex';

    document.getElementById('tweetTitle').value = tweet.name || '';
    document.getElementById('metaAuthor').textContent = '@' + (tweet.metadata?.authorHandle || tweet.sender || 'Unknown');
    document.getElementById('metaDate').textContent = tweet.postDate ? new Date(tweet.postDate).toLocaleDateString('zh-CN') : '';

    // Thread option — 长文章隐藏 Thread 选项
    var threadRow = document.getElementById('threadRow');
    if (isArticle) {
      threadRow.classList.add('hidden');
      document.getElementById('saveThreadCheckbox').checked = false;
    } else if (isThread) {
      threadRow.classList.remove('hidden');
      threadRow.querySelector('span').textContent = 'Save entire thread (' + threadLength + ' tweets)';
      document.getElementById('saveThreadCheckbox').checked = true;
    } else {
      threadRow.classList.add('hidden');
      document.getElementById('saveThreadCheckbox').checked = false;
    }
    document.getElementById('saveCommentsCheckbox').checked = false;

    // Tags
    var storage = await new Promise(function(r) { chrome.storage.local.get(['typeOptions'], r); });
    var typeOptions = storage.typeOptions
      ? storage.typeOptions.split(' ').map(function(s) { return s.trim(); }).filter(function(s) { return s; })
      : [];
    renderTagPills(typeOptions);

  } catch (e) {
    debug('Tweet detection error:', e.message);
    showNoTweet();
  }
}

function showNoTweet() {
  document.getElementById('tweetEditor').classList.add('hidden');
  document.getElementById('saveSuccess').classList.add('hidden');
  document.getElementById('noTweetMsg').classList.remove('hidden');
}

function renderTagPills(typeOptions) {
  var container = document.getElementById('tagPills');
  container.innerHTML = '';
  typeOptions.forEach(function(tag) {
    var pill = document.createElement('span');
    pill.className = 'tag-pill';
    pill.textContent = tag;
    pill.addEventListener('click', function() { pill.classList.toggle('active'); });
    container.appendChild(pill);
  });
}

function getSelectedTags() {
  var pills = document.querySelectorAll('#tagPills .tag-pill.active');
  var tags = [];
  pills.forEach(function(p) { tags.push(p.textContent); });
  return tags;
}

// ══════════════════════════════
// SAVE
// ══════════════════════════════

async function saveCurrentTweet() {
  var btn = document.getElementById('saveTweetBtn');
  btn.disabled = true; btn.textContent = 'Saving...';

  try {
    var data = await new Promise(function(r) { chrome.storage.local.get(['obsidianApiKey', 'vaultPath', 'imagePath'], r); });
    var picGoConfig = await getPicGoConfig();

    if (!data.obsidianApiKey || !data.vaultPath) {
      showStatus('Please save your configuration first.', 'error'); return;
    }

    var tabs = await new Promise(function(r) { chrome.tabs.query({ active: true, currentWindow: true }, r); });
    var tab = tabs[0];
    if (!tab || !tab.id) { showStatus('No active tab.', 'error'); return; }

    // Health check
    try {
      var health = await sendMessage('runtime', { action: 'checkObsidian', apiKey: data.obsidianApiKey });
      if (!health || !health.reachable) {
        showStatus('Cannot connect to Obsidian. Is it running?', 'error'); return;
      }
    } catch (e) { debug('Health check skipped:', e.message); }

    var context = _cachedContext;
    if (!context) {
      context = await sendMessage('tab', { action: 'getTweetContext' }, tab.id);
      _cachedContext = context;
    }
    if (!context || !context.mainTweetData) {
      showStatus('Could not extract tweet data.', 'error'); return;
    }

    var isThread = context.isThread;
    var isArticle = context.isArticle;
    var threadLength = context.threadLength;
    var mainTweetData = context.mainTweetData;

    var title = document.getElementById('tweetTitle').value.trim() || mainTweetData.name;
    var types = getSelectedTags();
    var saveThread = document.getElementById('saveThreadCheckbox').checked && isThread && !isArticle;
    var saveComments = document.getElementById('saveCommentsCheckbox').checked;

    var action, payload;

    if (saveThread) {
      showStatus('Extracting thread (' + threadLength + ' tweets)...', 'success');
      var threadData = await sendMessage('tab', { action: 'getFullThreadData' }, tab.id);
      if (!threadData || threadData.length === 0) {
        showStatus('Failed to extract thread.', 'error'); return;
      }
      action = 'saveThreadToObsidian';
      payload = { thread: threadData, title: title, types: types, apiKey: data.obsidianApiKey, savePath: data.vaultPath, imagePath: data.imagePath, picGoConfig: picGoConfig };
    } else {
      action = 'saveToObsidian';
      mainTweetData.name = title;
      mainTweetData.type = types;
      payload = { tweet: mainTweetData, apiKey: data.obsidianApiKey, savePath: data.vaultPath, imagePath: data.imagePath, picGoConfig: picGoConfig };
    }

    if (saveComments) {
      showStatus('Extracting comments...', 'success');
      var comments = await sendMessage('tab', { action: 'extractCommentsAndChains' }, tab.id);
      if (saveThread && payload.thread && comments) {
        var threadUrls = new Set(payload.thread.map(function(t) { return t.url; }));
        comments = filterThreadTweetsFromComments(comments, threadUrls);
      }
      if (comments && comments.length > 0) payload.comments = comments;
    }

    showStatus(picGoConfig.enabled ? 'Uploading to PicGo & saving...' : 'Saving...', 'success');
    var response = await sendMessage('runtime', Object.assign({ action: action }, payload));

    if (response && response.success) {
      document.getElementById('tweetEditor').classList.add('hidden');
      clearStatus();
      var successDiv = document.getElementById('saveSuccess');
      successDiv.classList.remove('hidden');
      var pathDiv = document.getElementById('savedFilePath');
      if (pathDiv && response.data?.filePath) {
        var text = response.data.filePath;
        if (picGoConfig.enabled) text += '\nHosted via PicGo (jsDelivr CDN)';
        pathDiv.textContent = text;
      }
      updateReuploadBadge();
    } else {
      showStatus('Failed: ' + (response && response.error ? response.error : 'Unknown error'), 'error');
    }
  } catch (e) {
    console.error('Save error:', e);
    showStatus('Error: ' + e.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Save to Obsidian';
  }
}

function filterThreadTweetsFromComments(comments, threadUrls) {
  if (!Array.isArray(comments) || !threadUrls || threadUrls.size === 0) return Array.isArray(comments) ? comments : [];
  return comments.map(function(item) {
    if (Array.isArray(item)) {
      var filtered = item.filter(function(t) { return t && t.url && !threadUrls.has(t.url); });
      return filtered.length > 0 ? filtered : null;
    }
    return (!item || !item.url || threadUrls.has(item.url)) ? null : item;
  }).filter(Boolean);
}

// ══════════════════════════════
// RE-UPLOAD
// ══════════════════════════════

async function updateReuploadBadge() {
  var section = document.getElementById('reuploadSection');
  var count = document.getElementById('reuploadCount');
  var scanBtn = document.getElementById('scanVaultBtn');
  if (!section || !count) return;

  try {
    var result = await sendMessage('runtime', { action: 'getFailedImageCount' });
    var picGoConfig = await getPicGoConfig();

    if (result && result.success && result.count && result.count.files > 0) {
      section.classList.remove('hidden');
      count.textContent = result.count.images + ' images in ' + result.count.files + ' files';
      if (scanBtn) scanBtn.classList.add('hidden');
    } else if (picGoConfig.enabled) {
      section.classList.remove('hidden');
      count.textContent = 'scanning...';
      if (scanBtn) scanBtn.classList.add('hidden');
      try {
        var storage = await new Promise(function(r) { chrome.storage.local.get(['obsidianApiKey', 'vaultPath'], r); });
        var scanResult = await sendMessage('runtime', { action: 'scanVaultForFailedImages', apiKey: storage.obsidianApiKey, savePath: storage.vaultPath });
        if (scanResult && scanResult.success && scanResult.data.found > 0) {
          var updated = await sendMessage('runtime', { action: 'getFailedImageCount' });
          count.textContent = updated.count.images + ' images in ' + updated.count.files + ' files';
        } else { section.classList.add('hidden'); }
      } catch (e) { count.textContent = '0 images'; if (scanBtn) scanBtn.classList.remove('hidden'); }
    } else { section.classList.add('hidden'); }
  } catch (e) { section.classList.add('hidden'); }
}

async function reuploadFailedImages() {
  var btn = document.getElementById('reuploadBtn');
  btn.disabled = true; btn.textContent = 'Re-uploading...';
  try {
    var storage = await new Promise(function(r) { chrome.storage.local.get(['obsidianApiKey', 'vaultPath'], r); });
    var picGoConfig = await getPicGoConfig();
    if (!picGoConfig.enabled) { showStatus('PicGo is not enabled.', 'error'); return; }
    showStatus('Re-uploading...', 'success');
    var resp = await sendMessage('runtime', { action: 'reuploadFailedImages', apiKey: storage.obsidianApiKey, savePath: storage.vaultPath, picGoConfig: picGoConfig });
    showStatus(resp && resp.success ? resp.data.message : 'Failed: ' + (resp && resp.error ? resp.error : 'Unknown error'), resp && resp.success ? 'success' : 'error');
  } catch (e) { showStatus('Error: ' + e.message, 'error'); }
  finally { btn.disabled = false; btn.textContent = 'Re-upload failed images'; updateReuploadBadge(); }
}

async function scanVaultForLegacyImages() {
  var btn = document.getElementById('scanVaultBtn');
  btn.disabled = true; btn.textContent = 'Scanning...';
  try {
    var storage = await new Promise(function(r) { chrome.storage.local.get(['obsidianApiKey', 'vaultPath'], r); });
    if (!storage.obsidianApiKey || !storage.vaultPath) { showStatus('Please configure settings first.', 'error'); return; }
    showStatus('Scanning vault...', 'success');
    var resp = await sendMessage('runtime', { action: 'scanVaultForFailedImages', apiKey: storage.obsidianApiKey, savePath: storage.vaultPath });
    if (resp && resp.success) { showStatus(resp.data.message, 'success'); updateReuploadBadge(); }
    else { showStatus('Scan failed: ' + (resp && resp.error ? resp.error : 'Unknown error'), 'error'); }
  } catch (e) { showStatus('Error: ' + e.message, 'error'); }
  finally { btn.disabled = false; btn.textContent = 'Find & fix legacy failed images'; }
}

// ══════════════════════════════
// UTILS
// ══════════════════════════════

function sendMessage(target, message, tabId) {
  return new Promise(function(resolve, reject) {
    function cb(r) {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(r);
    }
    if (target === 'tab') { chrome.tabs.sendMessage(tabId, message, cb); }
    else { chrome.runtime.sendMessage(message, cb); }
  });
}

function clearStatus() {
  if (window._st) clearTimeout(window._st);
  var el = document.getElementById('statusMessage');
  if (el) el.classList.add('hidden');
}

function showStatus(message, type) {
  if (window._st) clearTimeout(window._st);
  var el = document.getElementById('statusMessage');
  if (!el) return;
  el.textContent = message;
  el.className = 'status-msg ' + type;
  el.classList.remove('hidden');
  var isProgress = /uploading|extracting|analyzing|re-uploading|scanning|saving/i.test(message);
  if (!isProgress) { window._st = setTimeout(function() { el.classList.add('hidden'); }, 2500); }
}

// ══════════════════════════════
// BATCH MODE
// ══════════════════════════════

var _batchModeActive = false;

function toggleBatchMode() {
  _batchModeActive = !_batchModeActive;
  var batchSection = document.getElementById('batchSection');
  var configBody = document.getElementById('configBody');
  var tweetEditor = document.getElementById('tweetEditor');
  var noTweetMsg = document.getElementById('noTweetMsg');
  var saveSuccess = document.getElementById('saveSuccess');

  if (_batchModeActive) {
    batchSection.classList.remove('hidden');
    configBody.classList.add('collapsed');
    tweetEditor.classList.add('hidden');
    noTweetMsg.classList.add('hidden');
    saveSuccess.classList.add('hidden');
  } else {
    batchSection.classList.add('hidden');
    if (_cachedContext) {
      tweetEditor.classList.remove('hidden');
    } else {
      noTweetMsg.classList.remove('hidden');
    }
  }
}

function checkExistingBatch() {
  // 检查 content script 中是否有正在运行的批量任务
  chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
    var tab = tabs[0];
    if (!tab || !tab.id) return;
    if (!tab.url || (!tab.url.includes('twitter.com') && !tab.url.includes('x.com'))) return;

    chrome.tabs.sendMessage(tab.id, { action: 'getBatchStatus' }, function(response) {
      if (chrome.runtime.lastError) return;
      if (response && response.running) {
        _batchModeActive = true;
        document.getElementById('batchSection').classList.remove('hidden');
        document.getElementById('batchProgress').classList.remove('hidden');
        document.getElementById('batchStartBtn').classList.add('hidden');
        updateBatchProgressUI(response.state);
      }
    });
  });
}

function startBatchScrapeFromPopup() {
  var customFolder = document.getElementById('batchFolder').value.trim();
  debug('Batch scrape start:', { customFolder: customFolder, batchFolderValue: document.getElementById('batchFolder').value });

  var btn = document.getElementById('batchStartBtn');
  btn.disabled = true;
  btn.textContent = 'Starting...';

  chrome.storage.local.get(['vaultPath'], function(data) {
    var repairMode = document.getElementById('repairModeCheckbox').checked;
    var options = {
      includeReplies: true,
      savePath: data.vaultPath || '',
      customFolder: customFolder,
      repairMode: repairMode
    };

    chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
      var tab = tabs[0];
      if (!tab || !tab.id) {
        showStatus('No active tab.', 'error');
        btn.disabled = false;
        btn.textContent = 'Scrape Current Page';
        return;
      }

      if (!tab.url || (!tab.url.includes('twitter.com') && !tab.url.includes('x.com'))) {
        showStatus('Please open a Twitter/X page first.', 'error');
        btn.disabled = false;
        btn.textContent = 'Scrape Current Page';
        return;
      }

      chrome.tabs.sendMessage(tab.id, {
        action: 'startBatchScrape',
        options: options
      }, function(response) {
        if (chrome.runtime.lastError) {
          showStatus('Cannot connect to page. Refresh and try again.', 'error');
          btn.disabled = false;
          btn.textContent = 'Scrape Current Page';
          return;
        }

        document.getElementById('batchProgress').classList.remove('hidden');
        btn.classList.add('hidden');
      });
    });
  });
}

function pauseBatchFromPopup() {
  chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
    var tab = tabs[0];
    if (!tab || !tab.id) return;
    chrome.tabs.sendMessage(tab.id, { action: 'pauseBatchScrape' });
  });
}

function stopBatchFromPopup() {
  chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
    var tab = tabs[0];
    if (!tab || !tab.id) return;
    chrome.tabs.sendMessage(tab.id, { action: 'stopBatchScrape' }, function() {
      document.getElementById('batchProgress').classList.add('hidden');
      document.getElementById('batchStartBtn').classList.remove('hidden');
      document.getElementById('batchStartBtn').disabled = false;
      document.getElementById('batchStartBtn').textContent = 'Start Batch Scrape';
    });
  });
}

// Listen for progress updates from background
chrome.runtime.onMessage.addListener(function(message) {
  if (message.action === 'batchProgress' && message.data) {
    updateBatchProgressUI(message.data);
  }
  if (message.action === 'saveProgress' && message.data) {
    updateSaveProgressUI(message.data);
  }
});

function updateSaveProgressUI(data) {
  var btn = document.getElementById('saveTweetBtn');
  if (!btn || !btn.disabled) return; // 只在保存进行中更新

  var msg = data.message || '处理中...';
  if (data.step && data.totalSteps) {
    var pct = Math.round((data.step / data.totalSteps) * 100);
    btn.textContent = msg + ' (' + pct + '%)';
  } else {
    btn.textContent = msg;
  }

  // 同时更新状态栏
  showStatus(msg, 'success');
}

function updateBatchProgressUI(data) {
  var statusText = document.getElementById('batchStatusText');
  var statsRow = document.getElementById('batchStatsRow');
  var progressFill = document.getElementById('batchProgressFill');
  var pauseBtn = document.getElementById('batchPauseBtn');

  if (!statusText) return;

  if (data.message) statusText.textContent = data.message;

  if (data.stats) {
    statsRow.innerHTML =
      '<span class="success">✓ ' + data.stats.success + '</span>' +
      '<span class="skipped">— ' + data.stats.skipped + '</span>' +
      '<span class="failed">✗ ' + data.stats.failed + '</span>';
  }

  if (data.current && data.total) {
    var pct = Math.round((data.current / data.total) * 100);
    progressFill.style.width = pct + '%';
  }

  if (data.status === 'paused') {
    pauseBtn.textContent = 'Resume';
  } else if (data.status === 'resumed' || data.status === 'saving') {
    pauseBtn.textContent = 'Pause';
  }

  if (data.status === 'done' || data.status === 'stopped') {
    document.getElementById('batchProgress').classList.add('hidden');
    document.getElementById('batchStartBtn').classList.remove('hidden');
    document.getElementById('batchStartBtn').disabled = false;
    document.getElementById('batchStartBtn').textContent = 'Start Batch Scrape';
    showStatus(data.message || 'Batch complete.', data.status === 'done' ? 'success' : 'error');
  }
}
