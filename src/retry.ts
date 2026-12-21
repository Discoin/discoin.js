import { InternalServerError, NetworkError, RateLimited, WebTimeoutError } from './errors.ts';

const BACKOFF_START_SECONDS = 1;
const BACKOFF_FACTOR = 2;
const BACKOFF_CAP_SECONDS = 128;
const MILLISECONDS_PER_SECOND = 1000;
// How deep `cause` chains are followed, against chains that loop
const MAX_CAUSE_DEPTH = 8;

/**
 * The default number of retries of a request: the retry after the first wait of 128 seconds is the last, so 8 retries,
 * after waits of 1, 2, 4, ... 128 seconds.
 */
export const DEFAULT_RETRIES: number =
	Math.ceil(Math.log(BACKOFF_CAP_SECONDS / BACKOFF_START_SECONDS) / Math.log(BACKOFF_FACTOR)) + 1;

// Codes of the errors Node and undici raise before a connection to the API is made: DNS failures and refused or
// unreachable connections. A request that failed with one of them cannot have reached the API
const CONNECT_ERROR_CODES: ReadonlySet<string> = new Set([
	'ECONNREFUSED',
	'ENOTFOUND',
	'EAI_AGAIN',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'EADDRNOTAVAIL',
]);

/**
 * The code of the error undici raises for a timeout while connecting.
 */
export const CONNECT_TIMEOUT_CODE = 'UND_ERR_CONNECT_TIMEOUT';

/**
 * What {@link withBackoff} does besides sending.
 */
export interface BackoffOptions {
	/** The most retries after the first attempt, then the last error is thrown. `Infinity` retries until it succeeds. */
	readonly retries: number;
	/** Gets the error of a failed attempt and returns if it is retried. Default is {@link isRetryable}. */
	readonly shouldRetry?: ((error: unknown) => boolean) | undefined;
	/** Aborts the waits between attempts. */
	readonly signal?: AbortSignal | undefined;
	/** Called before each wait, with the seconds of the wait and the error of the failed attempt. */
	readonly onRetry?: ((seconds: number, error: unknown) => void) | undefined;
}

/**
 * Yield the waits between attempts in seconds: 1, 2, 4, ... doubling up to 128 and staying there.
 */
export function* backoffDelays(): Generator<number, never, undefined> {
	let delay = BACKOFF_START_SECONDS;

	while (true) {
		yield delay;
		delay = Math.min(delay * BACKOFF_FACTOR, BACKOFF_CAP_SECONDS);
	}
}

/**
 * If `error` is one after which a request is retried: a 5**, a 429, a timeout or a network error.
 */
export function isRetryable(error: unknown): boolean {
	return (
		error instanceof InternalServerError ||
		error instanceof RateLimited ||
		error instanceof WebTimeoutError ||
		error instanceof NetworkError
	);
}

/**
 * If `error` is one thrown before the request was sent, so the API cannot have handled it: a failure or a timeout while
 * connecting. Anything that may have happened after the request was sent, like a reset connection, is not.
 */
export function neverReachedApi(error: unknown): boolean {
	if (error instanceof WebTimeoutError) {
		return causeCodeMatches(error.cause, (code) => code === CONNECT_TIMEOUT_CODE);
	}

	if (error instanceof NetworkError) {
		return causeCodeMatches(error.cause, (code) => CONNECT_ERROR_CODES.has(code));
	}

	return false;
}

/**
 * If the first error with a `code` in the `cause` chain of `error` has a code that `matches` accepts. An
 * `AggregateError`, which Node raises when every address of a host failed, matches if all of its errors match.
 */
export function causeCodeMatches(error: unknown, matches: (code: string) => boolean, depth = 0): boolean {
	if (typeof error !== 'object' || error === null || depth > MAX_CAUSE_DEPTH) {
		return false;
	}

	if (error instanceof AggregateError && error.errors.length > 0) {
		return error.errors.every((inner: unknown) => causeCodeMatches(inner, matches, depth + 1));
	}

	const { code, cause } = error as { readonly code?: unknown; readonly cause?: unknown };

	return typeof code === 'string' ? matches(code) : causeCodeMatches(cause, matches, depth + 1);
}

/**
 * Await `send()` until it succeeds, retrying the errors `shouldRetry` accepts with exponential backoff. A 429 with a
 * `Retry-After` header waits the seconds the header names instead of the backoff. Any other error is thrown at once.
 *
 * @param send - Returns a new promise for each attempt
 */
export async function withBackoff<T>(send: () => Promise<T>, options: BackoffOptions): Promise<T> {
	const { retries, shouldRetry = isRetryable, signal, onRetry } = options;
	const delays = backoffDelays();
	let retried = 0;

	while (true) {
		try {
			return await send();
		} catch (error) {
			if (signal?.aborted || !shouldRetry(error) || retried >= retries) {
				throw error;
			}

			retried += 1;
			const seconds = waitFor(error, delays);
			onRetry?.(seconds, error);
			await sleep(seconds * MILLISECONDS_PER_SECOND, signal);
		}
	}
}

/**
 * Wait `milliseconds`. Rejects with the reason of `signal` once it aborts.
 */
export function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);

			return;
		}

		const onAbort = (): void => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, milliseconds);

		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

function waitFor(error: unknown, delays: Generator<number, never, undefined>): number {
	if (error instanceof RateLimited && error.retryAfter !== null) {
		return error.retryAfter;
	}

	return delays.next().value;
}
