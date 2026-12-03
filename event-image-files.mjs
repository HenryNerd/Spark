import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventLogoPath, legacyLogoDataUrl, legacyLogoTypes, MAX_EVENT_IMAGE_BYTES } from './src/image-state.mjs';

function svgSignatureMatches(image) {
  let source = image.toString('utf8').trimStart();
  if (source.startsWith('<?xml')) {
    const end = source.indexOf('?>', 5);
    if (end < 0) return false;
    source = source.slice(end + 2).trimStart();
  }
  while (source.startsWith('<!--')) {
    const end = source.indexOf('-->', 4);
    if (end < 0) return false;
    source = source.slice(end + 3).trimStart();
  }
  return /^<svg[\s>/]/.test(source);
}

export function imageSignatureMatches(image, mime) {
  switch (mime) {
    case 'image/png': return image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case 'image/jpeg': return image[0] === 255 && image[1] === 216 && image[2] === 255;
    case 'image/gif': return ['GIF87a', 'GIF89a'].includes(image.subarray(0, 6).toString());
    case 'image/webp': return image.subarray(0, 4).toString() === 'RIFF' && image.subarray(8, 12).toString() === 'WEBP';
    case 'image/svg+xml': return svgSignatureMatches(image);
    default: return false;
  }
}

function migratedLogo(value, directory) {
  const parsed = typeof value === 'string' && legacyLogoDataUrl.exec(value);
  if (!parsed) return value;
  const [, type, data] = parsed;
  const canonicalType = type.toLowerCase();
  const extension = Object.hasOwn(legacyLogoTypes, canonicalType) ? legacyLogoTypes[canonicalType] : undefined;
  if (!extension || data.length > Math.ceil(MAX_EVENT_IMAGE_BYTES / 3) * 4) return value;
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > MAX_EVENT_IMAGE_BYTES) return value;
  const hash = createHash('sha256').update(bytes).digest('hex');
  const filename = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}.${extension}`;
  const destination = join(directory, filename);
  if (!existsSync(destination)) {
    mkdirSync(directory, { recursive: true });
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', flush: true });
      renameSync(temporary, destination);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return `${eventLogoPath}/${filename}`;
}

export function migrateEventLogos(state, directory) {
  if (!state?.event) return state;
  const { seasonLogo, awardsLogo } = state.event;
  const season = migratedLogo(seasonLogo, directory);
  const awards = migratedLogo(awardsLogo, directory);
  if (season === seasonLogo && awards === awardsLogo) return state;
  return { ...state, event: { ...state.event, seasonLogo: season, awardsLogo: awards } };
}
