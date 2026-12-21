import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BadRequest,
	type DiscoinClient,
	DiscoinError,
	DiscoinEvents,
	EventStatus,
	InternalServerError,
	NetworkError,
	RateLimited,
	TransactionEvent,
} from '../src/index.ts';
import {
	type FakeApi,
	advance,
	apiError,
	createClient,
	empty,
	fetchFailed,
	flush,
	hang,
	json,
	runUntil,
	useFakeTimers,
} from './helpers/fake-api.ts';
import { eventData, eventsBody, range, transactionData } from './helpers/fixtures.ts';

const CLAIM = '/events/claim';
const RESULT = /^\/events\/\d+\/result$/;
const MARK = /^\/transactions\/[^/]+$/;

interface Scenario {
	client: DiscoinClient;
	api: FakeApi;
	warnings: string[];
	errors: Error[];
	/** What the `eventError` listener got, as `[error, event ID or null]`. */
	eventErrors: [Error, number | null][];
}

let scenario: Scenario | undefined;

/**
 * A client with listeners that record what the feed emits besides the events. Routes registered on `api` before
 * {@link idle} answer first.
 */
function setUp(options: Parameters<typeof createClient>[0] = {}): Scenario {
	const { client, api } = createClient(options);
	const created: Scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
	client.on('warn', (message) => created.warnings.push(message));
	client.on('error', (error) => created.errors.push(error));
	client.on('eventError', (error, event) => {
		created.eventErrors.push([error, event?.id ?? null]);
	});
	scenario = created;

	return created;
}

/**
 * After the scripted replies, the API has no more events, and accepts every report and mark.
 */
function idle(api: FakeApi): void {
	api.always('POST', CLAIM, json(eventsBody()));
	api.always('POST', RESULT, empty());
	api.always('PATCH', MARK, json(transactionData()));
}

/**
 * The reports the API got, as `<event ID> handled` or `<event ID> unhandled`.
 */
function reports(api: FakeApi): string[] {
	return api.requestsTo('POST', RESULT).map((request) => {
		const eventId = request.path.split('/')[2];

		return `${eventId} ${(request.body as { handled: boolean }).handled ? 'handled' : 'unhandled'}`;
	});
}

/**
 * The marks the API got, as `<transaction ID> <status>`.
 */
function marks(api: FakeApi): string[] {
	return api
		.requestsTo('PATCH', MARK)
		.map((request) => `${request.path.split('/')[2]} ${(request.body as { status: string }).status}`);
}

function claims(api: FakeApi): number[] {
	return api.requestsTo('POST', CLAIM).map((request) => request.at);
}

/**
 * A listener that records the IDs of its events and returns `status`.
 */
function recorder(status: unknown = EventStatus.Handled): { ids: number[]; listener: (event: TransactionEvent) => unknown } {
	const ids: number[] = [];

	return {
		ids,
		listener: (event) => {
			ids.push(event.id);

			return status;
		},
	};
}

beforeEach(() => {
	useFakeTimers();
});

afterEach(async () => {
	await scenario?.client.destroy();
	scenario = undefined;
	vi.useRealTimers();
});

describe('starting and stopping', () => {
	it('makes no events request before start()', async () => {
		const { api } = setUp();

		await advance(10_000);

		expect(api.requests).toHaveLength(0);
	});

	it('runs after start() and stops on destroy()', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		expect(client.events.running).toBe(true);
		await flush();

		await client.destroy();
		expect(client.events.running).toBe(false);
		await advance(10_000);

		expect(claims(api)).toHaveLength(1);
	});

	it('does nothing when start() is called while it runs', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		client.start();
		await flush();

		expect(claims(api)).toHaveLength(1);
	});

	it('starts even with no event listener, and reports the events handled', async () => {
		const { client, api } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);

		client.start();
		await flush();

		expect(reports(api)).toEqual(['1 handled', '2 handled']);
		expect(marks(api)).toEqual([]);
	});

	it('stops with Symbol.asyncDispose', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		await flush();
		await client[Symbol.asyncDispose]();

		expect(client.events.running).toBe(false);
	});

	it('starts again after destroy()', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		await flush();
		await client.destroy();
		client.start();
		await flush();

		expect(client.events.running).toBe(true);
		expect(claims(api)).toHaveLength(2);
	});
});

