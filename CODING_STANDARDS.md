# Coding standards

Read by the `code-review` skill's Standards axis. These are judgement rules a
check can't hold; mechanical rules live in tests and CI. Each rule names the
review finding that taught it.

## Deleted stays deleted

Every write path into a store that deletes (Durable Object storage, D1, R2)
checks the deletion record before writing. Deletion has more ways back in
than the path that created the data: queue redelivery, the reconcile sweep,
the dead-letter consumer, a Workflow retry. For each delete or erasure the
diff adds, list the paths that write the same data and confirm each refuses
deleted data.

_Taught by:_ PR #75 review 2. Erased mail waiting for R2 cleanup was stored
again by a redelivered queue message; a late dead letter stored addresses for
a purged inbox.

## Every promise has an enforcer

A retention period, erasure or deletion that the data-protection facts sheet,
an ADR or the contract promises is carried out by code on a schedule, and a
test proves it without relying on unrelated traffic. A cleanup that runs only
as a side effect of a new action leaves quiet inboxes out.

_Taught by:_ PR #75 review 2. Daily action-count rows were promised gone after
one day but were removed only by the next agent action.

## Bounded maintenance

A scheduled or alarm job that deletes or rewrites rows does a bounded amount
per run (`LIMIT`, a batch size from the limits files), and reports what it
left for the next run.

_Taught by:_ PR #75 review 1. The erasure-ledger cleanup deleted without a bound.

## Roll back in dependency order

A rollback undoes a step only after everything that depends on it is
restored. When a restore fails, keep the new state live and say in the error
what to undo by hand.

_Taught by:_ PR #75 review 2. The DNS-read rotation's rollback revoked the new
token even when putting the old one back into Secrets Store had failed.

## Retries see the first attempt's result

An operation that may be retried after a partial failure keeps what it needs
to answer the retry the same way. Don't rely on rows the first attempt already
deleted.

_Taught by:_ PR #75 review 2. A retried erasure returned no readers, because
their access rows had been deleted with the messages.
