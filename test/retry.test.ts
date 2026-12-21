import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BadRequest,
	InternalServerError,
	NetworkError,
	RateLimited,
	WebTimeoutError,
	isRetryable,
	neverReachedApi,
} from '../src/index.ts';
import { DEFAULT_RETRIES, backoffDelays, sleep, withBackoff } from '../src/retry.ts';
import { apiError, createClient, fetchFailed, hang, json, runUntil, useFakeTimers } from './helpers/fake-api.ts';
import { ABC_ID, XYZ_ID, transactionData } from './helpers/fixtures.ts';

const errorData = { apiMessage: null, field: null, method: 'GET', url: 'https://discoin.test/api/x' } as const;
const serverError = new InternalServerError({ ...errorData, status: 500 });
const rateLimited = (retryAfter: number | null): RateLimited => new RateLimited({ ...errorData, status: 429, retryAfter });
const badRequest = new BadRequest({ ...errorData, status: 400 });

beforeEach(() => {
	useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

/**
 * Run `withBackoff` on attempts that fail with `failures` in order, then succeed, and return when each attempt started.
 */
async function attemptTimes(
	failures: readonly unknown[],
	options: Partial<Parameters<typeof withBackoff>[1]> = {},
): Promise<{ result: unknown; times: number[] }> {
	const start = Date.now();
	const times: number[] = [];
	let settled = false;
	let result: unknown;

	withBackoff(
		async () => {
			times.push((Date.now() - start) / 1000);
			const failure = failures[times.length - 1];
			if (failure !== undefined) {
				throw failure;
			}

			return 'done';
		},
		{ retries: DEFAULT_RETRIES, ...options },
	).then(
		(value) => {
			result = value;
			settled = true;
		},
		(error: unknown) => {
			result = error;
			settled = true;
		},
	);
	await runUntil(() => settled);

	return { result, times };
}

describe('backoffDelays', () => {
	it('doubles from 1 second up to 128 and stays there', () => {
		const delays = backoffDelays();

		expect(Array.from({ length: 11 }, () => delays.next().value)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 128, 128, 128]);
	});

	it('makes 8 retries the default, the retry after the first 128 second wait', () => {
		expect(DEFAULT_RETRIES).toBe(8);
	});
});

describe('isRetryable', () => {
	it.each([
		['a 5**', serverError, true],
		['a 429', rateLimited(null), true],
		['a timeout', new WebTimeoutError(), true],
		['a network error', new NetworkError({ cause: new Error('x') }), true],
		['another 4**', badRequest, false],
		['a TypeError', new TypeError('parse'), false],
		['a value that is not an error', 'x', false],
	])('is %j for %s', (_case, error, expected) => {
		expect(isRetryable(error)).toBe(expected);
	});
});

describe('neverReachedApi', () => {
	const connectTimeout = new TypeError('fetch failed', {
		cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
	});
	const allRefused = new TypeError('fetch failed', {
		cause: new AggregateError([
			Object.assign(new Error('connect ECONNREFUSED ::1:443'), { code: 'ECONNREFUSED' }),
			Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }),
		]),
	});
	const oneReset = new TypeError('fetch failed', {
		cause: new AggregateError([
			Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
			Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
		]),
	});
	const loop: Error & { cause?: unknown } = new Error('loop');
	loop.cause = loop;

	it.each([
		['a refused connection', new NetworkError({ cause: fetchFailed('ECONNREFUSED') }), true],
		['an unknown host', new NetworkError({ cause: fetchFailed('ENOTFOUND') }), true],
		['a DNS lookup that failed for now', new NetworkError({ cause: fetchFailed('EAI_AGAIN') }), true],
		['an unreachable host', new NetworkError({ cause: fetchFailed('EHOSTUNREACH') }), true],
		['an unreachable network', new NetworkError({ cause: fetchFailed('ENETUNREACH') }), true],
		['an address that is not available', new NetworkError({ cause: fetchFailed('EADDRNOTAVAIL') }), true],
		['every address of a host refused', new NetworkError({ cause: allRefused }), true],
		['a timeout while connecting', new WebTimeoutError({ cause: connectTimeout }), true],
		['a reset connection', new NetworkError({ cause: fetchFailed('ECONNRESET') }), false],
		['a closed socket', new NetworkError({ cause: fetchFailed('UND_ERR_SOCKET') }), false],
		['one address of a host reset', new NetworkError({ cause: oneReset }), false],
		['a network error without a code', new NetworkError({ cause: new Error('x') }), false],
		['a cause chain that loops', new NetworkError({ cause: loop }), false],
		['an empty AggregateError', new NetworkError({ cause: new AggregateError([]) }), false],
		['a timeout after the request was sent', new WebTimeoutError({ cause: new DOMException('t', 'TimeoutError') }), false],
		['a refused connection as a timeout', new WebTimeoutError({ cause: fetchFailed('ECONNREFUSED') }), false],
		['a 5**', serverError, false],
		['a 429', rateLimited(1), false],
		['a raw fetch error', fetchFailed('ECONNREFUSED'), false],
	])('is %j for %s', (_case, error, expected) => {
		expect(neverReachedApi(error)).toBe(expected);
	});
});

