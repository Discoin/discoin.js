import type { EventEmitter } from 'node:events';
import type { DiscoinClient } from './client.ts';
import { DiscoinEvents, EventStatus, TransactionStatus } from './constants.ts';
import { BadRequest, DiscoinError, RateLimited } from './errors.ts';
import { emitError, emitWarning } from './logging.ts';
import { claimEventData, reportEvent } from './managers/events.ts';
import { markOnce } from './managers/transactions.ts';
import type { REST } from './rest.ts';
import { isRetryable, sleep } from './retry.ts';
import { TransactionEvent } from './structures/event.ts';
import { describe, requireInteger, requireObject } from './util.ts';

const POLL_INTERVAL_MILLISECONDS = 2000;
const FULL_BATCH_SIZE = 100;
const WEBHOOK_URL_SET_STATUS = 409;
const NO_LONGER_PENDING_STATUS = 400;
const TRANSACTION_NOT_FOUND_STATUS = 404;
const NOTHING_LEFT_TO_MARK_STATUSES: ReadonlySet<number> = new Set([NO_LONGER_PENDING_STATUS, TRANSACTION_NOT_FOUND_STATUS]);
const MARK_TRIES = 3;
const MARK_RETRY_WAIT_SECONDS = 1;
const MILLISECONDS_PER_SECOND = 1000;
const MARKED_STATUSES: ReadonlyMap<EventStatus, TransactionStatus> = new Map([
	[EventStatus.Completed, TransactionStatus.Completed],
	[EventStatus.Refunded, TransactionStatus.Refunded],
]);
const EVENT_STATUSES: ReadonlySet<unknown> = new Set(Object.values(EventStatus));
const SENT_EVENT_PREFIX = 'transaction.sent.';
// Names that are not emitted for an event of the same name, since they mean something else on the client. Such an
// event goes to the `event` listener
const RESERVED_EVENT_NAMES: ReadonlySet<string> = new Set([
	DiscoinEvents.Event,
	DiscoinEvents.EventError,
	DiscoinEvents.Warn,
	DiscoinEvents.Error,
	'newListener',
	'removeListener',
]);
const STOPPED_MESSAGE = 'The event feed stopped for this client.';

type Listener = (this: DiscoinClient, ...args: unknown[]) => unknown;

// The API refused the feed because the bot has a webhook URL. `cause` is the 409
class FeedRefused extends Error {
	declare readonly cause: BadRequest;
}

/**
 * Claims the events of a client in the background, hands each one to its listener and reports it. Internal: it is
 * controlled with {@link DiscoinClient.start}, {@link DiscoinClient.destroy} and `client.events`.
 */
export class EventFeed {
	readonly #client: DiscoinClient;
	readonly #rest: REST;
	#controller: AbortController | null = null;
	#loop: Promise<void> | null = null;
	#error: Error | null = null;

	constructor(client: DiscoinClient, rest: REST) {
		this.#client = client;
		this.#rest = rest;
	}

	get running(): boolean {
		return this.#loop !== null;
	}

	get error(): Error | null {
		return this.#error;
	}

