// content.js - 完整重构版 (支持 Thread 提取)
console.log('Twitter to Obsidian content script loaded');

// 统一的推文数据提取函数
function extractTweetData(tweetElement = null) {
    try {
        const targetElement = tweetElement || document.querySelector('article[data-testid="tweet"]');
        if (!targetElement) {
            debug('No tweet found on current page');
            return null;
        }

        debug('=== 开始提取推文数据 ===');

        // 提取内容和媒体（保持相对位置）
        const contentWithMedia = extractContentWithMedia(targetElement);
        
        // 提取作者信息
        const authorElement = targetElement.querySelector('[data-testid="User-Name"]');
        let authorName = 'Unknown';
        let authorHandle = '';
        
        if (authorElement) {
            const authorLink = authorElement.querySelector('a[role="link"]');
            if (authorLink) {
                authorName = authorLink.querySelector('span')?.innerText || authorLink.innerText;
                authorHandle = authorLink.getAttribute('href') || '';
            }
        }

        // 提取发布时间
        const timeElement = targetElement.querySelector('time');
        const postTimestamp = timeElement ? timeElement.getAttribute('datetime') : new Date().toISOString();

        // 提取推文的唯一链接
        const permalink = timeElement ? timeElement.closest('a')?.getAttribute('href') : null;
        const tweetUrl = permalink ? new URL(permalink, 'https://twitter.com').href : window.location.href;

        // 当前时间
        const saveTimestamp = new Date().toISOString();

        // 提取统计数据
        const getMetric = (testid) => {
            const element = targetElement.querySelector(`[data-testid="${testid}"]`);
            return element ? parseInt(element.getAttribute('aria-label')?.match(/\d+/)?.[0] || '0') : 0;
        };

        // 构建数据
        const result = {
            name: contentWithMedia.text ? contentWithMedia.text.substring(0, 20) + (contentWithMedia.text.length > 20 ? '...' : '') : 'Twitter Post',
            url: tweetUrl, // 使用唯一的推文链接
            type: '',
            sender: authorName,
            postDate: postTimestamp,
            saveDate: saveTimestamp,
            fullContent: contentWithMedia.text,
            contentBlocks: contentWithMedia.blocks, // 包含文本和媒体的混合内容
            metadata: {
                authorHandle: authorHandle,
                authorUrl: authorHandle ? `https://twitter.com${authorHandle}` : '',
                metrics: {
                    likes: getMetric('like'),
                    retweets: getMetric('retweet'),
                    replies: getMetric('reply')
                }
            }
        };
        
        debug('=== 最终提取的数据 ===', result);
        return result;
        
    } catch (error) {
        console.error('Error extracting tweet data:', error);
        return null;
    }
}

