export default function ReconnectLab({ offlineLab, lastSeq, onSimulateOffline, onManualReconnect }) {
  return (
    <details className="reconnect-lab">
      <summary className="reconnect-summary">
        <span>Reconnect Lab</span>
        <span className="mono-chip">seq #{lastSeq}</span>
      </summary>
      <div className="reconnect-body">
        <p className="muted-sm">
          Disconnects the real WebSocket for 10 seconds while the server keeps emitting deliveries,
          then reconnects using <code>since={offlineLab.disconnectedAtSeq ?? lastSeq}</code> and
          checks recovered deliveries for gaps or duplicates.
        </p>

        <div className="reconnect-actions">
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={offlineLab.active}
            onClick={() => onSimulateOffline(10)}
          >
            {offlineLab.active
              ? `Offline... reconnecting in ${offlineLab.remainingSec}s`
              : 'Go offline 10s'}
          </button>

          {offlineLab.active && (
            <button type="button" className="btn-ghost btn-sm" onClick={onManualReconnect}>
              Reconnect now
            </button>
          )}
        </div>

        {(offlineLab.completed || offlineLab.recoveredSeqs.length > 0) && (
          <div className="lab-stats" role="status">
            <div>
              <span>Disconnected at</span>
              <strong>seq #{offlineLab.disconnectedAtSeq}</strong>
            </div>
            <div>
              <span>Recovered</span>
              <strong>{offlineLab.recoveredSeqs.length} ball(s)</strong>
            </div>
            <div>
              <span>Duplicates</span>
              <strong>{offlineLab.duplicateCount}</strong>
            </div>
            <div>
              <span>Gaps</span>
              <strong className={offlineLab.gapDetected ? 'text-danger' : 'text-ok'}>
                {offlineLab.gapDetected ? 'Detected!' : 'None'}
              </strong>
            </div>
            {offlineLab.recoveredSeqs.length > 0 && (
              <div className="lab-seq-list">
                <span>Recovered sequence:</span>
                <code>{offlineLab.recoveredSeqs.join(', ')}</code>
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
