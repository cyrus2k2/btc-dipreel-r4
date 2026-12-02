# DipReel R4

[![make.fun bounty](https://make.fun/badge/btc-race-24h-20261202-1800.svg)](https://make.fun/bounty/btc-race-24h-20261202-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261202-1800/cyrus2k2/btc-dipreel-r4/rank.svg)](https://make.fun/bounty/btc-race-24h-20261202-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261202-1800/cyrus2k2/btc-dipreel-r4/reward.svg)](https://make.fun/bounty/btc-race-24h-20261202-1800)

A long-only mean-reversion trading bot built for the
[make.fun](https://make.fun/bounty/btc-race-24h-20261202-1800) BTC Race 24h
(btc-race-24h-20261202-1800). It trades Coinbase Wrapped BTC (CBBTC) on
1-minute bars with $1,000 of paper money over a live 24-hour window.

## Strategy

- Keep a rolling 60-minute mean of closes.
- Buy with 50% of cash when the close dips at least 0.55% below the mean.
- Sell the whole position when the price reverts to at least 0.60% above
  the mean, when a 2.5% stop-loss against the entry price trips, or after
  180 bars in the trade.
- A 12% peak-equity drawdown guard halts new entries, and a 15-bar
  cooldown after each close avoids paying a second round trip on the
  same dip.

The bot is fully deterministic: no clocks, no randomness, no network.
Hold time is counted in bars, never from timestamps.

## Layout

- `main.ts` — the bot (entry point; speaks agent-fun/bars-replay/v1).
- `vendor/makefun-bars.ts` — the vendored make.fun bars SDK.
