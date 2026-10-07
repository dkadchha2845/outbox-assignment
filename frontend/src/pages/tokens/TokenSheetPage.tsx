import { useEffect, useState } from 'react';
import { RowSpecimens } from './RowSpecimens';
import { Specimens } from './Specimens';
import { COLOR_GROUPS, RADII, TYPE_SAMPLES } from './token-list';

/** Reads tokens from the stylesheet, so the sheet shows what the application really uses. */
function useTokenValues(names: string[]): Record<string, string> {
  const [values, setValues] = useState<Record<string, string>>({});
  const key = names.join(' ');

  useEffect(() => {
    const style = getComputedStyle(document.documentElement);
    setValues(
      Object.fromEntries(key.split(' ').map((name) => [name, style.getPropertyValue(name).trim()])),
    );
  }, [key]);

  return values;
}

/**
 * Every design token on one page, next to pieces of the Figma rebuilt from
 * them. Served only by the development server, at `/tokens`. It exists to be
 * compared with the Figma: see docs/DESIGN.md.
 */
export function TokenSheetPage() {
  const colorNames = COLOR_GROUPS.flatMap((group) => group.tokens.map((t) => `--color-${t.name}`));
  const values = useTokenValues([...colorNames, ...RADII.map((radius) => `--radius-${radius}`)]);

  return (
    <main className="mx-auto max-w-[90rem] space-y-12 p-10">
      <header>
        <h1 className="text-title text-ink">Design tokens</h1>
        <p className="mt-1 text-sm text-muted">
          Measured from the Figma file. Each value below is read from the stylesheet in use.
        </p>
      </header>

      <section aria-labelledby="colors">
        <h2 id="colors" className="text-base font-semibold text-ink">
          Colors
        </h2>
        <div className="mt-4 grid grid-cols-2 gap-x-10 gap-y-8 xl:grid-cols-4">
          {COLOR_GROUPS.map((group) => (
            <div key={group.title}>
              <h3 className="text-label font-medium tracking-wide text-faint uppercase">
                {group.title}
              </h3>
              <ul className="mt-2 space-y-2">
                {group.tokens.map((token) => (
                  <li key={token.name} className="flex items-center gap-3">
                    <span
                      className="size-9 shrink-0 rounded-md border border-line"
                      style={{ backgroundColor: `var(--color-${token.name})` }}
                      data-swatch={token.name}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm text-ink">{token.name}</span>
                      <span className="block text-xs text-muted">
                        {values[`--color-${token.name}`]} · {token.source}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="type">
        <h2 id="type" className="text-base font-semibold text-ink">
          Type: Inter
        </h2>
        <ul className="mt-4 space-y-3">
          {TYPE_SAMPLES.map((sample) => (
            <li key={sample.spec + sample.sample} className="flex items-baseline gap-6">
              <span className="w-20 shrink-0 text-xs text-muted">{sample.spec}</span>
              <span className={`text-ink ${sample.className}`} data-type-sample={sample.spec}>
                {sample.sample}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="shape">
        <h2 id="shape" className="text-base font-semibold text-ink">
          Radii and shadow
        </h2>
        <div className="mt-4 flex flex-wrap items-end gap-6">
          {RADII.map((radius) => (
            <div key={radius} className="text-center">
              <div
                className="size-16 border border-line bg-surface"
                style={{ borderRadius: `var(--radius-${radius})` }}
              />
              <p className="mt-1 text-xs text-muted">
                {radius} · {values[`--radius-${radius}`]}
              </p>
            </div>
          ))}
          <div className="text-center">
            <div className="h-16 w-28 rounded-xl bg-canvas shadow-popover" />
            <p className="mt-1 text-xs text-muted">popover shadow</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="specimens">
        <h2 id="specimens" className="text-base font-semibold text-ink">
          Rebuilt from the Figma
        </h2>
        <div className="mt-6">
          <Specimens />
        </div>
      </section>

      <section aria-labelledby="rows">
        <h2 id="rows" className="text-base font-semibold text-ink">
          Email rows
        </h2>
        <div className="mt-6">
          <RowSpecimens />
        </div>
      </section>
    </main>
  );
}
