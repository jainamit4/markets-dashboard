import { proxyIrrOpenMarket } from "./_lib/irrOpenMarket";

/** Public Tehran street USD/IRR (Bonbast, TGJU fallback). No API keys. */
export const config = { runtime: "edge" };

export default proxyIrrOpenMarket;
