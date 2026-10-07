/**
 * A page whose route exists and whose content is built in a later phase. It
 * says so, plainly, so that nobody takes it for the finished screen.
 */
export function PlaceholderPage({ title, builtIn }: { title: string; builtIn: string }) {
  return (
    <section className="p-10">
      <h1 className="text-title text-ink">{title}</h1>
      <p className="mt-2 text-sm text-muted">This screen is built in {builtIn}.</p>
    </section>
  );
}
