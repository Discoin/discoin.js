import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
	Currency,
	CurrencyLabel,
	EventTrigger,
	FeedTransaction,
	Transaction,
	TransactionEvent,
	TransactionStatus,
} from '../src/index.ts';
import { createClient } from './helpers/fake-api.ts';
import {
	ABC_ID,
	BOT_ID,
	TRANSACTION_ID,
	USER_ID,
	XYZ_ID,
	currencyData,
	eventData,
	feedTransactionData,
	transactionData,
} from './helpers/fixtures.ts';

const { client } = createClient();

describe('Transaction', () => {
	it('reads every field', () => {
		const transaction = new Transaction(client, transactionData({ handledAt: '2024-02-01T00:00:00+01:00' }));

		expect(transaction).toMatchObject({
			id: TRANSACTION_ID,
			currencyFromId: ABC_ID,
			currencyToId: XYZ_ID,
			amount: 100.5,
			payout: 50.25,
			userId: USER_ID,
			status: TransactionStatus.Pending,
			submittedTimestamp: Date.parse('2024-01-31T12:30:00.123Z'),
			handledTimestamp: Date.parse('2024-01-31T23:00:00Z'),
		});
		expect(transaction.currencyFrom).toEqual(Object.assign(Object.create(CurrencyLabel.prototype), {
			abbreviation: 'ABC',
			name: 'Alphabet Coins',
			removed: false,
		}));
		expect(transaction.currencyTo.abbreviation).toBe('XYZ');
		expect(transaction.submittedAt).toEqual(new Date('2024-01-31T12:30:00.123Z'));
		expect(transaction.handledAt).toEqual(new Date('2024-01-31T23:00:00Z'));
	});

	it('has no handledAt before it was handled', () => {
		const transaction = new Transaction(client, transactionData());

		expect(transaction.handledTimestamp).toBeNull();
		expect(transaction.handledAt).toBeNull();
	});

	it('keeps the client, but out of logs and JSON', () => {
		const transaction = new Transaction(client, transactionData());

		expect(transaction.client).toBe(client);
		expect(Object.keys(transaction)).not.toContain('client');
		expect(inspect(transaction)).not.toContain('DiscoinClient');
		expect(JSON.parse(JSON.stringify(transaction))).not.toHaveProperty('client');
	});

	it('prints like discoin.py', () => {
		expect(String(new Transaction(client, transactionData()))).toBe(`Transaction(${TRANSACTION_ID})`);
		expect(`${new FeedTransaction(client, feedTransactionData())}`).toBe(`FeedTransaction(${TRANSACTION_ID})`);
	});

	it.each(Object.values(TransactionStatus))('accepts the status %s', (status) => {
		expect(new Transaction(client, transactionData({ status })).status).toBe(status);
	});

	it.each([
		['an unknown status', { status: 'Lost' }, "'Lost' is not a valid TransactionStatus"],
		['a missing id', { id: undefined }, 'The Discoin API sent no id'],
		['an amount that is not a number', { amount: 'lots' }, 'amount'],
		['a user ID that is not an ID', { userId: 'someone' }, 'userId'],
		['a broken timestamp', { submittedAt: 'yesterday' }, 'is not a timestamp'],
		['a missing handledAt', { handledAt: undefined }, 'handledAt'],
		['a missing currency label', { toCurrency: undefined }, 'A currency label is not an object'],
		['a broken currency label', { fromCurrency: { abbreviation: 'ABC', name: 'A' } }, 'removed'],
	])('rejects %s', (_case, overrides, message) => {
		const data = Object.fromEntries(
			Object.entries(transactionData(overrides)).filter(([, value]) => value !== undefined),
		);

		expect(() => new Transaction(client, data)).toThrow(message);
		expect(() => new Transaction(client, data)).toThrow(TypeError);
	});

	it('rejects what is not an object', () => {
		expect(() => new Transaction(client, null)).toThrow(TypeError);
	});
});

describe('FeedTransaction', () => {
	it('has the currency UUIDs but no labels', () => {
		const transaction = new FeedTransaction(client, feedTransactionData());

		expect(transaction.currencyFromId).toBe(ABC_ID);
		expect(transaction).not.toHaveProperty('currencyFrom');
	});
});

