import { useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import { useMatchResultsStore } from '../stores/matchResultsStore';
import { guardScoreboardOverwrite, needsOverwriteConfirm } from '../utils/scoreboardSnapshot';

/**
 * Shared "a live match is about to be replaced" confirmation — every "Send
 * to Scoreboard"/"Load Match"/"Next Match" action in this app routes through
 * this instead of calling guardScoreboardOverwrite directly, so the operator
 * is actually asked before an unsaved live score either gets auto-saved or
 * discarded, rather than it happening silently (native confirm() was already
 * ruled out elsewhere in this app for being unreliable in the packaged Tauri
 * webview — see ConfirmModal's own doc comment — so this is a real,
 * React-rendered modal instead).
 *
 * Usage: `const { requestSend, modal } = useSendToScoreboardConfirm();` once
 * per component, call `requestSend(cfg, timerCfg, () => { ...apply the next
 * fixture's patch... })` wherever that component used to call
 * `guardScoreboardOverwrite` directly, and render `{modal}` once in that
 * component's JSX. `requestSend` calls `onProceed` immediately (synchronously)
 * when there's nothing to protect — only shows the modal, deferring
 * `onProceed` until the operator answers, when `needsOverwriteConfirm` is true.
 */
export function useSendToScoreboardConfirm() {
  const addResult = useMatchResultsStore(s => s.addResult);
  const [pending, setPending] = useState<{
    cfg: Record<string, any>; timerCfg?: Record<string, any>; onProceed: () => void;
  } | null>(null);

  const requestSend = (cfg: Record<string, any>, timerCfg: Record<string, any> | undefined, onProceed: () => void) => {
    if (needsOverwriteConfirm(cfg)) {
      setPending({ cfg, timerCfg, onProceed });
    } else {
      onProceed();
    }
  };

  const modal = pending && createPortal(
    <div className="modal-overlay" onClick={() => setPending(null)}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h3 className="modal-title"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><AlertTriangle size={16} strokeWidth={2} /> Save current match first?</span></h3>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0, lineHeight: 1.4 }}>
          The match currently on this scoreboard hasn't been saved as a result yet. Loading the next match will replace it on screen — what should happen to the current one first?
        </p>
        <div className="modal-actions" style={{ flexWrap: 'wrap' }}>
          <button className="btn btn--ghost btn--small" onClick={() => setPending(null)}>Cancel</button>
          <button className="btn btn--small" onClick={() => { const p = pending; setPending(null); p.onProceed(); }}>Discard & Continue</button>
          <button className="btn btn--primary btn--small" onClick={() => {
            const p = pending;
            setPending(null);
            guardScoreboardOverwrite(p.cfg, addResult, p.timerCfg);
            p.onProceed();
          }}>Save Result & Continue</button>
        </div>
      </div>
    </div>,
    document.body
  );

  return { requestSend, modal };
}
