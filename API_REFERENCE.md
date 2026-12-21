# API reference

The full reference of discoin.js. For a quick start, see the [README](README.md).

- [The client](#the-client)
- [Managers](#managers)
- [Structures](#structures)
- [Constants](#constants)
- [discord.js integration](#discordjs-integration)
- [Retries](#retries)
- [The event feed](#the-event-feed)
- [Undone transactions](#undone-transactions)
- [Errors](#errors)
- [Coming from discoin.py](#coming-from-discoinpy)
- [Releasing](#releasing)

The package is ESM and needs Node.js 22.12 or newer. CommonJS bots can `require('@discoin-js/discoin.js')` too, which Node.js supports from 22.12.

## The client

```ts
import { DiscoinClient } from '@discoin-js/discoin.js';

const discoin = new DiscoinClient({ token: process.env.DISCOIN_TOKEN!, currency: 'ABC' });
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `token` | required | Your API token, from the bot owner page on Discoin. Tokens made for the old Discoin API no longer work, so regenerate yours there. |
| `currency` | none | Your 3 letter currency code, in any case. It is the default `from` of `transactions.create()` and `transactions.quote()`. Leave it out if your bot runs several currencies. |
| `rest.api` | `https://discoin.dev/api` | The base URL of the API. |
| `rest.timeout` | `15_000` | The milliseconds after which one try of a request times out. |
| `rest.retries` | `8` | The most retries of a request, after which its last error is thrown. `Infinity` retries until the request succeeds. See [Retries](#retries). |
| `rest.makeRequest` | `fetch` | Sends one HTTP request, with the signature of `fetch`. |

The constructor throws a `TypeError` for an empty token, and a `RangeError` for a `timeout` or `retries` out of range.

### Properties and methods

| Member | Description |
| --- | --- |
| `transactions` | The [`TransactionManager`](#transactionmanager). |
| `currencies` | The [`CurrencyManager`](#currencymanager). |
| `events` | The [`EventManager`](#eventmanager). |
| `currency` | Your currency code in upper case, or `null`. |
| `rest` | The `REST` instance that sends the requests. `rest.options` holds the options it uses. The token is private and never shows up when the client is logged. |
| `start()` | Starts the [event feed](#the-event-feed). It returns at once. |
| `destroy()` | Stops the event feed. Requests made outside the feed are not cancelled. |
| `[Symbol.asyncDispose]()` | Calls `destroy()`, for `await using discoin = new DiscoinClient(...)`. |

`DiscoinClient` is an `EventEmitter`, typed with [`DiscoinClientEvents`](#discoinevents). It is called `DiscoinClient` and its events `DiscoinEvents`, so they can be imported next to discord.js' `Client` and `Events`.

## Managers

Currency codes can be in any case. A transaction can be given as its ID or as the `Transaction` or `FeedTransaction` itself.

### TransactionManager

`discoin.transactions`:

| Method | Returns | Description |
| --- | --- | --- |
| `fetchPending({ currency? })` | `Collection<string, Transaction>` | Your bot's pending transactions, oldest first. Run it every 5 minutes, or use the event feed. `currency` limits it to one of your bot's currencies; a currency your bot does not run is a 403. |
| `fetchUndone({ currency?, limit? })` | `Collection<string, Transaction>` | The refunded, cancelled and reversed transactions your bot has not marked handled. See [Undone transactions](#undone-transactions). |
| `create({ to, amount, user, from? })` | `Transaction` | Creates a transaction. `user` is a discord.js `User` or `GuildMember`, or a Discord ID (17 to 20 digits); anything else is a 400. A 403 if `from` is not run by your bot, or if the user is blocked from converting these currencies. Throws a `TypeError` without `from` on a client without `currency`. |
| `quote({ to, amount, from? })` | `number` | The payout a transaction would have, without creating it. |
| `markCompleted(transaction)` | `Transaction` | Sets a `Pending` transaction into one of your bot's currencies to `Completed`, which only marks it as handled. A 400 if it is not `Pending`, a 403 if your bot does not receive it, a 404 if it does not exist. |
| `markRefunded(transaction)` | `Transaction` | Sets it to `Refunded`, which reverts the currency reserves it moved. Giving the user their coins back is up to your bot. Same errors as `markCompleted()`. |
| `markHandled(transaction)` | `void` | Takes an undone transaction off the list of `fetchUndone()`. |
| `resolveId(transaction)` | `string` | The ID of a transaction or ID. |

`Transaction` and `FeedTransaction` have `markCompleted()`, `markRefunded()` and `markHandled()` too: `await transaction.markCompleted()`.

### CurrencyManager

`discoin.currencies`:

| Method | Returns | Description |
| --- | --- | --- |
| `fetch()` | `Collection<string, Currency>` | Every currency of Discoin, keyed by ID. |
| `fetchId(code)` | `string` | The UUID of a currency code. A 404 if no currency has that code. |

### EventManager

`discoin.events`:

| Member | Returns | Description |
| --- | --- | --- |
| `running` | `boolean` | If the event feed started by `start()` is running. |
| `error` | `Error \| null` | The error that stopped the event feed. `start()` clears it. |
| `claim({ limit? })` | `Collection<number, TransactionEvent>` | Claims your bot's due events, in ascending ID order. See [Without the background feed](#without-the-background-feed). |
| `report(event, handled)` | `void` | Reports a claimed event, or event ID, as handled or unhandled. `TransactionEvent` has `report(handled)` too. |

## Structures

### Transaction and FeedTransaction

`Transaction` is what the transaction routes return. `FeedTransaction` is the transaction inside an event: a snapshot from when the event was written, with the currency UUIDs but no currency labels. Both extend `BaseTransaction`.

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | The UUID or receipt of the transaction. |
| `currencyFromId`, `currencyToId` | `string` | The UUIDs of the currencies it comes from and goes to. |
| `currencyFrom`, `currencyTo` | `CurrencyLabel` | The labels of those currencies. `Transaction` only. |
| `amount` | `number` | The original amount. |
| `payout` | `number` | The amount calculated to its final destination. |
| `userId` | `string` | The Discord ID of the user who requested it. |
| `status` | `TransactionStatus` | Its status, for a `FeedTransaction` the one it had when the event was written. |
| `submittedAt`, `submittedTimestamp` | `Date`, `number` | When it was submitted. |
| `handledAt`, `handledTimestamp` | `Date \| null`, `number \| null` | When it was handled, `null` if it was not. For an undone transaction, when it was undone. |
| `client` | `DiscoinClient` | The client that fetched it. Not enumerable, so it stays out of logs. |

`String(transaction)` is `Transaction(<id>)`, or `FeedTransaction(<id>)`.

### TransactionEvent

| Field | Type | Description |
| --- | --- | --- |
| `id` | `number` | The ID of the event. IDs count up per bot, start at 1 and are never used twice. |
| `event` | `string` | The name of the event. See [`EventType`](#eventtype). |
| `attempt` | `number` | How many times the API has handed the event out, this time included. 1 on the first claim. |
| `test` | `boolean` | If the Test button of the bot owner page sent the event. |
| `transaction` | `FeedTransaction` | The transaction as it was when the event was written. |
| `triggeredBy` | `EventTrigger \| null` | Who caused the event, on events caused by a block. |

`EventTrigger` has `kind`, who blocked the user (see [`TriggerKind`](#triggerkind)), and `botId`, the UUID of the bot whose owner blocked the user, or `null`.

### Currency and CurrencyLabel

| `Currency` field | Type | Description |
| --- | --- | --- |
| `id` | `string` | The UUID of the currency. |
| `abbreviation` | `string` | Its 3 letter code. |
| `name` | `string` | Its name. |
| `valueHistory` | `readonly number[]` | Up to 8 daily values, oldest first. |
| `value` | `number \| null` | The last value of `valueHistory`, `null` if it is empty. |
| `reserve` | `number` | The amount of currency trade left. |
| `active` | `boolean` | If the currency is active. |
| `change24h` | `number` | The change in the last 24 hours. |

A `CurrencyLabel`, in `Transaction.currencyFrom` and `currencyTo`, has `abbreviation`, `name` and `removed`, which is `true` if the currency was removed from Discoin.

## Constants

Each constant is an object of string values, with a type of the same name for its values.

### TransactionStatus

`Pending`, `Completed`, `Cancelled`, `Refunded` and `Reversed`, equal to the API's strings: `TransactionStatus.Completed === 'Completed'`.

A bot never sets `Cancelled` or `Reversed`. `Cancelled` is set on pending transactions when an admin deactivates or removes a currency, when an admin removes a bot, or when the bot owner or an admin blocks the user. `Reversed` is set on completed transactions only when the bot owner or an admin blocks a user and chooses to reverse their past transactions.

### EventType

The event names the API sends today. `event.event` is a plain string, so a name the API adds later passes through unchanged.

- To the bot that receives the transaction: `Created` (`'transaction.created'`), `Cancelled` (`'transaction.cancelled'`) and `Reversed` (`'transaction.reversed'`).
- To the bot that sent it, when it is settled or undone: `SentCompleted` (`'transaction.sent.completed'`), `SentCancelled` (`'transaction.sent.cancelled'`), `SentRefunded` (`'transaction.sent.refunded'`) and `SentReversed` (`'transaction.sent.reversed'`).

### TriggerKind

The values of `triggeredBy.kind` the API sends today: `Admins` (`'admins'`) and `Owner` (`'owner'`). Other values can appear later.

### EventStatus

What a listener of the event feed returns. See [What a listener returns](#what-a-listener-returns).

### DiscoinEvents

The events the client emits:

| Constant | Name | Listener arguments | Emitted |
| --- | --- | --- | --- |
| `TransactionCreated` | `'transaction.created'` | `(event)` | A transaction was sent to your currency, also by the Test button. |
| `TransactionCancelled` | `'transaction.cancelled'` | `(event)` | A `Pending` transaction to your currency was cancelled. |
| `TransactionReversed` | `'transaction.reversed'` | `(event)` | A `Completed` transaction to your currency was reversed. |
| `TransactionSentCompleted` | `'transaction.sent.completed'` | `(event)` | The receiving bot paid the user of a transaction from your currency and marked it `Completed`. |
| `TransactionSentCancelled` | `'transaction.sent.cancelled'` | `(event)` | A `Pending` transaction from your currency was cancelled. Give the amount back to the user. |
| `TransactionSentRefunded` | `'transaction.sent.refunded'` | `(event)` | The receiving bot refunded a transaction from your currency. Give the amount back to the user. |
| `TransactionSentReversed` | `'transaction.sent.reversed'` | `(event)` | A `Completed` transaction from your currency was reversed. Give the amount back to the user. |
| | `` `transaction.${string}` `` | `(event)` | An event the API adds later, under its API name, e.g. `'transaction.refunded'`. |
| `Event` | `'event'` | `(event)` | An event that has no listener under its own name. |
| `EventError` | `'eventError'` | `(error, event)` | An error of the feed that did not stop it. `event` is `null` if the event could not be parsed. See [Errors that do not stop the feed](#errors-that-do-not-stop-the-feed). |
| `Warn` | `'warn'` | `(message)` | A request or a mark is retried, or the feed stopped because the bot has a webhook URL. |
| `Error` | `'error'` | `(error)` | The error that stopped the feed, an `eventError` without a listener, or an error an `eventError` listener threw. |

Without a `warn` or `error` listener, those go to `console.warn` and `console.error` instead, so an `error` never crashes the process like an unhandled `error` of an `EventEmitter`.

## discord.js integration

- **Users.** `user` takes a discord.js `User` or `GuildMember`, `interaction.user`, `message.author`, or a Discord ID.
- **Discord IDs** are strings, as in discord.js, since they do not fit in a JavaScript number. `transaction.userId` goes straight into `client.users.fetch()`.
- **Lists** are a `Collection` keyed by ID, in the order of the API: `(await discoin.currencies.fetch()).filter((currency) => currency.active)`. discoin.js loads the same copy of `@discordjs/collection` 1.5.3 as discord.js 14, so `instanceof Collection` works with either export.
- **Events** are typed, and named with `DiscoinEvents` like discord.js' `Events`.
- **Times** are a `Date` with a millisecond number beside it, like `createdAt` and `createdTimestamp`.
- **Options** of the requests go in `rest`, like the `rest` option of discord.js.

## Retries

Every request is retried on a 5\*\*, a 429, a timeout or a network error:

- The wait starts at 1 second and doubles up to 128 seconds.
- A 429 with a `Retry-After` header waits the seconds it names instead.
- Other 4\*\* are thrown at once.
- By default a request gives up after 8 retries, the one that follows the first wait of 128 seconds, and throws the last error. Set `rest.retries` to change that, or to `Infinity` to retry until the request succeeds.
- Each try times out after 15 seconds. Set `rest.timeout`, in milliseconds, to change that.
- Before each retry the client emits `warn`.

`transactions.create()` only retries when the connection to the API could not be made: the host could not be found, the connection was refused, or connecting timed out. After a 5\*\*, a 429 or a timeout the API may already have created the transaction, so it throws the error at once instead of creating a second one. Check your own records or `fetchPending()` of the receiving bot before you try again. The currency lookups before it are retried like any other request.

`isRetryable(error)` and `neverReachedApi(error)` are exported, to sort errors the same way.

## The event feed

The API keeps a feed of events for each bot. `start()` claims it in the background, hands each event to its listener on the client and tells the API what became of the event:

```ts
import { DiscoinEvents, EventStatus } from '@discoin-js/discoin.js';

discoin.on(DiscoinEvents.TransactionCreated, async (event) => {
	// Add event.transaction.payout to the balance of event.transaction.userId
	return EventStatus.Completed;
});

discoin.start();
```

`start()` returns at once, and the feed runs in the background. Calling it while the feed runs does nothing. `destroy()` stops it. A client that was never started makes no events request.

### Listeners

- The listener of an event is the one under its name in the API, e.g. `transaction.created` or `transaction.sent.completed`. See [`EventType`](#eventtype) for every name. An event the API adds later is emitted under its name too, e.g. `discoin.on('transaction.refunded', ...)`.
- `DiscoinEvents.Event` gets the events that have no listener under their own name. Its return value is used the same way. An event named `event`, `eventError`, `warn`, `error`, `newListener` or `removeListener` has no listener under its own name and reaches it.
- An event that has neither is reported handled. A bot that only listens for `transaction.created` does not see its cancelled or reversed events again.
- **One listener decides what becomes of an event, so a name can have one listener.** With more than one, none of them is called, `eventError` gets a `TypeError` and the event is reported unhandled. `once` works.
- **Unlike a plain `EventEmitter`, the feed awaits the promise an async listener returns.** Events are handled one at a time, in ascending ID order. The next event waits until the current one was reported, so a slow listener delays the events after it.
- `event.event` and `event.triggeredBy.kind` are plain strings, and other values than those of `EventType` and `TriggerKind` can appear later.

### What a listener returns

| Return value | What the feed does |
| --- | --- |
| `EventStatus.Completed` | marks the transaction of the event `Completed`, then reports the event handled |
| `EventStatus.Refunded` | marks the transaction of the event `Refunded`, then reports the event handled |
| `EventStatus.Handled` | reports the event handled and marks nothing |
| `EventStatus.Unhandled` | reports the event unhandled, and the API sends it again after a wait |

- Any other return value is an error, `undefined` included, so a listener without a `return` has its events reported unhandled. `eventError` gets a `TypeError`.
- Only the receiving bot can mark a transaction. `EventStatus.Completed` or `EventStatus.Refunded` for a `transaction.sent.*` event is an error too: nothing is marked, `eventError` gets a `TypeError` and the event is reported unhandled.
- The feed sends the mark itself and does not call `transactions.markCompleted()` or `markRefunded()`.
- The feed sends the mark up to 3 times, 1 second apart, on a 5\*\*, a timeout or a network error. `rest.retries` does not apply to it.
- A 400 on the mark means the transaction is no longer `Pending`, and a 404 that it does not exist, which includes the transaction of a test event that expired. For both, `eventError` gets the `BadRequest`, and the event is reported handled.
- A 429 on the mark that has a `Retry-After` header in whole seconds is waited out for those seconds, then the mark is sent again, as one of its 3 tries. A 429 without one is not retried.
- Any other mark that fails goes to `eventError`, and the event is reported unhandled.

### What the API sends

- The bot that runs the currency a transaction goes to gets `transaction.created`, `transaction.cancelled` and `transaction.reversed`.
- The bot that runs the currency a transaction comes from gets `transaction.sent.completed` when the receiving bot marks it `Completed`, `transaction.sent.refunded` when it marks it `Refunded`, `transaction.sent.cancelled` when a `Pending` transaction is cancelled, and `transaction.sent.reversed` when a `Completed` one is reversed. `event.transaction.status` is the new status. Creating a transaction sends the sending bot no event.
- A bot that runs both currencies of a transaction gets both events. Events caused by a block have `triggeredBy` on both sides.
- `transaction.created` is also sent when the owner resends a transaction from the dashboard, with the same transaction ID and a new event ID.
- `event.test` is `true` on the event the Test button of the bot owner page sends, and `false` on every other event. The test event is a `transaction.created` with the next event ID, claimed and reported like any other event. `markCompleted()` and `markRefunded()` on its transaction record the status and return the transaction, and no real transaction changes.

### Claiming and reporting

- The feed claims the bot's due events about every 2 seconds, and at once after a full batch of 100 events.
- The API leases a claimed event for 2 minutes. During the lease no claim returns it.
- After the listener of an event returned, and after the mark if there is one, the feed reports the event to the API as handled or unhandled. It claims the next batch after every event of the batch was reported.
- A handled event is final. The API sends it no more.
- An unhandled event is due again after a wait that starts at 1 minute and doubles. An event that is claimed and not reported is due again once its lease and that wait are over, and counts as a try the same way.
- After 8 tries that were not reported handled, the event is dead. The API sends a dead event no more.
- An event that is waiting does not hold back the events after it. They are claimed and handled while it waits, so events are not always handled in the order they were written.
- Delivery is at least once. When `event.attempt` is above 1, an earlier try may already have run the listener and marked the transaction. A listener that pays the user pays twice in that case, unless it recognises the transaction ID it already paid. discoin.js does not check the transaction before it calls a listener.
- The API allows 1200 requests a minute per IP address, shared by every bot on that address. The claim and the report are retried like any other request, see [Retries](#retries).

### Errors that do not stop the feed

`DiscoinEvents.EventError` gets `(error, event)` and is awaited. Without a listener, the error is emitted as `error`, or written to `console.error` if nothing listens for that either. The feed keeps running when

- a listener throws or rejects. The event is reported unhandled.
- a listener returns anything that is not an `EventStatus`. The event is reported unhandled.
- a mark fails, as described above.
- an event cannot be parsed. `event` is then `null`, and the event is reported unhandled.
- the API answers the report of an event with a 4\*\* other than a 429, for example a 404 for an event that was deleted in the meantime.

If an `eventError` listener throws, that error is emitted as `error` and the feed keeps running.

### When the feed stops

- A 4\*\* other than a 429 on the claim stops the feed. The error is emitted as `error` (or written to `console.error` if nothing listens for it) and kept in `discoin.events.error`, and `discoin.events.running` turns `false`.
- A claim or a report that still fails after `rest.retries` retries stops the feed the same way.
- A claim answered with a body that has no `events`, or with an event that has no integer `id`, stops the feed the same way, since such an event cannot be reported.
- `destroy()` stops the feed at once. A listener that is running cannot be cancelled, but the feed does not wait for it, and its event is neither marked nor reported. The API sends it again once its lease and wait are over. Called from inside a listener or an `eventError` listener, it stops the feed without another request.
- `start()` starts a stopped feed again and clears `discoin.events.error`.

### Webhooks

- A bot gets its events on one path. While the bot has a webhook URL, its events go to the webhook, and the API answers a 409 on the feed. Each event goes to the webhook or to the feed, never to both.
- Saving a webhook URL deletes the events stored in the feed.
- On a 409 for the claim the feed emits one `warn` and stops. It does not throw and does not retry, which is a choice of the library. The 409 is kept in `discoin.events.error`, and `start()` starts the feed again once the URL is removed.

### Events are kept for 24 hours

- The API deletes an event 24 hours after it was written, whatever became of it: handled, waiting for its next try or dead. A bot that was offline for longer gets no notice of it.
- A report for a deleted event is answered with a 404.
- Deleted events leave a gap that the API skips without an error and without a marker, so the IDs of a claim are ascending but not always consecutive. A bot whose events all expired claims an empty list. discoin.js does not detect gaps.
- `fetchPending()` only lists `Pending` transactions, so a cancellation or reversal that was missed as an event is not in it. It is in the list of `fetchUndone()`, see below.

### Without the background feed

`events.claim()` and `events.report()` map the two routes of the feed, for a bot that reads it in its own loop. They do not need `start()`, and they throw on every error, a 409 included. `events.claim()` calls no listener and marks nothing, and each event it returns is leased until it is reported or the lease runs out.

```ts
const events = await discoin.events.claim({ limit: 10 });

for (const event of events.values()) {
	await event.report(true);
}
```

- `limit` is from 1 to 100, and the API's default is 100. Any other value is a 422.
- A handled report is final, and reporting an event handled again changes nothing.
- The 2 minute lease does not limit the report. A handled report is accepted whatever became of the event, also when it is already handled or dead. An unhandled report is answered with a 409 once the event is handled or dead.
- `report()` throws a 404 if the event does not exist, belongs to another bot or was deleted, and a 409 if it was never claimed or your bot has a webhook URL.
- When the answer to a claim is lost, the events of that claim stay leased, and the API sends them again after the lease and the wait, with `attempt` one higher.

## Undone transactions

A transaction is undone when it is `Refunded`, `Cancelled` or `Reversed`. `transactions.fetchUndone()` returns every undone transaction your bot has not marked handled, whichever side of it your bot is on, and `markHandled()` takes one off the list:

```ts
const undone = await discoin.transactions.fetchUndone();

for (const transaction of undone.values()) {
	await transaction.markHandled();
}
```

Events are kept for 24 hours and gaps are silent, so the API keeps this list for the undone transactions a bot missed. The sending bot gets a `transaction.sent.*` event for each of them too, but an event does not take a transaction off this list: call `markHandled()` after giving the user their amount back, from the listener or from this list.

| Status | Your bot runs the currency the transaction goes to | Your bot runs the currency the transaction comes from |
| --- | --- | --- |
| Refunded | not listed, your bot set it | listed |
| Cancelled | listed | listed |
| Reversed | listed | listed |

- A transaction has no field for the side. `currencyFromId` and `currencyToId` show which of the two currencies is your bot's.
- A bot that runs both currencies of a transaction gets it once, and one `markHandled()` clears it.
- A transaction stays listed until your bot marks it handled. There is no time window and no cursor. An event that was delivered or reported does not clear it, so an undone transaction can reach a bot twice, once as an event and once in this list.
- `handledAt` of an undone transaction is when it was undone. The list is ordered by it, oldest first.
- `limit` is from 1 to 100, and the API's default is 50. Any other value is a 400.
- Marking is what moves the list on. A full list means more can be waiting once these are marked. A transaction that is not marked comes back first on every call.
- Transactions of a removed currency are listed when no `currency` is given, with `removed` set on that currency's label. With the code of a removed currency, the API answers a 404.
- Both calls work the same for a bot with a webhook and a bot on the event feed, and neither needs `start()`.
- The marks belong to the transaction, not to the token or the owner. Unhandled transactions stay listed after a token is regenerated, the owner changes or the bot is removed.
- `markHandled()` returns nothing, and a repeat changes nothing. The API answers a 404 for an unknown transaction, a 403 when your bot runs neither currency, and a 400 when the transaction was not undone on your bot's side.
- discoin.js does not call either of them by itself.

## Errors

| Error | Thrown when |
| --- | --- |
| `BadRequest` | The API returns a 4\*\*. |
| `RateLimited` | The API returns a 429, after the retries. A `BadRequest` with `retryAfter` in seconds, or `null`. |
| `InternalServerError` | The API returns a 5\*\*, after the retries. |
| `WebTimeoutError` | A request times out, after the retries. |
| `NetworkError` | A request fails without a response, after the retries. |
| `TypeError` | The API sends data in a shape discoin.js does not know, or `from` is missing without a client `currency`. |

They all extend `DiscoinError`, except `TypeError`. `BadRequest` and `InternalServerError` extend `DiscoinAPIError`, which has:

- `status`: the status from the API's error body, or the HTTP status
- `apiMessage` and `field` from the error body, or `null`
- `method` and `url` of the request

`WebTimeoutError` and `NetworkError` keep the error the request failed with as `cause`.

## Coming from discoin.py

| discoin.py | discoin.js |
| --- | --- |
| `Client(token, me, max_retries=8)` | `new DiscoinClient({ token, currency, rest: { retries: 8 } })` |
| `fetch_pending_transactions(code=)` | `transactions.fetchPending({ currency })` |
| `fetch_undone_transactions(code=, limit=)` | `transactions.fetchUndone({ currency, limit })` |
| `create_transaction(code_to, amount, user_id, code_from=)` | `transactions.create({ to, amount, user, from })` |
| `fetch_quote(code_to, amount, code_from=)` | `transactions.quote({ to, amount, from })` |
| `mark_completed(id)`, `mark_refunded(id)`, `mark_handled(id)` | `transactions.markCompleted(id)`, `markRefunded(id)`, `markHandled(id)`, or the same methods on the transaction |
| `fetch_currencies()` | `currencies.fetch()` |
| `claim_events(limit)`, `report_event(id, handled)` | `events.claim({ limit })`, `events.report(id, handled)` |
| `async def on_transaction_created(self, event)` in a subclass | `discoin.on(DiscoinEvents.TransactionCreated, async (event) => ...)` |
| `on_event` | `discoin.on(DiscoinEvents.Event, ...)` |
| `EventStatus.COMPLETED`, `REFUNDED`, `HANDLED`, `UNHANDLED` | `EventStatus.Completed`, `Refunded`, `Handled`, `Unhandled` |
| `async def on_error(self, error, event)` | `discoin.on(DiscoinEvents.EventError, (error, event) => ...)` |
| `start()`, `close()`, `async with` | `start()`, `destroy()`, `await using` |
| `events_running`, `events_error` | `events.running`, `events.error` |
| the `discoin` logger | the `warn` and `error` events |

These differ on purpose:

- **Lists** are a `Collection` keyed by ID instead of a list.
- **`start()`** always starts the feed. discoin.py started none on a client without `on_*` methods, but listeners can be added after `start()`. Listeners can be sync or async.
- **One listener per event name.** A method name holds one handler in discoin.py. An `EventEmitter` name can hold several, so the feed refuses a name with more than one, since their `EventStatus` could disagree.
- **`userId`** is a string, since a Discord ID does not fit in a JavaScript number. **Times** are `Date`s, and lose the microseconds the API sends.
- **`Currency.value`** is `null` for an empty value history, instead of raising.
- **The API's error message** is `apiMessage`, since `message` is the message of the `Error`.
- **Errors.** `NetworkError` is thrown for network failures, which discoin.py left as aiohttp errors. `InvalidMethod` is gone: methods are typed. An error body that cannot be parsed gives the HTTP status with no message, instead of raising.
- **The client `currency`** is upper-cased like the other codes.
- **The timeout** of a try is 15 seconds instead of aiohttp's 5 minutes, since tries are retried.
- **`destroy()`** cannot cancel a running listener. It stops waiting for it instead.

## Releasing

The version is in two places, `package.json` and `src/version.ts`, and a test checks that they match. GitHub Actions publishes to npm with [trusted publishing](https://docs.npmjs.com/trusted-publishers), so the package needs `.github/workflows/publish.yml` and `publish-dev.yml` set up as trusted publishers on npmjs.com, with the `npm` environment.

- A push to `master` checks and publishes the version in `package.json`, then creates its GitHub release. It fails if that version already has a tag, so bump the version first.
- A push to `dev` publishes a release candidate of that version under the `next` dist-tag, e.g. `3.1.0-rc.1`, then `3.1.0-rc.2`, and creates a GitHub pre-release. `npm install @discoin-js/discoin.js@next` installs it.

`.github/workflows/ci.yml` runs on every pull request: `npm run check` on Node.js 26, and the type-check and tests on Node.js 22 and 24.

Dependabot proposes dependency and action updates every week. It leaves out new majors of `@discordjs/collection`, which has to stay on the version discord.js uses.
