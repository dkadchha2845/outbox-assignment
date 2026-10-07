/**
 * The "ONB" wordmark from the Figma's sidebar: three letters drawn on a grid
 * of blocks, five wide and seven tall. Traced from the design at 1:1, where it
 * is 73 by 30 pixels, and drawn as rectangles so that its edges stay sharp.
 */
const GLYPHS = [
  // O
  ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  // N
  ['#...#', '##..#', '#.#.#', '#.#.#', '#.#.#', '#..##', '#...#'],
  // B
  ['.###.', '#...#', '#...#', '#.##.', '#...#', '#...#', '.###.'],
];

/** Columns: five for each letter and one between letters. */
const COLUMNS = GLYPHS.length * 5 + (GLYPHS.length - 1);

export function Wordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${COLUMNS} 7`}
      preserveAspectRatio="none"
      role="img"
      aria-label="ONB"
      className={className}
      fill="currentColor"
      shapeRendering="crispEdges"
    >
      {GLYPHS.flatMap((rows, letter) =>
        rows.flatMap((row, y) =>
          [...row].flatMap((cell, x) =>
            cell === '#'
              ? [<rect key={`${letter}-${x}-${y}`} x={letter * 6 + x} y={y} width={1} height={1} />]
              : [],
          ),
        ),
      )}
    </svg>
  );
}
