import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BadRequest,
	DefaultRestOptions,
	InternalServerError,
	NetworkError,
	REST,
	RateLimited,
	WebTimeoutError,
	version,
} from '../src/index.ts';
import { buildQuery } from '../src/rest.ts';
import { API, FakeApi, TOKEN, apiError, empty, fetchFailed, hang, json, useFakeTimers } from './helpers/fake-api.ts';

function createRest(api: FakeApi, options: Partial<ConstructorParameters<typeof REST>[1]> = {}): REST {
	// No retries, so each test sees one attempt
	return new REST(TOKEN, { api: API, makeRequest: api.makeRequest, retries: 0, ...options });
}

describe('REST options', () => {
	it('defaults to the Discoin API, a 15 second timeout and 8 retries', () => {
		const rest = new REST(TOKEN);

		expect(rest.options).toMatchObject({ api: 'https://discoin.dev/api', timeout: 15_000, retries: 8 });
		expect(DefaultRestOptions.retries).toBe(8);
		expect(Object.isFrozen(rest.options)).toBe(true);
	});

	it('keeps the defaults for options given as undefined, and strips trailing slashes of the API', () => {
		const rest = new REST(TOKEN, { api: 'https://example.test/api//', timeout: undefined } as never);

		expect(rest.options.api).toBe('https://example.test/api');
		expect(rest.options.timeout).toBe(15_000);
	});

	it('accepts Infinity retries', () => {
		expect(new REST(TOKEN, { retries: Number.POSITIVE_INFINITY }).options.retries).toBe(Number.POSITIVE_INFINITY);
	});

	it.each([[-1], [1.5], [Number.NaN], [Number.NEGATIVE_INFINITY]])('rejects %d retries', (retries) => {
		expect(() => new REST(TOKEN, { retries })).toThrow(RangeError);
	});

	it.each([[0], [-5], [1.5], [Number.POSITIVE_INFINITY]])('rejects a timeout of %d', (timeout) => {
		expect(() => new REST(TOKEN, { timeout })).toThrow(RangeError);
	});

	it('retries without telling anyone when it was made without onRetry', async () => {
		useFakeTimers();
		const api = new FakeApi();
		api.on('GET', '/currencies', apiError(500), json([]));
		const request = createRest(api, { retries: 1 }).request('GET', '/currencies');

		await vi.advanceTimersByTimeAsync(1000);

		await expect(request).resolves.toBe('[]');
		vi.useRealTimers();
	});

	it('calls the global fetch by default', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ ok: true }));

		await expect(new REST(TOKEN).requestJSON('GET', '/currencies')).resolves.toEqual({ ok: true });
		expect(fetch).toHaveBeenCalledWith('https://discoin.dev/api/currencies', expect.objectContaining({ method: 'GET' }));
	});
});