	start(): void {
		if (this.#loop !== null) {
			return;
		}

		this.#error = null;
		const controller = new AbortController();
		this.#controller = controller;
		// Only this loop clears the state, and `start()` does nothing until it did
		this.#loop = this.#run(controller.signal).finally(() => {
			this.#loop = null;
			this.#controller = null;
		});
	}

	async stop(): Promise<void> {
		const loop = this.#loop;
		if (loop === null) {
			return;
		}

		this.#controller?.abort();
		await loop;
	}

	async #run(signal: AbortSignal): Promise<void> {
		try {
			await this.#deliverForever(signal);
		} catch (error) {
			// A stop is not a failure
			if (signal.aborted) {
				return;
			}

			if (error instanceof FeedRefused) {
				this.#error = error.cause;
				emitWarning(this.#client, `${error.cause.message} ${STOPPED_MESSAGE}`);

				return;
			}

			this.#error = toError(error);
			emitError(this.#client, this.#error, STOPPED_MESSAGE);
		}
	}

	async #deliverForever(signal: AbortSignal): Promise<never> {
		while (true) {
			const batch = await this.#claim(signal);
			for (const data of batch) {
				await this.#deliver(data, signal);
			}

			if (batch.length < FULL_BATCH_SIZE) {
				await sleep(POLL_INTERVAL_MILLISECONDS, signal);
			}
		}
	}

	async #claim(signal: AbortSignal): Promise<readonly unknown[]> {
		try {
			return await claimEventData(this.#rest, undefined, signal);
		} catch (error) {
			if (error instanceof BadRequest && error.status === WEBHOOK_URL_SET_STATUS) {
				throw new FeedRefused(STOPPED_MESSAGE, { cause: error });
			}

			throw error;
		}
	}

	// An event without an ID cannot be reported, so it stops the feed. Any other event is reported
	async #deliver(data: unknown, signal: AbortSignal): Promise<void> {
		const eventId = requireInteger(requireObject(data, 'An event'), 'id');
		const event = await this.#parse(data, signal);
		const handled = event !== null && (await this.#handle(event, signal));

		await this.#report(eventId, handled, event, signal);
	}

	async #parse(data: unknown, signal: AbortSignal): Promise<TransactionEvent | null> {
		try {
			return new TransactionEvent(this.#client, data);
		} catch (error) {
			await this.#callOnError(toError(error), null, signal);

			return null;
		}
	}

	async #handle(event: TransactionEvent, signal: AbortSignal): Promise<boolean> {
		try {
			return await this.#settle(event, signal);
		} catch (error) {
			// A stop reports nothing
			if (signal.aborted) {
				throw error;
			}

			await this.#callOnError(toError(error), event, signal);

			return false;
		}
	}

	async #settle(event: TransactionEvent, signal: AbortSignal): Promise<boolean> {
		const listenerName = this.#findListenerName(event);
		if (listenerName === null) {
			return true;
		}

		const status = await this.#callListener(listenerName, event, signal);
		if (!EVENT_STATUSES.has(status)) {
			throw new TypeError(`The ${listenerName} listener returned ${describe(status)}, which is not an EventStatus`);
		}

		const transactionStatus = MARKED_STATUSES.get(status as EventStatus);
		if (transactionStatus === undefined) {
			return status !== EventStatus.Unhandled;
		}

		if (event.event.startsWith(SENT_EVENT_PREFIX)) {
			throw new TypeError(
				`The ${listenerName} listener returned ${describe(status)} for a ${event.event} event, but only the receiving bot can mark a transaction. Return EventStatus.Handled instead`,
			);
		}

		await this.#mark(event, transactionStatus, signal);

		return true;
	}

	// The listener of the event's own name, else the `event` listener, else none
	#findListenerName(event: TransactionEvent): string | null {
		const emitter: EventEmitter = this.#client;

		if (!RESERVED_EVENT_NAMES.has(event.event) && emitter.listenerCount(event.event) > 0) {
			return event.event;
		}

		if (emitter.listenerCount(DiscoinEvents.Event) > 0) {
			return DiscoinEvents.Event;
		}

		return null;
	}

	async #callListener(name: string, event: TransactionEvent, signal: AbortSignal): Promise<unknown> {
		// Raw listeners include the wrappers of `once`, which remove themselves when called and return what the listener returns
		const listeners = (this.#client as EventEmitter).rawListeners(name) as Listener[];
		if (listeners.length > 1) {
			throw new TypeError(`${name} has ${listeners.length} listeners, but the event feed takes the EventStatus of one`);
		}

		const result = (async () => await listeners[0]!.call(this.#client, event))();

		// A stop does not wait for a listener, which cannot be cancelled. What it returns after that is ignored
		return await untilAborted(result, signal);
	}

	async #mark(event: TransactionEvent, status: TransactionStatus, signal: AbortSignal): Promise<void> {
		try {
			await this.#markWithRetries(event.transaction.id, status, signal);
		} catch (error) {
			if (signal.aborted || !(error instanceof BadRequest) || !NOTHING_LEFT_TO_MARK_STATUSES.has(error.status)) {
				throw error;
			}

			await this.#callOnError(error, event, signal);
		}
	}

	async #markWithRetries(transactionId: string, status: TransactionStatus, signal: AbortSignal): Promise<void> {
		for (let attempt = 1; attempt < MARK_TRIES; attempt += 1) {
			try {
				await markOnce(this.#rest, transactionId, status, signal);

				return;
			} catch (error) {
				if (signal.aborted || !isRetryable(error)) {
					throw error;
				}

				const seconds = secondsBeforeMarkRetry(error);
				emitWarning(this.#client, `Marking transaction ${transactionId} failed, retrying in ${seconds} seconds: ${String(error)}`);
				await sleep(seconds * MILLISECONDS_PER_SECOND, signal);
			}
		}

		await markOnce(this.#rest, transactionId, status, signal);
	}

	async #report(eventId: number, handled: boolean, event: TransactionEvent | null, signal: AbortSignal): Promise<void> {
		try {
			await reportEvent(this.#rest, eventId, handled, signal);
		} catch (error) {
			// A 429 that outlasted the client's retries stops the feed like a 5**, unlike the other 4**
			if (signal.aborted || error instanceof RateLimited || !(error instanceof BadRequest)) {
				throw error;
			}

			await this.#callOnError(error, event, signal);
		}
	}

	// Without an `eventError` listener the error is emitted as `error`. A listener that throws does not stop the feed
	async #callOnError(error: Error, event: TransactionEvent | null, signal: AbortSignal): Promise<void> {
		const listeners = (this.#client as EventEmitter).rawListeners(DiscoinEvents.EventError) as Listener[];
		if (listeners.length === 0) {
			const about = event === null ? 'an event that could not be parsed' : String(event);
			emitError(this.#client, error, `The event feed failed on ${about}.`);

			return;
		}

		for (const listener of listeners) {
			try {
				await untilAborted((async () => await listener.call(this.#client, error, event))(), signal);
			} catch (listenerError) {
				if (signal.aborted) {
					throw listenerError;
				}

				emitError(
					this.#client,
					toError(listenerError),
					`An ${DiscoinEvents.EventError} listener threw while it handled ${String(error)}.`,
				);
			}
		}
	}
}

function secondsBeforeMarkRetry(error: unknown): number {
	if (!(error instanceof RateLimited)) {
		return MARK_RETRY_WAIT_SECONDS;
	}

	if (error.retryAfter === null) {
		throw error;
	}

	return error.retryAfter;
}

function toError(thrown: unknown): Error {
	return thrown instanceof Error
		? thrown
		: new DiscoinError(`An event listener threw a value that is not an Error: ${describe(thrown)}`, { cause: thrown });
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const onAbort = (): void => reject(signal.reason);

		if (signal.aborted) {
			onAbort();
		} else {
			signal.addEventListener('abort', onAbort, { once: true });
		}

		// Settling after the abort is a no-op, and it keeps a late rejection from being unhandled
		promise.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}
