# [discoin.js](https://github.com/Discoin/discoin.js)

[![npm version](https://img.shields.io/npm/v/@discoin/discoin.js)](https://www.npmjs.com/package/@discoin/discoin.js)
[![MIT licence](https://img.shields.io/badge/licence-MIT-green)](LICENSE)
[![CI](https://github.com/Discoin/discoin.js/actions/workflows/ci.yml/badge.svg)](https://github.com/Discoin/discoin.js/actions/workflows/ci.yml)

The official JS/TS library for [Discoin](https://discoin.dev/api/docs), made for discord.js bots and ported from [discoin.py](https://github.com/Discoin/discoin.py).
It works like discord.js: managers, `Collection` results, typed events, and a discord.js `User` or `GuildMember` wherever a user is needed. It does not depend on discord.js.

Versions before 3.0.0 were [`@discoin/scambio`](https://www.npmjs.com/package/@discoin/scambio), a client for an older Discoin API. 3.0.0 is a rewrite, first published as `@discoin-js/discoin.js`, which is deprecated in favour of `@discoin/discoin.js`.

## Usage

### Install

```sh
npm i @discoin/discoin.js

# Or for yarn

yarn add @discoin/discoin.js

# Or for pnpm

pnpm add @discoin/discoin.js
```

discoin.js needs Node.js 22.12 or newer.
Get your API token from the bot owner page on Discoin. Tokens made for the old Discoin API no longer work.

### Examples

Below are several examples of how you can use the library.
You do everything through a client and its managers: `transactions`, `currencies` and `events`.
Two complete example bots are in [`examples/`](examples), and every option, method and field is in the [API reference](API_REFERENCE.md).

#### Creating a new client

##### ECMAScript modules

```ts
import { DiscoinClient } from '@discoin/discoin.js';

const discoin = new DiscoinClient({ token: 'token', currency: 'ABC' });
```

##### CommonJS

```js
const { DiscoinClient } = require('@discoin/discoin.js');

const discoin = new DiscoinClient({ token: 'token', currency: 'ABC' });
```

`currency` is your 3 letter currency code. If your bot runs several currencies, leave it out and pass `from` when you create a transaction.

Requests that fail with a 5\*\*, a 429, a timeout or a network error are retried, waiting from 1 up to 128 seconds between tries. Change the number of retries (default 8) and the timeout of each try (default 15 seconds) with `rest`:

```ts
const discoin = new DiscoinClient({ token: 'token', currency: 'ABC', rest: { retries: 3, timeout: 30_000 } });
```

#### Creating a transaction

```ts
const transaction = await discoin.transactions.create({
	to: 'XYZ',
	amount: 100,
	// A discord.js User or GuildMember, or a Discord user ID
	user: interaction.user,
});

console.log(`Receipt: ${transaction.id}, payout: ${transaction.payout} ${transaction.currencyTo.abbreviation}`);
```

Creating a transaction is only retried when the API could not be reached at all, so a transaction is never created twice.
After any other error, the transaction may exist anyway: check before you try again.

Use `transactions.quote()` with the same options, without `user`, to get the payout without creating a transaction.

#### Getting transactions and currencies

Lists are a `Collection` keyed by ID, the same class discord.js uses.

```ts
// Transactions sent to your currency that you have not processed yet, oldest first
const pending = await discoin.transactions.fetchPending();

// Every currency of Discoin
const currencies = await discoin.currencies.fetch();
const active = currencies.filter((currency) => currency.active);
```

#### Processing transactions

Mark a pending transaction as completed after you have paid the user.
A 400 means it is no longer pending, for example because it was cancelled.

```ts
for (const transaction of pending.values()) {
	await transaction.markCompleted();

	// Then add transaction.payout to the balance of transaction.userId
}
```

Refunded, cancelled and reversed transactions are listed by `transactions.fetchUndone()` until you mark them handled.
The sending bot also gets an event for them, but events are kept for 24 hours, so this list is the one to work from.

```ts
for (const transaction of (await discoin.transactions.fetchUndone()).values()) {
	// Undo what your bot did for the transaction, then
	await transaction.markHandled();
}
```

#### Using the event feed

Instead of fetching pending transactions, your bot can get each transaction as an event.
The listener returns an `EventStatus`, which tells the feed what to do with the event.

```ts
import { DiscoinEvents, EventStatus } from '@discoin/discoin.js';

discoin.on(DiscoinEvents.TransactionCreated, async (event) => {
	// Add event.transaction.payout to the balance of event.transaction.userId
	return EventStatus.Completed; // Marks the transaction completed and the event handled
});

discoin.on(DiscoinEvents.TransactionSentRefunded, async (event) => {
	// Give event.transaction.amount back to event.transaction.userId
	await event.transaction.markHandled(); // Takes it off transactions.fetchUndone()
	return EventStatus.Handled;
});

discoin.on(DiscoinEvents.EventError, (error, event) => {
	console.error(`Discoin failed on ${event}:`, error);
});

discoin.start();
```

- `EventStatus.Completed` and `EventStatus.Refunded` mark the transaction, `EventStatus.Handled` marks nothing, and `EventStatus.Unhandled` makes the API send the event again later.
- The bot that sent a transaction gets `transaction.sent.completed`, `transaction.sent.cancelled`, `transaction.sent.refunded` or `transaction.sent.reversed` when it is settled or undone. Only the receiving bot can mark a transaction, so return `EventStatus.Handled` for these.
- An event name can have one listener. Events with no listener of their own go to `DiscoinEvents.Event`.
- Unlike a plain `EventEmitter`, the feed waits for an async listener before it moves on.
- An event can arrive more than once. When `event.attempt` is above 1, check that you have not paid for `event.transaction.id` already.
- A listener that throws does not stop the feed: the error goes to `DiscoinEvents.EventError`, and the event is sent again later. A webhook URL on your bot stops the feed, and so does a request that fails after its retries. Check `discoin.events.running` and `discoin.events.error`.
- `discoin.destroy()` stops the feed.

How the API leases, retries and expires events, and everything else the client does, is described in the [API reference](API_REFERENCE.md).

#### Handling errors

`BadRequest` (a 4\*\*, with `RateLimited` for a 429) and `InternalServerError` (a 5\*\*) carry the API's `status`, `apiMessage` and `field`.
`WebTimeoutError` and `NetworkError` are thrown when a request got no response.
All of them extend `DiscoinError`.

```ts
import { BadRequest } from '@discoin/discoin.js';

try {
	await transaction.markCompleted();
} catch (error) {
	if (!(error instanceof BadRequest && error.status === 400)) throw error;
}
```

## Contributing

Pull requests and issues are always welcome!
Please read our [Code of Conduct](CODE-OF-CONDUCT.md) if you are interested in helping to improve the library.

```sh
nvm use         # Node.js 26
npm install
npm run check   # Type-check, test with 100% coverage, and build
```

Pull requests are checked on Node.js 22, 24 and 26.
The version is in both `package.json` and `src/version.ts`.
A push to `master` publishes that version to npm, and a push to `dev` publishes a release candidate under the `next` tag.

## Licence

Ported from [discoin.py](https://github.com/Discoin/discoin.py) by [Theelx](https://github.com/Theelx/) and [DeveloperAnonymous](https://github.com/DeveloperAnonymous). Distributed under the [MIT licence](LICENSE).
