import { describe, expect, it } from 'vitest';
import {
	BadRequest,
	DiscoinAPIError,
	type DiscoinAPIErrorData,
	DiscoinError,
	InternalServerError,
	NetworkError,
	RateLimited,
	WebTimeoutError,
} from '../src/index.ts';

const data: DiscoinAPIErrorData = {
	status: 400,
	apiMessage: 'amount must be positive',
	field: 'amount',
	method: 'POST',
	url: 'https://discoin.dev/api/transactions',
};

describe('API errors', () => {
	it.each([
		[400, 'Bad', 'amount', 'The Discoin API returned the status code 400: Bad (field: amount)'],
		[400, 'Bad', null, 'The Discoin API returned the status code 400: Bad'],
		[400, null, 'amount', 'The Discoin API returned the status code 400 (field: amount)'],
		[502, null, null, 'The Discoin API returned the status code 502'],
	])('describes status %i, message %j and field %j like discoin.py', (status, apiMessage, field, message) => {
		expect(new BadRequest({ ...data, status, apiMessage, field }).message).toBe(message);
	});

	it('keeps every field', () => {
		const error = new BadRequest(data);

		expect(error).toMatchObject({
			status: 400,
			apiMessage: 'amount must be positive',
			field: 'amount',
			method: 'POST',
			url: 'https://discoin.dev/api/transactions',
		});
	});

	it.each([
		[InternalServerError, 'InternalServerError'],
		[BadRequest, 'BadRequest'],
	] as const)('%o is a DiscoinAPIError named %s', (ErrorClass, name) => {
		const error = new ErrorClass(data);

		expect(error).toBeInstanceOf(DiscoinAPIError);
		expect(error).toBeInstanceOf(DiscoinError);
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe(name);
		expect(String(error)).toBe(`${name}: The Discoin API returned the status code 400: amount must be positive (field: amount)`);
	});

	it('keeps a 4** and a 5** apart', () => {
		expect(new InternalServerError(data)).not.toBeInstanceOf(BadRequest);
		expect(new BadRequest(data)).not.toBeInstanceOf(InternalServerError);
	});

	it('makes RateLimited a BadRequest with retryAfter', () => {
		const error = new RateLimited({ ...data, status: 429, retryAfter: 30 });

		expect(error).toBeInstanceOf(BadRequest);
		expect(error.name).toBe('RateLimited');
		expect(error.retryAfter).toBe(30);
		expect(new RateLimited({ ...data, status: 429, retryAfter: null }).retryAfter).toBeNull();
	});
});

describe('WebTimeoutError', () => {
	it('has the message of discoin.py and keeps its cause', () => {
		const cause = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
		const error = new WebTimeoutError({ cause });

		expect(error).toBeInstanceOf(DiscoinError);
		expect(error.name).toBe('WebTimeoutError');
		expect(error.message).toBe('Your request has timed out, most likely due to the discoin API being down.');
		expect(error.cause).toBe(cause);
	});
});

describe('NetworkError', () => {
	it('names the reason fetch keeps as its cause', () => {
		const reason = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' });
		const cause = new TypeError('fetch failed', { cause: reason });
		const error = new NetworkError({ cause });

		expect(error).toBeInstanceOf(DiscoinError);
		expect(error.name).toBe('NetworkError');
		expect(error.message).toBe('The request to the Discoin API failed: fetch failed (connect ECONNREFUSED 127.0.0.1:443)');
		expect(error.cause).toBe(cause);
	});

	it('describes a cause without its own cause, and one that is not an Error', () => {
		expect(new NetworkError({ cause: new Error('socket hang up') }).message).toBe(
			'The request to the Discoin API failed: socket hang up',
		);
		expect(new NetworkError({ cause: 'boom' }).message).toBe('The request to the Discoin API failed: boom');
	});
});

describe('DiscoinError', () => {
	it('names subclasses after themselves', () => {
		class CustomError extends DiscoinError {}

		expect(new CustomError('x').name).toBe('CustomError');
		expect(new DiscoinError('x', { cause: 1 }).cause).toBe(1);
	});
});
