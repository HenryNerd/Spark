import React, { useState } from 'react';
import { audienceBackgroundPath } from './image-state.mjs';
import { uploadEventImage } from './event-image-upload.mjs';

export function AudienceThemeSettings({ image, accentColor, saveConfirmed, Button }) {
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [accentDraft, setAccentDraft] = useState(null);

  const updateTheme = async (message, getChanges) => {
    setPending(message);
    setError('');
    try {
      const changes = await getChanges();
      const saved = await saveConfirmed(current => ({ ...current, audience: { ...current.audience, ...changes } }));
      if (!saved) throw new Error('Could not save audience theming. Try again.');
      return true;
    } catch (error) {
      setError(error.message);
    } finally {
      setPending('');
    }
  };

  const updateBackground = file => updateTheme(file ? 'Uploading background…' : 'Restoring default background…', async () => ({
    backgroundImage: file ? await uploadEventImage(file, audienceBackgroundPath, 'Choose a background image of 5 MB or smaller.') : '',
  }));
  const selectedAccent = accentDraft ?? (accentColor || '#2f765c');
  const updateAccent = async color => {
    if (await updateTheme('Saving accent color…', () => ({ accentColor: color }))) setAccentDraft(null);
  };

  return <section className="panel setup-panel" aria-labelledby="audience-theme-heading">
    <div className="panel-heading"><div>
      <h2 id="audience-theme-heading">Audience theming</h2>
    </div></div>
    {image && <img className="audience-background-preview" src={image} alt="Current audience background" />}
    <label className="form-label">Background image
      <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={!!pending}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
        if (file) void updateBackground(file);
        }} />
      <small>Shown on audience pre-match, schedule, and sponsor screens, and on field screens in Awards mode. PNG, JPG, WebP, or GIF up to 5 MB. A 16:9 image fits standard displays.</small>
    </label>
    {image && <Button tone="muted" type="button" disabled={!!pending} onClick={() => void updateBackground()}>Restore default background</Button>}
    <div className="audience-accent-settings">
      <label className="form-label">Accent color
        <input type="color" value={selectedAccent} disabled={!!pending} onChange={event => setAccentDraft(event.currentTarget.value)} />
        <small>Colors event-name bars, the awards winner panel, schedule cards, and pre-match team and break cards.</small>
      </label>
      <div className="audience-accent-actions">
        <Button tone="muted" type="button" disabled={!!pending || selectedAccent === accentColor} onClick={() => void updateAccent(selectedAccent)}>Apply accent color</Button>
        {accentColor && <Button tone="muted" type="button" disabled={!!pending} onClick={() => void updateAccent('')}>Reset accent color</Button>}
      </div>
    </div>
    {pending && <p role="status">{pending}</p>}
    {error && <p className="auth-error" role="alert">{error}</p>}
  </section>;
}
