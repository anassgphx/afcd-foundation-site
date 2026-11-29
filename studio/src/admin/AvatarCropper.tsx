// Crop a profile photo to a square: drag to position, zoom with the slider, the mouse wheel or the keyboard, and see the
// round avatar at the sizes Studio shows it. Only the crop (fractions of the picture) is sent; the server cuts the photo.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import { Icon, Modal } from './ui.tsx';

export type Crop = { x: number; y: number; size: number };   // x, y: fractions of width / height; size: of the shorter side
const VIEW = 280;   // the crop window, px
const MAX_ZOOM = 5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

type View = { z: number; ox: number; oy: number };   // zoom (1 = the shorter side fills the window), image offset in px

export function AvatarCropper({ src, initial, title, busy, error, onCancel, onSave, onReplace }: {
  src: string; initial?: Crop | null; title: string; busy: boolean; error?: string;
  onCancel: () => void; onSave: (c: Crop) => void; onReplace?: () => void;
}) {
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [v, setV] = useState<View>({ z: 1, ox: 0, oy: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const base = nat ? VIEW / Math.min(nat.w, nat.h) : 1;
  const fit = (n: { w: number; h: number }, z: number, ox: number, oy: number): View => {
    const s = (VIEW / Math.min(n.w, n.h)) * z;
    return { z, ox: clamp(ox, VIEW - n.w * s, 0), oy: clamp(oy, VIEW - n.h * s, 0) };
  };
  useEffect(() => {   // start from the saved crop, or the centred square
    if (!nat) return;
    const b = VIEW / Math.min(nat.w, nat.h);
    if (initial) { const z = clamp(1 / initial.size, 1, MAX_ZOOM), s = b * z; setV(fit(nat, z, -initial.x * nat.w * s, -initial.y * nat.h * s)); }
    else setV(fit(nat, 1, (VIEW - nat.w * b) / 2, (VIEW - nat.h * b) / 2));
  }, [nat]);   // eslint-disable-line react-hooks/exhaustive-deps

  const zoomTo = (z: number) => {
    if (!nat) return;
    const s0 = base * v.z, s1 = base * clamp(z, 1, MAX_ZOOM);
    const cx = (VIEW / 2 - v.ox) / s0, cy = (VIEW / 2 - v.oy) / s0;   // keep the middle of the window in place
    setV(fit(nat, clamp(z, 1, MAX_ZOOM), VIEW / 2 - cx * s1, VIEW / 2 - cy * s1));
  };
  const down = (e: PointerEvent<HTMLDivElement>) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ox: v.ox, oy: v.oy }; };
  const move = (e: PointerEvent<HTMLDivElement>) => { const d = drag.current; if (d && nat) setV(fit(nat, v.z, d.ox + e.clientX - d.x, d.oy + e.clientY - d.y)); };
  const up = () => { drag.current = null; };
  const wheel = (e: WheelEvent<HTMLDivElement>) => { zoomTo(v.z * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!nat) return;
    const step = e.shiftKey ? 30 : 8;
    const k: Record<string, () => void> = {
      ArrowLeft: () => setV(fit(nat, v.z, v.ox + step, v.oy)), ArrowRight: () => setV(fit(nat, v.z, v.ox - step, v.oy)),
      ArrowUp: () => setV(fit(nat, v.z, v.ox, v.oy + step)), ArrowDown: () => setV(fit(nat, v.z, v.ox, v.oy - step)),
      '+': () => zoomTo(v.z * 1.1), '=': () => zoomTo(v.z * 1.1), '-': () => zoomTo(v.z / 1.1),
    };
    if (k[e.key]) { e.preventDefault(); k[e.key](); }
  };

  const s = base * v.z;
  const side = VIEW / s;   // the kept square, in picture pixels
  const crop: Crop | null = nat ? { x: clamp(-v.ox / s / nat.w, 0, 1), y: clamp(-v.oy / s / nat.h, 0, 1), size: clamp(side / Math.min(nat.w, nat.h), 0.01, 1) } : null;
  const preview = (px: number) => {
    if (!nat) return {};
    const k = px / side;
    return { width: px, height: px, backgroundImage: `url("${src}")`, backgroundSize: `${nat.w * k}px ${nat.h * k}px`, backgroundPosition: `${(v.ox / s) * k}px ${(v.oy / s) * k}px` };
  };

  return <Modal title={title} onClose={onCancel}><div className="modal-b ac">
    <div className="ac-row">
      <div className={`ac-view${nat ? '' : ' loading'}`} style={{ width: VIEW, height: VIEW }} tabIndex={0} role="application"
        aria-label="Photo crop. Drag or use the arrow keys to move the photo; plus and minus zoom."
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel} onKeyDown={key}>
        <img src={src} alt="" draggable={false} onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setFailed(true)}
          style={nat ? { width: nat.w * s, height: nat.h * s, transform: `translate(${v.ox}px, ${v.oy}px)` } : { opacity: 0 }} />
        <span className="ac-ring" aria-hidden="true" />
      </div>
      <div className="ac-side">
        <span className="ac-label">Preview</span>
        <div className="ac-previews" aria-hidden="true">
          <span className="ac-prev" style={preview(80)} /><span className="ac-prev" style={preview(40)} /><span className="ac-prev" style={preview(26)} />
        </div>
        <small className="muted">Drag the photo to place your face in the circle.</small>
      </div>
    </div>
    <label className="ac-zoom"><Icon n="image" width={14} height={14} />
      <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={v.z} onChange={(e) => zoomTo(Number(e.target.value))} aria-label="Zoom" disabled={!nat} />
      <Icon n="image" width={20} height={20} /></label>
    {failed && <div className="notice n-warn" role="alert"><div>This photo could not be shown. Choose another file.</div></div>}
    {error && <div className="notice n-warn" role="alert"><div>{error}</div></div>}
  </div><div className="modal-f">
    {onReplace && <button type="button" className="btn btn-ghost ac-replace" onClick={onReplace} disabled={busy}>Choose another photo</button>}
    <button type="button" className="btn" onClick={onCancel}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={busy || !crop || failed} onClick={() => crop && onSave(crop)}>{busy ? 'Saving…' : 'Save photo'}</button>
  </div></Modal>;
}
