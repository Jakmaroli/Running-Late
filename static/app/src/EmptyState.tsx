interface Props {
  loading: boolean;
  onLoadSample: () => void;
  onNewEvent: () => void;
}

/** Decorative: a clock beside a run-of-show with one block pushed later. */
function Illustration() {
  return (
    <svg className="illustration" viewBox="0 0 240 150" width="240" height="150" aria-hidden="true" focusable="false">
      <rect className="ill-surface" x="20" y="22" width="150" height="110" rx="12" />
      <rect className="ill-line" x="36" y="44" width="118" height="6" rx="3" />
      <rect className="ill-block" x="36" y="62" width="54" height="18" rx="5" />
      <rect className="ill-block" x="94" y="62" width="40" height="18" rx="5" />
      <rect className="ill-block ill-late" x="60" y="88" width="64" height="18" rx="5" />
      <rect className="ill-block" x="128" y="88" width="26" height="18" rx="5" />
      <path className="ill-arrow" d="M44 97 h12 m-5 -5 l5 5 l-5 5" />
      <circle className="ill-clock" cx="182" cy="52" r="34" />
      <circle className="ill-clock-face" cx="182" cy="52" r="27" />
      <path className="ill-hands" d="M182 52 V34 M182 52 L195 60" />
      <circle className="ill-hands-dot" cx="182" cy="52" r="3" />
    </svg>
  );
}

export function EmptyState({ loading, onLoadSample, onNewEvent }: Props) {
  return (
    <section className="empty">
      <Illustration />
      <h2 className="empty-title">No event yet</h2>
      <p className="empty-text">
        Running Late shows your run of show by room and replans the rest of the day when something runs over. Create your
        own event, or load a sample 24-hour hackathon to try it.
      </p>
      <div className="empty-actions">
        <button type="button" className="btn btn-primary" onClick={onLoadSample} disabled={loading} aria-busy={loading}>
          {loading ? 'Loading sample…' : 'Load sample event'}
        </button>
        <button type="button" className="btn btn-default" onClick={onNewEvent} disabled={loading}>
          New event
        </button>
      </div>
    </section>
  );
}
