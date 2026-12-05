const crypto = require('node:crypto');
const path = require('node:path').posix;
const JSZip = require('jszip');
const sharp = require('sharp');
const { DOMParser } = require('@xmldom/xmldom');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const MAX_FILE = 8 * 1024 * 1024;
const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/tiff', 'image/x-tiff'];
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

async function fingerprint(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_FILE) throw new Error('Images must be JPG, PNG or TIF files under 8 MB.');
  if (!(buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
        buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
        ['49492a00', '4d4d002a', '49492b00', '4d4d002b'].includes(buffer.subarray(0, 4).toString('hex')))) {
    throw new Error('Choose a genuine JPG, PNG or TIF image.');
  }
  const image = sharp(buffer, { limitInputPixels: 40000000, animated: false }).rotate();
  const metadata = await image.metadata();
  if (!['jpeg', 'png', 'tiff'].includes(metadata.format) || (metadata.pages || 1) !== 1) throw new Error('Choose a single-page JPG, PNG or TIF image.');
  const pixels = await image.clone().flatten({ background: '#fff' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const grey = await image.clone().resize(9, 8, { fit: 'fill' }).flatten({ background: '#fff' }).greyscale().raw().toBuffer();
  let perceptual = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) perceptual += grey[y * 9 + x] > grey[y * 9 + x + 1] ? '1' : '0';
  return { sha: hash(buffer), pixels: hash(Buffer.concat([Buffer.from(JSON.stringify(pixels.info)), pixels.data])), perceptual };
}

function xml(value) {
  if (Buffer.byteLength(value) > MAX_FILE || /<!DOCTYPE|<!ENTITY/i.test(value)) throw new Error('Unsupported or oversized article XML.');
  const fail = () => { throw new Error('The article XML could not be read safely.'); };
  return new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(value, 'application/xml');
}

async function embeddedImages(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_FILE) throw new Error('Articles must export to Word under 8 MB.');
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files);
  if (entries.length > 2000 || entries.reduce((sum, file) => sum + (file._data?.uncompressedSize || 0), 0) > 64 * 1024 * 1024) {
    throw new Error('The expanded article exceeds the image-check limit.');
  }
  if (!zip.file('word/document.xml')) throw new Error('No Word article content was found.');
  const images = new Map();
  for (const file of entries.filter(file => /^word\/(?:document|header\d+|footer\d+)\.xml$/.test(file.name))) {
    const body = xml(await file.async('string'));
    const references = new Set(Array.from(body.getElementsByTagName('*')).filter(node => ['blip', 'imagedata'].includes(node.localName)).flatMap(node =>
      ['embed', 'id', 'link'].map(attribute => node.getAttributeNS(R, attribute)).filter(Boolean)));
    const relFile = zip.file('word/_rels/' + path.basename(file.name) + '.rels');
    if (!references.size) continue;
    if (!relFile) throw new Error('The embedded image relationships are missing.');
    const relationships = xml(await relFile.async('string'));
    const resolved = new Set();
    for (const rel of Array.from(relationships.getElementsByTagName('Relationship'))) {
      if (!references.has(rel.getAttribute('Id')) || !rel.getAttribute('Type').endsWith('/image')) continue;
      if (rel.getAttribute('TargetMode') === 'External') throw new Error('The article has externally linked images. Check these manually.');
      const target = path.normalize(path.join('word', rel.getAttribute('Target')));
      if (!target.startsWith('word/media/') || !zip.file(target)) throw new Error('An embedded image could not be resolved safely.');
      if (images.size >= 100) throw new Error('The article contains too many images to check automatically.');
      const signature = await fingerprint(await zip.file(target).async('nodebuffer'));
      images.set(signature.sha, { name: path.basename(target), ...signature });
      resolved.add(rel.getAttribute('Id'));
    }
    if ([...references].some(reference => !resolved.has(reference))) throw new Error('An embedded image relationship could not be checked.');
  }
  return [...images.values()];
}

function compareImages(embedded, separate, decisions = {}, photosRequired = null) {
  const checks = embedded.map(image => {
    const decision = decisions[image.sha];
    if (decision?.exempt === true) return { ...image, status: 'Exempt', note: 'Decorative image exempted by HOLA' };
    const exact = separate.filter(file => file.sha === image.sha || file.pixels === image.pixels);
    const confirmed = separate.find(file => decision?.fileId === file.id && decision?.sha === file.sha);
    if (exact.length || confirmed) return { ...image, status: 'Matched', fileId: (confirmed || exact[0]).id };
    const candidates = separate.filter(file => [...image.perceptual].filter((bit, index) => bit !== file.perceptual[index]).length <= 8);
    return { ...image, status: candidates.length ? 'Match needs review' : 'Missing image files', candidates: candidates.map(file => file.id) };
  });
  const missing = checks.filter(check => ['Missing image files', 'Match needs review'].includes(check.status)).length;
  const ambiguous = checks.some(check => check.status === 'Match needs review');
  let status = checks.some(check => check.status === 'Missing image files') ? 'Missing image files' : ambiguous ? 'Match needs review' : 'Matched';
  const setKey = hash(JSON.stringify(separate.map(file => [file.id, file.sha]).sort()));
  if (!embedded.length && photosRequired !== false) {
    status = photosRequired === true && !separate.length ? 'Missing image files' :
      decisions.sets?.[setKey] === true ? 'Matched' : 'Match needs review';
  }
  return { status, setKey, missing: embedded.length ? missing : (photosRequired === false || status === 'Matched' ? 0 : null), checks,
    separate: separate.map(({ id, name, sha }) => ({ id, name, sha })) };
}

module.exports = { fingerprint, embeddedImages, compareImages, MAX_FILE, IMAGE_MIME_TYPES };
