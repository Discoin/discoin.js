import { vi } from 'vitest';
import { DiscoinClient, type DiscoinClientOptions, type MakeRequest, type RESTOptions } from '../../src/index.ts';

export const API = 'https://discoin.test/api';
export const TOKEN = 'secret-token';

/**
 * A request the fake API received.
 */
export interface RecordedRequest {
	readonly method: string;
	readonly url: string;
	/** The path after the API base, without the query. */
	readonly path: string;
	readonly query: URLSearchParams;
	readonly headers: Headers;
	readonly body: unknown;
	/** `Date.now()` when it was received, which fake timers control. */
	readonly at: number;
	readonly signal: AbortSignal | null;
}

/**
 * What a route answers: a response, an error to throw like `fetch` does, or a function that makes either.
 */
export type Reply = Response | Error | ((request: RecordedRequest) => Response | Promise<Response>);

/**
 * The path of a route: the exact path, or a pattern the whole path must match, e.g. `/^\/events\/\d+\/result$/`.
 */
export type RoutePath = string | RegExp;

interface Route {
	readonly method: string;
	readonly path: RoutePath;
	readonly replies: Reply[];
	readonly repeat: boolean;
}

/**
 * A scripted Discoin API for `rest.makeRequest`. Each route answers its queued replies in order, then fails the test.
 */
export class FakeApi {
	readonly requests: RecordedRequest[] = [];
	readonly #routes: Route[] = [];

	/**
	 * Queue replies for `method path`, answered once each, in order.
	 */
	on(method: string, path: RoutePath, ...replies: Reply[]): this {
		this.#routes.push({ method, path, replies, repeat: false });

		return this;
	}

	/**
	 * Answer every request to `method path` with `reply`.
	 */
	always(method: string, path: RoutePath, reply: Reply): this {
		this.#routes.push({ method, path, replies: [reply], repeat: true });

		return this;
	}

	/**
	 * The requests to `method path`.
	 */
	requestsTo(method: string, path: RoutePath): RecordedRequest[] {
		return this.requests.filter((request) => request.method === method && pathMatches(path, request.path));
	}

	/**
	 * The method and path of every request, e.g. `GET /currencies`.
	 */
	get calls(): string[] {
		return this.requests.map((request) => `${request.method} ${request.path}`);
	}

	readonly makeRequest: MakeRequest = async (url, init) => {
		const parsed = new URL(url);
		const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body;
		const request: RecordedRequest = {
			method: init.method ?? 'GET',
			url,
			path: parsed.pathname.slice(new URL(API).pathname.length),
			query: parsed.searchParams,
			headers: new Headers(init.headers),
			body,
			at: Date.now(),
			signal: init.signal ?? null,
		};
		this.requests.push(request);

		if (init.signal?.aborted) {
			throw init.signal.reason;
		}

		const reply = this.#nextReply(request);
		if (reply instanceof Error) {
			throw reply;
		}

		return typeof reply === 'function' ? await reply(request) : reply;
	};

	#nextReply(request: RecordedRequest): Reply {
		const route = this.#routes.find(
			(candidate) =>
				candidate.method === request.method && pathMatches(candidate.path, request.path) && candidate.replies.length > 0,
		);
		if (route === undefined) {
			throw new Error(`The fake API got an unexpected request: ${request.method} ${request.url}`);
		}

		if (!route.repeat) {
			return route.replies.shift()!;
		}

		// A body can be read once, so a repeated response is answered with a copy
		const reply = route.replies[0]!;

		return reply instanceof Response ? reply.clone() : reply;
	}
}

function pathMatches(routePath: RoutePath, path: string): boolean {
	return typeof routePath === 'string' ? routePath === path : routePath.test(path);
}

/**
 * A JSON response.
 */
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
	});
}

/**
 * An empty response, as the API answers `PUT /transactions/:id/handled` and `POST /events/:id/result`.
 */
export function empty(status = 204): Response {
	return new Response(null, { status });
}

/**
 * An error response with a Discoin error body.
 */
export function apiError(
	status: number,
	message: string | null = 'Something went wrong',
	field: string | null = null,
	headers: Record<string, string> = {},
): Response {
	return json({ status, message, field }, status, headers);
}

/**
 * The error `fetch` rejects with when the connection fails with a system error code, e.g. `ECONNREFUSED`.
 */
export function fetchFailed(code: string): TypeError {
	return new TypeError('fetch failed', { cause: Object.assign(new Error(`connect ${code} 203.0.113.1:443`), { code }) });
}

/**
 * A reply that never settles until the request is aborted.
 */
export function hang(): Reply {
	return (request) =>
		new Promise<Response>((_resolve, reject) => {
			request.signal?.addEventListener('abort', () => reject(request.signal?.reason), { once: true });
		});
}

/**
 * A client on a fake API, with timers that fake timers control.
 */
export function createClient(
	options: Partial<Omit<DiscoinClientOptions, 'rest'>> & { readonly rest?: Partial<RESTOptions> } = {},
): { client: DiscoinClient; api: FakeApi } {
	const api = new FakeApi();
	const client = new DiscoinClient({
		token: TOKEN,
		currency: 'ABC',
		...options,
		rest: { api: API, makeRequest: api.makeRequest, ...options.rest },
	});

	return { client, api };
}

/**
 * Let every pending promise chain settle, with real `setImmediate` turns that fake timers do not touch.
 */
export async function flush(turns = 10): Promise<void> {
	for (let turn = 0; turn < turns; turn += 1) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

/**
 * Fake `setTimeout` and `Date`, leaving `setImmediate` real for {@link flush}.
 */
export function useFakeTimers(): void {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

/**
 * Advance fake time by `milliseconds`, letting promise chains settle between timers.
 */
export async function advance(milliseconds: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(milliseconds);
	await flush();
}

/**
 * Run fake timers one at a time until `predicate` holds.
 *
 * @throws {Error} If it does not hold after `maxTimers` timers, or no timer is left
 */
export async function runUntil(predicate: () => boolean, maxTimers = 1000): Promise<void> {
	for (let timer = 0; timer < maxTimers; timer += 1) {
		await flush();
		if (predicate()) {
			return;
		}

		if (vi.getTimerCount() === 0) {
			throw new Error('No timer is left and the condition does not hold');
		}

		await vi.advanceTimersToNextTimerAsync();
	}

	throw new Error(`The condition does not hold after ${maxTimers} timers`);
}
