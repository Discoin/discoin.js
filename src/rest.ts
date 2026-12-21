import {
	BadRequest,
	type DiscoinAPIErrorData,
	InternalServerError,
	NetworkError,
	RateLimited,
	type RequestMethod,
	WebTimeoutError,
} from './errors.ts';
import { CONNECT_TIMEOUT_CODE, DEFAULT_RETRIES, causeCodeMatches, withBackoff } from './retry.ts';
import { version } from './version.ts';

/**
 * Sends one HTTP request. It has the signature of `fetch`, which is the default.
 */
export type MakeRequest = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Options for the requests of a client, like `rest` of the discord.js `ClientOptions`.
 */
export interface RESTOptions {
	/** The base URL of the API. Default is `https://discoin.dev/api`. */
	readonly api: string;
	/** The milliseconds after which one attempt of a request times out. Default is 15 000. */
	readonly timeout: number;
	/**
	 * The most retries of a request, after which its last error is thrown. Default is 8, so a request gives up after the
	 * retry that follows the first 128 second wait. `Infinity` retries until the request succeeds. It also applies to the
	 * claims and reports of the event feed, and not to the marks the feed sends.
	 */
	readonly retries: number;
	/** Sends one HTTP request. Default is the global `fetch`. */
	readonly makeRequest: MakeRequest;
}

/**
 * The default {@link RESTOptions}.
 */
export const DefaultRestOptions: Readonly<RESTOptions> = Object.freeze({
	api: 'https://discoin.dev/api',
	timeout: 15_000,
	retries: DEFAULT_RETRIES,
	makeRequest: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
});

/**
 * A value of a query parameter. `null` and `undefined` leave the parameter out.
 */
export type QueryValue = string | number | null | undefined;

/**
 * Options of one call of {@link REST.request}.
 */
export interface RequestOptions {
	/** If the request carries the token. */
	readonly auth?: boolean;
	/** Query parameters, in the order they are sent. */
	readonly query?: Readonly<Record<string, QueryValue>>;
	/** The JSON body. */
	readonly body?: unknown;
	/** Gets the error of a failed attempt and returns if it is retried. Default is every 5**, 429, timeout and network error. */
	readonly shouldRetry?: (error: unknown) => boolean;
	/** Aborts the request and its retries. It rejects with the reason of the signal. */
	readonly signal?: AbortSignal | undefined;
}

const TOO_MANY_REQUESTS = 429;
const WHOLE_SECONDS_PATTERN = /^\d+$/;

/**
 * Sends the requests of a client to the API. Every request is retried on a 5**, a 429, a timeout or a network error,
 * with a wait that starts at 1 second and doubles up to 128 seconds.
 */
export class REST {
	/** The options this instance uses. */
	readonly options: Readonly<RESTOptions>;
	readonly #token: string;
	readonly #onRetry: (message: string) => void;

	/**
	 * @param onRetry - Gets a message before each retry
	 * @throws {RangeError} If `timeout` or `retries` is out of range
	 */
	constructor(token: string, options: Partial<RESTOptions> = {}, onRetry: (message: string) => void = () => {}) {
		const merged = { ...DefaultRestOptions, ...withoutUndefined(options) };

		if (!Number.isSafeInteger(merged.timeout) || merged.timeout <= 0) {
			throw new RangeError(`timeout must be a positive integer of milliseconds, not ${merged.timeout}`);
		}

		if (merged.retries !== Number.POSITIVE_INFINITY && !(Number.isSafeInteger(merged.retries) && merged.retries >= 0)) {
			throw new RangeError(`retries must be a non-negative integer or Infinity, not ${merged.retries}`);
		}

		this.options = Object.freeze({ ...merged, api: merged.api.replace(/\/+$/, '') });
		this.#token = token;
		this.#onRetry = onRetry;
	}

