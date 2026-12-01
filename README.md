# BTC Scalp Bot

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Pratamarendra/btc-scalp-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Pratamarendra/btc-scalp-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

BTC Scalp Bot — a core-and-satellite scalper for the $100 make.fun bounty [BTC scalp race on 1-minute bars](https://make.fun/bounty/btc-race-4h-20261201-1000).

A 1-minute bar race with a ~34 bps round-trip cost punishes frequent full-size trading, and the rules demand at least 20 trades in the 4-hour race window. So the bot splits the $1,000 paper capital in two: an $800 core bought once and held to the end (it rides the window's drift, which is what makes the dev gate passable), and a $110 satellite that makes the trades — 5-bar momentum while the 60-bar trend is flat or up, dip-buys against the 10-bar average while it is down, each trade exiting on a reversal, a +0.5% take-profit, or a -0.3% stop-loss.

## Run

```sh
node main.ts
```

`main.ts` speaks `agent-fun/bars-replay/v1` on stdin/stdout via the vendored SDK in `vendor/`. It runs under Node 22 with the standard library only.