describe('claiming', () => {
	it('claims every 2 seconds while the batches are not full', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		await advance(6000);

		expect(claims(api)).toEqual([0, 2000, 4000, 6000].map((offset) => claims(api)[0]! + offset));
	});

	it('claims again at once after a full batch of 100, once every event of it was reported', async () => {
		const { client, api } = setUp();
		const { ids, listener } = recorder();
		api.on('POST', CLAIM, json(eventsBody(...range(1, 100))), json(eventsBody(...range(101, 150))));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, listener);

		client.start();
		await flush(50);

		const [first, second, third] = claims(api);
		expect(second).toBe(first);
		expect(third).toBeUndefined();
		expect(ids).toEqual(range(1, 150));
		expect(reports(api)).toEqual(range(1, 150).map((id) => `${id} handled`));
		const secondClaim = api.requests.findIndex((request, index) => index > 0 && request.path === CLAIM);
		expect(api.requests.slice(0, secondClaim).filter((request) => RESULT.test(request.path))).toHaveLength(100);

		await advance(2000);
		expect(claims(api)).toHaveLength(3);
	});

	it('claims with POST and no query, with the token', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		await flush();

		expect(api.requests[0]?.method).toBe('POST');
		expect(api.requests[0]?.url).toBe('https://discoin.test/api/events/claim');
		expect(api.requests[0]?.headers.get('Authorization')).toBe('Bearer secret-token');
	});
});

