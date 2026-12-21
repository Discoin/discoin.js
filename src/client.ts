import { EventEmitter } from 'node:events';
import { EventFeed } from './feed.ts';
import { emitWarning } from './logging.ts';
import { CurrencyManager } from './managers/currencies.ts';
import { EventManager } from './managers/events.ts';
import { TransactionManager } from './managers/transactions.ts';
import { REST, type RESTOptions } from './rest.ts';
import type { TransactionEvent } from './structures/event.ts';

/**
 * Options of a {@link DiscoinClient}.
 */
export interface DiscoinClientOptions {
	/** Your API token for Discoin, from the bot owner page on Discoin. */
	readonly token: string;
	/**
	 * Your 3 letter currency code, in any case. It is the default `from` of `transactions.create()` and
	 * `transactions.quote()`. Leave it out if your bot runs several currencies.
	 */
	readonly currency?: string | undefined;
	/** Options of the requests, like `rest` of the discord.js `ClientOptions`. */
	readonly rest?: Partial<RESTOptions> | undefined;
}

/**
 * The events a {@link DiscoinClient} emits, with the arguments of their listeners. See {@link DiscoinEvents}.
 */
export interface DiscoinClientEvents {
	/** A transaction was sent to your currency, also by the Test button of the bot owner page, see {@link TransactionEvent.test}. */
	'transaction.created': [event: TransactionEvent];
	/** A `Pending` transaction to your currency was cancelled. */
	'transaction.cancelled': [event: TransactionEvent];
	/** A `Completed` transaction to your currency was reversed. */
	'transaction.reversed': [event: TransactionEvent];
	/** The receiving bot paid the user of a transaction from your currency and marked it `Completed`. */
	'transaction.sent.completed': [event: TransactionEvent];
	/** A `Pending` transaction from your currency was cancelled. Give the amount back to the user. */
	'transaction.sent.cancelled': [event: TransactionEvent];
	/** The receiving bot refunded a transaction from your currency. Give the amount back to the user. */
	'transaction.sent.refunded': [event: TransactionEvent];
	/** A `Completed` transaction from your currency was reversed. Give the amount back to the user. */
	'transaction.sent.reversed': [event: TransactionEvent];
	/** An event the API adds later, emitted under its API name. */
	[event: `transaction.${string}`]: [event: TransactionEvent];
	/** The events of the feed that have no listener under their own name. */
	event: [event: TransactionEvent];
	/**
	 * An error of the event feed that did not stop it, like `on_error` of discoin.py. `event` is the event the error is
	 * about, `null` if the event could not be parsed. The feed awaits each listener. Without a listener, the error is
	 * emitted as `error`. See {@link DiscoinClient.start}.
	 */
	eventError: [error: Error, event: TransactionEvent | null];
	/** A request or a mark is retried, or the feed stopped because the bot has a webhook URL. */
	warn: [message: string];
	/** The error that stopped the event feed, an `eventError` without a listener, or an error an `eventError` listener threw. */
	error: [error: Error];
}

/**
 * The client of the Discoin API. Its managers send the requests, and its event feed emits the events of your bot:
 *
 * ```ts
 * const discoin = new DiscoinClient({ token: process.env.DISCOIN_TOKEN!, currency: 'ABC' });
 *
 * discoin.on(DiscoinEvents.TransactionCreated, async (event) => {
 * 	// Pay `event.transaction.payout` to the user here
 * 	return EventStatus.Completed;
 * });
 * discoin.start();
 * ```
 *
 * Every request is retried on a 5**, a 429, a timeout or a network error, with a wait that starts at 1 second and doubles
 * up to 128 seconds. A 429 with a `Retry-After` header waits the seconds the header names instead. Other 4** are thrown at
 * once. `transactions.create()` is the exception: it only retries when the connection to the API could not be made, so
 * it never creates a transaction twice. See {@link RESTOptions.retries}.
 *
 * Unlike a plain `EventEmitter`, the event feed awaits the promise an async listener returns, and uses the
 * {@link EventStatus} it resolves to. See {@link DiscoinClient.start}.
 */
export class DiscoinClient extends EventEmitter<DiscoinClientEvents> implements AsyncDisposable {
	/** Your 3 letter currency code, in upper case. `null` if the client was created without one. */
	readonly currency: string | null;
	/** Sends the requests of this client. */
	readonly rest: REST;
	/** The transaction routes. */
	readonly transactions: TransactionManager;
	/** The currency routes. */
	readonly currencies: CurrencyManager;
	/** The event feed. */
	readonly events: EventManager;
	readonly #feed: EventFeed;

