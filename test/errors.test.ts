import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { neverConnected } from '../src/connection-failure.ts';
import {
	ApiError,
	Decimal,
	DiscoinClient,
	type DiscoinClientOptions,
	DiscoinError,
	NetworkError,
	OutcomeUnknownError,
} from '../src/index.ts';
import { fakeLogger, TOKEN } from './helpers/bot.ts';
import { type Answer, breakOff, FakeApi, hangUp, json, neverAnswer, refusingUrl, text } from './helpers/fake-api.ts';
import { FakeClock } from './helpers/fake-clock.ts';
import { oatJson, tktJson, transactionJson, USER_ID } from './helpers/fixtures.ts';

const NEW_TRANSACTION = { userId: USER_ID, fromCurrency: 'OAT', toCurrency: 'TKT', amount: new Decimal(250) };
const SHORT_TIMEOUT_SECONDS = 0.4;

async function setUp(options: Partial<DiscoinClientOptions> = {}) {
	const api = await FakeApi.start();
	const clock = new FakeClock();
	const logger = fakeLogger();
	const client = new DiscoinClient({ token: TOKEN, baseUrl: api.baseUrl, logger, ...options });

	return { api, client, clock, logger };
}

function failure(call: Promise<unknown>): Promise<unknown> {
	return call.then(
		() => undefined,
		(error: unknown) => error,
	);
}

describe('errors and retries', () => {
	it('10. gives all fields of a daily cap, after one request', async () => {
		const { api, client } = await setUp();
		const message = "This would take the user past TKT's daily cap. They can send at most 191.02 OAT right now.";
		api.on('POST /transactions', json(400, { status: 400, message, field: 'amount', maxAmount: 191.02 }));

		const error = await failure(client.createTransaction(NEW_TRANSACTION));

		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ status: 400, message, field: 'amount', retryAfter: null });
		expect((error as ApiError).maxAmount).toEqual(new Decimal('191.02'));
		expect(String(error)).toBe(`${message} (status 400, field amount)`);
		expect(api.count('POST /transactions')).toBe(1);
	});

	it('11. sends a request again after a 502, 5 times', async () => {
		const { api, client, clock, logger } = await setUp();
		api.on('GET /currencies', text(502, '<html>Bad gateway</html>'));

		const error = await failure(client.listCurrencies());

		expect(error).toMatchObject({ name: 'ApiError', status: 502, message: 'HTTP 502', field: null, maxAmount: null });
		expect(api.requests).toHaveLength(6);
		expect(clock.sleeps).toEqual([1, 2, 4, 8, 16]);
		expect(logger.warn).toHaveBeenNthCalledWith(
			2,
			'GET /currencies failed: HTTP 502 (status 502). Retrying in 2 seconds',
		);
	});

	it.each<[string, Answer]>([
		['is cut off', breakOff(404)],
		['has a number as field', json(404, { message: 'No.', field: 1 })],
		['has a string as maxAmount', json(404, { message: 'No.', field: null, maxAmount: '1' })],
	])('11. gives the message HTTP 404 when the body %s', async (_name, answer) => {
		const { api, client } = await setUp();
		api.on('GET /currencies', answer);

		expect(await failure(client.listCurrencies())).toMatchObject({ status: 404, message: 'HTTP 404', field: null });
	});

	it('12. waits as long as a 429 says', async () => {
		const { api, client, clock } = await setUp();
		const tooMany = json(429, { status: 429, message: 'Too many requests.', field: null }, { 'Retry-After': '60' });
		api.on('GET /currencies', tooMany, json(200, [oatJson]));

		expect(await client.listCurrencies()).toHaveLength(1);
		expect(clock.sleeps).toEqual([60]);
	});

	it('12. ignores a Retry-After after a 503, and one that is not a whole number', async () => {
		const { api, client, clock } = await setUp({ maxRetries: 2 });
		api.on(
			'GET /currencies',
			json(503, {}, { 'Retry-After': '60' }),
			json(429, {}, { 'Retry-After': 'Fri, 20 Nov 2026 14:02:11 GMT' }),
		);

		expect(await failure(client.listCurrencies())).toMatchObject({ status: 429, retryAfter: null });
		expect(clock.sleeps).toEqual([1, 2]);
	});

	it('13. does not know the outcome of a createTransaction that answers 500', async () => {
		const { api, client, clock } = await setUp();
		api.on('POST /transactions', json(500, { status: 500, message: 'Oops.', field: null }));

		const error = await failure(client.createTransaction(NEW_TRANSACTION));

		expect(error).toBeInstanceOf(OutcomeUnknownError);
		expect(error).toBeInstanceOf(DiscoinError);
		expect(error).not.toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ cause: { name: 'ApiError', status: 500 } });
		expect(api.count('POST /transactions')).toBe(1);
		expect(clock.sleeps).toEqual([]);
	});

	it.each<[string, Answer, string]>([
		['whose connection is closed', hangUp, 'NetworkError'],
		['that times out', neverAnswer, 'NetworkError'],
		['whose 201 breaks off', breakOff(201), 'NetworkError'],
		['whose 201 can not be read', json(201, {}), 'InvalidDataError'],
	])('14. does not know the outcome of a createTransaction %s', async (_name, answer, cause) => {
		const { api, client } = await setUp({ timeoutSeconds: SHORT_TIMEOUT_SECONDS });
		api.on('POST /transactions', answer);

		const error = await failure(client.createTransaction(NEW_TRANSACTION));

		expect(error).toBeInstanceOf(OutcomeUnknownError);
		expect(error).toMatchObject({ cause: { name: cause } });
		expect(api.count('POST /transactions')).toBe(1);
	});

	it('15. raises NetworkError when nothing listens', async () => {
		const { client, clock } = await setUp({ baseUrl: await refusingUrl() });

		const error = await failure(client.createTransaction(NEW_TRANSACTION));

		expect(error).toBeInstanceOf(NetworkError);
		expect(error).toMatchObject({ message: 'Discoin gave no answer: ECONNREFUSED', cause: expect.any(TypeError) });
		expect(clock.sleeps).toEqual([1, 2, 4, 8, 16]);
	});

	it('15. raises NetworkError when the server is gone after the lookups', async () => {
		const { api, client, clock } = await setUp();
		const lastConnection = { Connection: 'close' };
		api.on('GET /currencies/OAT', json(200, oatJson, lastConnection));
		api.on('GET /currencies/TKT', (response) => {
			api.stopListening();
			json(200, tktJson, lastConnection)(response);
		});

		const error = await failure(client.createTransaction(NEW_TRANSACTION));

		expect(error).toBeInstanceOf(NetworkError);
		expect(api.routes).toEqual(['GET /currencies/OAT', 'GET /currencies/TKT']);
		expect(clock.sleeps).toEqual([1, 2, 4, 8, 16]);
	});

	it('16. sends createTransaction again after a 429', async () => {
		const { api, client, clock } = await setUp();
		const tooMany = json(429, { status: 429, message: 'Too many requests.', field: null });
		api.on('POST /transactions', tooMany, json(201, transactionJson));

		expect((await client.createTransaction(NEW_TRANSACTION)).payout).toEqual(new Decimal('23.5'));
		expect(clock.sleeps).toEqual([1]);
	});

	it('raises at once with maxRetries 0', async () => {
		const { api, client } = await setUp({ maxRetries: 0 });
		api.on('GET /currencies', hangUp);

		expect(await failure(client.listCurrencies())).toBeInstanceOf(NetworkError);
		expect(api.requests).toHaveLength(1);
	});
});