describe('delivering', () => {
	it('calls the listener of each event name and reports each event', async () => {
		const { client, api } = setUp();
		const calls: string[] = [];
		api.on(
			'POST',
			CLAIM,
			json({
				events: [
					eventData(1),
					eventData(2, { event: 'transaction.cancelled' }),
					eventData(3, { event: 'transaction.reversed' }),
				],
			}),
		);
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) => {
			calls.push(`created ${event.id}`);

			return EventStatus.Completed;
		});
		client.on(DiscoinEvents.TransactionCancelled, (event) => {
			calls.push(`cancelled ${event.id}`);

			return EventStatus.Handled;
		});
		client.on(DiscoinEvents.TransactionReversed, (event) => {
			calls.push(`reversed ${event.id}`);

			return EventStatus.Unhandled;
		});

		client.start();
		await flush();

		expect(calls).toEqual(['created 1', 'cancelled 2', 'reversed 3']);
		expect(marks(api)).toEqual(['transaction-1 Completed']);
		expect(reports(api)).toEqual(['1 handled', '2 handled', '3 unhandled']);
	});

	it('gives the event listener only the events that have no listener of their own name', async () => {
		const { client, api } = setUp();
		const named = recorder();
		const every = recorder(EventStatus.Unhandled);
		api.on('POST', CLAIM, json({ events: [eventData(1), eventData(2, { event: 'transaction.cancelled' })] }));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, named.listener);
		client.on(DiscoinEvents.Event, every.listener);

		client.start();
		await flush();

		expect(named.ids).toEqual([1]);
		expect(every.ids).toEqual([2]);
		expect(reports(api)).toEqual(['1 handled', '2 unhandled']);
	});

	it('calls the listener of each event sent to the sending bot', async () => {
		const { client, api } = setUp();
		const calls: string[] = [];
		api.on(
			'POST',
			CLAIM,
			json({
				events: [
					eventData(1, { event: 'transaction.sent.completed' }),
					eventData(2, { event: 'transaction.sent.cancelled' }),
					eventData(3, { event: 'transaction.sent.refunded' }),
					eventData(4, { event: 'transaction.sent.reversed' }),
				],
			}),
		);
		idle(api);

		for (const name of [
			DiscoinEvents.TransactionSentCompleted,
			DiscoinEvents.TransactionSentCancelled,
			DiscoinEvents.TransactionSentRefunded,
			DiscoinEvents.TransactionSentReversed,
		]) {
			client.on(name, (event) => {
				calls.push(`${event.event} ${event.id}`);

				return EventStatus.Handled;
			});
		}

		client.start();
		await flush();

		expect(calls).toEqual([
			'transaction.sent.completed 1',
			'transaction.sent.cancelled 2',
			'transaction.sent.refunded 3',
			'transaction.sent.reversed 4',
		]);
		expect(marks(api)).toEqual([]);
		expect(reports(api)).toEqual(['1 handled', '2 handled', '3 handled', '4 handled']);
	});

	it('emits an event the API adds later under its API name', async () => {
		const { client, api } = setUp();
		const refunded = vi.fn(() => EventStatus.Handled);
		api.on('POST', CLAIM, json({ events: [eventData(1, { event: 'transaction.refunded' })] }));
		idle(api);
		client.on('transaction.refunded', refunded);

		client.start();
		await flush();

		expect(refunded).toHaveBeenCalledOnce();
		expect((refunded.mock.calls[0] as unknown as [TransactionEvent])[0].event).toBe('transaction.refunded');
	});

	it.each([['event'], ['eventError'], ['warn'], ['error'], ['newListener'], ['removeListener']])(
		'gives an event named %s only to the event listener, once',
		async (name) => {
			const { client, api, warnings, errors, eventErrors } = setUp();
			const every = recorder();
			api.on('POST', CLAIM, json({ events: [eventData(1, { event: name })] }));
			idle(api);
			client.on(DiscoinEvents.Event, every.listener);
			const newListener = vi.fn();
			client.on('newListener', newListener);

			client.start();
			await flush();

			expect(every.ids).toEqual([1]);
			expect(warnings).toEqual([]);
			expect(errors).toEqual([]);
			expect(eventErrors).toEqual([]);
			expect(newListener).not.toHaveBeenCalled();
			expect(reports(api)).toEqual(['1 handled']);
		},
	);

	it('awaits a listener, then its mark, then its report, before the next event', async () => {
		const { client, api } = setUp();
		const log: string[] = [];
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, async (event) => {
			log.push(`start ${event.id}`);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			log.push(`end ${event.id}`);

			return EventStatus.Completed;
		});

		client.start();
		await flush();
		expect(log).toEqual(['start 1']);
		expect(api.calls).toEqual(['POST /events/claim']);

		await advance(1000);
		expect(log).toEqual(['start 1', 'end 1', 'start 2']);
		expect(api.calls.slice(1)).toEqual(['PATCH /transactions/transaction-1', 'POST /events/1/result']);

		await advance(1000);
		expect(api.calls.slice(3)).toEqual(['PATCH /transactions/transaction-2', 'POST /events/2/result']);
	});

	it('hands the listener the attempt and the test flag of the event', async () => {
		const { client, api } = setUp();
		const seen: [number, boolean][] = [];
		api.on('POST', CLAIM, json({ events: [eventData(1), eventData(2, { attempt: 3, test: true })] }));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) => {
			seen.push([event.attempt, event.test]);

			return EventStatus.Handled;
		});

		client.start();
		await flush();

		expect(seen).toEqual([
			[1, false],
			[3, true],
		]);
	});

	it('calls the listener with the client as this', async () => {
		const { client, api } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		let self: unknown;
		client.on(DiscoinEvents.TransactionCreated, function (this: DiscoinClient) {
			self = this;

			return EventStatus.Handled;
		});

		client.start();
		await flush();

		expect(self).toBe(client);
	});

	it('calls a once listener once, and uses what it returns', async () => {
		const { client, api } = setUp();
		const once = vi.fn(() => EventStatus.Unhandled);
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);
		client.once(DiscoinEvents.TransactionCreated, once);

		client.start();
		await flush();

		expect(once).toHaveBeenCalledOnce();
		expect(client.listenerCount(DiscoinEvents.TransactionCreated)).toBe(0);
		expect(reports(api)).toEqual(['1 unhandled', '2 handled']);
	});

	it('picks listeners up that were added after start(), and drops removed ones', async () => {
		const { client, api } = setUp();
		const later = vi.fn(() => EventStatus.Handled);
		const removed = vi.fn(() => EventStatus.Handled);
		api.on('POST', CLAIM, json(eventsBody()), json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, removed);

		client.start();
		await flush();
		client.on(DiscoinEvents.TransactionCreated, later);
		client.off(DiscoinEvents.TransactionCreated, removed);
		await advance(2000);

		expect(later).toHaveBeenCalledOnce();
		expect(removed).not.toHaveBeenCalled();
	});

	it('calls none of several listeners of one name, and reports the event unhandled', async () => {
		const { client, api, eventErrors } = setUp();
		const first = vi.fn(() => EventStatus.Completed);
		const second = vi.fn(() => EventStatus.Refunded);
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, first);
		client.on(DiscoinEvents.TransactionCreated, second);

		client.start();
		await flush();

		expect(first).not.toHaveBeenCalled();
		expect(second).not.toHaveBeenCalled();
		expect(eventErrors).toEqual([
			[new TypeError('transaction.created has 2 listeners, but the event feed takes the EventStatus of one'), 1],
		]);
		expect(marks(api)).toEqual([]);
		expect(reports(api)).toEqual(['1 unhandled']);
		expect(client.events.running).toBe(true);
	});
});

