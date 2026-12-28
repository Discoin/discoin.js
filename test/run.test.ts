import { type AddressInfo, createServer } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { Decimal, DiscoinClient, type DiscoinClientOptions, EventName, TransactionStatus } from '../src/index.ts';
import { eventually, fakeLogger, RecordingBot, start, TEST_TOKEN, TOKEN } from './helpers/bot.ts';
import { FakeApi, FEED_PATH, hangUp, json, noContent, refusingUrl } from './helpers/fake-api.ts';
import { FakeClock } from './helpers/fake-clock.ts';
import {
	eventJson,
	eventTransactionJson,
	type Json,
	transactionJson,
	USER_ID,
	undoneJson,
	without,
} from './helpers/fixtures.ts';

const FEED_CLOSED_WARNING =
	'The live feed is off: Discoin sends the events of this bot to the URL set on the Bot owner page, so this client handles no transactions. Remove that URL to use the live feed, or turn off the liveFeed option to hide this warning.';
const PENDING = 'GET /transactions/pending';
const UNDONE = 'GET /transactions/undone';
const OK = json(200, transactionJson);

async function setUp(options: Partial<DiscoinClientOptions> = {}) {
	const api = await FakeApi.start();
	const clock = new FakeClock();
	const bot = new RecordingBot({ baseUrl: api.baseUrl, ...options });
	api.lists([], []);

	return { api, clock, bot };
}

function acceptAnswers(api: FakeApi, ...ids: readonly string[]): void {
	for (const id of ids) {
		api.on(`PATCH /transactions/${id}`, OK);
		api.on(`PUT /transactions/${id}/handled`, noContent);
	}
}

function acceptReports(api: FakeApi, ...ids: readonly number[]): void {
	for (const id of ids) api.on(`POST /events/${id}/result`, noContent);
}

function pendingWith(id: string): Json {
	return { ...transactionJson, id };
}

function undoneWith(id: string, action = 'GiveBack'): Json {
	return { ...undoneJson, id, action };
}

function paidEvent(id: number): Json {
	return { ...eventJson, id, event: EventName.SentCompleted };
}

function reportOf(api: FakeApi, id: number): unknown {
	return api.requests.find(({ url }) => url === `/api/events/${id}/result`)?.body;
}

/** Waits until the bot has dealt with every message sent before. */
async function settle(api: FakeApi, feed: { send(event: Json): void }, id: number): Promise<void> {
	acceptReports(api, id);
	feed.send(paidEvent(id));
	await eventually(() => expect(reportOf(api, id)).toBeDefined());
}