describe('TransactionEvent', () => {
	it('reads an event without a trigger', () => {
		const event = new TransactionEvent(client, eventData(7));

		expect(event.id).toBe(7);
		expect(event.event).toBe('transaction.created');
		expect(event.attempt).toBe(1);
		expect(event.test).toBe(false);
		expect(event.transaction).toBeInstanceOf(FeedTransaction);
		expect(event.transaction.id).toBe('transaction-7');
		expect(event.transaction.client).toBe(client);
		expect(event.triggeredBy).toBeNull();
		expect(event.client).toBe(client);
		expect(Object.keys(event)).not.toContain('client');
		expect(String(event)).toBe('TransactionEvent(7)');
	});

	it('reads a trigger, with or without a bot', () => {
		const owner = new TransactionEvent(client, eventData(1, { triggeredBy: { kind: 'owner', botId: BOT_ID } }));
		const admins = new TransactionEvent(client, eventData(2, { triggeredBy: { kind: 'admins' } }));
		const nullTrigger = new TransactionEvent(client, eventData(3, { triggeredBy: null }));

		expect(owner.triggeredBy).toBeInstanceOf(EventTrigger);
		expect(owner.triggeredBy).toMatchObject({ kind: 'owner', botId: BOT_ID });
		expect(String(owner.triggeredBy)).toBe('EventTrigger(owner)');
		expect(admins.triggeredBy).toMatchObject({ kind: 'admins', botId: null });
		expect(nullTrigger.triggeredBy).toBeNull();
	});

	it('reads the attempt and the test flag', () => {
		const event = new TransactionEvent(client, eventData(1, { attempt: 4, test: true }));

		expect(event.attempt).toBe(4);
		expect(event.test).toBe(true);
	});

	it('passes an event name it does not know through', () => {
		expect(new TransactionEvent(client, eventData(1, { event: 'transaction.refunded' })).event).toBe('transaction.refunded');
	});

	it.each([
		['an ID that is a string', { id: '1' }],
		['an ID that is a float', { id: 1.5 }],
		['a name that is not a string', { event: 5 }],
		['a missing attempt', { attempt: undefined }],
		['an attempt that is a string', { attempt: '1' }],
		['an attempt that is a boolean', { attempt: true }],
		['a missing test flag', { test: undefined }],
		['a test flag that is a number', { test: 1 }],
		['a missing transaction', { transaction: undefined }],
		['a broken transaction', { transaction: { id: 'x' } }],
		['a trigger without a kind', { triggeredBy: { botId: BOT_ID } }],
		['a trigger kind that is not a string', { triggeredBy: { kind: 1 } }],
		['a bot ID that is not a string', { triggeredBy: { kind: 'owner', botId: 5 } }],
	])('rejects %s', (_case, overrides) => {
		expect(() => new TransactionEvent(client, eventData(1, overrides))).toThrow(TypeError);
	});
});

describe('Currency', () => {
	it('reads every field', () => {
		const currency = new Currency(currencyData());

		expect(currency).toMatchObject({
			id: ABC_ID,
			abbreviation: 'ABC',
			name: 'Alphabet Coins',
			valueHistory: [0.5, 0.75, 1],
			reserve: 1_000_000.5,
			active: true,
			change24h: -0.25,
		});
		expect(String(currency)).toBe('Currency(ABC)');
	});

	it('takes the last value of the history as its value', () => {
		expect(new Currency(currencyData()).value).toBe(1);
		expect(new Currency(currencyData({ valueHistory: [] })).value).toBeNull();
	});

	it.each([
		['an ID that is not a string', { id: 5 }],
		['a history that is not a list', { valueHistory: '1' }],
		['an active flag that is not a boolean', { active: 'yes' }],
		['a reserve that is not a number', { reserve: null }],
	])('rejects %s', (_case, overrides) => {
		expect(() => new Currency(currencyData(overrides))).toThrow(TypeError);
	});
});

describe('CurrencyLabel', () => {
	it('prints like discoin.py', () => {
		expect(String(new CurrencyLabel({ abbreviation: 'ABC', name: 'Alphabet Coins', removed: true }))).toBe(
			'CurrencyLabel(ABC)',
		);
	});
});