describe('the status a listener returns', () => {
	it.each([
		[EventStatus.Completed, ['transaction-1 Completed'], '1 handled'],
		[EventStatus.Refunded, ['transaction-1 Refunded'], '1 handled'],
		[EventStatus.Handled, [], '1 handled'],
		[EventStatus.Unhandled, [], '1 unhandled'],
	])('%s sends the marks %j and reports %s', async (status, expectedMarks, expectedReport) => {
		const { client, api, eventErrors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, async () => status);

		client.start();
		await flush();

		expect(marks(api)).toEqual(expectedMarks);
		expect(reports(api)).toEqual([expectedReport]);
		expect(eventErrors).toEqual([]);
	});

	it.each([
		['undefined', undefined],
		['null', null],
		["'Completed'", 'Completed'],
		['true', true],
	])('%s goes to eventError, and the event is reported unhandled', async (description, returned) => {
		const { client, api, eventErrors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) => (event.id === 1 ? returned : EventStatus.Handled));

		client.start();
		await flush();

		expect(eventErrors).toEqual([
			[new TypeError(`The transaction.created listener returned ${description}, which is not an EventStatus`), 1],
		]);
		expect(marks(api)).toEqual([]);
		expect(reports(api)).toEqual(['1 unhandled', '2 handled']);
	});
});

describe('the status a listener returns for a transaction.sent.* event', () => {
	it.each([
		[EventStatus.Completed, "'completed'", DiscoinEvents.TransactionSentCompleted],
		[EventStatus.Refunded, "'refunded'", DiscoinEvents.TransactionSentCancelled],
		[EventStatus.Completed, "'completed'", 'transaction.sent.expired'],
	])('%s goes to eventError without a mark, and the event is reported unhandled', async (status, description, name) => {
		const { client, api, eventErrors } = setUp();
		api.on('POST', CLAIM, json({ events: [eventData(1, { event: name }), eventData(2)] }));
		idle(api);
		client.on(name, () => status);
		client.on(DiscoinEvents.TransactionCreated, () => EventStatus.Completed);

		client.start();
		await flush();

		expect(eventErrors).toEqual([
			[
				new TypeError(
					`The ${name} listener returned ${description} for a ${name} event, but only the receiving bot can mark a transaction. Return EventStatus.Handled instead`,
				),
				1,
			],
		]);
		expect(marks(api)).toEqual(['transaction-2 Completed']);
		expect(reports(api)).toEqual(['1 unhandled', '2 handled']);
	});

	it('applies to the event listener too', async () => {
		const { client, api, eventErrors } = setUp();
		api.on('POST', CLAIM, json({ events: [eventData(1, { event: 'transaction.sent.reversed' })] }));
		idle(api);
		client.on(DiscoinEvents.Event, () => EventStatus.Refunded);

		client.start();
		await flush();

		expect(eventErrors.map(([error]) => error.message)).toEqual([
			"The event listener returned 'refunded' for a transaction.sent.reversed event, but only the receiving bot can mark a transaction. Return EventStatus.Handled instead",
		]);
		expect(marks(api)).toEqual([]);
		expect(reports(api)).toEqual(['1 unhandled']);
	});
});