describe('run', () => {
	it('17. completes, refunds, or leaves a pending transaction, as the bot answers', async () => {
		const { api, bot } = await setUp();
		api.lists(['paid', 'refused', 'raised', 'forgotten', 'last'].map(pendingWith), []);
		acceptAnswers(api, 'paid', 'refused', 'raised', 'forgotten', 'last');
		bot.received.mockImplementation(async ({ id }) => {
			if (id === 'raised') throw new Error('the database is down');
			if (id === 'forgotten') return undefined as never;

			return id === 'refused' ? TransactionStatus.Refunded : TransactionStatus.Completed;
		});

		const running = start(bot);
		(await api.nextConnection()).send();
		await eventually(() => expect(api.count(UNDONE)).toBe(1));
		await running.expectStop();

		const answers = api.requests.filter(({ method }) => method === 'PATCH');
		expect(answers.map(({ url, body }) => [url, body])).toEqual([
			['/api/transactions/paid', { status: 'Completed' }],
			['/api/transactions/refused', { status: 'Refunded' }],
			['/api/transactions/last', { status: 'Completed' }],
		]);
		expect(bot.received).toHaveBeenCalledTimes(5);
		expect(bot.received.mock.calls[0]?.[0].payout).toEqual(new Decimal('23.5'));
		expect(bot.log.error).toHaveBeenCalledWith(expect.stringContaining('raised'), expect.any(Error));
		expect(bot.log.error).toHaveBeenCalledWith(expect.stringContaining('undefined for transaction forgotten'));
	});

	it('18. warns and returns when the live feed is closed for the bot', async () => {
		const { api, bot } = await setUp();
		api.lists([transactionJson], [undoneJson]);

		const { ended } = start(bot);
		(await api.nextConnection()).close(4409, 'The live feed is closed.');
		await ended;

		expect(bot.log.warn.mock.calls).toEqual([[FEED_CLOSED_WARNING]]);
		expect(api.requests).toEqual([]);
		expect(bot.received).not.toHaveBeenCalled();
		expect(bot.undone).not.toHaveBeenCalled();
	});

	it('18. raises when the token is refused', async () => {
		const { api, bot } = await setUp();
		api.lists([transactionJson], [undoneJson]);

		const { ended } = start(bot);
		(await api.nextConnection()).close(4401, 'The token is not valid.');

		await expect(ended).rejects.toMatchObject({
			name: 'ApiError',
			status: 401,
			message: 'The token is not valid.',
			field: null,
			maxAmount: null,
			retryAfter: null,
		});
		expect(api.requests).toEqual([]);
		expect(bot.received).not.toHaveBeenCalled();
		expect(bot.undone).not.toHaveBeenCalled();
	});

	it('19. reads both lists again after an event, and not after a message without events', async () => {
		const { api, bot } = await setUp();
		acceptReports(api, 41);

		start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(1));
		feed.send();
		await settle(api, feed, 1);
		expect(api.count(PENDING)).toBe(1);

		feed.send(eventJson);
		await eventually(() => expect(api.count(UNDONE)).toBe(2));

		expect(api.count(PENDING)).toBe(2);
		expect(reportOf(api, 41)).toEqual({ handled: true });
	});

	it('19. reads the lists again 60 seconds after a method that raised', async () => {
		const { api, clock, bot } = await setUp();
		api.lists([transactionJson], []);
		bot.received.mockRejectedValue(new Error('the database is down'));

		start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await settle(api, feed, 3);

		clock.seconds += 59;
		feed.send();
		await settle(api, feed, 1);
		expect(api.count(PENDING)).toBe(1);

		api.lists([], []);
		clock.seconds += 1;
		feed.send();
		await settle(api, feed, 2);
		expect(api.count(PENDING)).toBe(2);
		expect(api.count(UNDONE)).toBe(2);

		clock.seconds += 1000;
		feed.send();
		await settle(api, feed, 4);
		expect(api.count(PENDING)).toBe(2);
	});

	it('19. reads the lists every 60 seconds with a test token', async () => {
		const { api, clock, bot } = await setUp({ token: TEST_TOKEN });

		start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await settle(api, feed, 1);

		for (const pass of [2, 3]) {
			clock.seconds += 60;
			feed.send();
			await settle(api, feed, pass);
			expect(api.count(PENDING)).toBe(pass);
			expect(api.count(UNDONE)).toBe(pass);
		}
	});

	it('20. hands over both actions of a transaction and marks each one', async () => {
		const { api, bot } = await setUp();
		api.lists([], [undoneWith('both', 'GiveBack'), undoneWith('both', 'TakeBack')]);
		acceptAnswers(api, 'both');

		start(bot);
		(await api.nextConnection()).send();
		await eventually(() => expect(api.count('PUT /transactions/both/handled')).toBe(2));

		expect(bot.undone.mock.calls.map(([{ action }]) => action)).toEqual(['GiveBack', 'TakeBack']);
		expect(api.routes.filter((route) => route.startsWith('PUT'))).toEqual([
			'PUT /transactions/both/handled?action=GiveBack',
			'PUT /transactions/both/handled?action=TakeBack',
		]);
	});

	it('20. marks no transaction that raised or can not be read, and goes on', async () => {
		const { api, bot } = await setUp();
		api.lists([], [undoneWith('raised'), without(undoneWith('broken'), 'payout'), undoneWith('last')]);
		acceptAnswers(api, 'raised', 'broken', 'last');
		bot.undone.mockRejectedValueOnce(new Error('the database is down'));

		start(bot);
		(await api.nextConnection()).send();
		await eventually(() => expect(api.count('PUT /transactions/last/handled')).toBe(1));

		expect(api.routes.filter((route) => route.startsWith('PUT'))).toHaveLength(1);
		expect(bot.log.error).toHaveBeenCalledWith(expect.stringContaining('raised'), expect.any(Error));
		expect(bot.log.error).toHaveBeenCalledWith(expect.stringContaining('broken'), expect.any(Error));
	});

	it('20. reads the undone list again after 100 entries that were all marked', async () => {
		const { api, bot } = await setUp();
		const page = Array.from({ length: 100 }, () => undoneWith('many'));
		api.on(UNDONE, json(200, page), json(200, []));
		acceptAnswers(api, 'many');

		start(bot);
		(await api.nextConnection()).send();
		await eventually(() => expect(api.count(UNDONE)).toBe(2));

		expect(api.routes.filter((route) => route.startsWith(UNDONE))).toEqual([
			`${UNDONE}?limit=100`,
			`${UNDONE}?limit=100`,
		]);
		expect(bot.undone).toHaveBeenCalledTimes(100);
	});

	it('21. completes a test event without calling the bot', async () => {
		const { api, bot } = await setUp();
		acceptAnswers(api, transactionJson.id as string);
		acceptReports(api, 41);

		start(bot);
		(await api.nextConnection()).send({ ...eventJson, test: true });
		await eventually(() => expect(reportOf(api, 41)).toEqual({ handled: true }));

		expect(api.count(`PATCH /transactions/${transactionJson.id}`)).toBe(1);
		expect(bot.received).not.toHaveBeenCalled();
		expect(bot.log.info.mock.calls).toEqual([['Answered the test from the Bot owner page.']]);
	});

	it('21. answers no test event with another name', async () => {
		const { api, bot } = await setUp();

		start(bot);
		const feed = await api.nextConnection();
		acceptReports(api, 41);
		feed.send({ ...paidEvent(41), test: true });
		await eventually(() => expect(reportOf(api, 41)).toEqual({ handled: true }));

		expect(bot.paid).not.toHaveBeenCalled();
		expect(api.routes.filter((route) => route.startsWith('PATCH'))).toEqual([]);
	});

	it.each([
		[400, true],
		[404, true],
		[403, false],
	])('21. reports a test event whose transaction answers %i as handled: %s', async (status, handled) => {
		const { api, bot } = await setUp();
		api.on(`PATCH /transactions/${transactionJson.id}`, json(status, { status, message: 'No.', field: null }));
		acceptReports(api, 41);

		start(bot);
		(await api.nextConnection()).send({ ...eventJson, test: true });
		await eventually(() => expect(reportOf(api, 41)).toEqual({ handled }));

		expect(bot.log.info).not.toHaveBeenCalled();
	});

	it('21. tells the bot about a paid transaction, and reports false when that raises', async () => {
		const { api, bot } = await setUp();
		acceptReports(api, 1, 2);
		bot.paid.mockResolvedValueOnce().mockRejectedValueOnce(new Error('Discord is down'));

		start(bot);
		(await api.nextConnection()).send(paidEvent(1), paidEvent(2));
		await eventually(() => expect(reportOf(api, 2)).toEqual({ handled: false }));

		expect(reportOf(api, 1)).toEqual({ handled: true });
		expect(bot.paid.mock.calls[0]?.[0].id).toBe(transactionJson.id);
		expect(bot.log.error).toHaveBeenCalledWith(expect.stringContaining('event 2'), expect.any(Error));
	});

	it('8, 21. reports false for an event that can not be read, if it has an ID', async () => {
		const { api, bot } = await setUp();
		acceptReports(api, 41, 43);

		start(bot);
		const last = { ...eventJson, id: 43, event: 'transaction.paused' };
		(await api.nextConnection()).send(without(eventJson, 'attempt'), { event: 'no ID' }, 'no object', last);
		await eventually(() => expect(reportOf(api, 43)).toEqual({ handled: true }));

		expect(reportOf(api, 41)).toEqual({ handled: false });
		expect(api.routes.filter((route) => route.startsWith('POST'))).toHaveLength(2);
		expect(bot.log.error).toHaveBeenCalledWith(expect.stringContaining('41'), expect.any(Error));
	});

	it('22. stops while it waits for a message, and closes the connection', async () => {
		const { api, clock, bot } = await setUp();

		const running = start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(1));
		await eventually(() => expect(clock.deadlines.length).toBeGreaterThan(1));
		await running.expectStop();

		expect(await feed.closeCode).toBe(1000);
	});

	it('22. stops while it waits to connect again', async () => {
		const { clock, bot } = await setUp({ baseUrl: await refusingUrl() });
		clock.holdsSleeps = true;

		const running = start(bot);
		await eventually(() => expect(clock.sleeps).toEqual([1]));
		await running.expectStop();
	});

	it('22. finishes the transaction it is stopped in, and starts no other', async () => {
		const { api, bot } = await setUp();
		api.lists([pendingWith('first'), pendingWith('second')], [undoneJson]);
		acceptAnswers(api, 'first', 'second');
		const paying = Promise.withResolvers<typeof TransactionStatus.Completed>();
		bot.received.mockReturnValueOnce(paying.promise);

		const running = start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await eventually(() => expect(bot.received).toHaveBeenCalledTimes(1));
		running.stop();
		paying.resolve(TransactionStatus.Completed);
		await running.expectStop();

		expect(api.count('PATCH /transactions/first')).toBe(1);
		expect(bot.received).toHaveBeenCalledTimes(1);
		expect(bot.undone).not.toHaveBeenCalled();
		expect(await feed.closeCode).toBe(1000);
	});

	it('22. does not connect when it was stopped before', async () => {
		const { bot } = await setUp({ baseUrl: await refusingUrl() });

		await expect(bot.run({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('27. raises without a request when a method is not overridden', async () => {
		const { api } = await setUp();
		api.on('GET /currencies', json(200, []));
		const options = { token: TOKEN, baseUrl: api.baseUrl, logger: fakeLogger() };
		class HalfBot extends DiscoinClient {
			override onTransactionReceived = async () => TransactionStatus.Completed;
		}

		for (const client of [new DiscoinClient(options), new HalfBot(options)]) {
			await expect(client.run()).rejects.toThrow(TypeError);
		}

		expect(api.requests).toEqual([]);
		expect(await new DiscoinClient(options).listCurrencies()).toEqual([]);
	});

	it('27. has methods that raise when they are called without an override', async () => {
		const client = new DiscoinClient({ token: TOKEN });

		await expect(client.onTransactionReceived({} as never)).rejects.toThrow(TypeError);
		await expect(client.onTransactionUndone({} as never)).rejects.toThrow(TypeError);
		await expect(client.onTransactionPaid({} as never)).resolves.toBeUndefined();
	});

	it('28. returns at once with liveFeed off', async () => {
		const { api } = await setUp();
		api.on('POST /transactions', json(201, transactionJson));
		const logger = fakeLogger();
		const client = new DiscoinClient({ token: TOKEN, baseUrl: api.baseUrl, logger, liveFeed: false });

		await client.run();

		expect(api.requests).toEqual([]);
		for (const log of Object.values(logger)) expect(log).not.toHaveBeenCalled();

		const amount = new Decimal(250);
		await client.createTransaction({ userId: USER_ID, fromCurrency: 'OAT', toCurrency: 'TKT', amount });
		expect(api.count('POST /transactions')).toBe(1);
	});
});

describe('the connection of run', () => {
	it('29. opens the live feed once and sends nothing while it is quiet', async () => {
		const { api, clock, bot } = await setUp();

		start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(1));
		const sent = api.requests.length;

		for (let message = 0; message < 20; message += 1) {
			clock.seconds += 15;
			feed.send();
		}

		await settle(api, feed, 1);

		expect(api.requests).toHaveLength(sent + 1);
		expect(feed.request.url).toBe(FEED_PATH);
		expect(feed.request.headers.authorization).toBe(`Bearer ${TOKEN}`);
		expect(feed.request.headers['user-agent']).toMatch(/^discoin-javascript\//);
		expect(clock.sleeps).toEqual([]);
	});

	it('30. connects again after a second and reads both lists after the first message', async () => {
		const { api, clock, bot } = await setUp();

		start(bot);
		const first = await api.nextConnection();
		first.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(1));
		first.drop();
		const second = await api.nextConnection();
		expect(api.count(PENDING)).toBe(1);
		second.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(2));

		expect(clock.sleeps).toEqual([1]);
		expect(api.count(PENDING)).toBe(2);
		expect(bot.log.warn).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/^The live feed was interrupted: .+\. Connecting again in 1 seconds$/),
		);
	});

	it('30. waits longer each time no connection can be made', async () => {
		const { clock, bot } = await setUp({ baseUrl: await refusingUrl() });

		const running = start(bot);
		await eventually(() => expect(clock.sleeps.length).toBeGreaterThanOrEqual(7));
		await running.expectStop();

		expect(clock.sleeps.slice(0, 7)).toEqual([1, 2, 4, 8, 16, 30, 30]);
	});

	it('30. connects again after 60 seconds without a message', async () => {
		const { api, clock, bot } = await setUp();

		start(bot);
		const feed = await api.nextConnection();
		await eventually(() => expect(clock.deadlines).toEqual([60]));
		clock.passDeadline();
		await api.nextConnection();

		expect(clock.sleeps).toEqual([1]);
		expect(await feed.closeCode).toBe(1000);
	});

	it('30. waits 60 seconds after a 4429', async () => {
		const { api, clock, bot } = await setUp();

		start(bot);
		(await api.nextConnection()).close(4429, 'Too many requests.');
		await api.nextConnection();

		expect(clock.sleeps).toEqual([60]);
	});

	it('30. starts at 1 second again after a connection that brought a message', async () => {
		const { api, clock, bot } = await setUp();

		start(bot);
		(await api.nextConnection()).close(1011, '');
		(await api.nextConnection()).close(1011, '');
		const third = await api.nextConnection();
		third.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(1));
		third.close(1001, 'going away');
		await api.nextConnection();

		expect(clock.sleeps).toEqual([1, 2, 1]);
		expect(bot.log.warn).toHaveBeenCalledWith(
			'The live feed was interrupted: closed with code 1011. Connecting again in 2 seconds',
		);
	});

	it.each(['no JSON', '[]', '{"events": {}}', Buffer.from('{"events": []}')])(
		'ends the connection after the message %s',
		async (message) => {
			const { api, clock, bot } = await setUp();

			start(bot);
			const feed = await api.nextConnection();
			feed.sendRaw(message);
			feed.send();
			await api.nextConnection();

			expect(clock.sleeps).toEqual([1]);
			expect(api.requests).toEqual([]);
			expect(await feed.closeCode).toBe(1000);
		},
	);

	it('gives up on a connection that takes longer than timeoutSeconds', async () => {
		const mute = createServer();
		await new Promise<void>((resolve) => mute.listen(0, '127.0.0.1', resolve));
		onTestFinished(() => void mute.close());
		const { port } = mute.address() as AddressInfo;
		const { clock, bot } = await setUp({ baseUrl: `http://127.0.0.1:${port}/api`, timeoutSeconds: 0.05 });
		clock.holdsSleeps = true;

		const running = start(bot);
		await eventually(() => expect(clock.sleeps).toEqual([1]));
		await running.expectStop();

		expect(bot.log.warn).toHaveBeenCalledWith(expect.stringContaining('no connection in 0.05 seconds'));
	});

	it('stops while it connects', async () => {
		const mute = createServer();
		await new Promise<void>((resolve) => mute.listen(0, '127.0.0.1', resolve));
		onTestFinished(() => void mute.close());
		const { port } = mute.address() as AddressInfo;
		const { bot } = await setUp({ baseUrl: `http://127.0.0.1:${port}/api` });

		const running = start(bot);
		await new Promise((resolve) => mute.once('connection', resolve));

		await running.expectStop();
	});
});

