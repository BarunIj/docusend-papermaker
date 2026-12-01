import { useEffect, useState } from "react";

/** A visual privacy shield for the current viewport, not an access-control boundary. */
export function ConfidentialViewOverlay({
  navbarAbove = false,
  rotation = 0,
}: {
  navbarAbove?: boolean;
  rotation?: number;
}) {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const hide = () => setRevealed(false);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);

  return (
    <button
      type="button"
      className={`fixed inset-0 z-30 flex touch-none select-none items-center justify-center ${navbarAbove ? "top-14" : ""} ${revealed ? "bg-transparent" : "bg-black text-white"}`}
      aria-label="Hold to reveal confidential document"
      aria-pressed={revealed}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setRevealed(true);
      }}
      onPointerUp={() => setRevealed(false)}
      onPointerCancel={() => setRevealed(false)}
      onLostPointerCapture={() => setRevealed(false)}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          setRevealed(true);
        }
        if (event.key === "Escape") setRevealed(false);
      }}
      onKeyUp={() => setRevealed(false)}
      onBlur={() => setRevealed(false)}
    >
      {!revealed && (
        <span
          className="rounded-lg border border-white/25 px-5 py-3"
          style={{ transform: `rotate(${-rotation}deg)` }}
        >
          Hold to reveal
        </span>
      )}
    </button>
  );
}