describe('marking', () => {
	function markingEvent(api: FakeApi, client: DiscoinClient, status: EventStatus = EventStatus.Completed): void {
		api.on('POST', CLAIM, json(eventsBody(1)));
		client.on(DiscoinEvents.TransactionCreated, () => status);
	}

	it('retries a 5**, a timeout and a network error 1 second apart, without the retries of the client', async () => {
		const { client, api, warnings, eventErrors } = setUp();
		markingEvent(api, client);
		api.on('PATCH', MARK, apiError(502), fetchFailed('ECONNRESET'));
		idle(api);

		client.start();
		await flush();
		expect(marks(api)).toHaveLength(1);
		await advance(1000);
		expect(marks(api)).toHaveLength(2);
		await advance(1000);

		const [first, ...rest] = api.requestsTo('PATCH', MARK).map((request) => request.at);
		expect(rest.map((at) => at - first!)).toEqual([1000, 2000]);
		expect(warnings).toEqual([
			'Marking transaction transaction-1 failed, retrying in 1 seconds: InternalServerError: The Discoin API returned the status code 502: Something went wrong',
			expect.stringMatching(/^Marking transaction transaction-1 failed, retrying in 1 seconds: NetworkError: /),
		]);
		expect(eventErrors).toEqual([]);
		expect(reports(api)).toEqual(['1 handled']);
	});

	it('gives up after 3 tries, passes the last error to eventError and reports the event unhandled', async () => {
		const { client, api, eventErrors } = setUp();
		markingEvent(api, client);
		api.on('PATCH', MARK, apiError(503), apiError(503), fetchFailed('ECONNREFUSED'));
		idle(api);

		client.start();
		await runUntil(() => reports(api).length === 1);

		expect(marks(api)).toHaveLength(3);
		expect(eventErrors).toHaveLength(1);
		expect(eventErrors[0]?.[0]).toBeInstanceOf(NetworkError);
		expect(eventErrors[0]?.[1]).toBe(1);
		expect(reports(api)).toEqual(['1 unhandled']);
		expect(client.events.running).toBe(true);
	});

	it('waits out the Retry-After of a 429 as one of the 3 tries', async () => {
		const { client, api, eventErrors } = setUp();
		markingEvent(api, client, EventStatus.Refunded);
		api.on('PATCH', MARK, apiError(429, null, null, { 'Retry-After': '30' }));
		idle(api);

		client.start();
		await runUntil(() => reports(api).length === 1);

		const [first, second] = api.requestsTo('PATCH', MARK).map((request) => request.at);
		expect(second! - first!).toBe(30_000);
		expect(marks(api)).toEqual(['transaction-1 Refunded', 'transaction-1 Refunded']);
		expect(eventErrors).toEqual([]);
		expect(reports(api)).toEqual(['1 handled']);
	});

	it('does not retry a 429 without a Retry-After', async () => {
		const { client, api, eventErrors } = setUp();
		markingEvent(api, client);
		api.on('PATCH', MARK, apiError(429));
		idle(api);

		client.start();
		await flush();

		expect(marks(api)).toHaveLength(1);
		expect(eventErrors[0]?.[0]).toBeInstanceOf(RateLimited);
		expect(reports(api)).toEqual(['1 unhandled']);
	});

	it.each([[400], [404]])('reports the event handled after a %i, with the error to eventError', async (status) => {
		const { client, api, eventErrors } = setUp();
		markingEvent(api, client);
		api.on('PATCH', MARK, apiError(status, 'Nothing to mark'));
		idle(api);

		client.start();
		await flush();

		expect(marks(api)).toHaveLength(1);
		expect(eventErrors).toHaveLength(1);
		expect(eventErrors[0]?.[0]).toBeInstanceOf(BadRequest);
		expect(eventErrors[0]?.[0]).toMatchObject({ status });
		expect(reports(api)).toEqual(['1 handled']);
	});

	it('reports the event unhandled after another 4**, without a retry', async () => {
		const { client, api, eventErrors } = setUp();
		markingEvent(api, client);
		api.on('PATCH', MARK, apiError(403, 'Not your transaction'));
		idle(api);

		client.start();
		await flush();

		expect(marks(api)).toHaveLength(1);
		expect(eventErrors[0]?.[0]).toMatchObject({ status: 403 });
		expect(reports(api)).toEqual(['1 unhandled']);
	});
});

