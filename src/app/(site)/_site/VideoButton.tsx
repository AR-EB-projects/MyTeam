"use client";

import { useEffect, useRef, useState } from "react";
import { Play, X } from "lucide-react";

/** Opens the product video in a dialog. The video is loaded only when it is opened. */
export function VideoButton({ className = "s-btn s-btn--ghost s-btn--lg" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  return (
    <>
      <button ref={opener} type="button" className={className} onClick={() => setOpen(true)}>
        <Play size={18} aria-hidden="true" /> Вижте видео
      </button>
      <dialog ref={dialog} className="s-video" aria-label="Видео: как работи MyTeam7" onClose={() => { setOpen(false); opener.current?.focus(); }} onClick={(event) => { if (event.target === dialog.current) setOpen(false); }}>
        <button type="button" className="s-video-close" aria-label="Затвори видеото" onClick={() => setOpen(false)}><X size={22} aria-hidden="true" /></button>
        {open && <video src="/demo.mp4" controls autoPlay playsInline preload="none" />}
      </dialog>
    </>
  );
}