// 提取内容和媒体（保持相对位置）
function extractContentWithMedia(tweetElement) {
    debug('开始提取内容和媒体');
    
    // 查找推文内容容器 - 严格模式
    let contentContainer = tweetElement.querySelector('[data-testid="tweetText"]');
    
    if (!contentContainer) {
        debug('严格模式：未找到 [data-testid="tweetText"]，返回空内容。');
        return { text: '', blocks: [] };
    }
    
    debug('找到的内容容器:', {
        element: !!contentContainer,
        selector: contentContainer ? contentContainer.tagName + (contentContainer.className ? '.' + contentContainer.className.split(' ')[0] : '') : 'none'
    });

    const blocks = [];
    let fullText = '';

    // 首先检查并处理引用推文
    const quotedTweetUrl = extractQuotedTweetUrl(tweetElement);
    
    // 使用 TreeWalker 遍历推文内容区域，避免抓取头像等无关内容
    const walker = document.createTreeWalker(
        contentContainer,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
            acceptNode: function(node) {
                // 跳过引用推文容器的内容
                if (node.nodeType === Node.ELEMENT_NODE) {
                    // 新增：跳过时间戳链接
                    if (node.tagName === 'A' && node.querySelector('time')) {
                        debug('发现并拒绝时间戳链接节点:', node);
                        return NodeFilter.FILTER_REJECT;
                    }

                    const isQuoteTweet = node.closest('[data-testid="quote"]') ||
                                       (node.closest('article[data-testid="tweet"]') &&
                                        node.closest('article[data-testid="tweet"]') !== contentContainer.closest('article[data-testid="tweet"]'));
                    if (isQuoteTweet) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    
                    // 跳过用户信息区域（头像、用户名等）
                    const isUserInfo = node.closest('[data-testid="User-Name"]') ||
                                     node.closest('[data-testid="UserAvatar-Container"]') ||
                                     node.closest('[class*="avatar"]') ||
                                     node.closest('[class*="Avatar"]');
                    if (isUserInfo) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    
                    // 跳过操作按钮区域（订阅、关注等）
                    const isActionButton = node.closest('[data-testid="follow"]') ||
                                         node.closest('[data-testid="subscribe"]') ||
                                         node.closest('[class*="follow"]') ||
                                         node.closest('[class*="subscribe"]') ||
                                         node.closest('[class*="button"]') &&
                                         (node.textContent.includes('关注') ||
                                          node.textContent.includes('Follow') ||
                                          node.textContent.includes('订阅') ||
                                          node.textContent.includes('Subscribe'));
                    if (isActionButton) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    // 新增：跳过翻译按钮区域
                    const text = node.textContent || "";
                    if (text.includes('Show translation') || text.includes('翻译帖子') || text.includes('Translate post')) {
                        const isButton = node.tagName === 'BUTTON' || node.closest('button');
                        const hasTranslateIcon = node.querySelector('svg path[d^="M12.745"]');
                        if (isButton || hasTranslateIcon) {
                            debug('发现并拒绝翻译相关节点:', node);
                            return NodeFilter.FILTER_REJECT;
                        }
                    }
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        },
        false
    );

    let currentNode;
    let currentTextBlock = [];
    
    function flushTextBlock() {
        if (currentTextBlock.length > 0) {
            const textContent = currentTextBlock.map(item => item.text).join('');
            if (textContent.trim()) {
                debug('📦 输出文本块:', {
                    content: textContent,
                    items: currentTextBlock.map(item => ({
                        text: item.text,
                        hasLink: !!item.link,
                        linkUrl: item.link?.url
                    }))
                });
                blocks.push({
                    type: 'text',
                    content: textContent,
                    richText: [...currentTextBlock] // 包含样式信息
                });
                fullText += textContent + '\n';
            }
            currentTextBlock = [];
        }
    }

    while (currentNode = walker.nextNode()) {
        if (currentNode.nodeType === Node.TEXT_NODE) {
            const text = currentNode.textContent;
            if (text && text.trim()) {
                const parent = currentNode.parentElement;
                const isBold = isElementBold(parent);
                const linkInfo = parent.closest('a');

                const textData = {
                    text: text,
                    annotations: {
                        bold: isBold,
                        italic: false
                    }
                };

                if (linkInfo && linkInfo.href) {
                    textData.link = { url: linkInfo.href };
                }

                currentTextBlock.push(textData);
            }
        } else if (currentNode.nodeType === Node.ELEMENT_NODE) {
            const tagName = currentNode.tagName.toLowerCase();
            
            // 处理图片 - 遇到图片时先输出之前的文本
            if (tagName === 'img') {
                // 检查图片是否在引用推文中
                const isInQuoteTweet = currentNode.closest('[data-testid="quote"]') ||
                                      (currentNode.closest('article[data-testid="tweet"]') &&
                                       currentNode.closest('article[data-testid="tweet"]') !== contentContainer.closest('article[data-testid="tweet"]'));
                
                // 调试信息：显示图片位置检测详情
                debug('📍 图片位置检测详情:', {
                    src: currentNode.src,
                    isInQuoteTweet: isInQuoteTweet,
                    closestQuote: !!currentNode.closest('[data-testid="quote"]'),
                    closestArticle: !!currentNode.closest('article[data-testid="tweet"]'),
                    contentContainerArticle: !!contentContainer.closest('article[data-testid="tweet"]'),
                    sameArticle: currentNode.closest('article[data-testid="tweet"]') === contentContainer.closest('article[data-testid="tweet"]')
                });
                
                if (isInQuoteTweet) {
                    debug('❌ 跳过引用推文中的图片:', currentNode.src);
                    continue;
                }
                
                debug('发现图片元素:', {
                    src: currentNode.src,
                    dataTestid: currentNode.getAttribute('data-testid'),
                    alt: currentNode.alt,
                    className: currentNode.className,
                    isInQuoteTweet: isInQuoteTweet
                });
                
                // 首先检查是否是emoji图片
                const isEmojiImage = isEmojiImg(currentNode);
                if (isEmojiImage) {
                    debug('✅ 检测到emoji图片，转换为文本:', currentNode.alt);
                    // emoji图片直接作为文本处理，不创建图片块
                    currentTextBlock.push({
                        text: currentNode.alt || '',
                        annotations: { bold: false, italic: false }
                    });
                    continue;
                }
                
                // 扩展图片检测条件 - 只抓取推文内容图片
                const isTweetPhoto = currentNode.getAttribute('data-testid') === 'tweetPhoto';
                const isTwitterImage = currentNode.src.includes('pbs.twimg.com') &&
                                      !currentNode.src.includes('profile_images'); // 排除头像
                const hasImageClass = currentNode.className && (
                    currentNode.className.includes('image') ||
                    currentNode.className.includes('media')
                ) && !currentNode.className.includes('avatar'); // 排除头像
                
                // 新增条件：检查图片是否在推文内容区域内
                const isInContentArea = contentContainer.contains(currentNode);
                
                // 调试信息：显示图片检测详情
                debug('🔍 图片检测详情:', {
                    src: currentNode.src,
                    dataTestid: currentNode.getAttribute('data-testid'),
                    className: currentNode.className,
                    alt: currentNode.alt,
                    isTweetPhoto: isTweetPhoto,
                    isTwitterImage: isTwitterImage,
                    hasImageClass: hasImageClass,
                    isInContentArea: isInContentArea,
                    finalDecision: isTweetPhoto || isTwitterImage || hasImageClass
                });
                
                // 放宽图片检测条件：只要在内容区域内且是Twitter图片，就认为是推文图片
                if ((isTweetPhoto || isTwitterImage || hasImageClass) && isInContentArea) {
                    debug('✅ 检测到推文图片（位置正确）:', currentNode.src);
                    flushTextBlock();
                    
                    blocks.push({
                        type: 'image',
                        url: currentNode.src,
                        // alt: currentNode.alt || '' // !! 已移除 !!
                    });
                } else {
                    debug('❌ 跳过非推文图片（可能是头像）:', {
                        src: currentNode.src,
                        reason: !isInContentArea ? '不在内容区域' :
                               !isTwitterImage ? '不是Twitter图片' :
                               '其他过滤条件'
                    });
                }
            }
            
            // 处理视频
            if (tagName === 'video' || 
                (currentNode.querySelector && currentNode.querySelector('video'))) {
                
                flushTextBlock();
                
                const videoElement = tagName === 'video' ? currentNode : currentNode.querySelector('video');
                if (videoElement) {
                    const videoSrc = videoElement.src || videoElement.querySelector('source')?.src;
                    if (videoSrc) {
                        blocks.push({
                            type: 'video',
                            url: videoSrc
                        });
                    }
                }
            }
            
            // 处理换行
            if (tagName === 'br') {
                currentTextBlock.push({
                    text: '\n',
                    annotations: { bold: false, italic: false }
                });
            }
        }
    }

    // 处理最后剩余的文本
    flushTextBlock();

    // 如果有引用推文，在内容末尾添加引用推文块
    if (quotedTweetUrl) {
        blocks.push({
            type: 'quoted_tweet',
            url: quotedTweetUrl
        });
    }

    // 备用图片检测：如果TreeWalker没有找到图片，直接在整个推文元素中查找
    const imageBlocksCount = blocks.filter(b => b.type === 'image').length;
    if (imageBlocksCount === 0) {
        debug('🔍 TreeWalker未找到图片，启用备用图片检测');
        const allImages = tweetElement.querySelectorAll('img');
        debug('📸 备用检测找到的图片数量:', allImages.length);
        
        allImages.forEach((img, index) => {
            // 检查图片是否在引用推文中
            const isInQuoteTweet = img.closest('[data-testid="quote"]') ||
                                  (img.closest('article[data-testid="tweet"]') &&
                                   img.closest('article[data-testid="tweet"]') !== tweetElement);
            
            if (isInQuoteTweet) {
                debug(`❌ 备用检测跳过引用推文图片 ${index}:`, img.src);
                return;
            }
            
            // 检查是否是emoji图片
            if (isEmojiImg(img)) {
                debug(`✅ 备用检测识别为emoji图片 ${index}:`, img.alt);
                return;
            }
            
            // 检查是否是推文图片
            const isTwitterImage = img.src.includes('pbs.twimg.com') &&
                                  !img.src.includes('profile_images');
            
            if (isTwitterImage) {
                debug(`✅ 备用检测找到推文图片 ${index}:`, img.src);
                blocks.push({
                    type: 'image',
                    url: img.src,
                    // alt: img.alt || '' // !! 已移除 !!
                });
            } else {
                debug(`❌ 备用检测跳过非推文图片 ${index}:`, img.src);
            }
        });
    }

    debug('提取的内容块:', blocks);
    debug('📊 内容块统计:', {
        totalBlocks: blocks.length,
        textBlocks: blocks.filter(b => b.type === 'text').length,
        imageBlocks: blocks.filter(b => b.type === 'image').length,
        videoBlocks: blocks.filter(b => b.type === 'video').length,
        quotedTweetBlocks: blocks.filter(b => b.type === 'quoted_tweet').length,
        fullTextLength: fullText.length,
        fullTextPreview: fullText.substring(0, 100) + (fullText.length > 100 ? '...' : '')
    });
    return {
        text: fullText.trim(),
        blocks: blocks
    };
}

// 替换你原有的 extractQuotedTweetUrl() 函数为以下版本：
function extractQuotedTweetUrl(tweetElement) {
  try {
    // 获取当前推文的 status ID（用于排除自身）
    const currentUrl = window.location.href;
    const currentStatusMatch = currentUrl.match(/\/status\/(\d+)/);
    const currentStatusId = currentStatusMatch ? currentStatusMatch[1] : null;

    // 查找推文文本中所有 /status/ 链接
    const statusLinks = Array.from(tweetElement.querySelectorAll('a[href*="/status/"]'));

    for (const link of statusLinks) {
      const href = link.getAttribute('href');
      const match = href?.match(/^\/\w+\/status\/(\d+)$/);
      if (match) {
        const statusId = match[1];
        // ✅ 排除当前推文自身的链接
        if (statusId === currentStatusId) {
          debug('跳过当前推文自身的链接:', href);
          continue;
        }

        const fullUrl = new URL(href, 'https://twitter.com').href;
        debug('提取到引用推文链接：', fullUrl);
        return fullUrl;
      }
    }

    return null;
  } catch (error) {
    console.error('提取引用推文URL出错:', error);
    return null;
  }
}


// 检查是否是emoji图片
function isEmojiImg(imgElement) {
    if (!imgElement) return false;
    
    const src = imgElement.src || '';
    const alt = imgElement.alt || '';
    const className = imgElement.className || '';
    
    // 条件1: src包含emoji域名（最可靠的判断）
    const hasEmojiDomain = src.includes('twimg.com/emoji') ||
                          src.includes('abs-0.twimg.com/emoji') ||
                          src.includes('abs-1.twimg.com/emoji') ||
                          src.includes('abs-2.twimg.com/emoji');
    
    // 条件2: alt是短字符且不是描述性文本
    const isShortAlt = alt.length <= 3 && alt.length > 0;
    const isDescriptiveAlt = alt.includes(' ') || alt.length > 10; // 排除描述性alt
    
    // 条件3: alt是emoji字符（Unicode范围检查）
    const isEmojiChar = alt.length >= 1 && alt.length <= 3 &&
                       Array.from(alt).every(char => {
                           const code = char.codePointAt(0);
                           // 常见emoji Unicode范围
                           return (code >= 0x1F600 && code <= 0x1F64F) || // 表情符号
                                  (code >= 0x1F300 && code <= 0x1F5FF) || // 杂项符号和象形文字
                                  (code >= 0x1F680 && code <= 0x1F6FF) || // 交通和地图符号
                                  (code >= 0x2600 && code <= 0x26FF) ||   // 杂项符号
                                  (code >= 0x2700 && code <= 0x27BF) ||   // 装饰符号
                                  (code >= 0x1F900 && code <= 0x1F9FF) || // 补充符号和象形文字
                                  (code >= 0x1F1E6 && code <= 0x1F1FF);   // 区域指示符号
                       });
    
    // 条件4: 检查常见的emoji类名
    const hasEmojiClass = className.includes('emoji') ||
                         className.includes('r-4qtqp9') ||
                         className.includes('r-dflpy8') ||
                         className.includes('r-1kqtdi0') ||
                         className.includes('r-1sp51qo');
    
    // 条件5: 检查图片尺寸（emoji通常较小）
    const width = imgElement.width || imgElement.getAttribute('width');
    const height = imgElement.height || imgElement.getAttribute('height');
    const isSmallSize = (width && width <= 24) || (height && height <= 24);
    
    // 主要判断逻辑：有emoji域名 或者 (短字符+emoji类名) 或者 (emoji字符)
    const isEmoji = hasEmojiDomain ||
                   (isShortAlt && hasEmojiClass && !isDescriptiveAlt) ||
                   isEmojiChar;
    
    if (isEmoji) {
        debug('🔍 识别为emoji图片:', {
            src: src.substring(0, 50) + '...',
            alt,
            className: className.substring(0, 30) + '...',
            hasEmojiDomain,
            isShortAlt,
            isEmojiChar,
            hasEmojiClass,
            isSmallSize
        });
    }
    
    return isEmoji;
}

// 改进的加粗检测函数
function isElementBold(element) {
    if (!element) return false;
    
    // 检查标签
    if (element.tagName === 'STRONG' || element.tagName === 'B') {
        return true;
    }
    
    // 检查计算样式
    try {
        const style = window.getComputedStyle(element);
        const fontWeight = style.fontWeight;
        
        // 只有明确设置为 700 或 bold 才认为是加粗
        if (fontWeight === '700' || fontWeight === 'bold') {
            // 进一步验证：检查父元素是否也是加粗，避免继承
            let parent = element.parentElement;
            let parentBold = false;
            for (let i = 0; i < 2 && parent; i++) { // 检查两层父元素
                const parentStyle = window.getComputedStyle(parent);
                if (parentStyle.fontWeight === '700' || parentStyle.fontWeight === 'bold') {
                    parentBold = true;
                    break;
                }
                parent = parent.parentElement;
            }
            
            // 如果父元素不是加粗，当前元素明确加粗，才返回 true
            if (!parentBold) {
                return true;
            }
        }
    } catch (e) {
        console.warn('无法获取元素样式:', e);
    }
    
    return false;
}

/**
 * 新增：检查一个推文元素是否是广告
 * @param {Element} tweetElement
 * @returns {boolean}
 */
function isAdTweet(tweetElement) {
    if (!tweetElement) return false;
    // 查找所有span元素并检查文本内容是否为 "Ad"
    const adSpans = tweetElement.querySelectorAll('span');
    for (const span of adSpans) {
        if (span.textContent.trim() === 'Ad') {
            debug('发现广告推文，将跳过:', tweetElement);
            return true;
        }
    }
    return false;
}

// ==================== Thread 提取逻辑 (新增) ====================
/**
 * 新增：提取作者 Handle 的辅助函数
 * @param {Element} tweetElement
 * @returns {string | null}
 */
function extractAuthorHandle(tweetElement) {
    const authorElement = tweetElement.querySelector('[data-testid="User-Name"]');
    if (authorElement) {
        const authorLink = authorElement.querySelector('a[role="link"]');
        if (authorLink) {
            return authorLink.getAttribute('href'); // e.g., "/sicauman"
        }
    }
    return null;
}

/**
 * 新增：获取当前页面的推文上下文
 * (轻量级检查，只获取第一条推文数据和 Thread 长度)
 */
function getTweetContext() {
    try {
        const allTweetElements = document.querySelectorAll('article[data-testid="tweet"]');
        if (allTweetElements.length === 0) {
            return null;
        }

        let startIndex = 0;
        while(startIndex < allTweetElements.length && isAdTweet(allTweetElements[startIndex])) {
            startIndex++;
        }

        if (startIndex >= allTweetElements.length) {
            debug('页面上只找到了广告推文');
            return null;
        }

        const mainTweetElement = allTweetElements[startIndex];
        const mainAuthorHandle = extractAuthorHandle(mainTweetElement);
        
        if (!mainAuthorHandle) {
             // 无法识别作者，可能在非推文页，仅返回单条
             return {
                isThread: false,
                threadLength: 1,
                mainTweetData: extractTweetData(mainTweetElement)
             };
        }

        let threadLength = 0;
        for (let i = startIndex; i < allTweetElements.length; i++) {
            const el = allTweetElements[i];
            if (isAdTweet(el)) {
                continue; // 跳过广告
            }
            if (extractAuthorHandle(el) === mainAuthorHandle) {
                threadLength++;
            } else {
                // 遇到不同作者，停止计数
                break;
            }
        }
        
        const mainTweetData = extractTweetData(mainTweetElement);
        
        return {
            isThread: threadLength > 1,
            threadLength: threadLength,
            mainTweetData: mainTweetData
        };

    } catch (error) {
        console.error('Error getting tweet context:', error);
        return { isThread: false, threadLength: 1, mainTweetData: extractTweetData() };
    }
}

/**
 * 新增：获取完整的 Thread 数据
 * (重量级操作，提取所有推文)
 */
function getFullThreadData() {
    const threadTweets = [];
    const allTweetElements = document.querySelectorAll('article[data-testid="tweet"]');
    
    if (allTweetElements.length === 0) return [];

    let startIndex = 0;
    while(startIndex < allTweetElements.length && isAdTweet(allTweetElements[startIndex])) {
        startIndex++;
    }

    if (startIndex >= allTweetElements.length) return [];
    
    const mainAuthorHandle = extractAuthorHandle(allTweetElements[startIndex]);
    if (!mainAuthorHandle) {
        // 无作者，只返回第一条非广告推文
        const data = extractTweetData(allTweetElements[startIndex]);
        return data ? [data] : [];
    }

    for (let i = startIndex; i < allTweetElements.length; i++) {
        const tweetElement = allTweetElements[i];
        if (isAdTweet(tweetElement)) {
            debug('在 getFullThreadData 中跳过广告');
            continue; // 跳过广告
        }

        if (extractAuthorHandle(tweetElement) === mainAuthorHandle) {
            const tweetData = extractTweetData(tweetElement);
            if (tweetData) {
                threadTweets.push(tweetData);
            }
        } else {
            break; // 遇到不同作者的真实推文，停止
        }
    }
    return threadTweets;
}

// ==================== 消息与事件处理 ====================

// 修改：原有的消息监听器，增加 Thread 相关 action
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "getTweetContext") {
        // 新增：Popup 打开时请求上下文
        const context = getTweetContext();
        sendResponse(context);
    } else if (request.action === "getFullThreadData") {
        // 新增：用户确认保存 Thread 后，请求完整数据
        const threadData = getFullThreadData();
        sendResponse(threadData);
    } else if (request.action === "extractCommentsAndChains") {
        debug('收到提取评论和对话链的请求');
        const items = extractCommentsAndChains();
        sendResponse(items);
    }
    return true;
});