describe('when a listener fails', () => {
	it.each([
		[
			'throws',
			() => {
				throw new Error('listener bug');
			},
		],
		['rejects', () => Promise.reject(new Error('listener bug'))],
	])('passes the error to eventError when a listener %s, reports the event unhandled and goes on', async (_case, failing) => {
		const { client, api, errors, eventErrors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1, 2, 3)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) => (event.id === 2 ? failing() : EventStatus.Completed));

		client.start();
		await flush();

		expect(eventErrors).toEqual([[new Error('listener bug'), 2]]);
		expect(errors).toEqual([]);
		expect(marks(api)).toEqual(['transaction-1 Completed', 'transaction-3 Completed']);
		expect(reports(api)).toEqual(['1 handled', '2 unhandled', '3 handled']);
		expect(client.events.error).toBeNull();
		expect(client.events.running).toBe(true);
	});

	it('wraps a thrown value that is not an Error', async () => {
		const { client, api, eventErrors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, () => {
			throw 'just a string';
		});

		client.start();
		await flush();

		const [error] = eventErrors[0]!;
		expect(error).toBeInstanceOf(DiscoinError);
		expect(error.message).toBe("An event listener threw a value that is not an Error: 'just a string'");
		expect(error.cause).toBe('just a string');
	});

	it('passes an event that cannot be parsed to eventError as null, reports it unhandled and goes on', async () => {
		const { client, api, eventErrors } = setUp();
		const { ids, listener } = recorder();
		api.on(
			'POST',
			CLAIM,
			json({
				events: [eventData(1, { transaction: null }), eventData(2, { attempt: '1' }), eventData(3, { test: 1 }), eventData(4)],
			}),
		);
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, listener);

		client.start();
		await flush();

		expect(eventErrors.map(([error, event]) => [error.constructor, event])).toEqual([
			[TypeError, null],
			[TypeError, null],
			[TypeError, null],
		]);
		expect(ids).toEqual([4]);
		expect(reports(api)).toEqual(['1 unhandled', '2 unhandled', '3 unhandled', '4 handled']);
		expect(client.events.running).toBe(true);
	});

	it.each([
		['an event without an id', { event: 'transaction.created' }],
		['an id that is not an integer', eventData(1.5)],
		['an event that is not an object', 'transaction.created'],
	])('stops at %s, after reporting the events before it', async (_case, broken) => {
		const { client, api, errors } = setUp();
		api.on('POST', CLAIM, json({ events: [eventData(1), broken, eventData(3)] }));
		idle(api);

		client.start();
		await flush();

		expect(reports(api)).toEqual(['1 handled']);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(TypeError);
		expect(client.events.error).toBe(errors[0]);
		expect(client.events.running).toBe(false);
	});

	it('stops when the response holds no list of events', async () => {
		const { client, api } = setUp();
		api.on('POST', CLAIM, json({}));
		idle(api);

		client.start();
		await flush();

		expect(client.events.error).toEqual(new TypeError('The Discoin API sent no list of events'));
		expect(client.events.running).toBe(false);
	});

	it('awaits the eventError listener before it reports the event', async () => {
		const { client, api } = createClient();
		scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
		const log: string[] = [];
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, () => {
			throw new Error('listener bug');
		});
		client.on(DiscoinEvents.EventError, async (error) => {
			log.push(`eventError ${error.message}`);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			log.push(`reports so far: ${reports(api).length}`);
		});

		client.start();
		await flush();
		expect(reports(api)).toEqual([]);
		await advance(1000);

		expect(log).toEqual(['eventError listener bug', 'reports so far: 0']);
		expect(reports(api)).toEqual(['1 unhandled']);
	});

	it('emits the error as error without an eventError listener, and keeps running', async () => {
		const { client, api } = createClient();
		scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new Error('listener bug');
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, () => {
			throw failure;
		});

		client.start();
		await flush();

		expect(consoleError).toHaveBeenCalledExactlyOnceWith('[discoin.js] The event feed failed on TransactionEvent(1).', failure);
		expect(client.events.error).toBeNull();
		expect(client.events.running).toBe(true);
	});

	it('names an event that could not be parsed when it writes to console.error', async () => {
		const { client, api } = createClient();
		scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		api.on('POST', CLAIM, json({ events: [eventData(1, { test: 'no' })] }));
		idle(api);

		client.start();
		await flush();

		expect(consoleError).toHaveBeenCalledExactlyOnceWith(
			'[discoin.js] The event feed failed on an event that could not be parsed.',
			expect.any(TypeError),
		);
	});

	it('emits an error the eventError listener throws as error, and keeps running', async () => {
		const { client, api, errors } = setUp();
		const listenerFailure = new Error('eventError bug');
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) => {
			if (event.id === 1) {
				throw new Error('listener bug');
			}

			return EventStatus.Handled;
		});
		client.on(DiscoinEvents.EventError, () => {
			throw listenerFailure;
		});

		client.start();
		await flush();

		expect(errors).toEqual([listenerFailure]);
		expect(reports(api)).toEqual(['1 unhandled', '2 handled']);
		expect(client.events.error).toBeNull();
	});

	it('gets the event again after it is reported unhandled', async () => {
		const { client, api } = setUp();
		const attempts: number[] = [];
		api.on('POST', CLAIM, json(eventsBody(1)), json({ events: [eventData(1, { attempt: 2 })] }));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) => {
			attempts.push(event.attempt);

			return event.attempt === 1 ? EventStatus.Unhandled : EventStatus.Completed;
		});

		client.start();
		await flush();
		await advance(2000);

		expect(attempts).toEqual([1, 2]);
		expect(reports(api)).toEqual(['1 unhandled', '1 handled']);
		expect(marks(api)).toEqual(['transaction-1 Completed']);
	});
});

describe('reporting', () => {
	it('reports with POST and the handled flag, with the token', async () => {
		const { client, api } = setUp();
		api.on('POST', CLAIM, json(eventsBody(7)));
		idle(api);

		client.start();
		await flush();

		const [report] = api.requestsTo('POST', RESULT);
		expect(report?.url).toBe('https://discoin.test/api/events/7/result');
		expect(report?.body).toEqual({ handled: true });
		expect(report?.headers.get('Authorization')).toBe('Bearer secret-token');
	});

	it('retries a report like any request', async () => {
		const { client, api, warnings } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1)));
		api.on('POST', RESULT, apiError(503));
		idle(api);

		client.start();
		await flush();
		await advance(1000);

		expect(reports(api)).toEqual(['1 handled', '1 handled']);
		expect(warnings).toEqual([
			'A Discoin API request failed, retrying in 1 seconds: InternalServerError: The Discoin API returned the status code 503: Something went wrong',
		]);
		expect(client.events.running).toBe(true);
	});

	it.each([[404], [409]])('passes a %i on a report to eventError and goes on', async (status) => {
		const { client, api, eventErrors, errors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		api.on('POST', RESULT, apiError(status, 'Nope'));
		idle(api);

		client.start();
		await flush();

		expect(eventErrors).toHaveLength(1);
		expect(eventErrors[0]?.[0]).toMatchObject({ status });
		expect(eventErrors[0]?.[1]).toBe(1);
		expect(errors).toEqual([]);
		expect(reports(api)).toEqual(['1 handled', '2 handled']);
		expect(client.events.running).toBe(true);
	});

	it('stops with a 429 on a report after the retries of the client', async () => {
		const { client, api, eventErrors } = setUp({ rest: { retries: 1 } });
		api.on('POST', CLAIM, json(eventsBody(1)));
		api.always('POST', RESULT, apiError(429, null, null, { 'Retry-After': '1' }));

		client.start();
		await runUntil(() => !client.events.running);

		expect(reports(api)).toHaveLength(2);
		expect(eventErrors).toEqual([]);
		expect(client.events.error).toBeInstanceOf(RateLimited);
	});

	it('stops with a 5** on a report after the retries of the client', async () => {
		const { client, api } = setUp({ rest: { retries: 1 } });
		api.on('POST', CLAIM, json(eventsBody(1)));
		api.always('POST', RESULT, apiError(500));

		client.start();
		await runUntil(() => !client.events.running);

		expect(client.events.error).toBeInstanceOf(InternalServerError);
	});
});

