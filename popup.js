// popup.js - Tweet to Obsidian (重构版 + PicGo 支持)
function initPopup() {
    debug('Popup loaded');

    loadConfiguration();

    document.getElementById("saveConfigBtn").addEventListener("click", saveConfiguration);
    document.getElementById("editConfigBtn").addEventListener("click", editConfiguration);
    document.getElementById("saveTweetBtn").addEventListener("click", saveCurrentTweet);
    document.getElementById("reuploadBtn").addEventListener("click", reuploadFailedImages);
    document.getElementById("scanVaultBtn").addEventListener("click", scanVaultForLegacyImages);

    // PicGo toggle
    var picGoCheckbox = document.getElementById("picGoEnabled");
    if (picGoCheckbox) {
        picGoCheckbox.addEventListener("change", togglePicGoSettings);
    }

    // Test PicGo button
    var testPicGoBtn = document.getElementById("testPicGoBtn");
    if (testPicGoBtn) {
        testPicGoBtn.addEventListener("click", testPicGoConnection);
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPopup);
} else {
    initPopup();
}

function loadConfiguration() {
    chrome.storage.local.get(["obsidianApiKey", "vaultPath", "imagePath", "typeOptions", "picGoEnabled", "picGoUrl"], (data) => {
        debug('Loaded config from storage:', {
            hasApiKey: !!data.obsidianApiKey,
            hasVaultPath: !!data.vaultPath,
            hasImagePath: !!data.imagePath,
            hasTypeOptions: !!data.typeOptions,
            picGoEnabled: !!data.picGoEnabled,
            picGoUrl: data.picGoUrl || 'default'
        });

        const saveTweetBtn = document.getElementById('saveTweetBtn');
        if (saveTweetBtn) {
            saveTweetBtn.style.display = 'block';
        }

        if (data.obsidianApiKey) {
            document.getElementById("obsidianApiKey").value = data.obsidianApiKey;
        }
        if (data.vaultPath) {
            document.getElementById("vaultPath").value = data.vaultPath;
        }
        if (data.imagePath) {
            document.getElementById("imagePath").value = data.imagePath;
        }
        if (data.typeOptions) {
            document.getElementById("typeOptions").value = data.typeOptions;
        }

        // PicGo config
        if (data.picGoEnabled) {
            document.getElementById("picGoEnabled").checked = true;
        }
        if (data.picGoUrl) {
            document.getElementById("picGoUrl").value = data.picGoUrl;
        }

        // 初始化 PicGo UI 状态
        togglePicGoSettings();

        // 更新按钮状态
        updateUIState(data.vaultPath);

        // 如果配置存在，验证并显示状态
        if (data.vaultPath) {
            updateConfigStatusDisplay(data.vaultPath, true);
        }

        // 检查是否有待重新上传的失败图片
        updateReuploadBadge();

    });
}

function togglePicGoSettings() {
    var enabled = document.getElementById("picGoEnabled").checked;
    var settingsDiv = document.getElementById("picGoSettings");
    var imagePathGroup = document.getElementById("imagePathGroup");

    if (settingsDiv) {
        settingsDiv.style.display = enabled ? 'block' : 'none';
    }
    if (imagePathGroup) {
        // PicGo 启用时淡化 imagePath 设置
        imagePathGroup.style.opacity = enabled ? '0.45' : '1';
        imagePathGroup.style.transition = 'opacity 0.2s';
    }
}

function updateUIState(vaultPath) {
    const configSection = document.getElementById("configSection");
    const mainSection = document.getElementById("mainSection");
    const configStatusSection = document.getElementById("configStatusSection");
    const configStatusBar = document.getElementById("configStatusBar");
    const container = document.querySelector('.container');

    if (vaultPath) {
        if (configSection && mainSection && configStatusSection && configStatusBar && container) {
            configSection.style.display = 'none';
            mainSection.style.display = 'block';
            container.classList.remove('config-mode');

            const saveSuccessDiv = document.getElementById('saveSuccess');
            if (saveSuccessDiv && saveSuccessDiv.style.display === 'block') {
                configStatusSection.style.display = 'none';
                configStatusBar.style.display = 'none';
            } else {
                configStatusSection.style.display = 'block';
                configStatusBar.style.display = 'flex';
                updateConfigStatusDisplay(vaultPath, true);
            }
        }
    } else {
        if (configSection && mainSection && configStatusSection && configStatusBar && container) {
            configSection.style.display = 'block';
            mainSection.style.display = 'none';
            configStatusSection.style.display = 'none';
            configStatusBar.style.display = 'none';
            container.classList.add('config-mode');
        }
        showStatus("Please configure your save path first.", "error");
    }
}