	/**
	 * Send a request and return the body of the response, retrying it as the options say.
	 */
	async request(method: RequestMethod, path: string, options: RequestOptions = {}): Promise<string> {
		return await withBackoff(() => this.#send(method, path, options), {
			retries: this.options.retries,
			shouldRetry: options.shouldRetry,
			signal: options.signal,
			onRetry: (seconds, error) =>
				this.#onRetry(`A Discoin API request failed, retrying in ${seconds} seconds: ${String(error)}`),
		});
	}

	/**
	 * Send a request and return the parsed JSON body of the response.
	 *
	 * @throws {TypeError} If the body is not JSON
	 */
	async requestJSON(method: RequestMethod, path: string, options: RequestOptions = {}): Promise<unknown> {
		const body = await this.request(method, path, options);

		try {
			return JSON.parse(body) as unknown;
		} catch (error) {
			throw new TypeError(`The Discoin API sent a body that is not JSON for ${method} ${path}`, { cause: error });
		}
	}

	// One attempt. The body is read here, so a failure while reading it is retried like one while sending
	async #send(method: RequestMethod, path: string, options: RequestOptions): Promise<string> {
		const url = this.options.api + path + buildQuery(options.query);
		const timeout = AbortSignal.timeout(this.options.timeout);
		const signal = options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);

		let response: Response;
		let body: string;
		try {
			response = await this.options.makeRequest(url, {
				method,
				headers: this.#headers(options),
				body: options.body === undefined ? null : JSON.stringify(options.body),
				signal,
			});
			body = await response.text();
		} catch (error) {
			if (options.signal?.aborted) {
				throw options.signal.reason;
			}

			if (timeout.aborted || causeCodeMatches(error, (code) => code === CONNECT_TIMEOUT_CODE)) {
				throw new WebTimeoutError({ cause: error });
			}

			throw new NetworkError({ cause: error });
		}

		if (response.status >= 500) {
			throw new InternalServerError(readErrorBody(response, body, method, url));
		}

		if (response.status === TOO_MANY_REQUESTS) {
			throw new RateLimited({ ...readErrorBody(response, body, method, url), retryAfter: readRetryAfter(response) });
		}

		if (response.status >= 400) {
			throw new BadRequest(readErrorBody(response, body, method, url));
		}

		return body;
	}

	#headers(options: RequestOptions): Record<string, string> {
		const headers: Record<string, string> = { 'User-Agent': `discoin.js/${version}` };

		if (options.auth === true) {
			headers['Authorization'] = `Bearer ${this.#token}`;
		}

		if (options.body !== undefined) {
			headers['Content-Type'] = 'application/json';
		}

		return headers;
	}
}

/**
 * Build a query string from `parameters`, leaving out `null` and `undefined`. Empty if none is left.
 */
export function buildQuery(parameters: Readonly<Record<string, QueryValue>> = {}): string {
	const query = new URLSearchParams();

	for (const [name, value] of Object.entries(parameters)) {
		if (value !== null && value !== undefined) {
			query.append(name, String(value));
		}
	}

	const encoded = query.toString();

	return encoded === '' ? '' : `?${encoded}`;
}

function readErrorBody(response: Response, body: string, method: RequestMethod, url: string): DiscoinAPIErrorData {
	const fallback = { status: response.status, apiMessage: null, field: null, method, url };

	if (mimeType(response) !== 'application/json') {
		return fallback;
	}

	let errorBody: unknown;
	try {
		errorBody = JSON.parse(body);
	} catch {
		return fallback;
	}

	if (typeof errorBody !== 'object' || errorBody === null || Array.isArray(errorBody)) {
		return fallback;
	}

	const { status, message, field } = errorBody as Readonly<Record<string, unknown>>;

	return {
		status: Number.isSafeInteger(status) ? (status as number) : response.status,
		apiMessage: stringOrNull(message),
		field: stringOrNull(field),
		method,
		url,
	};
}

function readRetryAfter(response: Response): number | null {
	const retryAfter = response.headers.get('Retry-After');
	if (retryAfter === null || !WHOLE_SECONDS_PATTERN.test(retryAfter)) {
		return null;
	}

	return Number(retryAfter);
}

function mimeType(response: Response): string {
	return (response.headers.get('Content-Type') ?? '').split(';', 1)[0]!.trim().toLowerCase();
}

function stringOrNull(value: unknown): string | null {
	if (value === null || value === undefined) {
		return null;
	}

	return typeof value === 'string' ? value : JSON.stringify(value);
}

function withoutUndefined<T extends object>(object: T): Partial<T> {
	return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as Partial<T>;
}
