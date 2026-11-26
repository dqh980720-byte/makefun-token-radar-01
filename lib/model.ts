// Token launch radar: snapshot in, ranked board out.
//
// The board ranks pre-token protocols by an implied value that follows only
// from the snapshot's own figures. No protocol name is ever special-cased:
// every row is scored by the same function, and every constant the model
// uses is either fixed here or computed from the snapshot itself.
//
//   implied = TVL x category multiple x growth x maturity x chain breadth
//
// category multiple: the median market-cap-to-TVL ratio of the protocols in
//   the same category whose token already trades (at least 3 of them, else
//   the median over all trading protocols), clamped to [0.05, 2.5]. A
//   category the market already values richly implies a richer token for
//   its pre-token members; a category the market values thinly implies less.
// growth: the protocol's 7-day TVL change, clamped to [-50, 150] percent,
//   mapped to a multiplier of 1 + growth x 0.6 / 100.
// maturity: 0.70 + min(age in days, 1095) / 1095 x 0.30; a protocol whose
//   listing date is unknown counts as 365 days old. Older, longer-running
//   protocols with no token yet are the radar's whole subject.
// chain breadth: 1 + 0.03 x min(chains - 1, 4), at most 1.12: a protocol
//   live on more chains has more surface for a future token to capture.
//
// The watchlist is the floor, never the ceiling: every watchlist slug is
// ranked, plus the strongest pre-token protocols below the floor, by TVL.
// Protocols whose token already trades are kept apart in a live set and
// shown at the market's own value, never mixed into the ranked board.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-2';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;
export const GROWTH_WEIGHT = 0.6;
export const GROWTH_FLOOR = -50;
export const GROWTH_CAP = 150;
export const MATURITY_FLOOR = 0.7;
export const MATURITY_RANGE = 0.3;
export const MATURITY_DAYS = 1095;
export const UNKNOWN_AGE_DAYS = 365;
export const MULTIPLE_FLOOR = 0.05;
export const MULTIPLE_CAP = 2.5;
export const CHAIN_STEP = 0.03;
export const CHAIN_MAX_EXTRA = 4;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function parseSnapshot(text: string): Snapshot {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not JSON');
  }
  if (typeof doc !== 'object' || doc === null) throw new SnapshotError('snapshot is not an object');
  const s = doc as Record<string, unknown>;
  if (typeof s.as_of !== 'string' || !Array.isArray(s.protocols) || !Array.isArray(s.watchlist)) {
    throw new SnapshotError('snapshot lacks as_of, protocols or watchlist');
  }
  return doc as Snapshot;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Median mcap/TVL per category over trading protocols, plus the global one. */
export function categoryMultiples(protocols: SnapshotProtocol[]): { byCategory: Map<string, number>; global: number } {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    if (p.category !== null) {
      const list = byCategory.get(p.category) ?? [];
      list.push(ratio);
      byCategory.set(p.category, list);
    }
  }
  const globalRaw = median(all) ?? 0.25;
  const global = Math.min(MULTIPLE_CAP, Math.max(MULTIPLE_FLOOR, globalRaw));
  const out = new Map<string, number>();
  for (const [cat, ratios] of byCategory) {
    const m = ratios.length >= 3 ? median(ratios)! : globalRaw;
    out.set(cat, Math.min(MULTIPLE_CAP, Math.max(MULTIPLE_FLOOR, m)));
  }
  return { byCategory: out, global };
}

export interface ScoreBreakdown {
  implied: number;
  categoryMultiple: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainsMult: number;
  age: number | null;
}

