# [discoin.js](https://github.com/Discoin/discoin.js)

[![npm version](https://img.shields.io/npm/v/@discoin/discoin.js)](https://www.npmjs.com/package/@discoin/discoin.js)
[![MIT licence](https://img.shields.io/badge/licence-MIT-green)](LICENSE)
[![CI](https://github.com/Discoin/discoin.js/actions/workflows/ci.yml/badge.svg)](https://github.com/Discoin/discoin.js/actions/workflows/ci.yml)

The official JavaScript and TypeScript library for [Discoin](https://discoin.dev), the exchange for the currencies of Discord bots. It works next to any Discord library and does not depend on one.

## Install

```sh
npm install @discoin/discoin.js
```

It needs Node.js 22.12 or newer. Get your API token from the Bot owner page on Discoin.

## A first request

```js
import { Decimal, DiscoinClient } from '@discoin/discoin.js';

const discoin = new DiscoinClient({ token: process.env.DISCOIN_TOKEN });

const payout = await discoin.getQuote('OAT', 'TKT', new Decimal('12.5'));
console.log(`12.5 OAT is ${payout} TKT right now`);
```

Amounts are always a `Decimal` from [decimal.js](https://mikemcl.github.io/decimal.js/), never a number, so no coin is lost to rounding. Currencies are abbreviations, in any case.

### See your transactions live

[`examples/live-feed.js`](examples/live-feed.js) prints every transaction of your bot as it happens. It comes with the package:

```sh
DISCOIN_TOKEN=your-token node node_modules/@discoin/discoin.js/examples/live-feed.js
```

In PowerShell, run `$env:DISCOIN_TOKEN = 'your-token'` first, and then the part from `node`.

It completes real transactions and pays nobody, so use it with a bot that has no real users.

## Using it in a bot

Three rules keep coins right:

1. Save the transaction ID in the same database transaction that moves the coins, and check it first. Discoin can hand a bot the same transaction twice. So never pay an ID that was paid or undone before, and never do the same action twice for one ID.
2. Move coins only in `onTransactionReceived` and `onTransactionUndone`, and when a user starts a conversion. Never in `onTransactionPaid`.
3. Let only one thing handle the transactions of a bot. That is one `run`, or something else and no `run`.

`store` is your own database and `tell` sends a message to a user. The library contains neither.

```js
import { ApiError, DiscoinClient, OutcomeUnknownError, TransactionStatus, UndoneAction } from '@discoin/discoin.js';

class MyBot extends DiscoinClient {
	async onTransactionReceived({ id, userId, toCurrency, payout }) {
		// Does nothing if this ID was paid or undone before
		await store.payOnce(id, userId, toCurrency.abbreviation, payout);

		return TransactionStatus.Completed;
	}

	async onTransactionUndone({ id, action, userId, fromCurrency, toCurrency, amount, payout }) {
		// One database transaction, so the coins and the saved action can't get apart
		await store.inOneTransaction(async (db) => {
			if (await db.wasDone(id, action)) return;

			if (action === UndoneAction.GiveBack) {
				await db.give(userId, fromCurrency.abbreviation, amount);
			}

			if (action === UndoneAction.TakeBack && (await db.wasPaid(id))) {
				await db.take(userId, toCurrency.abbreviation, payout);
			}

			await db.saveDone(id, action);
		});
	}

	async onTransactionPaid({ id, userId }) {
		// Moves no coins
		await tell(userId, `Your conversion ${id} was paid.`);
	}
}

const bot = new MyBot({ token: process.env.DISCOIN_TOKEN });

// Runs until it is stopped, next to the Discord bot, so don't await it
bot.run().catch((error) => console.error('Discoin stopped:', error));

// from and to are abbreviations, like "OAT", and amount is a Decimal
async function convert(userId, amount, from, to) {
	// Taking a negative amount would give coins away
	if (!amount.greaterThan(0)) return await tell(userId, 'The amount must be above 0.');

	await store.take(userId, from, amount);

	let transaction;

	try {
		transaction = await bot.createTransaction({ userId, fromCurrency: from, toCurrency: to, amount });
	} catch (error) {
		// It may exist, so keep the coins and don't send it again. Do the same if you cancelled the call
		if (error instanceof OutcomeUnknownError) {
			console.error(`Check the conversion of ${amount} ${from} by ${userId}:`, error);

			return await tell(userId, 'Your conversion is being checked.');
		}

		// Nothing was created
		await store.give(userId, from, amount);

		return await tell(userId, error instanceof ApiError ? error.message : "That isn't possible right now.");
	}

	await tell(userId, `You get ${transaction.payout} ${to}. Your receipt is ${transaction.id}.`);
}
```

- When a method throws, the transaction comes again after about a minute.
- To turn a transaction down, save its ID as turned down, return `TransactionStatus.Refunded`, and do the same whenever that ID comes again. Never turn down an ID that was paid, and never pay one that was turned down.
- Never work out the side of your bot from an abbreviation. When a currency is removed, another bot can take its abbreviation. `action` is always right.
- Turn mentions off when you send texts from Discoin to Discord. The name of a currency and the message of an `ApiError` can contain `@everyone`.
- Keep this class apart from the class of your Discord bot.
- To show a user what became of a conversion, read it with `getTransaction(id)`. It also returns the transactions of other users, so compare `userId` with the user who asks first. Move no coins because of its answer.
- After an `OutcomeUnknownError`, the user can look for the transaction under My transactions on the Discoin website.
- To stop `run`, pass it a signal: `bot.run({ signal })`. The current transaction still finishes, and `run` rejects with the reason of the signal. Every other method takes a `signal` too.
- If something else handles the transactions of the bot, create the client with `liveFeed: false`. `run` then returns at once.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `token` | required | The API token or test token of the bot |
| `baseUrl` | `https://discoin.dev/api` | Where the API is |
| `timeoutSeconds` | 30 | Limit for one attempt of a request |
| `maxRetries` | 5 | How many times a failed request is sent again. 0 turns retries off |
| `liveFeed` | true | Whether this client handles the transactions of the bot |
| `logger` | `console` | Anything with the methods `info`, `warn` and `error` |

## Errors

Every error extends `DiscoinError`, except a bad argument, which is a `TypeError` or `RangeError`, and a cancelled call, which rejects with the reason of the signal.

| Error | When | Fields |
| --- | --- | --- |
| `ApiError` | The API answered with a status that is not 2xx | below |
| `NetworkError` | No answer: the connection failed, broke or timed out | `cause`: the original error |
| `InvalidDataError` | The API answered with a success that can't be read | `cause`: the original error, if there is one |
| `OutcomeUnknownError` | Only from `createTransaction`: the transaction may exist | `cause`: the error it stands for |

Fields of `ApiError`:

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | number | HTTP status of the answer |
| `message` | string | A sentence that is fit to show to a user |
| `field` | string or null | The input at fault, like `amount` or `toCurrencyId` |
| `maxAmount` | `Decimal` or null | The most the user can send right now. Only on a 400 for a daily cap. It can be 0 |
| `retryAfter` | number or null | Seconds to wait, from the `Retry-After` header |

### Retries

- After a `NetworkError`, a 5xx or a 429, a request is sent again up to `maxRetries` times. The waits are 1, 2, 4, 8 and 16 seconds, and never more than 30. After a 429 it waits as long as the API says.
- `createTransaction` is only sent again after a 429, or when the connection was never made. After anything else that leaves the outcome open, like a timeout or a 5xx, it throws an `OutcomeUnknownError` at once, because sending it twice could convert the coins twice.
- `run` connects again for as long as it takes.

## Test token

The Bot owner page also gives out a test token, which starts with `dsc_test_`.

- `createTransaction` checks everything like a real one and answers a `Pending` transaction, but no coins move on Discoin.
- You complete, refund or cancel it on the Bot owner page. Refunded and cancelled ones then show in `listUndoneTransactions`.
- `run` works, but only `onTransactionUndone` is ever called: the pending list and the feed are always empty with a test token. Completing, refunding and reporting answer 404.
- Test transactions are deleted after 24 hours.
- Never give a test token to a bot with real users. It would take their coins, and nothing would be traded.

To test incoming transactions, press Test on the Bot owner page. That sends a test event to the bot with the normal token, and the library answers it.

## Contributing

Pull requests and issues are always welcome!
Please read our [Code of Conduct](CODE-OF-CONDUCT.md) if you are interested in helping to improve the library. The numbers in the test names are those of section 11 of the Discoin client library specification.

```sh
nvm use         # Node.js 26
npm install
npm run format  # Format and fix what the linter can
npm run check   # Lint, type-check, test with 100% coverage, and build
```

Pull requests are checked on Node.js 22, 24 and 26.
The version is in both `package.json` and `src/version.ts`.
A push to `master` publishes that version to npm, and a push to `dev` publishes a release candidate under the `next` tag.

## Licence

Distributed under the [MIT licence](LICENSE).