describe('failures while run answers', () => {
	it.each([302, 401, 403])('ends when a list answers %i', async (status) => {
		const { api, bot } = await setUp();
		api.on(PENDING, json(status, { status, message: 'No.', field: null }));

		const { ended } = start(bot);
		const feed = await api.nextConnection();
		feed.send();

		await expect(ended).rejects.toMatchObject({ name: 'ApiError', status });
		expect(await feed.closeCode).toBe(1000);
	});

	it.each([
		['a 500', json(500, {})],
		['a 429', json(429, {})],
		['a lost connection', hangUp],
		['no list', json(200, {})],
	])('goes on after %s for a list, and reads it again after 60 seconds', async (_name, answer) => {
		const { api, clock, bot } = await setUp({ maxRetries: 0 });
		api.on(PENDING, answer, json(200, []));
		api.on(UNDONE, answer, json(200, []));

		start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await eventually(() => expect(bot.log.error).toHaveBeenCalledTimes(2));
		clock.seconds += 60;
		feed.send();
		await eventually(() => expect(api.count(UNDONE)).toBe(2));

		expect(api.count(PENDING)).toBe(2);
	});

	it('takes a 400 on completing as done', async () => {
		const { api, clock, bot } = await setUp();
		api.lists([transactionJson], []);
		api.on(`PATCH /transactions/${transactionJson.id}`, json(400, { status: 400, message: 'Not Pending.' }));

		start(bot);
		const feed = await api.nextConnection();
		feed.send();
		await settle(api, feed, 2);
		clock.seconds += 1000;
		feed.send();
		await settle(api, feed, 1);

		expect(api.count(PENDING)).toBe(1);
		expect(bot.log.warn).not.toHaveBeenCalled();
	});

	it('ends on an error that does not come from the API', async () => {
		const { api, bot } = await setUp();
		api.lists([pendingWith('')], []);

		const { ended } = start(bot);
		(await api.nextConnection()).send();

		await expect(ended).rejects.toThrow(TypeError);
	});

	it('warns and tries again when an answer, a mark or a report does not arrive', async () => {
		const { api, clock, bot } = await setUp();
		const denied = json(403, { status: 403, message: 'No.', field: null });
		api.lists([without(pendingWith('broken'), 'amount'), pendingWith('answer')], [undoneWith('mark')]);
		api.on('PATCH /transactions/answer', denied);
		api.on('PUT /transactions/mark/handled', denied);
		api.on('POST /events/7/result', denied);

		start(bot);
		const feed = await api.nextConnection();
		feed.send({ ...eventJson, id: 7, event: EventName.SentRefunded, transaction: eventTransactionJson });
		await eventually(() => expect(bot.log.warn).toHaveBeenCalledTimes(3));
		clock.seconds += 60;
		feed.send();
		await eventually(() => expect(api.count(PENDING)).toBe(2));

		expect(bot.log.warn.mock.calls.slice(0, 3).map(([line]) => line)).toEqual([
			'Reporting event 7 failed: No. (status 403)',
			'Answering transaction answer failed: No. (status 403)',
			'Marking transaction mark handled failed: No. (status 403)',
		]);
	});
});
