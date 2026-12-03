# 0046: Only thread traffic moves to link frames; outbox lanes stay on HTTP

Status: accepted (work-wolfpack-RXFEwGT F15)

## Context

reliability.md expected that when F15 lands, the workerd outbox lanes (`work`, `record`, `activity`) would move to link frames so one total order exists across them.

## Decision

- F15 moves only thread traffic (routes, streams, attachments) to the frame-aware relay.
- The `work`, `record` and `activity` outbox lanes stay on HTTP, with their idempotency keys, `If-Match` and replay headers; contributions stay on the worker link with their own ack window.
- Order stays total per transport only. The expectation in reliability.md ("one total order arrives when F15 moves every lane to link frames") is not met.

## Why

The lanes already carry idempotency and conflict handling that works over HTTP; moving them buys no thread feature and risks the offline guarantees F12 built. Nothing in F15 depends on a single order.

## Consequence

A later change may unify the lanes; until then reliability.md describes per-transport order.
