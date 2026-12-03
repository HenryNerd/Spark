export const MAX_EVENT_IMAGE_BYTES = 5 * 1024 * 1024;
export const eventImageTypes = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export const eventImageFilename = /^[a-f0-9-]{36}\.(png|jpg|webp|gif)$/;
export const audienceBackgroundPath = '/api/audience-backgrounds';
export const eventLogoPath = '/api/event-logos';
export const eventLogoTypes = { ...eventImageTypes, 'image/svg+xml': 'svg' };
export const legacyLogoTypes = {
  ...eventLogoTypes,
  'image/avif': 'avif', 'image/bmp': 'bmp',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/tiff': 'tiff'
};
export const eventLogoFilename = /^[a-f0-9-]{36}\.(png|jpg|webp|gif|svg|avif|bmp|ico|tiff)$/;
export const legacyLogoDataUrl = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i;
export const eventLogoKeys = ['seasonLogo', 'awardsLogo'];

export function validEventLogoReference(value) {
  return value === undefined || value === '' || typeof value === 'string'
    && value.startsWith(eventLogoPath + '/') && eventLogoFilename.test(value.slice(eventLogoPath.length + 1));
}

export function validEventLogo(value) {
  if (validEventLogoReference(value)) return true;
  const legacy = typeof value === 'string' && legacyLogoDataUrl.exec(value);
  return Boolean(legacy && Object.hasOwn(legacyLogoTypes, legacy[1].toLowerCase())
    && legacy[2].length <= Math.ceil(MAX_EVENT_IMAGE_BYTES / 3) * 4);
}

export function validAudienceBackground(value) {
  return value === undefined || value === '' || typeof value === 'string'
    && value.startsWith(audienceBackgroundPath + '/')
    && eventImageFilename.test(value.slice(audienceBackgroundPath.length + 1));
}