function updateConfigStatusDisplay(vaultPath, isValid = true) {
    const configStatusElement = document.querySelector('.config-status');
    if (!configStatusElement) return;

    const iconElement = configStatusElement.querySelector('span:first-child');
    const textElement = configStatusElement.querySelector('span:last-child');

    if (vaultPath && isValid) {
        iconElement.textContent = '✅';
        textElement.textContent = 'Configuration Saved';
        textElement.style.color = '#059669';
    } else {
        iconElement.textContent = '❌';
        textElement.textContent = 'Configuration Error';
        textElement.style.color = '#dc2626';
    }
}

function saveConfiguration() {
    const obsidianApiKey = document.getElementById("obsidianApiKey").value.trim();
    const vaultPath = document.getElementById("vaultPath").value.trim();
    const imagePath = document.getElementById("imagePath").value.trim();
    const typeOptions = document.getElementById("typeOptions").value.trim();
    const picGoEnabled = document.getElementById("picGoEnabled").checked;
    const picGoUrl = document.getElementById("picGoUrl").value.trim() || 'http://127.0.0.1:36677';

    debug('Saving configuration:', {
        hasApiKey: !!obsidianApiKey,
        vaultPath: vaultPath || 'empty',
        imagePath: imagePath || 'empty',
        typeOptions: typeOptions || 'empty',
        picGoEnabled: picGoEnabled,
        picGoUrl: picGoUrl
    });

    if (!obsidianApiKey) {
        showStatus("Please enter the Obsidian API Key.", "error");
        return;
    }

    if (!vaultPath) {
        showStatus("Please enter the save folder path.", "error");
        return;
    }

    chrome.storage.local.set({
        obsidianApiKey: obsidianApiKey,
        vaultPath: vaultPath,
        imagePath: imagePath,
        typeOptions: typeOptions,
        picGoEnabled: picGoEnabled,
        picGoUrl: picGoUrl
    }, () => {
        chrome.storage.local.get(["obsidianApiKey", "vaultPath", "imagePath", "typeOptions", "picGoEnabled", "picGoUrl"], (data) => {
            debug('Verified storage after save:', data);

            if (data.obsidianApiKey && data.vaultPath) {
                showStatus("Configuration saved successfully!", "success");
                updateUIState(data.vaultPath);
            } else {
                showStatus("Failed to save configuration.", "error");
            }
        });
    });
}

function editConfiguration() {
    const configSection = document.getElementById("configSection");
    const mainSection = document.getElementById("mainSection");
    const configStatusSection = document.getElementById("configStatusSection");
    const configStatusBar = document.getElementById("configStatusBar");
    const container = document.querySelector('.container');

    if (configSection && mainSection && configStatusSection && configStatusBar && container) {
        const existingDialog = document.getElementById('saveDialog');
        const saveSuccessDiv = document.getElementById('saveSuccess');
        if (existingDialog) {
            existingDialog.remove();
        }
        if (saveSuccessDiv) {
            saveSuccessDiv.style.display = 'none';
        }

        Array.from(configSection.querySelectorAll('.input-group')).forEach(group => {
            group.style.display = 'flex';
        });

        configSection.style.display = 'block';
        mainSection.style.display = 'none';
        configStatusSection.style.display = 'none';
        configStatusBar.style.display = 'none';
        container.classList.add('config-mode');

        // 刷新 PicGo 设置面板
        togglePicGoSettings();
    }
}

/**
 * 测试 PicGo 连接
 */
async function testPicGoConnection() {
    var testBtn = document.getElementById("testPicGoBtn");
    var statusSpan = document.getElementById("picGoStatus");
    var picGoUrl = document.getElementById("picGoUrl").value.trim() || 'http://127.0.0.1:36677';

    testBtn.disabled = true;
    testBtn.textContent = 'Testing...';
    if (statusSpan) {
        statusSpan.textContent = '';
        statusSpan.style.color = '';
    }

    try {
        var response = await sendChromeMessage('runtime', {
            action: "checkPicGo",
            picGoUrl: picGoUrl
        });

        if (response && response.reachable) {
            if (statusSpan) {
                statusSpan.textContent = '✅ PicGo connected';
                statusSpan.style.color = '#059669';
            }
        } else {
            if (statusSpan) {
                statusSpan.textContent = '❌ PicGo not reachable';
                statusSpan.style.color = '#dc2626';
            }
        }
    } catch (e) {
        if (statusSpan) {
            statusSpan.textContent = '❌ ' + e.message;
            statusSpan.style.color = '#dc2626';
        }
    } finally {
        testBtn.disabled = false;
        testBtn.textContent = 'Test PicGo';
    }
}

