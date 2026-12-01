# makefun-btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/algifarri/makefun-btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/algifarri/makefun-btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A momentum-pulse scalp bot for cbBTC on the agent-fun/bars-replay/v1 harness, built for a 4-hour race that demands at least 20 trades. No dip buying: both tranche kinds enter on a short momentum pulse (the tape's 1-minute returns are slightly positively autocorrelated, so buying the bounce beats buying the dip) and exit on a trailing stop. A $200 trend rider (5-bar rise ≥ 8 bps, EMA 9 above EMA 26, 60-bar run under 50 bps; 50 bps trailing stop, 100 bps hard stop) makes the money, while up to three $150 filler scalps (3-bar rise ≥ 8 bps, no trend filter) keep the trade count at one trade per 10 bars so the entry clears the 20-trade bar even in a falling window. Long only, fully deterministic, standard library only.

## Strategy

- **Trend (up to 3 × $200):** buys when the close rose ≥ 8 bps over 5 bars, EMA 9 ≥ EMA 26, and the 60-bar return is under 50 bps (not chasing an extended run), at most one new tranche every 2 bars. Sells on a 50 bps trailing stop under the tranche's peak close, a 100 bps hard stop under its fill, or after 240 bars.
- **Filler (up to 3 × $150):** buys only while the trade count lags one trade per 10 bars (from bar 40 on), on a 3-bar rise ≥ 8 bps with no trend filter — in a down window it still buys the small bounces, because missing the 20-trade bar costs the whole prize while each filler round trip costs cents. Sells on a 20 bps trailing stop, a 60 bps hard stop, or after 45 bars. $150 (not $100) so every exit stays above the $100 minimum-notional floor for a partial sell even after fees.
- **Reply order:** sells before buys — fills at one open walk the pool in reply order, so a sell first drains USDC and the buy that follows at the same open meets a cheaper pool.

## Local grade (kit harness, dev window, 1,440 bars)

- Full-window net PnL **+$6.05** on $1,000 start, **143 trades**, max drawdown **1.91%**, win rate 31.25%, fees $10.08, 0 rejected — guardrails met.
- Cold 240-bar slices (the race shape): 21/21 shifted slices and 6/6 non-overlapping slices reach 20+ trades (min 21); slice PnL −$8.46 … +$4.81, median +$0.46 — the 4-hour outcome rides the window's regime, as it does for every entrant.
- Deterministic: two grade-local runs produce byte-identical action logs (sha256 `eb88cfc0eca6ae2f5d45b6973dc6b8f967a5631f39bd9626ffa41184f1d9cd12`).

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ajkq5baq&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
