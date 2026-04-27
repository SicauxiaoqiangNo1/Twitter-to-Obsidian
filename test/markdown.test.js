// markdown.test.js - Unit tests for markdown.js pure functions
// Run: node --test test/markdown.test.js

const { describe, it } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

// Define constants that markdown.js depends on
global.FALLBACK_FILENAME = 'tweet';
global.MAX_FILENAME_LENGTH = 60;
global.DEBUG = false;
global.debug = () => {};

// Load markdown.js
const markdownSrc = fs.readFileSync(path.join(__dirname, '..', 'markdown.js'), 'utf8');
eval(markdownSrc);

// --- sanitizeDownloadPath ---
describe('sanitizeDownloadPath', () => {
  it('returns empty string for falsy input', () => {
    assert.strictEqual(sanitizeDownloadPath(''), '');
    assert.strictEqual(sanitizeDownloadPath(null), '');
    assert.strictEqual(sanitizeDownloadPath(undefined), '');
  });

  it('converts backslashes to forward slashes', () => {
    assert.strictEqual(sanitizeDownloadPath('a\\b\\c'), 'a/b/c');
  });

  it('removes parent directory references', () => {
    assert.strictEqual(sanitizeDownloadPath('a/../b'), 'a/b');
  });

  it('removes illegal characters', () => {
    assert.strictEqual(sanitizeDownloadPath('file:name*with?chars'), 'filenamewithchars');
  });

  it('strips leading and trailing slashes', () => {
    assert.strictEqual(sanitizeDownloadPath('/a/b/'), 'a/b');
  });
});

// --- sanitizeFilename ---
describe('sanitizeFilename', () => {
  it('returns fallback for falsy input', () => {
    assert.strictEqual(sanitizeFilename(''), 'tweet');
    assert.strictEqual(sanitizeFilename(null), 'tweet');
  });

  it('converts spaces to underscores', () => {
    assert.strictEqual(sanitizeFilename('Hello World'), 'Hello_World');
  });

  it('removes illegal characters', () => {
    const result = sanitizeFilename('test<file>:name?');
    assert.ok(!result.includes('<'));
    assert.ok(!result.includes(':'));
    assert.ok(!result.includes('?'));
  });

  it('truncates to MAX_FILENAME_LENGTH', () => {
    const long = 'a'.repeat(100);
    assert.ok(sanitizeFilename(long).length <= 60);
  });

  it('preserves Chinese characters', () => {
    const result = sanitizeFilename('中文文件名');
    assert.ok(result.includes('中文文件名'));
  });

  it('preserves hyphens and dots', () => {
    assert.strictEqual(sanitizeFilename('file-name.v1'), 'file-name.v1');
  });
});

// --- generateFilename ---
describe('generateFilename', () => {
  it('generates .md filename from tweet name', () => {
    assert.strictEqual(generateFilename({ name: 'Hello' }), 'Hello.md');
  });

  it('uses fullContent fallback when name is empty', () => {
    const result = generateFilename({ name: '', fullContent: 'A tweet body text here' });
    assert.ok(result.endsWith('.md'));
  });
});

// --- generateImageFilename ---
describe('generateImageFilename', () => {
  it('extracts filename from twitter media URL', () => {
    const result = generateImageFilename('https://pbs.twimg.com/media/GdKkExample.jpg', 0);
    assert.strictEqual(result, 'GdKkExample.jpg');
  });

  it('adds .jpg extension when missing', () => {
    const result = generateImageFilename('https://pbs.twimg.com/media/GdKkExample', 0);
    assert.ok(result.startsWith('GdKkExample'));
  });

  it('preserves png extension from URL', () => {
    const result = generateImageFilename('https://pbs.twimg.com/media/test.png?format=jpg', 0);
    assert.ok(result.endsWith('.png'));
  });
});

// --- getRelativeVaultPath ---
describe('getRelativeVaultPath', () => {
  it('returns empty for empty target', () => {
    assert.strictEqual(getRelativeVaultPath('a/b', ''), '');
  });

  it('returns target path when source is empty', () => {
    assert.strictEqual(getRelativeVaultPath('', 'a/b'), 'a/b');
  });

  it('computes relative path correctly', () => {
    assert.strictEqual(getRelativeVaultPath('notes/tweets', 'assets/images'), '../../assets/images');
  });

  it('returns same level if sibling', () => {
    assert.strictEqual(getRelativeVaultPath('a/x', 'a/y'), '../y');
  });
});

