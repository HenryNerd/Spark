import { useState } from 'react';

const files = [
  { kind: 'database', title: 'Event database', accept: '.sqlite,.sqlite3,.db',
    description: 'Event settings, schedule, teams, awards and results.',
    confirm: 'Replace the current event data with this database? Download the current database first if you need to keep a copy.' },
  { kind: 'config', title: 'Event config', accept: '.json,application/json',
    description: 'Event settings, sounds and field setup. Import keeps the schedule and adds or updates fields.',
    confirm: 'Apply this config to the current event? This updates settings and fields.' }
];

export function EventFiles({ saveEventFile, saving }) {
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const upload = async (input, type) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !window.confirm(`${file.name}\n\n${type.confirm}`)) return;
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const result = await saveEventFile(type.kind, file);
      if (!result.ok) throw new Error(result.error || 'Could not upload the event file.');
      setNotice(type.kind === 'database' ? 'Event database restored.' : 'Event config applied.');
    } catch (error) { setError(error.message); }
    finally { setUploading(false); }
  };

  return <section className="panel setup-panel event-files-panel" aria-labelledby="event-files-heading">
    <div className="panel-heading"><h2 id="event-files-heading">Event files</h2></div>
    {files.map(type => <div key={type.kind} className="event-file-row">
      <div><b>{type.title}</b><small>{type.description}</small></div>
      <div className="event-file-actions">
        <a className="button button-muted" href={`/api/event-files/${type.kind}`} download aria-label={`Download ${type.title.toLowerCase()}`}>Download</a>
        <label className="button button-muted upload-label">Upload<input type="file" accept={type.accept}
          aria-label={`Upload ${type.title.toLowerCase()}`} disabled={uploading || saving} onChange={e => void upload(e.currentTarget, type)} /></label>
      </div>
    </div>)}
    <small className="event-file-note">Keep uploaded sounds, sponsor images, and audience backgrounds with the event folder. Account access stays on this server.</small>
    {uploading && <p role="status">Uploading event file…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