export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  multiples: { byCategory: Map<string, number>; global: number },
): ScoreBreakdown {
  const age = ageDays(asOf, p.listed_at);
  const categoryMultiple = p.category !== null && multiples.byCategory.has(p.category)
    ? multiples.byCategory.get(p.category)!
    : multiples.global;
  const rawGrowth = finite(p.change_7d, 0);
  const growthPct = Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * GROWTH_WEIGHT;
  const ageForModel = age ?? UNKNOWN_AGE_DAYS;
  const maturityMult = MATURITY_FLOOR + (Math.min(Math.max(ageForModel, 0), MATURITY_DAYS) / MATURITY_DAYS) * MATURITY_RANGE;
  const chainsMult = 1 + CHAIN_STEP * Math.min(Math.max(p.chains.length - 1, 0), CHAIN_MAX_EXTRA);
  const implied = Math.max(1, Math.round(p.tvl_usd * categoryMultiple * growthMult * maturityMult * chainsMult));
  return { implied, categoryMultiple, growthPct, growthMult, maturityMult, chainsMult, age };
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chains_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  category_multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_multiple: number;
  rows: RadarRow[];
  live: LiveRow[];
}

function money(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n}`;
}

/** The verb a category farms with, and what the farmer puts in. */
function categoryPlaybook(category: string | null): { verb: string; action: string; asset: string } {
  switch (category) {
    case 'Dexs':
      return { verb: 'trade and provide liquidity', action: 'Swap a small amount through the pool and add liquidity to its deepest pair', asset: 'the pool tokens' };
    case 'Lending':
      return { verb: 'supply and borrow', action: 'Supply collateral, then borrow a small amount against it and repay it', asset: 'the supplied collateral' };
    case 'Yield':
      return { verb: 'deposit into vaults', action: 'Deposit into the vault with the steadiest yield and leave the position open', asset: 'the vault deposit' };
    case 'Liquid Staking':
    case 'Liquid Restaking':
    case 'Restaked BTC':
      return { verb: 'stake', action: 'Stake through the protocol and hold the liquid staking token it mints', asset: 'the staked position' };
    case 'Bridge':
    case 'Canonical Bridge':
      return { verb: 'bridge assets', action: 'Bridge a modest amount in and out across two of its supported chains', asset: 'the bridged funds' };
    case 'RWA':
      return { verb: 'hold tokenised assets', action: 'Mint or buy the smallest position the protocol offers and hold it', asset: 'the tokenised position' };
    case 'Derivatives':
    case 'Options':
    case 'Perps':
      return { verb: 'open and close positions', action: 'Open a small hedged position, then close it once it has settled', asset: 'the position margin' };
    case 'CDP':
      return { verb: 'mint against collateral', action: 'Lock collateral, mint a small amount of the stable asset, then repay it', asset: 'the locked collateral' };
    default:
      return { verb: 'use the app', action: 'Use the protocol as a real user for its main feature, end to end', asset: 'the position you open' };
  }
}

function chainList(chains: string[]): string {
  if (chains.length === 0) return 'its supported chain';
  if (chains.length === 1) return chains[0]!;
  return `${chains[0]!} and ${chains[1]!}`;
}

/** Five concrete farm steps for one protocol, each 20 to 600 characters. */
export function farmSteps(p: SnapshotProtocol, asOf: string): string[] {
  const play = categoryPlaybook(p.category);
  const chain = chainList(p.chains);
  const age = ageDays(asOf, p.listed_at);
  const ageText = age === null ? 'running for over a year' : `running since ${p.listed_at} (${age} days)`;
  const cat = p.category ?? 'DeFi';
  return [
    `Open ${p.name} on ${chain} and connect a fresh wallet you use only for farming; fund it with about $100 to $200 in the chain's native token for gas. Cost: about $100 to $200 of capital, gas roughly $0.50 to $3 per transaction. Time: 15 minutes to set up.`,
    `${play.action} on ${chain}: ${play.verb} with ${play.asset}. ${p.name} is a ${cat} protocol ${ageText} with ${money(p.tvl_usd)} locked and records no token, so real usage is what a future distribution would most plausibly reward. Cost: the position itself plus gas. Time: 20 minutes.`,
    `Keep ${play.asset} open for at least 4 to 6 weeks and repeat the core action once a week, varying the size and the day, so the activity reads as a real user rather than a one-off script. Cost: a few dollars of gas per week. Time: 10 minutes a week.`,
    `Do one more distinct action the protocol offers on ${chain} — a second pool, a second market, or a vote if governance is live — and keep a note of every transaction hash, date and amount in a simple log. Cost: gas only, a few dollars. Time: 15 minutes.`,
    `Check the protocol's official announcements once a week and stop the moment it issues a token or says farming is over; never send funds to an address from an unofficial post, and never pay anyone who promises an airdrop. Cost: nothing. Time: 5 minutes a week.`,
  ];
}

