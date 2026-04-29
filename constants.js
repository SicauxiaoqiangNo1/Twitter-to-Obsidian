// Shared constants for Tweet to Obsidian Chrome extension
var OBSIDIAN_PORT = 27123;
var OBSIDIAN_API_BASE = 'http://127.0.0.1:' + OBSIDIAN_PORT;
var MAX_FILENAME_LENGTH = 60;
var FALLBACK_FILENAME = 'tweet';
var DEBUG = false;

// PicGo configuration
var PICGO_DEFAULT_PORT = 36677;
var PICGO_API_BASE = 'http://127.0.0.1:' + PICGO_DEFAULT_PORT;
var PICGO_UPLOAD_ENDPOINT = '/upload';
var PICGO_MAX_RETRIES = 2;

function debug() { if (DEBUG) console.log.apply(console, arguments); }

/**
 * Convert a raw.githubusercontent.com URL to its jsDelivr CDN equivalent.
 * Input:  https://raw.githubusercontent.com/user/repo/branch/path/file.png
 * Output: https://cdn.jsdelivr.net/gh/user/repo@branch/path/file.png
 * Falls back to the original URL if the pattern doesn't match.
 */
function rawGitHubToJsdelivr(url) {
  var match = url.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/);
  if (match) {
    return 'https://cdn.jsdelivr.net/gh/' + match[1] + '/' + match[2] + '@' + match[3] + '/' + match[4];
  }
  return url; // fallback: return as-is
}