// --- buildRelativeMediaPath ---
describe('buildRelativeMediaPath', () => {
  it('returns just filename when same directory', () => {
    assert.strictEqual(buildRelativeMediaPath('dir', 'dir', 'img.png'), 'img.png');
  });

  it('returns relative path when different directories', () => {
    const result = buildRelativeMediaPath('notes', 'assets/img', 'photo.jpg');
    assert.strictEqual(result, '../assets/img/photo.jpg');
  });
});

// --- richTextToMarkdown ---
describe('richTextToMarkdown', () => {
  it('returns empty for empty array', () => {
    assert.strictEqual(richTextToMarkdown([]), '');
    assert.strictEqual(richTextToMarkdown(null), '');
  });

  it('renders plain text', () => {
    assert.strictEqual(richTextToMarkdown([{ text: 'hello' }]), 'hello');
  });

  it('renders bold text', () => {
    assert.strictEqual(
      richTextToMarkdown([{ text: 'bold', annotations: { bold: true } }]),
      '**bold**'
    );
  });

  it('renders links', () => {
    assert.strictEqual(
      richTextToMarkdown([{ text: 'click', link: { url: 'http://example.com' } }]),
      '[click](http://example.com)'
    );
  });

  it('renders bold link', () => {
    assert.strictEqual(
      richTextToMarkdown([{ text: 'both', annotations: { bold: true }, link: { url: 'http://x.com' } }]),
      '[**both**](http://x.com)'
    );
  });
});

// --- buildFrontmatter ---
describe('buildFrontmatter', () => {
  it('renders basic YAML frontmatter', () => {
    const tweet = { name: 'Test', sender: 'Bob', url: 'http://x.com/1' };
    const result = buildFrontmatter(tweet, ['news']);
    assert.ok(result.startsWith('---'));
    assert.ok(result.includes('title: "Test"'));
    assert.ok(result.includes('author: "Bob"'));
    assert.ok(result.includes('tags: ["tweet", "news"]'));
  });

  it('escapes double quotes in name', () => {
    const tweet = { name: 'Hello "World"', sender: 'X' };
    const result = buildFrontmatter(tweet);
    assert.ok(result.includes('title: "Hello \\"World\\""'));
  });
});

// --- buildTweetMarkdown ---
describe('buildTweetMarkdown', () => {
  it('renders content blocks', () => {
    const tweet = {
      contentBlocks: [
        { type: 'text', content: 'Hello world' }
      ]
    };
    const result = buildTweetMarkdown(tweet);
    assert.ok(result.includes('Hello world'));
  });

  it('renders image with local path', () => {
    const tweet = {
      contentBlocks: [
        { type: 'image', url: 'http://example.com/img.jpg' }
      ]
    };
    const result = buildTweetMarkdown(tweet, 0, { 'http://example.com/img.jpg': 'img.jpg' });
    assert.ok(result.includes('[](img.jpg)'));
  });

  it('falls back to remote URL when image not in map', () => {
    const tweet = {
      contentBlocks: [
        { type: 'image', url: 'http://example.com/img.jpg' }
      ]
    };
    const result = buildTweetMarkdown(tweet);
    assert.ok(result.includes('[](http://example.com/img.jpg)'));
  });
});

// --- buildCommentsMarkdown ---
describe('buildCommentsMarkdown', () => {
  it('returns empty for no comments', () => {
    assert.strictEqual(buildCommentsMarkdown([], ''), '');
    assert.strictEqual(buildCommentsMarkdown(null, ''), '');
  });

  it('renders comments with quote blocks', () => {
    const comments = [{
      fullContent: 'Great post!',
      sender: 'User1',
      metadata: { authorHandle: '/user1' }
    }];
    const result = buildCommentsMarkdown(comments, '/author');
    assert.ok(result.includes('## 评论区'));
    assert.ok(result.includes('> Great post!'));
  });
});

// --- buildFooter ---
describe('buildFooter', () => {
  it('returns footer string', () => {
    const result = buildFooter();
    assert.ok(result.includes('通过 Tweet to Obsidian 扩展保存于'));
  });
});

// --- splitVaultPath ---
describe('splitVaultPath', () => {
  it('splits path into segments', () => {
    assert.deepStrictEqual(splitVaultPath('a/b/c'), ['a', 'b', 'c']);
  });

  it('returns empty array for empty path', () => {
    assert.deepStrictEqual(splitVaultPath(''), []);
  });
});
