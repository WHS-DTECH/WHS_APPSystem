const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const GOOGLE_DOC = 'application/vnd.google-apps.document';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const P = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAX_FILE = 8 * 1024 * 1024;
const MAX_EXPANDED = 32 * 1024 * 1024;

const children = (node, tag) => Array.from(node.childNodes || []).filter(item => item.namespaceURI === W && item.localName === tag);

function nodeText(node) {
  function read(item) {
    if (item.namespaceURI === W && item.localName === 't') return item.textContent;
    if (item.namespaceURI === W && item.localName === 'tab') return '\t';
    if (item.namespaceURI === W && ['br', 'cr'].includes(item.localName)) return '\n';
    return Array.from(item.childNodes || []).map(read).join('');
  }
  return read(node);
}

async function importDocument(buffer, type) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_FILE || !['pgc', 'observation'].includes(type)) {
    throw new Error('Choose a supported Word or Google document under 8 MB.');
  }
  let zip;
  try { zip = await JSZip.loadAsync(buffer); }
  catch { throw new Error('The selected file is not a valid Word document.'); }
  const entries = Object.values(zip.files);
  if (entries.length > 2000 || entries.reduce((sum, file) => sum + (file._data?.uncompressedSize || 0), 0) > MAX_EXPANDED) {
    throw new Error('The expanded Word document is too large to import.');
  }
  const file = zip.file('word/document.xml');
  if (!file || file._data?.uncompressedSize > MAX_FILE) throw new Error('The Word document content is missing or too large.');
  const xml = await file.async('string');
  if (Buffer.byteLength(xml) > MAX_FILE || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('This Word document format is not supported.');
  const parser = new DOMParser({ errorHandler: {
    warning() { throw new Error('Invalid Word document XML.'); },
    error() { throw new Error('Invalid Word document XML.'); },
    fatalError() { throw new Error('Invalid Word document XML.'); }
  } });
  const doc = parser.parseFromString(xml, 'application/xml');
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error('The Word document has no form content.');
  if (['sdt', 'altChunk', 'txbxContent', 'footnoteReference', 'endnoteReference', 'ins', 'del']
    .some(name => body.getElementsByTagNameNS(W, name).length)) {
    throw new Error('This document contains content controls, revisions or notes that cannot be imported safely. Resolve them in the original document and retry.');
  }
  const links = new Map();
  const relFile = zip.file('word/_rels/document.xml.rels');
  if (relFile) {
    if (relFile._data?.uncompressedSize > MAX_FILE) throw new Error('The document links are too large to import.');
    const relXml = await relFile.async('string');
    if (Buffer.byteLength(relXml) > MAX_FILE || /<!DOCTYPE|<!ENTITY/i.test(relXml)) throw new Error('The document links are not supported.');
    const rels = parser.parseFromString(relXml, 'application/xml');
    for (const rel of Array.from(rels.getElementsByTagNameNS(P, 'Relationship'))) {
      if (rel.getAttribute('TargetMode') !== 'External' || !rel.getAttribute('Type').endsWith('/hyperlink')) continue;
      try {
        const url = new URL(rel.getAttribute('Target'));
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) links.set(rel.getAttribute('Id'), url.href);
      } catch { /* Invalid links are not made clickable. */ }
    }
  }
  let count = 0;
  function collect(node, depth = 0) {
    if (depth > 10) throw new Error('The document has too many nested tables to import safely.');
    const blocks = [];
    for (const item of Array.from(node.childNodes)) {
      if (item.namespaceURI !== W) continue;
      if (item.localName === 'p') {
        const text = nodeText(item).trim();
        const targets = Array.from(item.getElementsByTagNameNS(W, 'hyperlink')).map(link => ({
          label: nodeText(link).trim(), url: links.get(link.getAttributeNS(R, 'id'))
        })).filter(link => link.url);
        if (text || targets.length) blocks.push({ kind: 'text', text, links: targets });
      } else if (item.localName === 'tbl') {
        const rows = children(item, 'tr').map(row => children(row, 'tc').map(cell => collect(cell, depth + 1)));
        blocks.push({ kind: 'table', rows });
      }
      if (++count > 10000) throw new Error('The document has too many form elements to import safely.');
    }
    return blocks;
  }
  const blocks = collect(body);
  const textOf = items => items.map(block => block.kind === 'text' ? block.text :
    block.rows.map(row => row.map(textOf).join(' ')).join(' ')).join(' ');
  const text = textOf(blocks);
  const heading = blocks.filter(block => block.kind === 'text').slice(0, 3).map(block => block.text).join(' ');
  const firstTable = blocks.find(block => block.kind === 'table');
  if (!firstTable || !firstTable.rows.length || !/\bteacher\b/i.test(textOf([firstTable])) ||
      (type === 'pgc' ? !/professional growth/i.test(heading) : !/observation/i.test(heading))) {
    throw new Error('The selected document does not look like the chosen PGC form or lesson observation. Select the matching document.');
  }
  if (blocks.length > 500 || text.length > 500000) throw new Error('The form is too large to display.');
  return { blocks, warning: 'The form shows text, links and tables, not images, comments or all formatting. Google Docs conversion may omit comments, revision history or formatting; check the original document.' };
}

module.exports = { DOCX, GOOGLE_DOC, MAX_FILE, importDocument };