describe('withBackoff', () => {
	it('returns at once when the first attempt succeeds', async () => {
		const { result, times } = await attemptTimes([]);

		expect(result).toBe('done');
		expect(times).toEqual([0]);
	});

	it('waits 1, 2, 4, ... 128 seconds, then throws the last error after 8 retries', async () => {
		const errors = Array.from({ length: 9 }, (_, index) => new InternalServerError({ ...errorData, status: 500 + index }));
		const { result, times } = await attemptTimes(errors);

		expect(result).toBe(errors[8]);
		expect(times).toEqual([0, 1, 3, 7, 15, 31, 63, 127, 255]);
	});

	it('succeeds on the last retry', async () => {
		const { result, times } = await attemptTimes(Array.from({ length: 8 }, () => serverError));

		expect(result).toBe('done');
		expect(times).toHaveLength(9);
	});

	it('retries every retryable error the same way', async () => {
		const failures = [serverError, rateLimited(null), new WebTimeoutError(), new NetworkError({ cause: 'x' })];
		const { result, times } = await attemptTimes(failures);

		expect(result).toBe('done');
		expect(times).toEqual([0, 1, 3, 7, 15]);
	});

	it('waits the Retry-After of a 429 instead, without moving the backoff on', async () => {
		const { result, times } = await attemptTimes([serverError, rateLimited(30), serverError, rateLimited(0), serverError]);

		expect(result).toBe('done');
		// 1 s, then 30 s for the 429, then 2 s, then 0 s, then 4 s
		expect(times).toEqual([0, 1, 31, 33, 33, 37]);
	});

	it('counts a 429 as a retry', async () => {
		const { result, times } = await attemptTimes([rateLimited(5), rateLimited(5), rateLimited(5)], { retries: 2 });

		expect(result).toBeInstanceOf(RateLimited);
		expect(times).toEqual([0, 5, 10]);
	});

	it('throws an error that is not retried at once', async () => {
		const { result, times } = await attemptTimes([serverError, badRequest]);

		expect(result).toBe(badRequest);
		expect(times).toEqual([0, 1]);
	});

	it('never retries with 0 retries', async () => {
		const { result, times } = await attemptTimes([serverError], { retries: 0 });

		expect(result).toBe(serverError);
		expect(times).toEqual([0]);
	});

	it('retries until it succeeds with Infinity retries, staying at 128 seconds', async () => {
		const { result, times } = await attemptTimes(
			Array.from({ length: 50 }, () => serverError),
			{ retries: Number.POSITIVE_INFINITY },
		);

		expect(result).toBe('done');
		expect(times).toHaveLength(51);
		expect(times.at(-1)! - times.at(-2)!).toBe(128);
	});

	it('asks shouldRetry about each error', async () => {
		const shouldRetry = vi.fn((error: unknown) => error === badRequest);
		const { result, times } = await attemptTimes([badRequest, serverError], { shouldRetry });

		expect(result).toBe(serverError);
		expect(times).toEqual([0, 1]);
		expect(shouldRetry.mock.calls).toEqual([[badRequest], [serverError]]);
	});

	it('tells onRetry the wait and the error before each wait', async () => {
		const onRetry = vi.fn();
		await attemptTimes([serverError, rateLimited(9)], { onRetry });

		expect(onRetry.mock.calls).toEqual([
			[1, serverError],
			[9, rateLimited(9)],
		]);
	});

	it('stops waiting when its signal aborts, and does not retry after that', async () => {
		const controller = new AbortController();
		const send = vi.fn(() => Promise.reject(serverError));
		const result = withBackoff(send, { retries: 8, signal: controller.signal }).catch((error: unknown) => error);

		await vi.advanceTimersByTimeAsync(1000);
		controller.abort(new Error('stopped'));

		await expect(result).resolves.toMatchObject({ message: 'stopped' });
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('throws the error of an attempt that failed because of the abort', async () => {
		const controller = new AbortController();
		const result = withBackoff(
			async () => {
				controller.abort();
				throw serverError;
			},
			{ retries: 8, signal: controller.signal },
		);

		await expect(result).rejects.toBe(serverError);
	});
});

describe('sleep', () => {
	it('waits the milliseconds given', async () => {
		let done = false;
		void sleep(1000).then(() => {
			done = true;
		});

		await vi.advanceTimersByTimeAsync(999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);
	});

	it('rejects at once with an aborted signal', async () => {
		await expect(sleep(1000, AbortSignal.abort(new Error('early')))).rejects.toThrow('early');
	});

	it('clears its timer when it is aborted', async () => {
		const controller = new AbortController();
		const slept = sleep(1000, controller.signal);

		controller.abort(new Error('late'));

		await expect(slept).rejects.toThrow('late');
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('retries of the client', () => {
	it('retries every request and warns before each retry', async () => {
		const { client, api } = createClient();
		const warn = vi.fn();
		client.on('warn', warn);
		api.on('GET', '/currencies', apiError(503, 'Down'), apiError(429, null, null, { 'Retry-After': '3' }), json([]));

		const fetched = client.currencies.fetch();
		await runUntil(() => api.requests.length === 3);

		await expect(fetched).resolves.toHaveProperty('size', 0);
		expect(warn.mock.calls).toEqual([
			[
				'A Discoin API request failed, retrying in 1 seconds: InternalServerError: The Discoin API returned the status code 503: Down',
			],
			['A Discoin API request failed, retrying in 3 seconds: RateLimited: The Discoin API returned the status code 429'],
		]);
		expect(api.requests.map((request) => request.at - api.requests[0]!.at)).toEqual([0, 1000, 4000]);
	});

	it('uses the retries of the client', async () => {
		const { client, api } = createClient({ rest: { retries: 1 } });
		client.on('warn', () => {});
		api.always('GET', '/currencies', apiError(500));

		const fetched = client.currencies.fetch().catch((error: unknown) => error);
		await runUntil(() => api.requests.length === 2);

		await expect(fetched).resolves.toBeInstanceOf(InternalServerError);
	});

	describe('of transactions.create', () => {
		function routeLookups(api: ReturnType<typeof createClient>['api']): void {
			api.always('GET', '/currencies/ABC', json({ id: ABC_ID }));
			api.always('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		}

		it.each([
			['a 5**', apiError(500)],
			['a 429', apiError(429, null, null, { 'Retry-After': '1' })],
			['a reset connection', fetchFailed('ECONNRESET')],
			['a timeout after the request was sent', hang()],
		])('does not retry %s, since the API may have created the transaction', async (_case, reply) => {
			// The timeout of an attempt runs on real timers
			const { client, api } = createClient({ rest: { timeout: 20 } });
			routeLookups(api);
			api.on('POST', '/transactions', reply);

			await expect(client.transactions.create({ to: 'xyz', amount: 10, user: '1' })).rejects.toBeInstanceOf(Error);
			expect(api.requestsTo('POST', '/transactions')).toHaveLength(1);
		});

		it.each([
			['a refused connection', fetchFailed('ECONNREFUSED')],
			['an unknown host', fetchFailed('ENOTFOUND')],
			['a timeout while connecting', fetchFailed('UND_ERR_CONNECT_TIMEOUT')],
		])('retries %s, which never reached the API', async (_case, failure) => {
			const { client, api } = createClient();
			client.on('warn', () => {});
			routeLookups(api);
			api.on('POST', '/transactions', failure, failure, json(transactionData()));

			const created = client.transactions.create({ to: 'xyz', amount: 10, user: '1' });
			await runUntil(() => api.requestsTo('POST', '/transactions').length === 3);

			await expect(created).resolves.toHaveProperty('id');
		});

		it('throws the connection failure after the last retry', async () => {
			const { client, api } = createClient({ rest: { retries: 2 } });
			client.on('warn', () => {});
			routeLookups(api);
			api.always('POST', '/transactions', fetchFailed('ECONNREFUSED'));

			const created = client.transactions.create({ to: 'xyz', amount: 10, user: '1' }).catch((error: unknown) => error);
			await runUntil(() => api.requestsTo('POST', '/transactions').length === 3);

			await expect(created).resolves.toBeInstanceOf(NetworkError);
		});

		it('retries the currency lookups like any other request', async () => {
			const { client, api } = createClient();
			client.on('warn', () => {});
			api.on('GET', '/currencies/ABC', apiError(500), json({ id: ABC_ID }));
			api.on('GET', '/currencies/XYZ', apiError(502), json({ id: XYZ_ID }));
			api.on('POST', '/transactions', json(transactionData()));

			const created = client.transactions.create({ to: 'xyz', amount: 10, user: '1' });
			await runUntil(() => api.requestsTo('POST', '/transactions').length === 1);

			await expect(created).resolves.toHaveProperty('id');
			expect(api.calls).toEqual([
				'GET /currencies/ABC',
				'GET /currencies/ABC',
				'GET /currencies/XYZ',
				'GET /currencies/XYZ',
				'POST /transactions',
			]);
		});
	});
});