describe('requests', () => {
	let api: FakeApi;

	beforeEach(() => {
		api = new FakeApi();
	});

	it('sends the token only with auth, and a user agent always', async () => {
		api.on('GET', '/private', json([])).on('GET', '/public', json([]));
		const rest = createRest(api);

		await rest.request('GET', '/private', { auth: true });
		await rest.request('GET', '/public');

		const [privateRequest, publicRequest] = api.requests;
		expect(privateRequest?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
		expect(publicRequest?.headers.has('Authorization')).toBe(false);
		expect(publicRequest?.headers.get('User-Agent')).toBe(`discoin.js/${version}`);
	});

	it('sends a JSON body with its content type, and none without one', async () => {
		api.on('POST', '/things', json({})).on('GET', '/things', json({}));
		const rest = createRest(api);

		await rest.request('POST', '/things', { body: { id: 5, name: 'x' } });
		await rest.request('GET', '/things');

		expect(api.requests[0]?.body).toEqual({ id: 5, name: 'x' });
		expect(api.requests[0]?.headers.get('Content-Type')).toBe('application/json');
		expect(api.requests[1]?.body).toBeNull();
		expect(api.requests[1]?.headers.has('Content-Type')).toBe(false);
	});

	it('sends the query in order, without null and undefined', async () => {
		api.on('GET', '/quote', json({}));

		await createRest(api).request('GET', '/quote', {
			query: { fromCurrencyId: 'a b', skipped: null, toCurrencyId: 'c&d', missing: undefined, amount: 10.5 },
		});

		expect(api.requests[0]?.url).toBe(`${API}/quote?fromCurrencyId=a+b&toCurrencyId=c%26d&amount=10.5`);
	});

	it('returns the body as text, and parsed as JSON', async () => {
		api.on('PUT', '/handled', empty()).on('GET', '/json', json({ a: [1] }));
		const rest = createRest(api);

		await expect(rest.request('PUT', '/handled')).resolves.toBe('');
		await expect(rest.requestJSON('GET', '/json')).resolves.toEqual({ a: [1] });
	});

	it('throws a TypeError for a body that is not JSON', async () => {
		api.on('GET', '/html', new Response('<html>', { status: 200 }));

		const error = await createRest(api).requestJSON('GET', '/html').catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(TypeError);
		expect(error).toHaveProperty('message', 'The Discoin API sent a body that is not JSON for GET /html');
		expect((error as Error).cause).toBeInstanceOf(SyntaxError);
	});
});

describe('error responses', () => {
	let api: FakeApi;

	beforeEach(() => {
		api = new FakeApi();
	});

	async function failure(response: Response, method: 'GET' | 'POST' = 'GET'): Promise<unknown> {
		api.on(method, '/route', response);

		return await createRest(api).request(method, '/route').catch((error: unknown) => error);
	}

	it.each([[500], [502], [503], [599]])('throws an InternalServerError for a %i', async (status) => {
		const error = await failure(apiError(status, 'Down', null));

		expect(error).toBeInstanceOf(InternalServerError);
		expect(error).toMatchObject({ status, apiMessage: 'Down', field: null, method: 'GET', url: `${API}/route` });
	});

	it.each([[400], [401], [403], [404], [409], [422]])('throws a BadRequest for a %i', async (status) => {
		const error = await failure(apiError(status, 'Nope', 'id'), 'POST');

		expect(error).toBeInstanceOf(BadRequest);
		expect(error).not.toBeInstanceOf(RateLimited);
		expect(error).toMatchObject({ status, apiMessage: 'Nope', field: 'id', method: 'POST' });
	});

	it.each([
		['5', 5],
		['0', 0],
		['120', 120],
		['1.5', null],
		['-1', null],
		['Wed, 21 Oct 2015 07:28:00 GMT', null],
		[undefined, null],
	])('throws a RateLimited for a 429 with Retry-After %j, as %j seconds', async (header, retryAfter) => {
		const headers: Record<string, string> = header === undefined ? {} : { 'Retry-After': header };
		const error = await failure(apiError(429, 'Slow down', null, headers));

		expect(error).toBeInstanceOf(RateLimited);
		expect(error).toMatchObject({ status: 429, retryAfter, apiMessage: 'Slow down' });
	});

	it('takes the status of the error body over the HTTP status, like discoin.py', async () => {
		const error = await failure(json({ status: 418, message: 'Teapot', field: null }, 400));

		expect(error).toBeInstanceOf(BadRequest);
		expect(error).toMatchObject({ status: 418, apiMessage: 'Teapot' });
	});

	it.each([
		['a body that is not JSON', new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'text/html' } })],
		['an empty body without a content type', new Response(null, { status: 502 })],
		['a JSON content type with a broken body', new Response('{', { status: 502, headers: { 'Content-Type': 'application/json' } })],
		['a JSON body that is not an object', json(['x'], 502)],
		['a JSON body that is null', json(null, 502)],
	])('falls back to the HTTP status for %s', async (_case, response) => {
		const error = await failure(response);

		expect(error).toBeInstanceOf(InternalServerError);
		expect(error).toMatchObject({ status: 502, apiMessage: null, field: null });
	});

	it('reads a partial error body leniently', async () => {
		const error = await failure(json({ message: 42, field: ['a', 'b'], status: 'x' }, 400));

		expect(error).toMatchObject({ status: 400, apiMessage: '42', field: '["a","b"]' });
	});

	it('accepts a JSON content type in any case', async () => {
		const error = await failure(
			new Response(JSON.stringify({ status: 400, message: 'm', field: null }), {
				status: 400,
				headers: { 'Content-Type': ' Application/JSON ; charset=UTF-8' },
			}),
		);

		expect(error).toMatchObject({ apiMessage: 'm' });
	});
});

describe('failed requests', () => {
	let api: FakeApi;

	beforeEach(() => {
		api = new FakeApi();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('throws a WebTimeoutError when an attempt times out', async () => {
		api.on('GET', '/slow', hang());

		const error = await createRest(api, { timeout: 20 }).request('GET', '/slow').catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(WebTimeoutError);
		expect((error as Error).cause).toBeInstanceOf(DOMException);
		expect((error as Error).cause).toHaveProperty('name', 'TimeoutError');
	});

	it('throws a WebTimeoutError for a timeout of undici while connecting', async () => {
		const cause = new TypeError('fetch failed', {
			cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
		});
		api.on('GET', '/route', cause);

		const error = await createRest(api).request('GET', '/route').catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(WebTimeoutError);
		expect((error as Error).cause).toBe(cause);
	});

	it.each([
		['a refused connection', fetchFailed('ECONNREFUSED')],
		['a reset connection', fetchFailed('ECONNRESET')],
		['an error of a custom makeRequest', new Error('proxy down')],
	])('throws a NetworkError for %s', async (_case, cause) => {
		api.on('GET', '/route', cause);

		const error = await createRest(api).request('GET', '/route').catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(NetworkError);
		expect((error as Error).cause).toBe(cause);
	});

	it('reads the body inside the attempt, so a failure while reading it is a NetworkError', async () => {
		const body = new ReadableStream({
			start(controller) {
				controller.error(new Error('connection lost'));
			},
		});
		api.on('GET', '/route', new Response(body, { status: 200 }));

		await expect(createRest(api).request('GET', '/route')).rejects.toBeInstanceOf(NetworkError);
	});

	it('passes the abort of its own signal through, without wrapping it', async () => {
		api.on('GET', '/slow', hang());
		const controller = new AbortController();
		const request = createRest(api).request('GET', '/slow', { signal: controller.signal });

		controller.abort(new Error('stopped'));

		await expect(request).rejects.toThrow('stopped');
	});

	it('does not send a request with an aborted signal, and does not retry it', async () => {
		useFakeTimers();
		api.always('GET', '/route', apiError(500));
		const controller = new AbortController();
		controller.abort(new Error('stopped'));

		await expect(
			createRest(api, { retries: 3 }).request('GET', '/route', { signal: controller.signal }),
		).rejects.toThrow('stopped');
		expect(api.requests).toHaveLength(1);
	});
});

describe('buildQuery', () => {
	it('is empty without parameters', () => {
		expect(buildQuery()).toBe('');
		expect(buildQuery({ a: null, b: undefined })).toBe('');
		expect(buildQuery({ a: 0 })).toBe('?a=0');
	});
});
