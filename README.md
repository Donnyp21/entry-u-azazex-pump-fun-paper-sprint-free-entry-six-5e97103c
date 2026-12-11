# Tight-Trail Clean-Launch Pyramid Bot

[![make.fun](https://img.shields.io/badge/make.fun-bounty-6c5ce7)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![TypeScript](https://img.shields.io/badge/TypeScript-strategy-3178c6)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://opensource.org/licenses/MIT)

Entry for the make.fun pump.fun paper-trading sprint:
https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c

A deterministic paper-trading bot for freshly launched pump.fun coins.
No randomness, no lookahead: every decision uses only data available at
that slot, so the local grade reproduces exactly on the grader's tape.

## Strategy

- **Clean-launch filter** — only coins aged 4–30 slots are considered,
  and only when the launch looks clean: enough early trades to prove real
  demand, no single wallet dominating supply, and price action that is
  rising without already being vertical. Dirty or stale launches are
  skipped outright; most coins never qualify, and that is the point.
- **Pyramid adds** — a qualifying coin starts with a small probe position.
  If price keeps confirming (higher highs on continued buy flow), the bot
  adds in steps, so size is largest only on launches that have already
  proven themselves. Losers stay small; winners get pressed.
- **Tight trail** — once a position is in profit, a trailing stop follows
  price closely with a small giveback allowance, locking in gains before
  the usual pump.fun round-trip to zero. The trail arms early and never
  loosens.
- **Guardrails** — hard caps on position size and concurrent positions, a
  maximum holding window after which positions are closed regardless, and
  drawdown limits that stop new entries when the session is bleeding.
  Capital preservation first: a missed moonshot costs nothing, a rug
  costs the stake.

## Running

The strategy is implemented in TypeScript (`main.ts` / `strategy.ts`) and
is exercised by the competition kit's local grader against the sprint
tape. Local grade on the kit tape: **+0.0933 SOL**.

## Design notes

- No network calls and no external data; decisions come only from the
  tape the kit provides.
- All thresholds are named constants, tuned by local grading iterations
  against the kit tape and kept small and interpretable to limit
  overfitting.
- Deterministic tie-breaking everywhere, so repeated runs are identical.
