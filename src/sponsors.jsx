import React, { useLayoutEffect, useRef, useState } from 'react';
import { sponsorSlide } from './sponsor-state.mjs';
import { uploadEventImage } from './event-image-upload.mjs';
import { createId } from './browser-id.mjs';
import './sponsors.css';

export function SponsorsPage({ data, save, Button, PageHeading }) {
  const sponsors = data.sponsors || [];
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [image, setImage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef(null);
  const reset = () => { setEditing(null); setName(''); setTagline(''); setImage(''); setError(''); if (fileInput.current) fileInput.current.value = ''; };
  const upload = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      setImage(await uploadEventImage(file, '/api/sponsors', 'Choose a sponsor image of 5 MB or smaller.'));
    } catch (error) { setError(`Could not upload image: ${error.message}`); }
    finally { setBusy(false); }
  };
  const submit = event => {
    event.preventDefault();
    if (!name.trim() || !image) { setError('Add a sponsor name and upload an image.'); return; }
    const sponsor = { id: editing || createId(), name: name.trim(), tagline: tagline.trim(), image };
    if (save(previous => ({ ...previous, sponsors: editing
      ? (previous.sponsors || []).map(item => item.id === editing ? sponsor : item)
      : [...(previous.sponsors || []), sponsor] }))) reset();
  };
  const move = (id, direction) => save(previous => {
    const ordered = [...(previous.sponsors || [])];
    const from = ordered.findIndex(item => item.id === id), to = from + direction;
    if (from < 0 || to < 0 || to >= ordered.length) return previous;
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    return { ...previous, sponsors: ordered };
  });
  return <>
    <PageHeading eyebrow="EVENT PARTNERS" title="Sponsors" description="Upload sponsor images and choose the order for the audience slideshow." />
    <div className="teams-layout sponsors-layout">
      <section className="sponsor-list">
        {!sponsors.length && <div className="panel clean-empty">No sponsors yet. Add a name and image to get started.</div>}
        {sponsors.map((sponsor, index) => <article className="panel sponsor-row" key={sponsor.id}>
          <div className="sponsor-thumb"><img src={sponsor.image} alt={sponsor.name} /></div>
          <div className="sponsor-row-copy"><h3>{sponsor.name}</h3>{sponsor.tagline && <p>{sponsor.tagline}</p>}</div>
          <div className="sponsor-row-actions">
            <Button tone="quiet" aria-label={`Move ${sponsor.name} earlier`} disabled={busy || index === 0} onClick={() => move(sponsor.id, -1)}>↑</Button>
            <Button tone="quiet" aria-label={`Move ${sponsor.name} later`} disabled={busy || index === sponsors.length - 1} onClick={() => move(sponsor.id, 1)}>↓</Button>
            <Button tone="muted" disabled={busy} onClick={() => { setEditing(sponsor.id); setName(sponsor.name); setTagline(sponsor.tagline || ''); setImage(sponsor.image); setError(''); }}>Edit</Button>
            <Button tone="danger-soft" disabled={busy} onClick={() => { save(previous => ({ ...previous, sponsors: (previous.sponsors || []).filter(item => item.id !== sponsor.id) })); if (editing === sponsor.id) reset(); }}>Remove</Button>
          </div>
        </article>)}
      </section>
      <form className="panel team-tool-panel" onSubmit={submit}>
        <h2>{editing ? 'Edit sponsor' : 'Add a sponsor'}</h2>
        <label className="form-label">Name<input required maxLength={100} value={name} disabled={busy} onChange={e => setName(e.target.value)} placeholder="Sponsor name" /></label>
        <label className="form-label">Tagline (optional)<input maxLength={200} value={tagline} disabled={busy} onChange={e => setTagline(e.target.value)} placeholder="A few words about your sponsor" /></label>
        <label className="form-label">Sponsor image<input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy} onChange={upload} /><small>PNG, JPG, WebP, or GIF. Up to 5 MB.</small></label>
        {image && <div className="sponsor-form-image"><img src={image} alt="Sponsor image preview" /></div>}
        {busy && <p role="status">Uploading image…</p>}
        {error && <p role="alert" className="auth-error">{error}</p>}
        <div className="sponsor-form-actions"><Button type="submit" tone="primary" disabled={busy || !image || !name.trim() || !editing && sponsors.length >= 200}>{editing ? 'Save changes' : 'Add sponsor'}</Button>{editing && <Button type="button" tone="muted" disabled={busy} onClick={reset}>Cancel</Button>}</div>
      </form>
    </div>
  </>;
}

function SponsorCard({ sponsor, className = '' }) {
  const copy = useRef(null);
  useLayoutEffect(() => {
    const box = copy.current;
    let scale = 1;
    box.style.setProperty('--sponsor-text-scale', scale);
    // Fit long names and taglines inside the fixed broadcast stage.
    for (let attempt = 0; attempt < 8; attempt++) {
      const needed = [...box.children].reduce((height, child) => height + child.scrollHeight, 0) + (sponsor.tagline ? 6 : 0);
      const available = box.clientHeight - 24;
      if (needed <= available) break;
      scale *= Math.min(.9, available / needed);
      box.style.setProperty('--sponsor-text-scale', scale);
    }
  }, [sponsor.name, sponsor.tagline]);
  return <article className={`sponsor-slide ${className}`}>
    <div className="sponsor-image-box"><img src={sponsor.image} alt={sponsor.name} /></div>
    <div className="sponsor-name-box" ref={copy}><h1>{sponsor.name}</h1>{sponsor.tagline && <p>{sponsor.tagline}</p>}</div>
  </article>;
}

export function SponsorSlideshow({ data, now, exiting }) {
  const [openedAt] = useState(now);
  const lastVisibleTime = useRef(now);
  useLayoutEffect(() => {
    if (!exiting) lastVisibleTime.current = now;
  }, [exiting, now]);
  const sponsors = data.sponsors || [];
  const startedAt = data.audience.sponsorStartedAt || openedAt;
  const { index, previousIndex, turn } = sponsorSlide(sponsors, exiting ? lastVisibleTime.current : now, startedAt, data.audience.sponsorSeconds);
  const openingTurn = sponsorSlide(sponsors, openedAt, startedAt, data.audience.sponsorSeconds).turn;
  const moving = sponsors.length > 1 && turn > openingTurn;
  return <div className="pre sponsor-screen">
    <div className="pre-top"><span className="pre-event">{data.event.name}</span></div>
    {sponsors.length ?
      <div className="sponsor-viewport" key={`${turn}-${sponsors.map(sponsor => sponsor.id).join('-')}`}>
        {moving && <SponsorCard sponsor={sponsors[previousIndex]} className="sponsor-slide-out" />}
        <SponsorCard sponsor={sponsors[index]} className="sponsor-slide-in" />
      </div>
    : <div className="sponsor-empty">Our sponsors will appear here.</div>}
  </div>;
}
