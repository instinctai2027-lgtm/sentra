/**
 * A slow page should still feel alive: the shell, the nav and a skeleton appear
 * immediately while the data arrives, instead of a blank screen on a cold start.
 */
export default function AppLoading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <div className="h-5 w-40 animate-pulse rounded-md bg-white/10" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="card h-24 animate-pulse p-4">
            <div className="h-3 w-16 rounded bg-white/10" />
            <div className="mt-3 h-6 w-20 rounded bg-white/10" />
          </div>
        ))}
      </div>
      <div className="card h-40 animate-pulse" />
      <div className="card h-56 animate-pulse" />
    </div>
  );
}
