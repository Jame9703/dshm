'use strict';

const { createHash } = require('node:crypto');
const { parentPort, workerData } = require('node:worker_threads');
const { legacyWordBlocks, legacySlideBlocks } = require('./dshm-legacy-parser.cjs');

const PAGE_SIZE = 20;
// Even a full page must fit the document tool's 18k response and 1600-character per-item caps.
const PART = 768;

function fail(status) {
  throw Object.assign(new Error('Legacy Office document could not be processed'), { status });
}

function entries(bytes, slides) {
  const blocks = slides ? legacySlideBlocks(bytes) : legacyWordBlocks(bytes);
  if (blocks.length > 10000) fail(413);
  let remaining = 2 * 1024 * 1024;
  return blocks.map(({ number, title, text }, i) => {
    const value = [title, text].filter(Boolean).join('\n');
    remaining -= value.length;
    if (remaining < 0) fail(413);
    return {
      id: slides ? 'ppt:s:' + number : 'doc:p:' + i,
      label: slides ? 'Slide ' + number : 'Paragraph ' + (i + 1),
      value
    };
  });
}

function splitItems(blocks) {
  const items = [];
  for (const { id, label, value } of blocks) {
    let start = 0, part = 0;
    do {
      let end = Math.min(value.length, start + PART);
      if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
      items.push({ id: value.length > PART ? id + ':' + (++part) : id,
        label, value: value.slice(start, end), readOnly: true });
      start = end;
    } while (start < value.length);
  }
  return items;
}

// The authenticated route has validated page, query, anchor and path. The
// worker gets only the bounded bytes, never a file path or the host token.
function processDocument({ bytes, extension, action, payload }) {
  if (!(bytes instanceof Uint8Array) || !['.doc', '.ppt'].includes(extension)) fail(400);
  if (bytes.length > 16 * 1024 * 1024) fail(413);
  const slides = extension === '.ppt';
  const blocks = entries(bytes, slides);
  const version = createHash('sha256').update(bytes).digest('hex');
  const unit = slides ? 'slide' : 'paragraph';
  const summary = blocks.length + ' ' + unit + (blocks.length === 1 ? '' : 's');
  if (action === 'outline') {
    const sections = blocks.slice(0, 400).map(({ id, label, value }) => ({
      anchor: id, label, kind: slides ? 'slide' : 'heading',
      text: value.trim().slice(0, 120).replace(/\s+/g, ' ')
    }));
    return { ok: true, version, summary, sections, totalSections: blocks.length };
  }
  if (action !== 'read') fail(400);
  const { query = '', anchor = '' } = payload;
  const needle = query.toLowerCase();
  const matches = splitItems(blocks).filter(item => !needle ||
    item.label.toLowerCase().includes(needle) || item.value.toLowerCase().includes(needle));
  let page = payload.page ?? 0;
  const result = { ok: true, version, summary, total: matches.length,
    pages: Math.ceil(matches.length / PAGE_SIZE), pageSize: PAGE_SIZE };
  if (anchor) {
    const index = matches.findIndex(item => item.id === anchor || item.id.startsWith(anchor + ':'));
    if (index < 0) fail(400);
    page = Math.floor(index / PAGE_SIZE);
    result.anchor = anchor;
    result.focus = matches[index].id;
  }
  return { ...result, page, items: matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) };
}

try {
  parentPort.postMessage(processDocument(workerData));
} catch (error) {
  const status = error.message === 'limit' ? 413 : error.status ?? 422;
  parentPort.postMessage({ ok: false, status, error: status === 400 ? 'Invalid document anchor' :
    status === 413 ? 'Legacy document exceeds reader limits' :
    'Cannot extract DOC/PPT text. The document may be encrypted, damaged or unsupported.' });
}
