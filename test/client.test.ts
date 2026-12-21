import { EventEmitter } from 'node:events';
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import {
	CurrencyManager,
	DiscoinClient,
	DiscoinEvents,
	EventManager,
	EventStatus,
	EventType,
	REST,
	TransactionManager,
	TransactionStatus,
	TriggerKind,
} from '../src/index.ts';
import { emitError, emitWarning } from '../src/logging.ts';
import { TOKEN, createClient } from './helpers/fake-api.ts';

describe('DiscoinClient', () => {
	it('is an EventEmitter with its managers', () => {
		const client = new DiscoinClient({ token: TOKEN });

		expect(client).toBeInstanceOf(EventEmitter);
		expect(client.rest).toBeInstanceOf(REST);
		expect(client.transactions).toBeInstanceOf(TransactionManager);
		expect(client.currencies).toBeInstanceOf(CurrencyManager);
		expect(client.events).toBeInstanceOf(EventManager);
		expect(client.transactions.client).toBe(client);
		expect(client.currencies.client).toBe(client);
	});

	it('keeps the currency in upper case, or null', () => {
		expect(new DiscoinClient({ token: TOKEN, currency: 'abc' }).currency).toBe('ABC');
		expect(new DiscoinClient({ token: TOKEN }).currency).toBeNull();
	});

	it('passes the rest options on', () => {
		const client = new DiscoinClient({ token: TOKEN, rest: { retries: 2, timeout: 500, api: 'http://localhost/api' } });

		expect(client.rest.options).toMatchObject({ retries: 2, timeout: 500, api: 'http://localhost/api' });
	});

	it.each([[''], [undefined], [42]])('rejects the token %o', (token) => {
		expect(() => new DiscoinClient({ token: token as string })).toThrow(new TypeError('token must be your Discoin API token'));
	});

	it('rejects rest options out of range', () => {
		expect(() => new DiscoinClient({ token: TOKEN, rest: { retries: -1 } })).toThrow(RangeError);
	});

	it('never shows the token when it is logged', () => {
		const client = new DiscoinClient({ token: TOKEN });

		expect(inspect(client, { depth: 10, showHidden: true })).not.toContain(TOKEN);
		expect(JSON.stringify(client.rest)).not.toContain(TOKEN);
	});

	it('can be disposed with await using', async () => {
		const { client } = createClient();
		const destroy = vi.spyOn(client, 'destroy');

		await client[Symbol.asyncDispose]();

		expect(destroy).toHaveBeenCalledOnce();
	});

	it('does nothing on destroy() when the feed was never started', async () => {
		const { client, api } = createClient();

		await client.destroy();

		expect(api.requests).toHaveLength(0);
	});
});

describe('constants', () => {
	it('match the strings of the API', () => {
		expect(Object.values(TransactionStatus)).toEqual(['Pending', 'Completed', 'Cancelled', 'Refunded', 'Reversed']);
		expect(Object.values(EventType)).toEqual([
			'transaction.created',
			'transaction.cancelled',
			'transaction.reversed',
			'transaction.sent.completed',
			'transaction.sent.cancelled',
			'transaction.sent.refunded',
			'transaction.sent.reversed',
		]);
		expect(Object.values(TriggerKind)).toEqual(['admins', 'owner']);
		expect(Object.values(EventStatus)).toEqual(['completed', 'refunded', 'handled', 'unhandled']);
	});

	it('name the client events after the API events', () => {
		expect(DiscoinEvents).toEqual({
			TransactionCreated: EventType.Created,
			TransactionCancelled: EventType.Cancelled,
			TransactionReversed: EventType.Reversed,
			TransactionSentCompleted: EventType.SentCompleted,
			TransactionSentCancelled: EventType.SentCancelled,
			TransactionSentRefunded: EventType.SentRefunded,
			TransactionSentReversed: EventType.SentReversed,
			Event: 'event',
			EventError: 'eventError',
			Warn: 'warn',
			Error: 'error',
		});
	});
});

describe('warnings and errors of the client', () => {
	it('emits a warning to its listeners only', () => {
		const { client } = createClient();
		const listener = vi.fn();
		const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		client.on('warn', listener);

		emitWarning(client, 'careful');

		expect(listener).toHaveBeenCalledWith('careful');
		expect(consoleWarn).not.toHaveBeenCalled();
	});

	it('writes a warning to console.warn without a listener', () => {
		const { client } = createClient();
		const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		emitWarning(client, 'careful');

		expect(consoleWarn).toHaveBeenCalledWith('[discoin.js] careful');
	});

	it('emits an error to its listeners only', () => {
		const { client } = createClient();
		const listener = vi.fn();
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const error = new Error('boom');
		client.on('error', listener);

		emitError(client, error, 'context');

		expect(listener).toHaveBeenCalledWith(error);
		expect(consoleError).not.toHaveBeenCalled();
	});

	it('writes an error to console.error without a listener, instead of throwing like an EventEmitter', () => {
		const { client } = createClient();
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const error = new Error('boom');

		expect(() => emitError(client, error, 'The event feed stopped.')).not.toThrow();
		expect(consoleError).toHaveBeenCalledWith('[discoin.js] The event feed stopped.', error);
	});

	it('catches a listener that throws', () => {
		const { client } = createClient();
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('listener bug');
		client.on('warn', () => {
			throw thrown;
		});
		client.on('error', () => {
			throw thrown;
		});

		expect(() => emitWarning(client, 'careful')).not.toThrow();
		expect(() => emitError(client, new Error('boom'), 'context')).not.toThrow();
		expect(consoleError.mock.calls).toEqual([
			['[discoin.js] A warn listener threw:', thrown],
			['[discoin.js] An error listener threw:', thrown],
		]);
	});
});
