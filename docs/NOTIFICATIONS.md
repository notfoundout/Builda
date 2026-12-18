# Durable notification delivery

## Delivery model

Order-expiry notifications are inserted into `builda_notification_outbox` in the same PostgreSQL transaction that expires the order and releases its stock reservation. Each customer and owner notification has a deterministic identity derived from the order ID and recipient role. The unique owner/notification key prevents repeated expiry checks from creating duplicate outbox records.

The outbox is shared by the Node.js polling runtime and the Cloudflare webhook runtime. Delivery state is persisted in PostgreSQL, not held in process memory.

## States and retries

- `pending`: newly enqueued or manually requeued; eligible when `next_attempt_at` is due.
- `retryable`: a transient delivery failure is waiting for its bounded backoff to elapse.
- `sending`: claimed by one worker with a time-limited lease.
- `delivered`: Telegram accepted the send request and the outbox acknowledgement was stored.
- `failed`: retry limit reached or Telegram returned a permanent client error.

Workers claim rows with `FOR UPDATE SKIP LOCKED`; concurrent workers cannot claim the same row at the same time. The delivery loop claims one row immediately before sending rather than leasing a large sequential batch, so later notifications do not expire while waiting in memory. Telegram API requests have a 25-second timeout under the 60-second lease. A stale `sending` lease is recovered after its lease expires. Delivery attempts are bounded at eight. Retry delay starts at 30 seconds, doubles after each failure, and is capped at one hour. Telegram HTTP 4xx errors other than 429 are treated as permanent; rate limits, server errors, and transport failures remain retryable.

A notification is not a financial event. Enqueueing, retrying, or failing a notification cannot post a sale, change a reservation, fulfill an order, or alter ledger balances. The order expiry and reservation release commit before delivery is attempted.

## Operational recovery

The owner-only Telegram menu includes **Notifications**. Permanently failed messages are listed with order, recipient role, attempt count, and sanitized failure code. The owner can retry a failed notification using its inline retry button. This resets its retry counter and returns it to the pending queue; it does not repeat an order transition or financial event.

Both runtimes drain the outbox during normal operation. The polling runtime checks it on each poll cycle. The webhook runtime drains it after an update and from the scheduled expiry job. A process restart does not discard pending notifications.

## Delivery guarantee boundary

The database guarantees durable enqueueing, unique notification identity, and exclusive concurrent claims. Telegram Bot API `sendMessage` does not accept a caller-supplied idempotency key. Therefore no client can guarantee mathematically exactly-once external delivery across the narrow failure window where Telegram accepts a message but the process terminates before Builda records the acknowledgement. The lease recovery is intentionally at-least-once in that window: a rare duplicate message is preferable to silently losing a customer notification. This limitation does not permit duplicate financial or inventory effects.
