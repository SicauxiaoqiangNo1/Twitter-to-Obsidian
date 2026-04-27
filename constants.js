// Shared constants for Tweet to Obsidian Chrome extension
var OBSIDIAN_PORT = 27123;
var OBSIDIAN_API_BASE = 'http://127.0.0.1:' + OBSIDIAN_PORT;
var MAX_FILENAME_LENGTH = 60;
var FALLBACK_FILENAME = 'tweet';
var DEBUG = false;
function debug() { if (DEBUG) console.log.apply(console, arguments); }
