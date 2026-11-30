import { PriceChart } from "./PriceChart";
import { formatEtDateTime, formatPct, formatPrice } from "../lib/format";
import { windowChange } from "../lib/ranges";
import type { LoadState, MarketSeries, SeriesSpec } from "../types";

const ACCENT: Record<SeriesSpec["accent"], string> = {
  gold: "#d4a054",
  teal: "#4ecdc4",
  copper: "#e07a3d",
  silver: "#c5d0dc",
};

type Props = {
  spec: SeriesSpec;
  state: LoadState<MarketSeries>;
};

export function ChartCard({ spec, state }: Props) {
  const color = ACCENT[spec.accent];

  if (state.status === "unavailable" || (state.status === "error" && spec.unavailableReason)) {
    const reason = state.status === "unavailable" ? state.message : spec.unavailableReason;
    return (
      <article className={`card accent-${spec.accent}`}>
        <header className="card-head">
          <div>
            <h3>{spec.title}</h3>
            <p className="card-sub">{spec.subtitle}</p>
          </div>
          <span className="badge badge-unavailable">Unavailable</span>
        </header>
        <p className="error-copy">{reason}</p>
        {state.status === "error" ? (
          <p className="card-note">
            Live attempt {spec.symbol}: {state.message}
          </p>
        ) : null}
      </article>
    );
  }

  if (state.status === "loading") {
    return (
      <article className={`card accent-${spec.accent}`}>
        <header className="card-head">
          <div>
            <h3>{spec.title}</h3>
            <p className="card-sub">{spec.subtitle}</p>
          </div>
          <span className="badge">Loading</span>
        </header>
        <div className="skeleton" />
      </article>
    );
  }

  if (state.status === "error") {
    return (
      <article className={`card accent-${spec.accent}`}>
        <header className="card-head">
          <div>
            <h3>{spec.title}</h3>
            <p className="card-sub">{spec.subtitle}</p>
          </div>
          <span className="badge badge-err">Error</span>
        </header>
        <p className="error-copy">Could not load {spec.symbol}: {state.message}</p>
      </article>
    );
  }

  const series = state.data;
  const last = series.last ?? series.points[series.points.length - 1]?.v;
  const change = windowChange(series.points);
  const up = (change?.pct ?? 0) >= 0;

  return (
    <article className={`card accent-${spec.accent}`}>
      <header className="card-head">
        <div>
          <h3>{spec.title}</h3>
          <p className="card-sub">{spec.subtitle}</p>
        </div>
        <div className="card-badges">
          <span className={series.source === "live" ? "badge badge-live" : "badge badge-sample"}>
            {series.source === "live" ? "Live" : "Sample"}
          </span>
          {series.stale ? <span className="badge badge-stale">Stale</span> : null}
        </div>
      </header>
      <div className="card-metrics">
        <div className="last">
          {last != null ? formatPrice(last, series.unit) : "—"}
          {series.lastLabel ? <span className="last-label">{series.lastLabel}</span> : null}
        </div>
        {change ? (
          <div className={up ? "chg up" : "chg down"}>
            {formatPct(change.pct)} <span className="chg-win">range</span>
          </div>
        ) : null}
      </div>
      {series.quoteTime != null ? (
        <p className="card-asof">
          {series.quoteTimeSource === "snapshot" ? "Snapshot as of " : "As of "}
          {formatEtDateTime(series.quoteTime)}
        </p>
      ) : null}
      {series.quotePrint ? (
        <div className="quote-print">
          {series.quotePrint.label}: {formatPrice(series.quotePrint.last, series.quotePrint.currency)}
        </div>
      ) : null}
      {series.openMarket ? (
        series.openMarket.last != null ? (
          <div className="alt-print">
            <div className="alt-print-head">
              <span className="alt-print-label">{series.openMarket.label}</span>
              <span className="alt-print-val">
                {formatPrice(series.openMarket.last, series.openMarket.unit)}
              </span>
            </div>
            <p className="alt-print-note">
              {series.openMarket.toman != null
                ? `${formatPrice(series.openMarket.toman, "toman / $1")} · `
                : ""}
              {series.openMarket.sourceLabel}
              {series.openMarket.asOf ? ` · ${series.openMarket.asOf}` : ""}
              {` · ${series.openMarket.footnote}`}
            </p>
          </div>
        ) : (
          <p className="alt-print alt-print-missing">{series.openMarket.unavailableNote}</p>
        )
      ) : null}
      {series.points.length >= 2 ? (
        <PriceChart series={series} color={color} />
      ) : (
        <p className="error-copy">
          Only a last print is available for this range ({last != null ? formatPrice(last, series.unit) : "n/a"}
          ). Try a longer window.
        </p>
      )}
      <p className="card-note">
        {series.sourceLabel}
        {series.note ? ` · ${series.note}` : ""}
      </p>
    </article>
  );
}