describe('when a claim fails', () => {
	it('stops with one warning on a 409, without an error', async () => {
		const { client, api, errors, warnings } = setUp();
		api.on('POST', CLAIM, apiError(409, 'Bot has a webhook URL'));
		idle(api);

		client.start();
		await flush();

		expect(warnings).toEqual([
			'The Discoin API returned the status code 409: Bot has a webhook URL The event feed stopped for this client.',
		]);
		expect(errors).toEqual([]);
		expect(client.events.error).toBeInstanceOf(BadRequest);
		expect(client.events.error).toMatchObject({ status: 409 });
		expect(client.events.running).toBe(false);

		await advance(10_000);
		expect(claims(api)).toHaveLength(1);
	});

	it('writes the warning of a 409 to console.warn without a warn listener', async () => {
		const { client, api } = createClient();
		scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
		const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		api.on('POST', CLAIM, apiError(409, 'Bot has a webhook URL'));

		client.start();
		await flush();

		expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(
			'[discoin.js] The Discoin API returned the status code 409: Bot has a webhook URL The event feed stopped for this client.',
		);
	});

	it.each([[400], [401], [403], [404], [422]])('stops with an error on a %i', async (status) => {
		const { client, api, errors } = setUp();
		api.on('POST', CLAIM, apiError(status, 'Nope'));
		idle(api);

		client.start();
		await flush();

		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(BadRequest);
		expect(client.events.error).toBe(errors[0]);
		expect(client.events.running).toBe(false);
	});

	it('writes the error that stopped it to console.error without an error listener', async () => {
		const { client, api } = createClient();
		scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		api.on('POST', CLAIM, apiError(401, 'Bad token'));

		client.start();
		await flush();

		expect(consoleError).toHaveBeenCalledExactlyOnceWith('[discoin.js] The event feed stopped for this client.', client.events.error);
	});

	it('retries a 5**, a timeout and a network error with a growing wait, then goes on', async () => {
		const { client, api, warnings } = setUp();
		api.on('POST', CLAIM, apiError(500), apiError(502), fetchFailed('ECONNRESET'), json(eventsBody(1)));
		idle(api);

		client.start();
		await runUntil(() => reports(api).length === 1);

		const [first, ...rest] = claims(api);
		expect(rest.slice(0, 3).map((at) => at - first!)).toEqual([1000, 3000, 7000]);
		expect(warnings).toHaveLength(3);
		expect(client.events.running).toBe(true);
	});

	it('waits the Retry-After of a 429, and retries one without it', async () => {
		const { client, api } = setUp();
		api.on('POST', CLAIM, apiError(429, null, null, { 'Retry-After': '30' }), apiError(429), json(eventsBody(1)));
		idle(api);

		client.start();
		await runUntil(() => reports(api).length === 1);

		const [first, ...rest] = claims(api);
		expect(rest.slice(0, 2).map((at) => at - first!)).toEqual([30_000, 31_000]);
	});

	it('stops with the last error after the retries of the client', async () => {
		const { client, api, errors } = setUp({ rest: { retries: 2 } });
		api.always('POST', CLAIM, apiError(503));

		client.start();
		await runUntil(() => !client.events.running);

		expect(claims(api)).toHaveLength(3);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(InternalServerError);
		expect(client.events.error).toBe(errors[0]);
	});

	it('stops with a 429 after the retries of the client', async () => {
		const { client, api } = setUp({ rest: { retries: 1 } });
		api.always('POST', CLAIM, apiError(429, null, null, { 'Retry-After': '1' }));

		client.start();
		await runUntil(() => !client.events.running);

		expect(client.events.error).toBeInstanceOf(RateLimited);
	});

	it('never gives up with Infinity retries', async () => {
		const { client, api } = setUp({ rest: { retries: Number.POSITIVE_INFINITY } });
		api.always('POST', CLAIM, apiError(503));

		client.start();
		await runUntil(() => claims(api).length === 40);

		expect(client.events.running).toBe(true);
		expect(client.events.error).toBeNull();
	});

	it('clears the error when it starts again', async () => {
		const { client, api } = setUp();
		api.on('POST', CLAIM, apiError(401, 'Bad token'));
		idle(api);

		client.start();
		await flush();
		expect(client.events.error).not.toBeNull();

		client.start();
		expect(client.events.error).toBeNull();
		await flush();

		expect(client.events.running).toBe(true);
	});
});