/**
 * 获取 PicGo 配置
 */
async function getPicGoConfig() {
    var data = await chrome.storage.local.get(["picGoEnabled", "picGoUrl"]);
    if (data.picGoEnabled) {
        return {
            enabled: true,
            url: data.picGoUrl || 'http://127.0.0.1:36677'
        };
    }
    return { enabled: false, url: null };
}

/**
 * 查询并显示待重新上传的失败图片数量
 */
async function updateReuploadBadge() {
    var reuploadSection = document.getElementById('reuploadSection');
    var reuploadCount = document.getElementById('reuploadCount');
    var scanVaultBtn = document.getElementById('scanVaultBtn');
    if (!reuploadSection || !reuploadCount) return;

    try {
        var result = await sendChromeMessage('runtime', { action: "getFailedImageCount" });
        var picGoConfig = await getPicGoConfig();

        if (result && result.success && result.count && result.count.files > 0) {
            // 有失败记录 → 显示 Re-upload 按钮
            reuploadSection.style.display = 'block';
            reuploadCount.textContent = result.count.images + ' images in ' + result.count.files + ' files';
            if (scanVaultBtn) scanVaultBtn.style.display = 'none';
        } else if (picGoConfig.enabled) {
            // 无记录但 PicGo 已通 → 自动扫描历史遗留
            reuploadSection.style.display = 'block';
            reuploadCount.textContent = 'scanning...';
            if (scanVaultBtn) scanVaultBtn.style.display = 'none';

            // 静默扫描，不显示状态消息
            try {
                var scanResult = await sendChromeMessage('runtime', {
                    action: "scanVaultForFailedImages",
                    apiKey: (await chrome.storage.local.get(["obsidianApiKey"])).obsidianApiKey,
                    savePath: (await chrome.storage.local.get(["vaultPath"])).vaultPath
                });

                if (scanResult && scanResult.success && scanResult.data.found > 0) {
                    // 扫到了 → 刷新显示 Re-upload 按钮
                    var updated = await sendChromeMessage('runtime', { action: "getFailedImageCount" });
                    reuploadCount.textContent = updated.count.images + ' images in ' + updated.count.files + ' files';
                } else {
                    // 没扫到 → 隐藏整个区域
                    reuploadSection.style.display = 'none';
                }
            } catch (e) {
                // 扫描失败 → 显示手动按钮作为 fallback
                debug('Auto-scan failed:', e);
                reuploadCount.textContent = '0 images';
                if (scanVaultBtn) scanVaultBtn.style.display = 'block';
            }
        } else {
            reuploadSection.style.display = 'none';
        }
    } catch (e) {
        debug('Failed to check re-upload count:', e);
        reuploadSection.style.display = 'none';
    }
}

/**
 * 重新上传所有失败的图片
 */
async function reuploadFailedImages() {
    var reuploadBtn = document.getElementById('reuploadBtn');
    reuploadBtn.disabled = true;
    reuploadBtn.textContent = '🔄 Re-uploading...';

    try {
        var storage = await chrome.storage.local.get(["obsidianApiKey", "vaultPath"]);
        var picGoConfig = await getPicGoConfig();

        if (!picGoConfig.enabled) {
            showStatus("PicGo is not enabled. Please enable it in settings first.", "error");
            return;
        }

        showStatus("Re-uploading failed images via PicGo...", "success");

        var response = await sendChromeMessage('runtime', {
            action: "reuploadFailedImages",
            apiKey: storage.obsidianApiKey,
            savePath: storage.vaultPath,
            picGoConfig: picGoConfig
        });

        if (response && response.success) {
            showStatus(response.data.message, "success");
            await updateReuploadBadge(); // 刷新badge
        } else {
            showStatus("❌ Re-upload failed: " + (response?.error || 'Unknown error'), "error");
        }
    } catch (error) {
        console.error('Re-upload error:', error);
        showStatus("Error: " + error.message, "error");
    } finally {
        reuploadBtn.disabled = false;
        reuploadBtn.textContent = '🔄 Re-upload failed images';
        await updateReuploadBadge();
    }
}