export interface BuiltRadar {
  board: BoardRow[];
  radar: RadarData;
  earlySize: number;
  liveSize: number;
}

export function buildRadar(snapshot: Snapshot): BuiltRadar {
  const multiples = categoryMultiples(snapshot.protocols);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => ({ p, s: scoreProtocol(p, snapshot.as_of, multiples) }));
  scored.sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const board: BoardRow[] = scored.map((entry, i) => ({
    rank: i + 1,
    slug: entry.p.slug,
    name: entry.p.name,
    category: entry.p.category,
    chains: entry.p.chains,
    tvl_usd: entry.p.tvl_usd,
    change_7d: entry.p.change_7d,
    mcap_usd: entry.p.mcap_usd,
    listed_at: entry.p.listed_at,
    gecko_id: entry.p.gecko_id,
    symbol: entry.p.symbol,
    token_status: 'pre-token',
    age_days: entry.s.age,
    implied_value_usd: entry.s.implied,
    model: {
      category_multiple: entry.s.categoryMultiple,
      growth_pct: entry.s.growthPct,
      growth_multiplier: entry.s.growthMult,
      maturity_multiplier: entry.s.maturityMult,
      chains_multiplier: entry.s.chainsMult,
      age_days: entry.s.age,
    },
    farm_steps: farmSteps(entry.p, snapshot.as_of),
  }));

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early.length,
    live_size: live.length,
    global_multiple: multiples.global,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      category_multiple: r.model.category_multiple,
      growth_multiplier: r.model.growth_multiplier,
      maturity_multiplier: r.model.maturity_multiplier,
    })),
    live,
  };
  return { board, radar, earlySize: early.length, liveSize: live.length };
}

/** The one reason this board would fail the gate, or null when it passes. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, needs 100 to 4000`;
  const ranks = new Set<number>();
  let prev = Number.POSITIVE_INFINITY;
  const slugs = new Set<string>();
  for (const row of board) {
    if (ranks.has(row.rank)) return `rank ${row.rank} repeats`;
    ranks.add(row.rank);
    if (row.implied_value_usd > prev) return `implied value rises at rank ${row.rank}`;
    prev = row.implied_value_usd;
    if (slugs.has(row.slug)) return `slug ${row.slug} repeats`;
    slugs.add(row.slug);
    if (!snapshot.protocols.some((p) => p.slug === row.slug)) return `slug ${row.slug} is not in the snapshot`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.slug} holds ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const t = step.trim();
      if (t.length < 20 || t.length > 600) return `a farm step of ${row.slug} is ${t.length} characters`;
    }
  }
  for (let r = 1; r <= board.length; r++) if (!ranks.has(r)) return `rank ${r} is missing`;
  for (const slug of snapshot.watchlist) if (!slugs.has(slug)) return `watchlist slug ${slug} is missing`;
  return null;
}

/** The dashboard's data as a small script: window.RADAR, plus the farm plans. */
export function dataScript(radar: RadarData, board: BoardRow[]): string {
  const plans: Record<string, string[]> = {};
  for (const row of board) plans[row.slug] = row.farm_steps;
  return `window.RADAR = ${JSON.stringify(radar)};\nwindow.FARM = ${JSON.stringify(plans)};\n`;
}
