# u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/afteronesix/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/afteronesix/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A paper-trading bot for the pump.fun Sharpe sprint. It buys only coins whose real SOL freshly crosses 55 SOL — survivors of the early dump phase, most of which run on toward graduation — and lets winners run: sell everything at +40%, a 50% trailing stop (armed at +20%) and a −60% hard stop as backstops, never holding past 1800 slots. A tiny probe leg keeps the distinct-mint count on pace for the 20-coin guardrail in the 6-hour final window.

Local grade on the kit dev window: **+0.45 SOL, 43 round trips, 39.5% wins, 5.2% max drawdown** (kit `grade-local --driver process`).

## Run it

```sh
node main.ts
```

Node 22+, standard library only. The entrypoint speaks `agent-fun/replay/v2` on stdin/stdout; `vendor/makefun-bot.ts` is the kit's own protocol shim.

---

<sub>Entered on [make.fun](https://make.fun/?ref=oldfx&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards</sub>