/**
 * 扫描 vault 找历史遗留的失败图片（PicGo 连通前保存的笔记）
 */
async function scanVaultForLegacyImages() {
    var scanBtn = document.getElementById('scanVaultBtn');
    scanBtn.disabled = true;
    scanBtn.textContent = '🔍 Scanning...';

    try {
        var storage = await chrome.storage.local.get(["obsidianApiKey", "vaultPath"]);

        if (!storage.obsidianApiKey || !storage.vaultPath) {
            showStatus("Please configure Obsidian API Key and save path first.", "error");
            return;
        }

        showStatus("Scanning vault for legacy failed images...", "success");

        var response = await sendChromeMessage('runtime', {
            action: "scanVaultForFailedImages",
            apiKey: storage.obsidianApiKey,
            savePath: storage.vaultPath
        });

        if (response && response.success) {
            showStatus(response.data.message, "success");
            await updateReuploadBadge();
        } else {
            showStatus("❌ Scan failed: " + (response?.error || 'Unknown error'), "error");
        }
    } catch (error) {
        console.error('Scan error:', error);
        showStatus("Error: " + error.message, "error");
    } finally {
        scanBtn.disabled = false;
        scanBtn.textContent = '🔍 Scan vault for legacy failed images';
    }
}

/**
 * 主保存函数
 */
