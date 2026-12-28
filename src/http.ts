import { backoffSeconds } from './backoff.ts';
import { clock } from './clock.ts';
import { describeConnectionFailure, neverConnected } from './connection-failure.ts';
import { decodeErrorBody, type ErrorBody, parseJson } from './decode.ts';
import { ApiError, NetworkError } from './errors.ts';
import type { Logger } from './logger.ts';
import { version } from './version.ts';

const TOO_MANY_REQUESTS = 429;
const FIRST_SERVER_ERROR = 500;
const MILLISECONDS_PER_SECOND = 1000;

export const USER_AGENT: string = `discoin-javascript/${version}`;

export interface HttpOptions {
	readonly baseUrl: string;
	readonly token: string;
	readonly timeoutSeconds: number;
	readonly maxRetries: number;
	readonly logger: Logger;
}

export interface HttpRequest {
	readonly method: 'GET' | 'PATCH' | 'POST' | 'PUT';
	readonly path: string;
	readonly query?: Readonly<Record<string, string | undefined>>;
	readonly body?: object;
	readonly authenticated: boolean;
	readonly signal: AbortSignal | undefined;
}

type RetryRule = (error: unknown) => boolean;

export function isServerError(error: ApiError): boolean {
	return error.status >= FIRST_SERVER_ERROR;
}

export function isRateLimited(error: unknown): error is ApiError {
	return error instanceof ApiError && error.status === TOO_MANY_REQUESTS;
}

export function wasNeverSent(error: unknown): boolean {
	return error instanceof NetworkError && neverConnected(error.cause);
}

function canSendTwice(error: unknown): boolean {
	return error instanceof NetworkError || isRateLimited(error) || (error instanceof ApiError && isServerError(error));
}

function createdNothingYet(error: unknown): boolean {
	return isRateLimited(error) || wasNeverSent(error);
}

function secondsBeforeRetry(error: unknown, retry: number): number {
	return isRateLimited(error) && error.retryAfter !== null ? error.retryAfter : backoffSeconds(retry);
}

function writeQuery(query: Readonly<Record<string, string | undefined>>): string {
	const parameters = Object.entries(query)
		.filter((parameter): parameter is [string, string] => parameter[1] !== undefined)
		.map(([key, value]) => `${key}=${encodeURIComponent(value)}`);

	return parameters.length > 0 ? `?${parameters.join('&')}` : '';
}

function readRetryAfter(response: Response): number | null {
	const header = response.headers.get('Retry-After') ?? '';

	return /^\d+$/.test(header) ? Number(header) : null;
}

async function readErrorBody(response: Response): Promise<ErrorBody> {
	try {
		return decodeErrorBody(parseJson(await response.text()));
	} catch {
		return { message: `HTTP ${response.status}`, field: null, maxAmount: null };
	}
}

async function readApiError(response: Response): Promise<ApiError> {
	const body = await readErrorBody(response);

	return new ApiError({ ...body, status: response.status, retryAfter: readRetryAfter(response) });
}

export class HttpClient {
	readonly #options: HttpOptions;

	constructor(options: HttpOptions) {
		this.#options = options;
	}

	/** Sends a request that is safe to repeat, and returns the body of the answer. */
	send(request: HttpRequest): Promise<string> {
		return this.#sendWithRetries(request, canSendTwice);
	}

	/** Sends a request that must not arrive twice, and returns the body of the answer. */
	sendOnce(request: HttpRequest): Promise<string> {
		return this.#sendWithRetries(request, createdNothingYet);
	}

	async #sendWithRetries(request: HttpRequest, canRetry: RetryRule): Promise<string> {
		for (let retry = 1; ; retry += 1) {
			try {
				return await this.#attempt(request);
			} catch (error) {
				if (retry > this.#options.maxRetries || !canRetry(error)) throw error;

				const seconds = secondsBeforeRetry(error, retry);
				this.#options.logger.warn(`${request.method} ${request.path} failed: ${error}. Retrying in ${seconds} seconds`);
				await clock.sleep(seconds, request.signal);
			}
		}
	}

	async #attempt(request: HttpRequest): Promise<string> {
		const { signal } = request;
		signal?.throwIfAborted();

		// AbortSignal.any with AbortSignal.timeout never fires on Node 22.12 once it is garbage collected
		const attempt = new AbortController();
		const cancel = (): void => attempt.abort();
		const expire = (): void => attempt.abort(new DOMException('The request took too long', 'TimeoutError'));
		const timer = setTimeout(expire, this.#options.timeoutSeconds * MILLISECONDS_PER_SECOND);
		signal?.addEventListener('abort', cancel);

		try {
			return await this.#exchange(request, attempt.signal);
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof ApiError) throw error;

			throw new NetworkError(describeConnectionFailure(error), { cause: error });
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', cancel);
		}
	}

	async #exchange(request: HttpRequest, signal: AbortSignal): Promise<string> {
		const { method, path, query = {}, body } = request;
		const response = await fetch(`${this.#options.baseUrl}${path}${writeQuery(query)}`, {
			method,
			headers: this.#headers(request),
			body: body ? JSON.stringify(body) : null,
			redirect: 'manual',
			signal,
		});
		if (!response.ok) throw await readApiError(response);

		return await response.text();
	}

	#headers({ authenticated, body }: HttpRequest): Record<string, string> {
		return {
			Accept: 'application/json',
			'User-Agent': USER_AGENT,
			...(authenticated && { Authorization: `Bearer ${this.#options.token}` }),
			...(body && { 'Content-Type': 'application/json' }),
		};
	}
}