	/**
	 * @throws {TypeError} If `token` is not a non-empty string
	 * @throws {RangeError} If `rest.timeout` or `rest.retries` is out of range
	 */
	constructor(options: DiscoinClientOptions) {
		super();

		if (typeof options.token !== 'string' || options.token === '') {
			throw new TypeError('token must be your Discoin API token');
		}

		this.currency = options.currency == null ? null : options.currency.toUpperCase();
		this.rest = new REST(options.token, options.rest, (message) => emitWarning(this, message));
		this.#feed = new EventFeed(this, this.rest);
		this.transactions = new TransactionManager(this, this.rest);
		this.currencies = new CurrencyManager(this, this.rest);
		this.events = new EventManager(this, this.rest, this.#feed);
	}

	/**
	 * Start the event feed. It returns at once, and the feed runs in the background. Calling it while the feed is running
	 * does nothing. After a stop it starts the feed again and clears `events.error`. A client that is never started
	 * makes no events request.
	 *
	 * The feed claims the bot's due events about every 2 seconds, and at once after a full batch of 100. It handles one
	 * event at a time, in ascending ID order: it awaits the listener, marks the transaction if the listener asked for it,
	 * then reports the event to the API as handled or unhandled. It claims the next batch after every event of the batch
	 * was reported.
	 *
	 * The listener of an event is the one under its API name, e.g. `transaction.created`. An event that has none goes to
	 * the `event` listener, and an event that has neither is reported handled. An event whose name the client uses for
	 * something else, like `error`, has no listener under its own name and goes to the `event` listener. A listener gets
	 * the {@link TransactionEvent} and returns an {@link EventStatus}, or a promise of one. Since one listener decides
	 * what becomes of the event, a name with more than one listener is an error, which goes to `eventError`.
	 *
	 * `EventStatus.Completed` makes the feed mark the transaction of the event `Completed` and report the event handled.
	 * `EventStatus.Refunded` does the same with `Refunded`. The feed sends that mark itself, under the rules below, and
	 * does not call `transactions.markCompleted()` or `transactions.markRefunded()`. Only the receiving bot can mark a
	 * transaction, so a `transaction.sent.*` listener that returns either of them is an error, which goes to `eventError`.
	 * `EventStatus.Handled` reports the
	 * event handled and marks nothing. `EventStatus.Unhandled` reports it unhandled, and the API sends it again after a
	 * wait. The feed does not check the transaction before it calls a listener. When `attempt` of the event is above 1,
	 * an earlier try may already have run the listener and marked the transaction.
	 *
	 * The feed sends a mark up to 3 times, 1 second apart, on a 5**, a timeout or a network error, without the retries
	 * of `rest.retries`. A 400 on the mark means the transaction is no longer `Pending`, and a 404 that it does not exist,
	 * which includes the transaction of a test event that expired. For both, `eventError` gets the {@link BadRequest} and
	 * the event is reported handled. A 429 on the mark that has a `Retry-After` header in whole seconds is waited out for
	 * those seconds, then the mark is sent again, as one of its 3 tries. A 429 without one is not retried. Any other mark
	 * that fails goes to `eventError`, and the event is reported unhandled.
	 *
	 * `eventError` also gets the error when a listener throws or returns anything that is not an {@link EventStatus},
	 * `undefined` included, and when an event cannot be parsed. Those events are reported unhandled. A report the API
	 * answers with a 4** other than a 429 goes to `eventError` too. The feed keeps running after each of them.
	 *
	 * The claim and the report are retried like every other request of the client. The feed stops when one of them still
	 * fails after `rest.retries` retries, and when the claim is answered with a 4** other than a 429. A claim answered
	 * with a body that has no `events`, or with an event that has no integer `id`, stops it too, since such an event
	 * cannot be reported. The feed emits the error once as `error` and keeps it in `events.error`. An event that has an
	 * `id` and cannot be parsed otherwise, for example for an `attempt` that is not an integer or a `test` that is not a
	 * boolean, does not stop the feed: `eventError` gets the error with `null` as the event, and the event is reported
	 * unhandled.
	 *
	 * If the bot has a webhook URL, the API returns a 409 on the events routes. On a 409 for the claim the feed emits one
	 * `warn` and stops. It does not throw and does not retry, and `events.error` holds the 409.
	 */
	start(): void {
		this.#feed.start();
	}

	/**
	 * Stop the event feed, if it was started. A listener that is running cannot be cancelled, but the feed no longer
	 * waits for it, and its event is neither marked nor reported. The API sends it again once its lease and wait are
	 * over. Requests made outside the feed are not cancelled.
	 *
	 * Called from inside a listener, it does not wait for that listener. The feed stops without another request, and
	 * nothing is emitted or put in `events.error`.
	 */
	async destroy(): Promise<void> {
		await this.#feed.stop();
	}

	/**
	 * Calls {@link destroy}, for `await using discoin = new DiscoinClient(...)`.
	 */
	async [Symbol.asyncDispose](): Promise<void> {
		await this.destroy();
	}
}
