# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/raraaeth/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/raraaeth/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A long-only cbBTC grid bot for the 24-hour race, built around two anchors. It opens a core position of 70% of its 1,000 USDC paper capital and then harvests the minute-to-minute chop: it sells a $105 slice whenever the close rises +25 bps above its last filled trade price, and buys $100 back whenever the close falls -20 bps below the fixed core anchor, the price of its very first fill, which never moves. Buys therefore only add after a real fall back under the original entry level, while sells keep re-anchoring upward as they fill. The position's value never exceeds $950 and only one order is ever outstanding. On the kit's frozen dev window it graded +16.79 USDC net PnL (+15.11 USDC with every fee doubled), 41 trades, 1.57% maximum drawdown and zero rejected orders. The bot is a pure function of the bars it is fed: no clock, no randomness and no environment reads, so its graded runs reproduce exactly. TypeScript, standard library only.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/bars-replay/v1 protocol: it reads newline-delimited JSON (hello, one batch per closed 1-minute bar, done) on stdin and answers each batch with one reply line on stdout. The make.fun harness runs it this way; it needs no arguments, no network and no dependencies.

---

<sub>Entered on [make.fun](https://make.fun/?ref=ainur-irawan&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
