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
        var tweetUrl = permalink ? new URL(permalink, 'https://twitter.com').href : window.location.href;
        // 清理 URL 中可能破坏 YAML 的字符
        tweetUrl = tweetUrl.replace(/[\n\r"\[\]]/g, '').trim();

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
                // ★ 关键修复：文本节点用 parentElement 检查，元素节点用自身检查
                var el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
                if (!el) return NodeFilter.FILTER_ACCEPT;

                // 跳过引用推文容器的内容（文本节点和元素节点都要检查）
                var isQuoteTweet = el.closest('[data-testid="quote"]') ||
                                   (el.closest('article[data-testid="tweet"]') &&
                                    el.closest('article[data-testid="tweet"]') !== contentContainer.closest('article[data-testid="tweet"]'));
                if (isQuoteTweet) {
                    return NodeFilter.FILTER_REJECT;
                }

                // 以下仅对元素节点检查
                if (node.nodeType === Node.ELEMENT_NODE) {
                    // 跳过时间戳链接
                    if (node.tagName === 'A' && node.querySelector('time')) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    // 跳过用户信息区域
                    var isUserInfo = el.closest('[data-testid="User-Name"]') ||
                                     el.closest('[data-testid="UserAvatar-Container"]') ||
                                     el.closest('[class*="avatar"]') ||
                                     el.closest('[class*="Avatar"]');
                    if (isUserInfo) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    // 跳过操作按钮区域
                    var isActionButton = el.closest('[data-testid="follow"]') ||
                                         el.closest('[data-testid="subscribe"]') ||
                                         el.closest('[class*="follow"]') ||
                                         el.closest('[class*="subscribe"]');
                    if (isActionButton) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    // 跳过翻译按钮区域
                    var text = node.textContent || "";
                    if (text.includes('Show translation') || text.includes('翻译帖子') || text.includes('Translate post')) {
                        var isButton = node.tagName === 'BUTTON' || el.closest('button');
                        if (isButton) {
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

    // 如果有引用推文，在内容末尾添加引用推文块（含作者和内容预览）
    if (quotedTweetUrl) {
        var quoteBlock = {
            type: 'quoted_tweet',
            url: quotedTweetUrl
        };
        var quoteContainer = tweetElement.querySelector('[data-testid="quote"]');
        if (quoteContainer) {
            // 提取作者
            var quoteAuthorEl = quoteContainer.querySelector('[data-testid="User-Name"] a[role="link"]');
            if (quoteAuthorEl) {
                quoteBlock.author = quoteAuthorEl.getAttribute('href')?.replace(/^\//, '') || '';
            }
            // 提取引用推文的文字内容
            var quoteTextEl = quoteContainer.querySelector('[data-testid="tweetText"]');
            if (quoteTextEl) {
                quoteBlock.text = (quoteTextEl.innerText || '').trim();
            }
        }
        blocks.push(quoteBlock);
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

// ==================== 长文章 (Article/Note) 检测与提取 ====================

/**
 * 检测当前页面是否是 Twitter 长文章页面
 * 判断：URL 含 /status/，article[data-testid="tweet"] 存在但 tweetText 为空且页面文本 > 500 字
 */
function isArticlePage() {
    const tweetArticle = document.querySelector('article[data-testid="tweet"]');
    if (!tweetArticle) return false;
    const tweetText = tweetArticle.querySelector('[data-testid="tweetText"]');
    if (tweetText && tweetText.innerText.trim().length > 0) return false;
    const allText = (document.body.innerText || '').replace(/\s+/g, '');
    return allText.length > 500;
}

/**
 * 提取长文章数据（含标题、段落结构、链接、图片）
 */
function extractArticleData() {
    try {
        debug('=== 开始提取长文章数据 ===');

        const tweetArticle = document.querySelector('article[data-testid="tweet"]');
        const authorElement = tweetArticle ? tweetArticle.querySelector('[data-testid="User-Name"]') : document.querySelector('[data-testid="User-Name"]');
        let authorName = 'Unknown';
        let authorHandle = '';
        if (authorElement) {
            const authorLink = authorElement.querySelector('a[role="link"]');
            if (authorLink) {
                authorName = authorLink.querySelector('span')?.innerText || authorLink.innerText;
                authorHandle = authorLink.getAttribute('href') || '';
            }
        }

        const timeElement = document.querySelector('time');
        const postTimestamp = timeElement ? timeElement.getAttribute('datetime') : new Date().toISOString();
        const tweetUrl = window.location.href.replace(/[\n\r"\[\]]/g, '').trim();

        // ── 标题：限定在推文 article 内查找，避免抓到 Twitter 全局 UI ──
        let title = '';
        const titleBlacklist = /(快捷键|键盘|问号|cookie|隐私|privacy|policy|accessibility|copyright)/i;
        const searchRoot = tweetArticle || document;

        // 策略1: article 内的 heading
        const headings = searchRoot.querySelectorAll('h1[role="heading"], h1, h2[role="heading"]');
        for (const h of headings) {
            const t = h.innerText.trim();
            if (t && t.length > 2 && t.length < 200 && !titleBlacklist.test(t)) {
                title = t;
                break;
            }
        }

        // 策略2: article 内第一段大号/加粗文本
        if (!title) {
            const candidates = searchRoot.querySelectorAll('[dir="ltr"] span, [dir="auto"] span');
            for (const el of candidates) {
                const t = el.innerText.trim();
                if (t && t.length > 4 && t.length < 200 && !titleBlacklist.test(t)) {
                    const style = getComputedStyle(el);
                    const isLarge = parseFloat(style.fontSize) >= 18;
                    const isBold = parseInt(style.fontWeight) >= 600;
                    if (isLarge || isBold) { title = t; break; }
                }
            }
        }

        // 策略3: document.title 但切掉 Twitter 后缀和 UI 提示
        if (!title) {
            let rawTitle = document.title;
            // 移除 " / X" 或 " / Twitter" 之后的一切
            rawTitle = rawTitle.replace(/\s*[|/]\s*(X|Twitter).*$/i, '');
            // 移除已知的 Twitter UI 文本
            rawTitle = rawTitle.replace(/要查看键盘快捷键按下问号/g, '');
            rawTitle = rawTitle.replace(/Press\s+\?\s+for\s+keyboard\s+shortcuts/gi, '');
            const t = rawTitle.trim();
            if (t && t.length > 2 && !titleBlacklist.test(t)) {
                title = t;
            }
        }

        // ── 定位正文容器 ──
        let container = null;
        for (const sel of ['[data-testid="article"]', '[role="article"]', 'article[tabindex="-1"]']) {
            container = document.querySelector(sel);
            if (container) { debug('文章容器:', sel); break; }
        }
        if (!container) {
            container = findTextRichestElement();
            if (container) debug('自动定位正文区域');
        }

        // ── 提取结构化内容（段落 + 图片 + 链接） ──
        const contentBlocks = [];
        let fullText = '';

        if (container) {
            const { blocks, text } = extractArticleBlocks(container);
            contentBlocks.push(...blocks);
            fullText = text;
        }

        debug('长文章提取结果:', { title, textLength: fullText.length, blocks: contentBlocks.length });

        return {
            name: title || 'Twitter Article',
            url: tweetUrl, type: '',
            sender: authorName, postDate: postTimestamp,
            saveDate: new Date().toISOString(),
            fullContent: fullText.trim(),
            contentBlocks: contentBlocks,
            metadata: {
                authorHandle: authorHandle,
                authorUrl: authorHandle ? `https://twitter.com${authorHandle}` : '',
                metrics: { likes: 0, retweets: 0, replies: 0 }
            }
        };
    } catch (error) {
        console.error('提取长文章数据出错:', error);
        return null;
    }
}

/**
 * 从文章容器提取结构化内容：递归查找真正的段落级元素
 * 返回 { blocks: [], text: string }
 */
function extractArticleBlocks(container) {
    const blocks = [];
    let fullText = '';

    const clone = container.cloneNode(true);

    // 过滤 UI 节点
    const filterSelectors = [
        'nav', 'header', 'footer', 'button',
        '[role="navigation"]', '[role="banner"]', '[role="button"]',
        '[data-testid="User-Name"]', '[data-testid="UserAvatar-Container"]',
        '[data-testid="app-bar-back"]', '[data-testid="app-bar-close"]',
        'time', 'svg'
    ];
    filterSelectors.forEach(sel => clone.querySelectorAll(sel).forEach(el => el.remove()));

    // 递归查找所有「叶子段落」—— 自身是块级、有实质文本、但子节点都不是块级
    const blockTags = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'LI', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
    const paragraphs = [];
    findLeafParagraphs(clone, blockTags, paragraphs);

    // 第一步：提取所有段落，记录视觉特征
    const rawBlocks = [];
    const visibleParas = [];

    paragraphs.forEach(para => {
        // 提取段内图片
        const images = para.querySelectorAll('img[src*="pbs.twimg.com"]');
        images.forEach(img => {
            if (!img.src.includes('profile_images') && !isEmojiImg(img)) {
                rawBlocks.push({ type: 'image', url: img.src });
            }
        });

        const { richText, plainText } = extractRichParagraph(para);
        if (plainText.trim()) {
            const tag = (para.tagName || '').toUpperCase();
            const headingMatch = tag.match(/^H(\d)$/);
            let visualLevel = 0;

            // 先检查语义标签
            if (headingMatch) {
                visualLevel = parseInt(headingMatch[1]);
            } else if (para.getAttribute('role') === 'heading') {
                visualLevel = parseInt(para.getAttribute('aria-level')) || 2;
            } else {
                // Twitter 用 CSS 模拟标题：收集视觉特征
                const style = getComputedStyle(para);
                const fontSize = parseFloat(style.fontSize);
                const fontWeight = parseInt(style.fontWeight) || 400;
                const textLen = plainText.trim().length;
                visibleParas.push({ index: rawBlocks.length, fontSize, fontWeight, textLen, plainText: plainText.trim() });
            }

            const block = {
                type: 'text',
                content: plainText.trim(),
                richText: richText
            };
            if (visualLevel > 0) block.headingLevel = visualLevel;
            rawBlocks.push(block);
        }
    });

    // 第二步：基于视觉特征推断标题（仅对无语义标签的段落）
    if (visibleParas.length >= 2) {
        // 计算中位数字号作为正文基准
        const sizes = visibleParas.map(p => p.fontSize).sort((a, b) => a - b);
        const medianSize = sizes[Math.floor(sizes.length / 2)];

        // 找出视觉突出的段落（字号大 / 加粗 + 短文本）
        const candidates = visibleParas
            .map(p => ({
                ...p,
                score: (p.fontSize / medianSize) * (p.fontWeight >= 600 ? 2 : 1) * (p.textLen < 80 ? 2 : 1)
            }))
            .filter(p => p.fontSize >= medianSize * 1.15 || (p.fontWeight >= 600 && p.textLen < 80));

        // 按分数降序排 → 分数最高的给 H1，依次 H2, H3...
        candidates.sort((a, b) => b.score - a.score);
        candidates.forEach((c, rank) => {
            const level = Math.min(rank + 1, 3); // 最多到 H3
            if (rawBlocks[c.index]) {
                rawBlocks[c.index].headingLevel = level;
            }
        });
    }

    // 第三步：输出到 blocks
    rawBlocks.forEach(block => {
        blocks.push(block);
        if (block.type === 'text') {
            fullText += block.content + '\n\n';
        }
    });

    // 兜底：如果没找到任何段落，整棵树当一段
    if (blocks.length === 0) {
        const { richText, plainText } = extractRichParagraph(clone);
        if (plainText.trim()) {
            blocks.push({ type: 'text', content: plainText.trim(), richText: richText });
            fullText = plainText.trim();
        }
    }

    return { blocks, text: fullText.trim() };
}

/**
 * 递归查找叶子段落：元素是块级 + 有文本 ≥12字 + 子元素中无其他块级
 */
function findLeafParagraphs(el, blockTags, results) {
    const tag = (el.tagName || '').toUpperCase();
    const isBlock = blockTags.has(tag);
    const inlineTags = new Set(['SPAN', 'A', 'STRONG', 'B', 'EM', 'I', 'U', 'CODE', 'BR', 'IMG', 'TEXT', '#text']);

    // 收集子元素（跳过文本节点和 inline）
    const childElements = [];
    for (const child of el.children) {
        const childTag = (child.tagName || '').toUpperCase();
        if (!inlineTags.has(childTag)) {
            childElements.push(child);
        }
    }

    const textLen = (el.innerText || '').trim().length;

    // 叶子段落判定：是块级 + 有文本 + 没有子块级元素
    if (isBlock && textLen >= 12 && childElements.length === 0) {
        results.push(el);
        return;
    }

    // 如果该元素是块级但在同层只有唯一一个子块级，穿透它
    if (isBlock && childElements.length === 1 && textLen < 5000) {
        findLeafParagraphs(childElements[0], blockTags, results);
        return;
    }

    // 否则继续递归
    for (const child of childElements) {
        findLeafParagraphs(child, blockTags, results);
    }
}

/**
 * 从 DOM 节点提取富文本段落
 * 遍历文本节点，识别加粗、斜体、链接
 * 返回 { richText: [{text, annotations, link?}], plainText: string }
 */
function extractRichParagraph(root) {
    const richText = [];
    const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        null,
        false
    );

    let node;
    while (node = walker.nextNode()) {
        const t = node.textContent;
        if (!t || !t.trim()) {
            // 保留空白（空格），但不保留纯换行
            if (t === ' ') richText.push({ text: ' ', annotations: { bold: false, italic: false } });
            continue;
        }

        const parent = node.parentElement;
        const isBold = parent && (parent.tagName === 'STRONG' || parent.tagName === 'B' || parseInt(getComputedStyle(parent).fontWeight) >= 600);
        const isItalic = parent && (parent.tagName === 'EM' || parent.tagName === 'I' || getComputedStyle(parent).fontStyle === 'italic');

        const linkEl = parent ? parent.closest('a') : null;
        const linkInfo = linkEl && linkEl.href ? { url: linkEl.href } : undefined;

        richText.push({
            text: t,
            annotations: { bold: isBold, italic: isItalic },
            ...(linkInfo ? { link: linkInfo } : {})
        });
    }

    const plainText = richText.map(item => item.text).join('').trim();
    return { richText, plainText };
}

/**
 * 查找页面中文本最多的可见容器（跳过导航等 UI）
 */
function findTextRichestElement() {
    let bestEl = null, bestLen = 0;
    for (const el of document.querySelectorAll('div, section, article')) {
        if (el.offsetParent === null) continue;
        if (el.closest('nav, header, footer, aside, [role="navigation"], [role="banner"]')) continue;
        const len = (el.innerText || '').replace(/\s+/g, '').length;
        if (len > 200 && len < 50000 && len > bestLen) { bestLen = len; bestEl = el; }
    }
    return bestEl;
}

// 替换你原有的 extractQuotedTweetUrl() 函数为以下版本：
function extractQuotedTweetUrl(tweetElement) {
  try {
    // 获取当前推文的 status ID（用于排除自身）
    const currentUrl = window.location.href;
    const currentStatusMatch = currentUrl.match(/\/status\/(\d+)/);
    const currentStatusId = currentStatusMatch ? currentStatusMatch[1] : null;

    // 遍历所有包含 /status/ 的链接（和初版一样简单直接）
    const statusLinks = Array.from(tweetElement.querySelectorAll('a[href*="/status/"]'));
    const seenStatusIds = new Set();

    for (const link of statusLinks) {
      const href = link.getAttribute('href');
      if (!href) continue;

      // 从 href 中提取 status ID（支持绝对 URL 和带参数的链接）
      const statusIdMatch = href.match(/\/status\/(\d+)/);
      if (!statusIdMatch) continue;

      const statusId = statusIdMatch[1];

      // 排除当前推文自身的链接
      if (statusId === currentStatusId) continue;
      // 排除已看过的（去重）
      if (seenStatusIds.has(statusId)) continue;
      seenStatusIds.add(statusId);

      // 排除主推文时间戳链接（time 元素的父链接是主推文自己的链接）
      const isMainTweetTimeLink = link.querySelector('time') || link.closest('time');
      if (isMainTweetTimeLink && !link.closest('[data-testid="quote"]')) {
        continue;
      }

      // 构造完整 URL（去掉查询参数）
      var cleanHref = href.split('?')[0].split('#')[0];
      var fullUrl;
      if (cleanHref.startsWith('http')) {
        fullUrl = cleanHref;
      } else {
        fullUrl = 'https://x.com' + cleanHref;
      }

      debug('提取到引用推文链接:', fullUrl);
      return fullUrl;
    }

    debug('未找到引用推文链接');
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
    // 查找所有span元素并检查文本内容是否为 "Ad" 或 "Promoted" (不区分大小写)
    const adSpans = tweetElement.querySelectorAll('span');
    for (const span of adSpans) {
        const text = span.textContent.trim();
        if (text.toLowerCase() === 'ad' || text.toLowerCase() === 'promoted') {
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
 * 补充图片：从整个 article 元素中查找 TreeWalker 遗漏的图片
 * Twitter 在单独推文页面会把图片放在 tweetText 外面的 media gallery 里
 */
function supplementImages(articleElement, tweetData) {
    if (!articleElement || !tweetData || !tweetData.contentBlocks) return;

    var existingImageUrls = new Set();
    tweetData.contentBlocks.forEach(function(block) {
        if (block.type === 'image' && block.url) {
            existingImageUrls.add(block.url.split('?')[0]); // 去掉 query 参数再比较
        }
    });

    var allImages = articleElement.querySelectorAll('img[src*="pbs.twimg.com"]');
    var newImageBlocks = [];

    allImages.forEach(function(img) {
        if (!img.src) return;
        // 排除引用推文
        if (img.closest('[data-testid="quote"]')) return;
        // 排除头像
        if (img.src.includes('profile_images') || img.src.includes('profile_banners')) return;
        // 排除 emoji
        if (isEmojiImg(img)) return;
        // 排除已有的（比较基础 URL，忽略 ?format= 等参数）
        var baseUrl = img.src.split('?')[0];
        if (existingImageUrls.has(baseUrl)) return;
        // 排除太小的图片（可能是图标）
        if (img.width > 0 && img.width < 30) return;
        if (img.height > 0 && img.height < 30) return;

        existingImageUrls.add(baseUrl);
        newImageBlocks.push({ type: 'image', url: img.src });
    });

    // 也检查 <video> 元素
    var allVideos = articleElement.querySelectorAll('video[src]');
    allVideos.forEach(function(video) {
        if (video.src && !video.src.includes('blob:')) {
            // 检查是否已经有这个视频
            var hasVideo = tweetData.contentBlocks.some(function(b) { return b.type === 'video'; });
            if (!hasVideo) {
                newImageBlocks.push({ type: 'video', url: video.src });
            }
        }
    });

    if (newImageBlocks.length > 0) {
        // 在 quoted_tweet 之前插入
        var insertIndex = tweetData.contentBlocks.length;
        for (var i = tweetData.contentBlocks.length - 1; i >= 0; i--) {
            if (tweetData.contentBlocks[i].type === 'quoted_tweet') {
                insertIndex = i;
            }
        }
        newImageBlocks.forEach(function(block, idx) {
            tweetData.contentBlocks.splice(insertIndex + idx, 0, block);
        });
        debug('Supplemented ' + newImageBlocks.length + ' media item(s) from article element');
    }
}

/**
 * 新增：获取当前页面的推文上下文（支持普通推文、Thread、长文章 Article）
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
        const mainTweetData = extractTweetData(mainTweetElement);

        // 判断是否存在评论（页面上推文数量 > 1）
        const hasComments = allTweetElements.length > 1;

        // 补充：确保图片从整个 article 元素中提取（不只是 tweetText 容器）
        if (mainTweetData && mainTweetData.contentBlocks) {
            supplementImages(mainTweetElement, mainTweetData);
        }

        // ===== 长文章检测：普通提取内容为空 → 尝试 Article 模式 =====
        const contentEmpty = !mainTweetData || !mainTweetData.fullContent || mainTweetData.fullContent.trim().length === 0;
        if (contentEmpty && isArticlePage()) {
            debug('检测到长文章，切换到 Article 提取模式');
            const articleData = extractArticleData();
            if (articleData) {
                return { isThread: false, isArticle: true, threadLength: 1, hasComments: hasComments, mainTweetData: articleData };
            }
        }

        if (!mainTweetData) {
            return null;
        }

        if (!mainAuthorHandle) {
            return { isThread: false, isArticle: false, threadLength: 1, hasComments: hasComments, mainTweetData: mainTweetData };
        }

        let threadLength = 0;
        for (let i = startIndex; i < allTweetElements.length; i++) {
            const el = allTweetElements[i];
            if (isAdTweet(el)) continue;
            if (extractAuthorHandle(el) === mainAuthorHandle) {
                threadLength++;
            } else {
                break;
            }
        }

        return {
            isThread: threadLength > 1,
            isArticle: false,
            threadLength: threadLength,
            hasComments: hasComments,
            mainTweetData: mainTweetData
        };

    } catch (error) {
        console.error('Error getting tweet context:', error);
        return { isThread: false, isArticle: false, threadLength: 1, hasComments: false, mainTweetData: extractTweetData() };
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

// ==================== 批量抓取 (Batch Scrape) ====================

var _batchState = null;

/**
 * 从当前 URL 自动检测保存文件夹名
 */
function detectSaveFolder() {
    var path = window.location.pathname.replace(/\/$/, '');
    var parts = path.split('/').filter(Boolean);

    if (parts.length === 0) return 'Timeline';                          // /home
    if (parts[0] === 'i' && parts[1] === 'bookmarks') return 'Bookmarks';
    if (parts[0] === 'search') return 'Search';
    if (parts[0] === 'explore') return 'Explore';
    if (parts[0] === 'notifications') return 'Notifications';
    if (parts[0] === 'home') return 'Timeline';

    // /username 或 /username/status/xxx
    if (parts.length >= 1 && !parts[0].startsWith('i')) {
        return '@' + parts[0];
    }

    return 'Tweets';
}

function startBatchScrape(usernameOrOptions, options) {
    if (_batchState && _batchState.running) {
        debug('Batch already running');
        return;
    }

    // 兼容两种调用方式：
    // - 旧方式: startBatchScrape(username, options)
    // - 新方式: startBatchScrape(null, options) — 直接抓当前页面
    var opts = options || {};
    if (typeof usernameOrOptions === 'object' && usernameOrOptions !== null) {
        opts = usernameOrOptions;
    }

    // 确定保存文件夹
    var folder = opts.customFolder || detectSaveFolder();
    debug('Batch folder determination:', { customFolder: opts.customFolder, detected: detectSaveFolder(), final: folder });

    _batchState = {
        folder: folder,
        options: Object.assign({ includeReplies: true, savePath: '' }, opts),
        collectedUrls: new Set(),
        stats: { success: 0, failed: 0, skipped: 0 },
        phase: 'setup',
        running: true,
        paused: false,
        currentIndex: 0,
        sourceTabId: null
    };

    // 获取当前 tab ID 用于标识本 batch
    try {
        chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
            if (tabs[0] && _batchState) _batchState.sourceTabId = tabs[0].id;
        });
    } catch (e) {}

    clearTimelineMarkers();
    injectBatchOverlay();

    // 等待推文加载
    _batchState.message = '等待页面加载...';
    updateBatchOverlay();

    var waitAttempts = 0;
    var waitForTimeline = setInterval(function() {
        var articles = document.querySelectorAll('article[data-testid="tweet"]');
        waitAttempts++;
        if (articles.length > 0 || waitAttempts >= 20) {
            clearInterval(waitForTimeline);
            if (articles.length > 0) {
                debug('Timeline loaded, found ' + articles.length + ' tweets, starting batch');
                startAutoScroll();
            } else {
                _batchState.phase = 'done';
                _batchState.message = '未找到推文，请确认页面已加载';
                updateBatchOverlay();
            }
        }
    }, 500);
}

// 页面加载时检查是否有待执行的批处理任务（从 sessionStorage 恢复）
function checkPendingBatch() {
    try {
        var pending = sessionStorage.getItem('t2o_batch');
        if (pending) {
            sessionStorage.removeItem('t2o_batch');
            var data = JSON.parse(pending);
            if (data && data.username) {
                debug('Resuming pending batch scrape for @' + data.username);
                // 等页面加载稳定后启动
                setTimeout(function() {
                    startBatchScrape(data.username, data.options || {});
                }, 2000);
            }
        }
    } catch(e) {
        debug('checkPendingBatch error:', e.message);
    }
}

// 监听导航完成事件（SPA 内导航不触发 DOMContentLoaded，用 popstate + MutationObserver 兜底）
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkPendingBatch);
} else {
    checkPendingBatch();
}

function startAutoScroll() {
    _batchState.phase = 'scrolling';
    updateBatchOverlay();

    // 先扫描当前页面上已有的推文 URL
    scanVisibleTweets();

    var scrollCount = 0;
    var lastUrlCount = 0;
    var noNewUrlRounds = 0;   // 连续多少轮没有新 URL
    var noHeightChangeRounds = 0;
    var lastHeight = 0;

    // 用 MutationObserver 监听新推文加载，滚动后等待 DOM 更新
    var newTweetsLoaded = false;
    var observer = new MutationObserver(function() {
        var articles = document.querySelectorAll('article[data-testid="tweet"]');
        if (articles.length > 0) {
            newTweetsLoaded = true;
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    function doScroll() {
        if (!_batchState || !_batchState.running) {
            observer.disconnect();
            return;
        }
        if (_batchState.paused) {
            setTimeout(doScroll, 500);
            return;
        }

        scrollCount++;
        _batchState.message = '正在加载推文... (第 ' + scrollCount + ' 次滚动, 已发现 ' + _batchState.collectedUrls.size + ' 条)';
        updateBatchOverlay();

        // 滚动
        newTweetsLoaded = false;
        window.scrollBy({ top: 1000, behavior: 'smooth' });

        // 滚动后等待新内容加载（最多等 5 秒）
        var waitTime = 0;
        var waitForLoad = setInterval(function() {
            waitTime += 500;

            // 扫描新出现的推文
            scanVisibleTweets();

            // 检查是否有新 URL 或新 DOM 节点
            var currentUrlCount = _batchState.collectedUrls.size;
            var currentHeight = document.documentElement.scrollHeight;

            if (currentUrlCount > lastUrlCount) {
                // 有新 URL → 继续滚动
                lastUrlCount = currentUrlCount;
                noNewUrlRounds = 0;
                clearInterval(waitForLoad);
                setTimeout(doScroll, 500);
                return;
            }

            if (newTweetsLoaded) {
                // DOM 有更新但没扫到新 URL，可能还在渲染
                newTweetsLoaded = false;
                if (waitTime < 3000) return; // 继续等
            }

            if (waitTime >= 3000) {
                clearInterval(waitForLoad);

                // 检查页面高度变化
                if (currentHeight === lastHeight) {
                    noHeightChangeRounds++;
                } else {
                    noHeightChangeRounds = 0;
                    lastHeight = currentHeight;
                }

                noNewUrlRounds++;
                debug('Scroll #' + scrollCount + ': no new URLs for ' + noNewUrlRounds + ' rounds, height unchanged for ' + noHeightChangeRounds + ' rounds');

                // 判定到底条件：连续 8 轮无新 URL 且页面高度不再变化
                // 或者进度条消失且连续 5 轮无新 URL
                var progressBar = document.querySelector('[role="progressbar"]');
                var noProgress = !progressBar && noNewUrlRounds >= 5;
                var noMoreContent = noHeightChangeRounds >= 3 && noNewUrlRounds >= 8;

                if (noProgress || noMoreContent) {
                    observer.disconnect();
                    var finalCount = _batchState.collectedUrls.size;
                    debug('Batch scroll complete, ' + finalCount + ' unique tweet URLs collected');
                    _batchState.message = '滚动完成，共发现 ' + finalCount + ' 条推文';
                    updateBatchOverlay();
                    saveAllCollectedTweets();
                    return;
                }

                // 还没到底，再扫一次确保不漏，然后继续滚动
                scanVisibleTweets();
                setTimeout(doScroll, 300);
            }
        }, 500);
    }

    // 开始第一次滚动
    setTimeout(doScroll, 1000);
}

/**
 * 扫描当前 DOM 中可见的推文 article，实时提取 URL 存入 Set
 * 关键：只存 URL 字符串，不存 DOM 引用（避免虚拟滚动回收导致失效）
 */
function scanVisibleTweets() {
    var articles = document.querySelectorAll('article[data-testid="tweet"]');
    articles.forEach(function(el) {
        if (isAdTweet(el)) return;

        var tweetUrl = extractTweetUrlFromElement(el);
        if (tweetUrl && !_batchState.collectedUrls.has(tweetUrl)) {
            _batchState.collectedUrls.add(tweetUrl);
        }
    });
}

/**
 * 从推文 article 元素中提取推文 URL
 * 策略：先找 time 元素的父链接，找不到再搜索所有 /status/ 链接
 */
function extractTweetUrlFromElement(el) {
    // 策略 1: time 元素的父链接（最可靠）
    var timeElement = el.querySelector('time');
    if (timeElement) {
        var timeLink = timeElement.closest('a');
        if (timeLink && timeLink.getAttribute('href')) {
            var href = timeLink.getAttribute('href');
            if (href.match(/\/status\/\d+/)) {
                return new URL(href, 'https://twitter.com').href;
            }
        }
    }

    // 策略 2: 搜索所有 /status/ 链接，排除引用推文
    var allLinks = el.querySelectorAll('a[href*="/status/"]');
    for (var i = 0; i < allLinks.length; i++) {
        var linkHref = allLinks[i].getAttribute('href');
        // 匹配 /username/status/id 模式（单条推文链接）
        if (linkHref && linkHref.match(/^\/[^\/]+\/status\/\d+$/)) {
            // 排除引用推文（在 quote 容器内的链接）
            if (!allLinks[i].closest('[data-testid="quote"]')) {
                return new URL(linkHref, 'https://twitter.com').href;
            }
        }
    }

    // 策略 3: 放宽匹配，任何包含 /status/ 的链接
    for (var j = 0; j < allLinks.length; j++) {
        var anyHref = allLinks[j].getAttribute('href');
        if (anyHref && anyHref.match(/\/status\/\d+/) && !allLinks[j].closest('[data-testid="quote"]')) {
            return new URL(anyHref, 'https://twitter.com').href;
        }
    }

    return null;
}

function saveAllCollectedTweets() {
    // 最后再扫一次当前页面，确保不漏
    scanVisibleTweets();

    var tweetUrls = Array.from(_batchState.collectedUrls);

    if (tweetUrls.length === 0) {
        _batchState.phase = 'done';
        _batchState.message = '未找到可保存的推文';
        updateBatchOverlay();
        sendBatchProgress({ status: 'done', message: _batchState.message, stats: _batchState.stats });
        return;
    }

    // 构建保存路径
    var baseSavePath = _batchState.options.savePath || 'Tweets';
    var saveFolder = baseSavePath.replace(/\/$/, '') + '/' + _batchState.folder;

    _batchState.phase = 'saving';
    _batchState.message = '收集完成，共 ' + tweetUrls.length + ' 条推文，开始逐条提取...';
    updateBatchOverlay();

    // 发送 URL 列表给 background，由它逐条打开 tab 提取并保存
    chrome.runtime.sendMessage({
        action: 'startBatchExtract',
        tweetUrls: tweetUrls,
        savePath: saveFolder,
        options: _batchState.options
    });

    // 之后的进度由 background 通过 batchProgress 消息推送
}

function stopBatchScrape() {
    if (!_batchState) return;
    _batchState.running = false;
    _batchState.phase = 'done';
    removeBatchOverlay();
    // 通知 background 停止逐条提取
    try { chrome.runtime.sendMessage({ action: 'stopBatchExtract' }); } catch(e) {}
    sendBatchProgress({ status: 'stopped', message: '已停止', stats: _batchState.stats });
    _batchState = null;
}

function pauseBatchScrape() {
    if (!_batchState) return;
    _batchState.paused = !_batchState.paused;
    var btn = document.getElementById('batchPauseBtn');
    if (btn) btn.textContent = _batchState.paused ? '继续' : '暂停';
    sendBatchProgress({ status: _batchState.paused ? 'paused' : 'resumed', stats: _batchState.stats });
}

function sendBatchProgress(data) {
    try {
        // 附加 batchId 用于区分不同 tab 的 batch
        if (_batchState && _batchState.sourceTabId) {
            data.batchId = _batchState.sourceTabId;
        }
        chrome.runtime.sendMessage({ action: 'batchProgress', data: data });
    } catch(e) {
        debug('Could not send batch progress:', e.message);
    }
}

// ── Timeline 标记 ──

function clearTimelineMarkers() {
    var markers = document.querySelectorAll('.t2o-batch-marker');
    markers.forEach(function(m) { m.remove(); });
}

function markTimelineTweet(element, status) {
    if (!element) return;
    var existing = element.querySelector('.t2o-batch-marker');
    if (existing) existing.remove();

    var marker = document.createElement('div');
    marker.className = 't2o-batch-marker';
    marker.style.cssText = 'position:absolute;top:4px;right:4px;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;z-index:1000;pointer-events:none;';

    if (status === 'saved') {
        marker.style.background = '#2da44e'; marker.style.color = '#fff'; marker.textContent = '✓ 已保存';
    } else if (status === 'skipped') {
        marker.style.background = '#8b949e'; marker.style.color = '#fff'; marker.textContent = '— 跳过';
    } else {
        marker.style.background = '#cf222e'; marker.style.color = '#fff'; marker.textContent = '✗ 失败';
    }

    element.style.position = 'relative';
    element.appendChild(marker);
}

// ── Overlay UI ──

var _overlayPinned = false; // false=悬浮, true=固定右侧

function injectBatchOverlay() {
    if (document.getElementById('t2oBatchOverlay')) return;

    var overlay = document.createElement('div');
    overlay.id = 't2oBatchOverlay';
    overlay.style.cssText = 'position:fixed;top:12px;right:12px;width:280px;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:14px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#e6edf3;box-shadow:0 4px 24px rgba(0,0,0,.5);transition:all .25s ease;';

    overlay.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
      '<span style="font-size:13px;font-weight:700;">🔄 批量抓取</span>' +
      '<div style="display:flex;gap:4px;">' +
      '<button id="batchPinBtn" style="background:none;border:none;color:#8b949e;font-size:13px;cursor:pointer;padding:2px 4px;" title="固定到右侧">📌</button>' +
      '<button id="batchMinBtn" style="background:none;border:none;color:#8b949e;font-size:14px;cursor:pointer;padding:2px 4px;" title="最小化">─</button>' +
      '<button id="batchCloseBtn" style="background:none;border:none;color:#8b949e;font-size:16px;cursor:pointer;display:none;" title="关闭">✕</button></div></div>' +
      '<div id="batchOverlayContent" style="font-size:12px;line-height:1.6;"></div>' +
      '<div style="display:flex;gap:6px;margin-top:10px;">' +
      '<button id="batchPauseBtn" onclick="event.stopPropagation();pauseBatchScrape();" style="flex:1;padding:5px;background:#21262d;border:1px solid #30363d;color:#e6edf3;border-radius:6px;cursor:pointer;font-size:12px;">暂停</button>' +
      '<button id="batchStopBtn" onclick="event.stopPropagation();stopBatchScrape();" style="flex:1;padding:5px;background:#490202;border:1px solid #cf222e;color:#f85149;border-radius:6px;cursor:pointer;font-size:12px;">停止</button></div>';

    // 最小化状态条
    var miniBar = document.createElement('div');
    miniBar.id = 't2oBatchMiniBar';
    miniBar.style.cssText = 'position:fixed;top:12px;right:12px;background:#0d1117;border:1px solid #30363d;border-radius:8px;padding:6px 12px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#e6edf3;box-shadow:0 4px 24px rgba(0,0,0,.5);cursor:pointer;font-size:12px;display:none;align-items:center;gap:8px;transition:all .25s ease;';
    miniBar.innerHTML = '<span id="batchMiniIcon">⏳</span><span id="batchMiniText">批量抓取中...</span>';
    document.body.appendChild(miniBar);

    document.body.appendChild(overlay);

    document.getElementById('batchPinBtn').addEventListener('click', function() { togglePinOverlay(); });
    document.getElementById('batchMinBtn').addEventListener('click', function() { minimizeBatchOverlay(); });
    document.getElementById('batchCloseBtn').addEventListener('click', function() { removeBatchOverlay(); });
    document.getElementById('batchPauseBtn').addEventListener('click', function() { pauseBatchScrape(); });
    document.getElementById('batchStopBtn').addEventListener('click', function() { stopBatchScrape(); });
    miniBar.addEventListener('click', function() { restoreBatchOverlay(); });

    // 全局快捷键
    bindOverlayShortcuts();

    // 自动恢复 watchdog
    startOverlayWatchdog();
}

function togglePinOverlay() {
    _overlayPinned = !_overlayPinned;
    var overlay = document.getElementById('t2oBatchOverlay');
    var pinBtn = document.getElementById('batchPinBtn');
    if (!overlay) return;

    if (_overlayPinned) {
        // 固定到右侧：全高侧边栏
        overlay.style.cssText = 'position:fixed;top:0;right:0;width:260px;height:100vh;background:#0d1117;border-left:1px solid #30363d;border-radius:0;padding:14px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#e6edf3;box-shadow:-4px 0 24px rgba(0,0,0,.5);transition:all .25s ease;overflow-y:auto;pointer-events:auto;';
        if (pinBtn) { pinBtn.textContent = '📌'; pinBtn.title = '取消固定'; pinBtn.style.color = '#a371f7'; }
    } else {
        // 恢复悬浮
        overlay.style.cssText = 'position:fixed;top:12px;right:12px;width:280px;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:14px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#e6edf3;box-shadow:0 4px 24px rgba(0,0,0,.5);transition:all .25s ease;';
        if (pinBtn) { pinBtn.textContent = '📌'; pinBtn.title = '固定到右侧'; pinBtn.style.color = '#8b949e'; }
    }
}

function bindOverlayShortcuts() {
    document.addEventListener('keydown', function(e) {
        if (!_batchState || !_batchState.running) return;
        // Ctrl+Shift+P = 暂停/继续
        if (e.ctrlKey && e.shiftKey && e.key === 'P') {
            e.preventDefault();
            pauseBatchScrape();
        }
        // Ctrl+Shift+S = 停止
        if (e.ctrlKey && e.shiftKey && e.key === 'S') {
            e.preventDefault();
            stopBatchScrape();
        }
        // Ctrl+Shift+M = 最小化/恢复
        if (e.ctrlKey && e.shiftKey && e.key === 'M') {
            e.preventDefault();
            var overlay = document.getElementById('t2oBatchOverlay');
            if (overlay && overlay.style.display === 'none') {
                restoreBatchOverlay();
            } else {
                minimizeBatchOverlay();
            }
        }
    });
}

function minimizeBatchOverlay() {
    var overlay = document.getElementById('t2oBatchOverlay');
    var miniBar = document.getElementById('t2oBatchMiniBar');
    if (overlay) overlay.style.display = 'none';
    if (miniBar) {
        miniBar.style.display = 'flex';
        updateMiniBar();
    }
}

function restoreBatchOverlay() {
    var overlay = document.getElementById('t2oBatchOverlay');
    var miniBar = document.getElementById('t2oBatchMiniBar');
    if (overlay) overlay.style.display = 'block';
    if (miniBar) miniBar.style.display = 'none';
}

function updateMiniBar() {
    var icon = document.getElementById('batchMiniIcon');
    var text = document.getElementById('batchMiniText');
    if (!_batchState || !icon || !text) return;

    var s = _batchState.stats;
    var phase = _batchState.phase;
    if (phase === 'done') {
        icon.textContent = '✅';
        text.textContent = '完成 ✓' + s.success + ' ✗' + s.failed;
    } else if (phase === 'saving') {
        icon.textContent = '💾';
        text.textContent = s.success + '/' + (_batchState.collectedUrls ? _batchState.collectedUrls.size : '?') + ' 已保存';
    } else {
        icon.textContent = '⏳';
        text.textContent = _batchState.message || '抓取中...';
    }
}

// 监控 overlay 是否被外部因素（Twitter DOM 刷新）移除，自动恢复
var _overlayWatchdog = null;
function startOverlayWatchdog() {
    if (_overlayWatchdog) return;
    _overlayWatchdog = setInterval(function() {
        if (!_batchState || !_batchState.running) {
            clearInterval(_overlayWatchdog);
            _overlayWatchdog = null;
            return;
        }
        // 检查 overlay 和 miniBar 是否还在 DOM 中
        var overlay = document.getElementById('t2oBatchOverlay');
        var miniBar = document.getElementById('t2oBatchMiniBar');
        if (!overlay || !miniBar) {
            debug('Overlay was removed externally, re-injecting...');
            // 清理残留
            if (overlay) overlay.remove();
            if (miniBar) miniBar.remove();
            // 重新注入
            injectBatchOverlay();
            updateBatchOverlay();
        }
    }, 3000);
}

function updateBatchOverlay() {
    var content = document.getElementById('batchOverlayContent');
    if (!content || !_batchState) return;

    var s = _batchState.stats;
    var statusIcon = { setup: '⏳', scrolling: '🔍', saving: '💾', done: '✅', error: '❌' }[_batchState.phase] || '⏳';

    var html = '<div style="color:#8b949e;">' + (_batchState.folder || '当前页面') + '</div>';
    html += '<div>' + statusIcon + ' ' + (_batchState.message || '') + '</div>';

    if (_batchState.phase === 'scrolling') {
        html += '<div style="margin-top:6px;color:#58a6ff;">已发现 ' + _batchState.collectedUrls.size + ' 条推文</div>';
    } else if (_batchState.phase === 'saving') {
        var pct = _batchState.saveElements ? Math.round((_batchState.currentIndex / _batchState.saveElements.length) * 100) : 0;
        html += '<div style="margin-top:8px;background:#21262d;border-radius:4px;height:6px;overflow:hidden;"><div style="width:' + pct + '%;height:100%;background:#a371f7;border-radius:4px;transition:width .3s;"></div></div>';
        html += '<div style="margin-top:6px;display:flex;justify-content:space-between;">' +
          '<span style="color:#3fb950;">✓ ' + s.success + '</span>' +
          '<span style="color:#8b949e;">— ' + s.skipped + '</span>' +
          '<span style="color:#f85149;">✗ ' + s.failed + '</span></div>';
    } else if (_batchState.phase === 'done') {
        html += '<div style="margin-top:8px;display:flex;gap:12px;">' +
          '<span style="color:#3fb950;">✓ ' + s.success + ' 成功</span>' +
          '<span style="color:#8b949e;">— ' + s.skipped + ' 跳过</span>' +
          '<span style="color:#f85149;">✗ ' + s.failed + ' 失败</span></div>';

        // 批量完成时显示关闭按钮，隐藏暂停/停止
        var closeBtn = document.getElementById('batchCloseBtn');
        var minBtn = document.getElementById('batchMinBtn');
        var pauseBtn = document.getElementById('batchPauseBtn');
        var stopBtn = document.getElementById('batchStopBtn');
        if (closeBtn) closeBtn.style.display = 'inline';
        if (minBtn) minBtn.style.display = 'none';
        if (pauseBtn) pauseBtn.style.display = 'none';
        if (stopBtn) stopBtn.style.display = 'none';
    }

    content.innerHTML = html;

    // 同步更新最小化状态条
    updateMiniBar();
}

function removeBatchOverlay() {
    var overlay = document.getElementById('t2oBatchOverlay');
    if (overlay) overlay.remove();
}

// ── 保存进度浮窗 ──

function showSaveOverlay(message, step, totalSteps, isSuccess, isError) {
    var overlay = document.getElementById('t2oSaveOverlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 't2oSaveOverlay';
        overlay.style.cssText = 'position:fixed;top:12px;right:12px;width:260px;background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:12px 14px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#e6edf3;box-shadow:0 4px 24px rgba(0,0,0,.5);transition:opacity .3s,transform .3s;opacity:0;transform:translateY(-8px);';
        document.body.appendChild(overlay);
        // 触发动画
        requestAnimationFrame(function() { overlay.style.opacity = '1'; overlay.style.transform = 'translateY(0)'; });
    }

    var borderColor = isError ? '#cf222e' : isSuccess ? '#2da44e' : '#30363d';
    overlay.style.borderColor = borderColor;

    var icon = isError ? '❌' : isSuccess ? '✅' : '💾';
    var html = '<div style="display:flex;align-items:center;gap:8px;">';
    html += '<span style="font-size:16px;">' + icon + '</span>';
    html += '<div style="flex:1;min-width:0;">';
    html += '<div style="font-size:12px;font-weight:600;">Tweet → Obsidian</div>';
    html += '<div style="font-size:11px;color:#8b949e;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (message || '处理中...') + '</div>';

    if (step && totalSteps) {
        var pct = Math.round((step / totalSteps) * 100);
        html += '<div style="margin-top:6px;background:#21262d;border-radius:3px;height:4px;overflow:hidden;">';
        html += '<div style="width:' + pct + '%;height:100%;background:#a371f7;border-radius:3px;transition:width .3s;"></div>';
        html += '</div>';
    }

    html += '</div></div>';
    overlay.innerHTML = html;
    overlay.style.display = 'block';
}

function hideSaveOverlay() {
    var overlay = document.getElementById('t2oSaveOverlay');
    if (overlay) {
        overlay.style.opacity = '0';
        overlay.style.transform = 'translateY(-8px)';
        setTimeout(function() { overlay.remove(); }, 300);
    }
}

// ==================== SPA 路由监听 ====================

(function() {
    let lastUrl = location.href;

    function onUrlChange() {
        if (location.href !== lastUrl) {
            lastUrl = location.href;
            debug('SPA URL 变化:', lastUrl);
        }
    }

    // 监听浏览器前进/后退
    window.addEventListener('popstate', onUrlChange);

    // 劫持 history API 监听 SPA 内部跳转
    const origPush = history.pushState;
    history.pushState = function() {
        origPush.apply(this, arguments);
        window.dispatchEvent(new Event('urlchange'));
    };
    const origReplace = history.replaceState;
    history.replaceState = function() {
        origReplace.apply(this, arguments);
        window.dispatchEvent(new Event('urlchange'));
    };
    window.addEventListener('urlchange', onUrlChange);
})();

// ==================== 消息与事件处理 ====================

// 修改：原有的消息监听器，增加 Thread 和 Batch 相关 action
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "ping") {
        sendResponse({ status: "pong" });
    } else if (request.action === "getTweetContext") {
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
    } else if (request.action === "startBatchScrape") {
        startBatchScrape(request.username, request.options || {});
        sendResponse({ success: true });
    } else if (request.action === "stopBatchScrape") {
        stopBatchScrape();
        sendResponse({ success: true });
    } else if (request.action === "pauseBatchScrape") {
        pauseBatchScrape();
        sendResponse({ success: true });
    } else if (request.action === "getBatchStatus") {
        sendResponse({ running: !!_batchState && _batchState.running, state: _batchState });
    } else if (request.action === "scrollForComments") {
        // 合并滚动+提取：在底部位置直接提取，避免虚拟滚动卸载已加载的评论
        var lastCommentCount = 0;
        var noNewCount = 0;
        var maxScrolls = 50;
        var noContentChangeRounds = 0;
        var lastPageHeight = 0;

        function countComments() {
            return document.querySelectorAll('article[data-testid="tweet"]').length - 1;
        }

        var scrollTimer = setInterval(function() {
            window.scrollBy({ top: 1200, behavior: 'smooth' });

            setTimeout(function() {
                var currentCount = countComments();
                var currentHeight = document.documentElement.scrollHeight;

                if (currentCount > lastCommentCount) {
                    lastCommentCount = currentCount;
                    noNewCount = 0;
                    noContentChangeRounds = 0;
                } else {
                    noNewCount++;
                }

                if (currentHeight === lastPageHeight) {
                    noContentChangeRounds++;
                } else {
                    noContentChangeRounds = 0;
                }
                lastPageHeight = currentHeight;
                maxScrolls--;

                var reachedEnd = (noNewCount >= 5 && noContentChangeRounds >= 3) || maxScrolls <= 0;

                if (reachedEnd) {
                    clearInterval(scrollTimer);

                    debug('Comment scroll done, found ' + lastCommentCount + ' comments, extracting at current position...');

                    // ★ 关键：在当前位置直接提取评论，不滚回顶部
                    var comments = extractCommentsAndChains();

                    // 提取完成后再滚回顶部
                    window.scrollTo({ top: 0, behavior: 'smooth' });

                    debug('Extracted ' + comments.length + ' comment items');
                    sendResponse({ success: true, commentCount: lastCommentCount, comments: comments });
                }
            }, 800);
        }, 1500);
        return true; // async response
    } else if (request.action === "saveProgress") {
        // 单条保存的实时进度 → 在 Twitter 页面上显示浮窗
        var d = request.data;
        if (d) {
            showSaveOverlay(d.message, d.step, d.totalSteps);
        }
    } else if (request.action === "saveComplete") {
        // 保存完成 → 显示结果后自动消失
        var d = request.data;
        if (d && d.success) {
            showSaveOverlay('已保存到 Obsidian', null, null, true);
            setTimeout(hideSaveOverlay, 3000);
        } else {
            showSaveOverlay('保存失败: ' + (d && d.error || '未知错误'), null, null, false, true);
            setTimeout(hideSaveOverlay, 5000);
        }
    } else if (request.action === "batchProgress") {
        // 来自 background 的进度更新
        var d = request.data;
        if (!d) return;

        // 如果进度消息带有 batchId，只接收自己发起的 batch
        if (d.batchId && _batchState && _batchState.sourceTabId && d.batchId !== _batchState.sourceTabId) {
            return; // 不是本 tab 的 batch，忽略
        }

        // 把进度写到页面标题，tab 标签直接可见
        if (d.current && d.total) {
            document.title = '[' + d.current + '/' + d.total + '] ' + (d.stats ? '✓' + d.stats.success + ' ✗' + d.stats.failed + ' —' + d.stats.skipped : '') + ' 批量抓取中';
        } else if (d.status === 'done') {
            document.title = '✅ 批量完成 — ✓' + (d.stats ? d.stats.success : 0);
        } else if (d.status === 'stopped') {
            document.title = '⏹ 已停止 — ✓' + (d.stats ? d.stats.success : 0);
        }

        // 同时更新 overlay（如果存在）
        if (_batchState) {
            _batchState.message = d.message || _batchState.message;
            if (d.stats) _batchState.stats = d.stats;
            if (d.current && d.total) {
                _batchState.message = '提取中: ' + d.current + '/' + d.total;
            }
            if (d.status === 'done' || d.status === 'stopped') {
                _batchState.phase = 'done';
                _batchState.message = d.message || '完成';
            }
            updateBatchOverlay();
        }
    }
    return true;
});

/**
 * 检查推文是否看起来像机器人/垃圾评论
 * @param {Element} tweetElement
 * @returns {boolean} true 表示应该跳过
 */
function isSpamOrBot(tweetElement) {
    if (!tweetElement) return true;

    // 1. 检查是否有 "Promoted" / "推广" 标记
    var promotedTexts = ['Promoted', '推广', '已推广'];
    var spans = tweetElement.querySelectorAll('span');
    for (var i = 0; i < spans.length; i++) {
        if (promotedTexts.indexOf(spans[i].textContent.trim()) !== -1) return true;
    }

    // 2. 提取评论文本，检查是否过于简短（纯 emoji / 单字符 / 纯链接）
    var tweetText = tweetElement.querySelector('[data-testid="tweetText"]');
    if (tweetText) {
        var text = (tweetText.innerText || '').trim();

        // 空内容或极短（≤2 个字符，排除纯 emoji）
        var textWithoutEmoji = text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1F1E6}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu, '').trim();
        if (textWithoutEmoji.length <= 2) return true;

        // 常见垃圾评论模式
        var spamPatterns = [
            /^(follow|关注|互关|互粉|check my|看我)/i,
            /^(dm me|私信我|pm me)/i,
            /\b(airdrop|空投|免费领|giveaway|赠币)\b/i,
            /\b(earn \$|赚\d|日入|月入|被动收入)\b/i
        ];
        for (var p = 0; p < spamPatterns.length; p++) {
            if (spamPatterns[p].test(text)) return true;
        }
    }

    // 3. 检查互动指标：0 赞 0 转 0 评 的评论通常是低质量的
    var likeBtn = tweetElement.querySelector('[data-testid="like"]');
    var retweetBtn = tweetElement.querySelector('[data-testid="retweet"]');
    if (likeBtn && retweetBtn) {
        var likeCount = parseInt(likeBtn.getAttribute('aria-label')?.match(/\d+/)?.[0] || '0');
        var retweetCount = parseInt(retweetBtn.getAttribute('aria-label')?.match(/\d+/)?.[0] || '0');
        // 全零互动 + 文字很短 → 可能是低质量回复
        if (likeCount === 0 && retweetCount === 0 && tweetText) {
            var contentLen = (tweetText.innerText || '').trim().length;
            if (contentLen < 15) return true;
        }
    }

    return false;
}

/**
 * 新增：提取评论和对话链
 * @returns {Array<Object|Array<Object>>} 一个混合数组，包含独立的评论对象和对话链数组
 */
function extractCommentsAndChains() {
    debug('开始提取评论和对话链 (V6 筛选逻辑)');
    const results = [];
    const allTweetElements = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));

    if (allTweetElements.length <= 1) {
        return [];
    }

    // 获取主博主 handle
    const mainAuthorHandle = extractAuthorHandle(allTweetElements[0]);

    // 跳过主推文和广告
    let startIndex = 0;
    while (startIndex < allTweetElements.length && (isAdTweet(allTweetElements[startIndex]) || startIndex === 0)) {
        startIndex++;
    }

    // 1. 预处理所有评论，获取数据和分隔符状态
    const allCommentsProcessed = allTweetElements.slice(startIndex).map(el => {
        if (isAdTweet(el)) return null;

        const tweetData = extractTweetData(el);
        if (!tweetData) return null;

        return {
            tweetData: tweetData,
            isMainAuthor: tweetData.metadata.authorHandle === mainAuthorHandle,
            hasSeparator: el.querySelector('div.css-175oi2r.r-1bimlpy.r-f8sm7e.r-m5arl1.r-16y2uox.r-14gqq1x') !== null
        };
    }).filter(Boolean);

    // 2. 识别对话链
    const itemsWithChainInfo = [];
    let i = 0;
    while (i < allCommentsProcessed.length) {
        const currentComment = allCommentsProcessed[i];

        if (currentComment.hasSeparator) {
            const currentChain = [currentComment];
            let j = i + 1;
            while (j < allCommentsProcessed.length && allCommentsProcessed[j - 1].hasSeparator) {
                currentChain.push(allCommentsProcessed[j]);
                j++;
            }
            itemsWithChainInfo.push({ isChain: true, data: currentChain });
            i = j;
        } else {
            itemsWithChainInfo.push({ isChain: false, data: currentComment });
            i++;
        }
    }

    // 3. 应用筛选规则并构建最终结果（和初版一致）
    itemsWithChainInfo.forEach(item => {
        if (item.isChain) {
            // 对话链 → 全部保存
            const chainData = item.data.map(c => c.tweetData);
            results.push(chainData);
            debug(`📦 保留一个对话链 (共 ${chainData.length} 条)`);
        } else {
            const comment = item.data;
            if (comment.isMainAuthor) {
                // 博主本人的评论 → 全部保存
                results.push(comment.tweetData);
                debug(`📝 保留一条博主本人的评论`);
            } else {
                // 非博主的独立评论 → 字符长度 < 10 的丢弃
                if (comment.tweetData.fullContent.trim().length >= 10) {
                    results.push(comment.tweetData);
                    debug(`📝 保留一条独立评论 (长度: ${comment.tweetData.fullContent.trim().length})`);
                } else {
                    debug(`❌ 丢弃一条独立评论 (长度: ${comment.tweetData.fullContent.trim().length}, 小于10)`);
                }
            }
        }
    });

    debug(`=== 对话链提取完成 === 共找到 ${results.length} 个项目`);
    const chainCount = results.filter(item => Array.isArray(item)).length;
    const commentCount = results.filter(item => !Array.isArray(item)).length;
    debug(`📊 最终统计: ${chainCount} 个对话链, ${commentCount} 条独立评论`);

    return results;
}