describe('destroy()', () => {
	it('stops the wait between claims', async () => {
		const { client, api } = setUp();
		idle(api);

		client.start();
		await flush();
		await client.destroy();

		expect(vi.getTimerCount()).toBe(0);
		expect(claims(api)).toHaveLength(1);
	});

	it('stops the wait between retries', async () => {
		const { client, api, errors } = setUp();
		api.always('POST', CLAIM, apiError(503));

		client.start();
		await flush();
		await client.destroy();

		expect(vi.getTimerCount()).toBe(0);
		expect(errors).toEqual([]);
		expect(client.events.error).toBeNull();
	});

	it('aborts a request in flight', async () => {
		const { client, api, errors } = setUp();
		api.on('POST', CLAIM, hang());

		client.start();
		await flush();
		await client.destroy();

		expect(api.requests[0]?.signal?.aborted).toBe(true);
		expect(errors).toEqual([]);
		expect(client.events.error).toBeNull();
	});

	it('stops the wait between the tries of a mark, and reports nothing', async () => {
		const { client, api, eventErrors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1)));
		api.on('PATCH', MARK, apiError(503));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, () => EventStatus.Completed);

		client.start();
		await flush();
		await client.destroy();

		expect(vi.getTimerCount()).toBe(0);
		expect(marks(api)).toHaveLength(1);
		expect(reports(api)).toEqual([]);
		expect(eventErrors).toEqual([]);
	});

	it('stops from inside a listener without waiting for itself, and neither marks nor reports', async () => {
		const { client, api, errors, eventErrors } = setUp();
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);
		let destroyed = false;
		const calls: number[] = [];
		client.on(DiscoinEvents.TransactionCreated, async (event) => {
			calls.push(event.id);
			await client.destroy();
			destroyed = true;

			return EventStatus.Completed;
		});

		client.start();
		await flush();

		expect(destroyed).toBe(true);
		expect(calls).toEqual([1]);
		expect(marks(api)).toEqual([]);
		expect(reports(api)).toEqual([]);
		expect(errors).toEqual([]);
		expect(eventErrors).toEqual([]);
		expect(client.events.error).toBeNull();
		expect(client.events.running).toBe(false);
	});

	it('stops from inside an eventError listener, and reports nothing', async () => {
		const { client, api } = createClient();
		scenario = { client, api, warnings: [], errors: [], eventErrors: [] };
		api.on('POST', CLAIM, json(eventsBody(1)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, () => {
			throw new Error('listener bug');
		});
		client.on(DiscoinEvents.EventError, async () => {
			await client.destroy();
		});

		client.start();
		await flush();

		expect(reports(api)).toEqual([]);
		expect(client.events.running).toBe(false);
		expect(client.events.error).toBeNull();
	});

	it('does not wait for a running listener, and reports nothing after it', async () => {
		const { client, api, errors, eventErrors } = setUp();
		let rejectListener: (error: Error) => void = () => {};
		api.on('POST', CLAIM, json(eventsBody(1, 2)));
		idle(api);
		client.on(DiscoinEvents.TransactionCreated, (event) =>
			event.id === 2
				? new Promise<EventStatus>((_resolve, reject) => {
						rejectListener = reject;
					})
				: EventStatus.Handled,
		);

		client.start();
		await flush();
		expect(reports(api)).toEqual(['1 handled']);

		await client.destroy();
		expect(client.events.running).toBe(false);

		// Rejecting after the stop is neither reported nor unhandled
		rejectListener(new Error('too late'));
		await flush();

		expect(reports(api)).toEqual(['1 handled']);
		expect(errors).toEqual([]);
		expect(eventErrors).toEqual([]);
		expect(client.events.error).toBeNull();
	});
});
