/**
 * The level the canvas shows, and one click to pin it (it then stays at every zoom) or to let the zoom choose again.
 * `depth` is 1 for board tiles, 2 for the area level, null for boards.
 */
export function LevelChip({
  label,
  depth,
  pinned,
  onPin,
  onUnpin,
}: {
  label: string;
  depth: number | null;
  pinned: boolean;
  onPin: () => void;
  onUnpin: () => void;
}) {
  return (
    <div className="rollup-level" data-testid="rollup-level" data-depth={depth ?? undefined}>
      {pinned ? (
        <>
          <span className="rollup-level-label">Pinned: {label}</span>
          <button
            type="button"
            data-testid="rollup-unpin"
            title="Follow the zoom again"
            aria-label="Unpin level"
            onClick={onUnpin}
          >
            ×
          </button>
        </>
      ) : (
        <>
          <span className="rollup-level-label">{label}</span>
          <button type="button" data-testid="rollup-pin" title="Keep this level at every zoom" onClick={onPin}>
            Pin
          </button>
        </>
      )}
    </div>
  );
}
