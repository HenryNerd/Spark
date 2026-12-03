import { MAX_EVENT_IMAGE_BYTES, eventImageTypes, eventLogoPath, eventLogoTypes } from './image-state.mjs';

export async function uploadEventImage(file, path, sizeError) {
  const logo = path === eventLogoPath;
  if (!Object.hasOwn(logo ? eventLogoTypes : eventImageTypes, file.type)) {
    throw new Error(logo ? 'Choose a PNG, JPG, WebP, GIF, or SVG logo.' : 'Choose a PNG, JPG, WebP, or GIF image.');
  }
  if (!file.size || file.size > MAX_EVENT_IMAGE_BYTES) throw new Error(sizeError);
  const preview = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = preview;
    await image.decode();
  } catch {
    throw new Error('Choose an image that can be opened.');
  } finally {
    URL.revokeObjectURL(preview);
  }
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': file.type }, body: file });
  if (!response.ok) {
    if (response.status === 403) throw new Error('Sign in as a Scorekeeper to upload images.');
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || 'Could not save the image. Try again.');
  }
  return (await response.json()).url;
}