describe('cancelling', () => {
	it('raises the reason of the signal while a request is on its way', async () => {
		const { api, client } = await setUp();
		const controller = new AbortController();
		const reason = new Error('never mind');
		api.on('POST /transactions', () => controller.abort(reason));

		expect(await failure(client.createTransaction(NEW_TRANSACTION, { signal: controller.signal }))).toBe(reason);
	});

	it('raises the reason of the signal during a wait between retries', async () => {
		const { api, client, clock } = await setUp();
		const controller = new AbortController();
		const reason = new Error('never mind');
		clock.holdsSleeps = true;
		api.on('GET /currencies', hangUp);

		const listing = failure(client.listCurrencies({ signal: controller.signal }));
		await expect.poll(() => clock.sleeps).toEqual([1]);
		controller.abort(reason);

		expect(await listing).toBe(reason);
		expect(api.requests).toHaveLength(1);
	});

	it('sends nothing with a signal that was aborted before', async () => {
		const { api, client } = await setUp();

		expect(await failure(client.listCurrencies({ signal: AbortSignal.abort() }))).toMatchObject({ name: 'AbortError' });
		expect(api.requests).toEqual([]);
	});
});

describe('neverConnected', () => {
	function withCode(code: string): Error {
		return Object.assign(new Error(code), { code });
	}

	it('is true when TLS failed', async () => {
		const server = createServer();
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;

		const error = await failure(fetch(`https://127.0.0.1:${port}/`));
		server.close();

		expect(neverConnected(error)).toBe(true);
	});

	it.each([
		['every address refused', [withCode('ECONNREFUSED'), withCode('ENETUNREACH')], true],
		['one address timed out', [withCode('ECONNREFUSED'), withCode('ETIMEDOUT')], false],
	])('looks at all addresses: %s', (_name, errors, expected) => {
		expect(neverConnected(new TypeError('fetch failed', { cause: new AggregateError(errors) }))).toBe(expected);
	});

	it.each([withCode('ETIMEDOUT'), withCode('UND_ERR_CONNECT_TIMEOUT'), withCode('ECONNRESET'), new Error('?'), 'text'])(
		'is false when it is not certain: %s',
		(cause) => {
			expect(neverConnected(new TypeError('fetch failed', { cause }))).toBe(false);
		},
	);
});
