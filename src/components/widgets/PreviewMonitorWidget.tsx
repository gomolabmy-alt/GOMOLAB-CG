import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { useVmixStore } from '../../stores/vmixStore';

interface Props {
  config: Record<string, any>;
  w: number;
  h: number;
}

/** Live-ish thumbnail of a vMix Program/Preview/specific-Input channel —
 *  NOT a video stream (that would need NDI/RTSP decode, well beyond a
 *  canvas widget); it periodically re-fetches vMix's own still-image
 *  snapshot endpoint (`/api/snapshot`, distinct from the Function=Snapshot/
 *  SnapshotInput calls elsewhere in this app, which save a file to disk
 *  instead of returning image bytes over HTTP) and swaps it into an <img>,
 *  same idea as any third-party vMix monitoring panel. Cheap enough at a
 *  1-2s refresh to run several of these side by side as a crude multiview. */
export function PreviewMonitorWidget({ config, w, h }: Props) {
  const connection = useVmixStore(s => s.connection);
  const vmixState = useVmixStore(s => s.vmixState);
  const [tick, setTick] = useState(0);
  const [failed, setFailed] = useState(false);
  const refreshMs = Math.max(250, config.refreshMs ?? 1000);

  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), refreshMs);
    return () => clearInterval(id);
  }, [refreshMs]);
  // A failed load from a PREVIOUS tick must not stick around once a new
  // attempt starts, or a since-recovered feed would stay on the
  // placeholder forever.
  useEffect(() => { setFailed(false); }, [tick]);

  const source: 'program' | 'preview' | 'input' = config.source ?? 'program';
  const connected = connection?.status === 'connected';

  let inputNumber: number | undefined;
  let label = 'Program';
  if (source === 'preview') {
    inputNumber = vmixState?.preview ?? undefined;
    label = 'Preview';
  } else if (source === 'input') {
    const input = vmixState?.inputs.find(i => i.key === config.inputKey);
    inputNumber = input?.number;
    label = input?.title ?? (config.inputKey ? 'Not found' : 'Set input in settings');
  }

  const canShow = connected && (source !== 'input' || inputNumber !== undefined);
  // `_t` is a plain cache-buster (vMix's own snapshot endpoint has no
  // native "don't cache" option) — first query param uses `?`, anything
  // after (only ever this one) uses `&`.
  const src = canShow
    ? `http://${connection!.host}:${connection!.port}/api/snapshot${inputNumber !== undefined ? `?Input=${inputNumber}&_t=${tick}` : `?_t=${tick}`}`
    : undefined;

  return (
    <div className="wgt-preview-monitor">
      {src && !failed ? (
        <img
          className="wgt-preview-monitor-img"
          src={src}
          alt={label}
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="wgt-preview-monitor-placeholder">
          <WifiOff size={18} strokeWidth={1.5} />
          <span>{!connected ? 'vMix not connected' : failed ? 'Snapshot unavailable' : 'No input selected'}</span>
        </div>
      )}
      {config.showLabel !== false && (
        <div className="wgt-preview-monitor-label">{label}</div>
      )}
    </div>
  );
}