/**
 * 新增：提取评论和对话链
 * @returns {Array<Object|Array<Object>>} 一个混合数组，包含独立的评论对象和对话链数组
 */
function extractCommentsAndChains() {
    debug('开始提取评论和对话链 (V4 - 用户指定逻辑)');
    const results = [];
    const allTweetElements = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));

    if (allTweetElements.length <= 1) {
        return [];
    }

    let startIndex = 0;
    while (startIndex < allTweetElements.length && (isAdTweet(allTweetElements[startIndex]) || startIndex === 0)) {
        startIndex++;
    }

    // 预处理所有评论，获取数据和分隔符状态
    const allComments = allTweetElements.slice(startIndex).map(el => {
        if (isAdTweet(el)) return null;
        return {
            data: extractTweetData(el),
            hasSeparator: el.querySelector('div.css-175oi2r.r-1bimlpy.r-f8sm7e.r-m5arl1.r-16y2uox.r-14gqq1x') !== null
        };
    }).filter(Boolean); // 过滤掉广告

    let i = 0;
    while (i < allComments.length) {
        const currentComment = allComments[i];

        // 规则 3: 如果当前评论有分隔符，它与下一个评论组成一个链
        if (currentComment.hasSeparator) {
            const currentChain = [currentComment.data];
            let j = i + 1;

            // 规则 4: 只要链中的前一个元素有分隔符，就继续添加下一个元素
            while (j < allComments.length && allComments[j - 1].hasSeparator) {
                currentChain.push(allComments[j].data);
                j++;
            }
            
            debug(`📦 打包一个对话链，从评论 ${i} 开始，共 ${currentChain.length} 条`);
            results.push(currentChain);
            i = j; // 跳过已处理的链
        } else {
            // 规则 2: 如果当前评论没有分隔符，它是独立的
            debug(`📝 添加一个独立评论 (索引 ${i})`);
            results.push(currentComment.data);
            i++;
        }
    }

    debug(`=== 对话链提取完成 === 共找到 ${results.length} 个项目（独立评论或对话链）`);
    const chainCount = results.filter(item => Array.isArray(item)).length;
    const commentCount = results.filter(item => !Array.isArray(item)).length;
    debug(`📊 最终统计: ${chainCount} 个对话链, ${commentCount} 条独立评论`);

    return results;
}