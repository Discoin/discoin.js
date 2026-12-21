/**
 * The HTTP methods the Discoin API is called with.
 */
export type RequestMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';

/**
 * The base class of every error discoin.js throws for a failed request.
 */
export class DiscoinError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = new.target.name;
	}
}

/**
 * What a {@link DiscoinAPIError} is built from.
 */
export interface DiscoinAPIErrorData {
	/** The status code from the API's error body, or the HTTP status if the response carried no Discoin error body. */
	readonly status: number;
	/** The message from the API's error body. `null` if the response carried no Discoin error body. */
	readonly apiMessage: string | null;
	/** The field the error is about. `null` if the API did not name one, or if the response carried no Discoin error body. */
	readonly field: string | null;
	/** The method of the request. */
	readonly method: RequestMethod;
	/** The URL of the request. */
	readonly url: string;
}

/**
 * The base class of the errors for an error response of the API. Catch {@link BadRequest} or {@link InternalServerError}
 * to tell a 4** from a 5**.
 */
export abstract class DiscoinAPIError extends DiscoinError {
	/** The status code from the API's error body, or the HTTP status if the response carried no Discoin error body. */
	readonly status: number;
	/** The message from the API's error body. `null` if the response carried no Discoin error body. */
	readonly apiMessage: string | null;
	/** The field the error is about. `null` if the API did not name one, or if the response carried no Discoin error body. */
	readonly field: string | null;
	/** The method of the request. */
	readonly method: RequestMethod;
	/** The URL of the request. */
	readonly url: string;

	constructor(data: DiscoinAPIErrorData) {
		super(describeError(data.status, data.apiMessage, data.field));
		this.status = data.status;
		this.apiMessage = data.apiMessage;
		this.field = data.field;
		this.method = data.method;
		this.url = data.url;
	}
}

/**
 * Thrown when the API returns a status code of 5**.
 */
export class InternalServerError extends DiscoinAPIError {}

/**
 * Thrown when the API returns a status code of 4**.
 */
export class BadRequest extends DiscoinAPIError {}

/**
 * Thrown when the API returns a status code of 429. The API allows 1200 requests a minute per IP address, shared by every
 * bot on that address, and answers a 429 with a `Retry-After` header above that.
 */
export class RateLimited extends BadRequest {
	/** The seconds to wait before the next request, from the `Retry-After` header. `null` if the response carried no `Retry-After` header in whole seconds. */
	readonly retryAfter: number | null;

	constructor(data: DiscoinAPIErrorData & { readonly retryAfter: number | null }) {
		super(data);
		this.retryAfter = data.retryAfter;
	}
}

/**
 * Thrown when a request times out, either while connecting or while waiting for the response. `cause` is the error the
 * request failed with.
 */
export class WebTimeoutError extends DiscoinError {
	constructor(options?: ErrorOptions) {
		super('Your request has timed out, most likely due to the discoin API being down.', options);
	}
}

/**
 * Thrown when a request fails without a response, e.g. when the API cannot be reached or the connection drops. `cause` is
 * the error the request failed with.
 */
export class NetworkError extends DiscoinError {
	constructor(options?: ErrorOptions) {
		super(`The request to the Discoin API failed: ${describeCause(options?.cause)}`, options);
	}
}

function describeError(status: number, message: string | null, field: string | null): string {
	let description = `The Discoin API returned the status code ${status}`;

	if (message !== null) {
		description += `: ${message}`;
	}

	if (field !== null) {
		description += ` (field: ${field})`;
	}

	return description;
}

function describeCause(cause: unknown): string {
	if (!(cause instanceof Error)) {
		return String(cause);
	}

	// fetch rejects with a generic "fetch failed", and keeps the reason as its own cause
	return cause.cause instanceof Error ? `${cause.message} (${cause.cause.message})` : cause.message;
}
