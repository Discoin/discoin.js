import type { DiscoinApi } from './api.ts';
import { backoffSeconds } from './backoff.ts';
import type { DiscoinClient } from './client.ts';
import { clock } from './clock.ts';
import { EventName, TransactionStatus } from './constants.ts';
import { decodeTransaction, decodeTransactionEvent, decodeUndoneTransaction, findEventId, findId } from './decode.ts';
import { ApiError, DiscoinError } from './errors.ts';
import { isRateLimited, isServerError } from './http.ts';
import { LiveFeed, type LiveFeedEnd, type LiveFeedOptions } from './live-feed.ts';
import type { Logger } from './logger.ts';
import type { Transaction, TransactionEvent } from './models.ts';

const TOKEN_REFUSED = 4401;
const FEED_CLOSED = 4409;
const TOO_MANY_CONNECTIONS = 4429;
const SECONDS_AFTER_TOO_MANY_CONNECTIONS = 60;
const SECONDS_BETWEEN_PASSES = 60;
const UNDONE_LIMIT = 100;
const UNAUTHORIZED = 401;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const FEED_CLOSED_WARNING =
	'The live feed is off: Discoin sends the events of this bot to the URL set on the Bot owner page, ' +
	'so this client handles no transactions. Remove that URL to use the live feed, ' +
	'or turn off the liveFeed option to hide this warning.';

const KNOWN_EVENTS: ReadonlySet<string> = new Set(Object.values(EventName));

export type TransactionHandler = Pick<
	DiscoinClient,
	'onTransactionPaid' | 'onTransactionReceived' | 'onTransactionUndone'
>;

export interface RunnerOptions {
	readonly api: DiscoinApi;
	readonly handler: TransactionHandler;
	readonly logger: Logger;
	readonly feed: LiveFeedOptions;
	readonly getsEvents: boolean;
}

function hasStatus(error: unknown, ...statuses: readonly number[]): boolean {
	return error instanceof ApiError && statuses.includes(error.status);
}

function isWorthWaiting(error: unknown): boolean {
	if (error instanceof ApiError) return isServerError(error) || isRateLimited(error);

	return error instanceof DiscoinError;
}

/**
 * One call of `run`.
 */
export class Runner {
	readonly #api: DiscoinApi;
	readonly #handler: TransactionHandler;
	readonly #logger: Logger;
	readonly #feed: LiveFeedOptions;
	readonly #getsEvents: boolean;
	#interruptions = 0;
	#nextPassAt = 0;

	constructor({ api, handler, logger, feed, getsEvents }: RunnerOptions) {
		this.#api = api;
		this.#handler = handler;
		this.#logger = logger;
		this.#feed = feed;
		this.#getsEvents = getsEvents;
	}

	async run(): Promise<void> {
		for (;;) {
			this.#feed.signal?.throwIfAborted();
			this.#askForPass();
			const end = await new LiveFeed(this.#feed).follow((events) => this.#handleMessage(events));

			if (end.code === TOKEN_REFUSED) {
				throw new ApiError({
					status: UNAUTHORIZED,
					message: end.reason,
					field: null,
					maxAmount: null,
					retryAfter: null,
				});
			}

			if (end.code === FEED_CLOSED) {
				this.#logger.warn(FEED_CLOSED_WARNING);

				return;
			}

			await this.#waitToReconnect(end);
		}
	}

	async #waitToReconnect({ code, reason }: LiveFeedEnd): Promise<void> {
		const seconds = this.#countInterruption(code);
		this.#logger.warn(
			`The live feed was interrupted: ${reason || `closed with code ${code}`}. Connecting again in ${seconds} seconds`,
		);
		await clock.sleep(seconds, this.#feed.signal);
	}

	#countInterruption(code: number | null): number {
		if (code === TOO_MANY_CONNECTIONS) return SECONDS_AFTER_TOO_MANY_CONNECTIONS;

		this.#interruptions += 1;

		return backoffSeconds(this.#interruptions);
	}

