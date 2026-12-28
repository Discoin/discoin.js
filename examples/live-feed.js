// Prints every transaction of your bot live.
//
// WARNING: it completes real transactions and pays nobody.
// Use it with a bot that has no real users. A real bot moves coins, see the README.
//
// What you can try while it runs:
// - Press Test on the Bot owner page. The library answers the test and logs it.
// - Convert into one of the bot's currencies from another bot. RECEIVED appears at once.
// - With a test token, send a transaction and cancel it on the Bot owner page. CANCELLED appears after about a minute,
//   because a test token gets no events.
// - If the live feed is closed for the bot, the library warns about it, and the program ends.

import { DiscoinClient, TransactionStatus } from '@discoin/discoin.js';

function print(line) {
	console.log(`${new Date().toLocaleTimeString('en-GB')}  ${line}`);
}

class LiveFeed extends DiscoinClient {
	async onTransactionReceived({ id, userId, amount, payout, fromCurrency, toCurrency }) {
		const from = `${amount} ${fromCurrency.abbreviation}`;
		print(`RECEIVED  ${payout} ${toCurrency.abbreviation} for user ${userId}, from ${from}  ${id}`);

		// A real bot pays the user first
		return TransactionStatus.Completed;
	}

	async onTransactionUndone({ id, userId, status, amount, payout, fromCurrency, toCurrency }) {
		const from = `${amount} ${fromCurrency.abbreviation}`;
		print(`${status.toUpperCase()}  ${from} to ${payout} ${toCurrency.abbreviation} of user ${userId}  ${id}`);
	}

	async onTransactionPaid({ id, userId, payout }) {
		print(`PAID      ${payout} to user ${userId}  ${id}`);
	}
}

const { DISCOIN_TOKEN: token, DISCOIN_URL: baseUrl } = process.env;
const liveFeed = new LiveFeed({ token, baseUrl });

const stop = new AbortController();
process.once('SIGINT', () => stop.abort());

console.log('Listening for transactions. Press Ctrl+C to stop.');

try {
	await liveFeed.run({ signal: stop.signal });
} catch (error) {
	if (!stop.signal.aborted) throw error;
}

console.log('Stopped.');