async function saveCurrentTweet() {
    const saveBtn = document.getElementById('saveTweetBtn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
    const { obsidianApiKey, vaultPath, imagePath, typeOptions } = await chrome.storage.local.get(["obsidianApiKey", "vaultPath", "imagePath", "typeOptions"]);

    var picGoConfig = await getPicGoConfig();

    debug('Current storage for save:', {
        hasApiKey: !!obsidianApiKey,
        vaultPath: vaultPath || 'missing',
        imagePath: imagePath || 'missing',
        typeOptions: typeOptions || 'missing',
        picGo: picGoConfig.enabled ? ('enabled @ ' + picGoConfig.url) : 'disabled'
    });

    if (!obsidianApiKey || !vaultPath) {
        showStatus("Please save your configuration first.", "error");
        return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    debug('Current tab:', tab);

    if (!tab || !tab.id || !tab.url) {
        showStatus("Could not find an active tab.", "error");
        return;
    }

    if (!tab.url.includes('twitter.com') && !tab.url.includes('x.com')) {
        showStatus("Please navigate to a Twitter page first.", "error");
        return;
    }

    try {
        const health = await sendChromeMessage('runtime', { action: "checkObsidian", apiKey: obsidianApiKey });
        if (!health?.reachable) {
            showStatus("Could not connect to Obsidian. Make sure Obsidian is running with the Local REST API plugin enabled.", "error");
            return;
        }
    } catch (e) {
        // 后台 Service Worker 可能未就绪，跳过预检继续保存
        debug('Health check skipped:', e.message);
    }

    try {
        showStatus("Analyzing tweet context...", "success");

        const context = await sendChromeMessage('tab', { action: "getTweetContext" }, tab.id);
        debug('Tweet context received:', context);

        if (!context || !context.mainTweetData) {
            showStatus("Could not extract tweet data. Make sure you're on a tweet page.", "error");
            return;
        }

        const { isThread, threadLength, mainTweetData } = context;

        const typeOptionsArray = typeOptions ? typeOptions.split(' ')
            .map(opt => opt.trim())
            .filter(opt => opt.length > 0) : [];

        const result = await showSaveDialog(mainTweetData.name, typeOptionsArray, isThread, threadLength, picGoConfig.enabled);

        if (result === null) {
            showStatus("Save cancelled.", "error");
            return;
        }

        const selectedTypes = result.types;
        const finalTitle = result.title;
        const shouldSaveThread = result.saveThread;
        const shouldSaveComments = result.saveComments;

        debug('Save options selected:', { finalTitle, selectedTypes, shouldSaveThread, shouldSaveComments });

        let action;
        let payload;

        if (shouldSaveThread && isThread) {
            showStatus(`Extracting full thread (${threadLength} tweets)...`, "success");
            const fullThreadData = await sendChromeMessage('tab', { action: "getFullThreadData" }, tab.id);

            if (!fullThreadData || fullThreadData.length === 0) {
                showStatus("Failed to extract full thread data.", "error");
                return;
            }

            action = "saveThreadToObsidian";
            payload = {
                thread: fullThreadData,
                title: finalTitle,
                types: selectedTypes,
                apiKey: obsidianApiKey,
                savePath: vaultPath,
                imagePath: imagePath,
                picGoConfig: picGoConfig
            };
        } else {
            action = "saveToObsidian";
            mainTweetData.name = finalTitle;
            mainTweetData.type = selectedTypes;
            payload = {
                tweet: mainTweetData,
                apiKey: obsidianApiKey,
                savePath: vaultPath,
                imagePath: imagePath,
                picGoConfig: picGoConfig
            };
        }

        // 评论提取
        if (shouldSaveComments) {
            showStatus("Extracting comments...", "success");
            let comments = await sendChromeMessage('tab', { action: "extractCommentsAndChains" }, tab.id);

            if (shouldSaveThread && payload.thread && comments) {
                const threadUrls = new Set(payload.thread.map(t => t.url));
                const originalCommentCount = comments.length;
                comments = filterThreadTweetsFromComments(comments, threadUrls);
                debug(`去重：从 ${originalCommentCount} 条评论项中移除了与 Thread 重复的内容`);
            }

            if (comments && comments.length > 0) {
                payload.comments = comments;
                debug(`添加了 ${comments.length} 条评论到保存数据中`);
            }
        }

        // 保存
        var statusMsg = picGoConfig.enabled
            ? "Uploading images to PicGo & saving to Obsidian..."
            : "Saving to Obsidian...";
        showStatus(statusMsg, "success");

        const response = await sendChromeMessage('runtime', { action, ...payload });
        debug('Save response:', response);
        if (response && response.success) {
            const saveSuccessDiv = document.getElementById('saveSuccess');
            const saveTweetBtn = document.getElementById('saveTweetBtn');
            const statusMessageDiv = document.getElementById('statusMessage');
            const configStatusSection = document.getElementById('configStatusSection');
            const mainSection = document.getElementById('mainSection');

            if (saveSuccessDiv && mainSection) {
                if (saveTweetBtn) {
                    saveTweetBtn.style.display = 'none';
                }
                mainSection.style.display = 'block';

                if (statusMessageDiv) {
                    statusMessageDiv.remove();
                }

                saveSuccessDiv.style.display = 'block';

                const filePathDiv = document.getElementById('savedFilePath');
                if (filePathDiv && response.data?.filePath) {
                    var pathText = '📁 ' + response.data.filePath;
                    if (picGoConfig.enabled) {
                        pathText += '\n🖼️ Images hosted via PicGo (jsDelivr CDN)';
                    }
                    filePathDiv.textContent = pathText;
                }

                if (configStatusSection) {
                    configStatusSection.style.display = 'none';
                }
            }

            // 刷新失败图片 badge
            updateReuploadBadge();

        } else {
            showStatus("❌ Failed to save: " + (response?.error || 'Unknown error'), "error");
        }

    } catch (error) {
        console.error('Error in popup:', error);
        showStatus("Error: " + error.message, "error");
    }
    } finally {
        const btn = document.getElementById('saveTweetBtn');
        if (btn) { btn.disabled = false; btn.textContent = '💾 Save Tweet to Obsidian'; }
    }
}

function sendChromeMessage(target, message, tabId) {
    return new Promise((resolve, reject) => {
        const callback = (response) => {
            if (chrome.runtime.lastError) {
                return reject(new Error(chrome.runtime.lastError.message));
            }
            resolve(response);
        };
        if (target === 'tab') {
            chrome.tabs.sendMessage(tabId, message, callback);
        } else {
            chrome.runtime.sendMessage(message, callback);
        }
    });
}

function filterThreadTweetsFromComments(comments, threadUrls) {
    if (!Array.isArray(comments) || !threadUrls || threadUrls.size === 0) {
        return Array.isArray(comments) ? comments : [];
    }

    return comments
        .map(item => {
            if (Array.isArray(item)) {
                const filteredChain = item.filter(tweet => tweet && tweet.url && !threadUrls.has(tweet.url));
                return filteredChain.length > 0 ? filteredChain : null;
            }

            if (!item || !item.url || threadUrls.has(item.url)) {
                return null;
            }

            return item;
        })
        .filter(Boolean);
}

function showStatus(message, type) {
    if (window._statusHideTimeout) {
        clearTimeout(window._statusHideTimeout);
    }

    const existingStatus = document.getElementById('statusMessage');
    if (existingStatus) {
        existingStatus.remove();
    }

    const statusDiv = document.createElement('div');
    statusDiv.id = 'statusMessage';
    statusDiv.textContent = message;
    statusDiv.className = `status ${type}`;
    statusDiv.style.display = 'block';

    const mainContent = document.getElementById('mainContent');
    const configSection = document.getElementById('configSection');
    if (configSection && configSection.style.display !== 'none') {
        configSection.parentNode.insertBefore(statusDiv, configSection.nextSibling);
    } else if (mainContent) {
        mainContent.appendChild(statusDiv);
    } else {
        document.querySelector('.container').appendChild(statusDiv);
    }

    if (message.includes("saved to Obsidian")) {
        window._statusHideTimeout = setTimeout(() => {
            statusDiv.remove();
        }, 2000);
    } else if (type === 'success') {
        window._statusHideTimeout = setTimeout(() => {
            statusDiv.remove();
        }, 1500);
    }
}

/**
 * 保存对话框
 */
function showSaveDialog(defaultTitle, typeOptions, isThread = false, threadLength = 1, picGoEnabled = false) {
    return new Promise((resolve) => {
        const selectionDiv = document.createElement('div');
        selectionDiv.id = 'saveDialog';
        let settled = false;
        let outsideClickHandler = null;

        const cleanup = () => {
            if (outsideClickHandler) {
                document.removeEventListener('click', outsideClickHandler, true);
                outsideClickHandler = null;
            }
        };

        function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

        let threadCheckboxHTML = '';
        if (isThread) {
            threadCheckboxHTML = `
                <div class="dialog-option-box" style="margin: 10px 0; padding: 8px; background: #f0f3f4; border-radius: 6px;">
                    <label style="display: flex; align-items: center; cursor: pointer; font-size: 13px;">
                        <input type="checkbox" id="saveThreadCheckbox" checked style="width: 16px; height: 16px; margin-right: 8px;">
                        <strong>Save entire thread (${threadLength} tweets)</strong>
                    </label>
                </div>
            `;
        }

        let commentsCheckboxHTML = `
            <div class="dialog-option-box" style="margin: 10px 0; padding: 8px; background: #f0f3f4; border-radius: 6px;">
                <label style="display: flex; align-items: center; cursor: pointer; font-size: 13px;">
                    <input type="checkbox" id="saveCommentsCheckbox" style="width: 16px; height: 16px; margin-right: 8px;">
                    <strong>Save comments</strong>
                </label>
            </div>
        `;

        // PicGo 状态提示
        var picGoNote = '';
        if (picGoEnabled) {
            picGoNote = '<div style="font-size: 10px; color: #7c3aed; margin: 4px 0 0 0; text-align: center;">🖼️ Images will be uploaded to GitHub via PicGo (jsDelivr CDN)</div>';
        }

        selectionDiv.innerHTML = `
            <div style="margin: 8px 0px; padding: 0px 20px; background: #f8fafc; border-radius: 8px;">
                <div class="block align-out">
                  <label class="card-title">编辑标题</label>
                  <textarea id="editTitle"
                    style="width: 100%; box-sizing: border-box; min-height: 80px; padding: var(--v-pad) var(--h-pad); border: 1px solid #cfd9de;
                        border-radius: 6px; font-size: 14px; line-height: 1.5; resize: vertical;
                        background-color: #fff; font-family: inherit; outline: none;">${escHtml(defaultTitle)}</textarea>
                </div>

                ${threadCheckboxHTML}
                ${commentsCheckboxHTML}
                ${picGoNote}

                <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 10px; margin-top: 10px;">
                    <div style="flex: 0 0 auto;">
                        <button id="confirmSave" style="padding: 8px 12px; background: #7c3aed; color: white;
                                                   border: none; border-radius: 8px; cursor: pointer; font-weight: 600;
                                                   font-size: 13px; transition: all 0.15s; height: 36px; box-shadow: 0 2px 6px rgba(124,58,237,0.12);">
                            保存到 Obsidian
                        </button>
                    </div>

                    <div id="selectedTags" class="selected-tags-box" style="flex: 1 1 auto; min-height: 36px; padding: 6px 10px;
                         border: 1px solid #eef2ff; border-radius: 10px; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; background: linear-gradient(180deg,#ffffff,#fbfdff);">
                        <div style="color: #94a3b8; font-size: 12px;" id="selectedTagsPlaceholder">尚未选择标签</div>
                    </div>
                </div>

                <div class="block align-out">
                  <label class="card-title">选择标签</label>
                  <div id="tagOptions" class="card tight" style="max-height: 200px; overflow-y: auto;">
                    <div id="typeCheckboxes" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;">
                        ${typeOptions.map((opt, index) => `
                            <label style="display: flex; align-items: center; cursor: pointer; padding: 2px 4px;
                                       font-size: 12px; white-space: nowrap; overflow: hidden;">
                                <input type="checkbox" value="${escHtml(opt)}" id="type${index}"
                                       style="margin-right: 6px; width: 14px; height: 14px;">
                                <span style="overflow: hidden; text-overflow: ellipsis;">${escHtml(opt)}</span>
                            </label>
                        `).join('')}
                    </div>
                  </div>
                </div>
            </div>
        `;

        const mainContent = document.getElementById('mainContent');
        if (mainContent) {
            mainContent.appendChild(selectionDiv);
        } else {
            const statusDiv = document.getElementById('statusMessage');
            if (statusDiv) {
                statusDiv.parentNode.insertBefore(selectionDiv, statusDiv);
            } else {
                document.querySelector('.container').appendChild(selectionDiv);
            }
        }

        // 标签选择功能
        const selectedTags = selectionDiv.querySelector('#selectedTags');
        const selectedTagsPlaceholder = selectionDiv.querySelector('#selectedTagsPlaceholder');
        const checkboxes = selectionDiv.querySelectorAll('#typeCheckboxes input[type="checkbox"]');

        function updateSelectedTags() {
            const checkedTags = Array.from(checkboxes).filter(cb => cb.checked);
            selectionDiv.querySelectorAll('.selected-pill').forEach(p => p.remove());

            if (checkedTags.length > 0) {
                selectedTagsPlaceholder.style.display = 'none';
                checkedTags.forEach(cb => {
                    const pill = document.createElement('div');
                    pill.className = 'selected-pill';
                    pill.style.cssText = 'display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; ' +
                                      'background: #ede9fe; color: #7c3aed; border-radius: 999px; font-size: 12px;';
                    const pillSpan = document.createElement('span');
                    pillSpan.style.cssText = 'max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
                    pillSpan.textContent = cb.value;
                    pill.appendChild(pillSpan);
                    selectedTags.insertBefore(pill, selectedTagsPlaceholder);
                });
            } else {
                selectedTagsPlaceholder.style.display = 'block';
            }
        }

        checkboxes.forEach(checkbox => checkbox.addEventListener('change', updateSelectedTags));

        // 确认按钮
        document.getElementById('confirmSave').onclick = () => {
            if (settled) return;
            settled = true;
            cleanup();
            const selectedTypes = Array.from(selectionDiv.querySelectorAll('#typeCheckboxes input[type="checkbox"]:checked'))
                .map(checkbox => checkbox.value);
            const editedTitle = document.getElementById('editTitle').value.trim();

            const saveThread = document.getElementById('saveThreadCheckbox')?.checked || false;
            const saveComments = document.getElementById('saveCommentsCheckbox')?.checked || false;

            selectionDiv.remove();

            resolve({
                title: editedTitle || defaultTitle,
                types: selectedTypes,
                saveThread: saveThread,
                saveComments: saveComments
            });
        };

        outsideClickHandler = (e) => {
            if (settled || selectionDiv.contains(e.target)) {
                return;
            }

            settled = true;
            selectionDiv.remove();
            cleanup();
            resolve(null);
        };

        window.setTimeout(() => {
            if (!settled && outsideClickHandler) {
                document.addEventListener('click', outsideClickHandler, true);
            }
        }, 0);

        // 标题文本框自动调整
        const titleTextarea = document.getElementById('editTitle');
        if (titleTextarea) {
            const adjustHeight = () => {
                titleTextarea.style.height = 'auto';
                titleTextarea.style.height = Math.min(titleTextarea.scrollHeight, 120) + 'px';
            };

            titleTextarea.addEventListener('input', adjustHeight);
            setTimeout(adjustHeight, 0);

            titleTextarea.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && e.ctrlKey) {
                    document.getElementById('confirmSave').click();
                }
            });
        }
    });
}