	#askForPass(): void {
		this.#nextPassAt = Number.NEGATIVE_INFINITY;
	}

	async #handleMessage(events: readonly unknown[]): Promise<void> {
		this.#interruptions = 0;

		for (const event of events) {
			this.#feed.signal?.throwIfAborted();
			await this.#processEvent(event);
		}

		if (clock.now() >= this.#nextPassAt) await this.#pass();
	}

	async #processEvent(item: unknown): Promise<void> {
		const handled = await this.#tryEvent(item);

		const id = findEventId(item);
		if (id === null) return;

		try {
			await this.#api.reportEvent(id, handled);
		} catch (error) {
			this.#warnOf(error, `Reporting event ${id} failed`);
		}
	}

	async #tryEvent(item: unknown): Promise<boolean> {
		const event = this.#decode(item, decodeTransactionEvent, 'Event');
		if (!event) return false;

		try {
			await this.#handleEvent(event);

			return true;
		} catch (error) {
			this.#logger.error(`Handling event ${event.id} of transaction ${event.transaction.id} failed:`, error);

			return false;
		}
	}

	async #handleEvent({ event, test, transaction }: TransactionEvent): Promise<void> {
		if (test) {
			if (event === EventName.Created) await this.#answerTest(transaction.id);
		} else if (event === EventName.SentCompleted) {
			await this.#handler.onTransactionPaid(transaction);
		} else if (KNOWN_EVENTS.has(event)) {
			this.#askForPass();
		}
	}

	async #answerTest(id: string): Promise<void> {
		try {
			await this.#api.completeTransaction(id);
			this.#logger.info('Answered the test from the Bot owner page.');
		} catch (error) {
			if (!hasStatus(error, BAD_REQUEST, NOT_FOUND)) throw error;
		}
	}

	async #pass(): Promise<void> {
		const isPendingSettled = await this.#settlePending();
		const isUndoneSettled = await this.#settleUndone();
		const isDone = isPendingSettled && isUndoneSettled && this.#getsEvents;

		this.#nextPassAt = isDone ? Number.POSITIVE_INFINITY : clock.now() + SECONDS_BETWEEN_PASSES;
	}

	async #settlePending(): Promise<boolean> {
		const items = await this.#readList(this.#api.listPendingItems(undefined, this.#feed.signal));
		if (!items) return false;

		return await this.#settleAll(items, (item) => this.#settlePendingItem(item));
	}

	async #settleUndone(): Promise<boolean> {
		for (;;) {
			const items = await this.#readList(this.#api.listUndoneItems({ limit: UNDONE_LIMIT }, this.#feed.signal));
			if (!items) return false;

			const areAllSettled = await this.#settleAll(items, (item) => this.#settleUndoneItem(item));
			if (!areAllSettled || items.length < UNDONE_LIMIT) return areAllSettled;
		}
	}

	async #readList(list: Promise<readonly unknown[]>): Promise<readonly unknown[] | null> {
		try {
			return await list;
		} catch (error) {
			if (!isWorthWaiting(error)) throw error;

			this.#logger.error('Reading a list of transactions failed:', error);

			return null;
		}
	}

	async #settleAll(items: readonly unknown[], settle: (item: unknown) => Promise<boolean>): Promise<boolean> {
		let areAllSettled = true;

		for (const item of items) {
			this.#feed.signal?.throwIfAborted();
			const isSettled = await settle(item);
			areAllSettled &&= isSettled;
		}

		return areAllSettled;
	}

	async #settlePendingItem(item: unknown): Promise<boolean> {
		const transaction = this.#decode(item, decodeTransaction, 'Transaction');
		if (!transaction) return false;

		const send = await this.#askForAnswer(transaction);
		if (!send) return false;

		try {
			await send();

			return true;
		} catch (error) {
			if (hasStatus(error, BAD_REQUEST)) return true;

			this.#warnOf(error, `Answering transaction ${transaction.id} failed`);

			return false;
		}
	}

	async #askForAnswer(transaction: Transaction): Promise<(() => Promise<Transaction>) | null> {
		const { id } = transaction;

		try {
			const answer: unknown = await this.#handler.onTransactionReceived(transaction);
			if (answer === TransactionStatus.Completed) return () => this.#api.completeTransaction(id);
			if (answer === TransactionStatus.Refunded) return () => this.#api.refundTransaction(id);

			this.#logger.error(
				`onTransactionReceived returned ${String(answer)} for transaction ${id}, not Completed or Refunded`,
			);
		} catch (error) {
			this.#logger.error(`onTransactionReceived failed for transaction ${id}:`, error);
		}

		return null;
	}

	async #settleUndoneItem(item: unknown): Promise<boolean> {
		const transaction = this.#decode(item, decodeUndoneTransaction, 'Undone transaction');
		if (!transaction) return false;

		const { id, action } = transaction;

		try {
			await this.#handler.onTransactionUndone(transaction);
		} catch (error) {
			this.#logger.error(`onTransactionUndone failed for transaction ${id}:`, error);

			return false;
		}

		try {
			await this.#api.markTransactionHandled(id, action);

			return true;
		} catch (error) {
			this.#warnOf(error, `Marking transaction ${id} handled failed`);

			return false;
		}
	}

	#decode<T>(item: unknown, decode: (item: unknown) => T, name: string): T | null {
		try {
			return decode(item);
		} catch (error) {
			this.#logger.error(`${name} ${findId(item)} can't be read:`, error);

			return null;
		}
	}

	#warnOf(error: unknown, what: string): void {
		if (!(error instanceof DiscoinError)) throw error;

		this.#logger.warn(`${what}: ${error}`);
	}
}
