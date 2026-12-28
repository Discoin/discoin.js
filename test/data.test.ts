import { describe, expect, it } from 'vitest';
import { decodeTransactionEvent } from '../src/decode.ts';
import { Decimal, DiscoinClient, InvalidDataError } from '../src/index.ts';
import { fakeLogger, TOKEN } from './helpers/bot.ts';
import { FakeApi, json, noContent, text } from './helpers/fake-api.ts';
import {
	eventJson,
	eventTransactionJson,
	type Json,
	OAT_ID,
	oatJson,
	TKT_ID,
	TRANSACTION_ID,
	transactionJson,
	USER_ID,
	without,
} from './helpers/fixtures.ts';

const BOT_ID = '019a8b20-1a01-7c10-9e01-6a1b2c3d4e01';

async function setUp() {
	const api = await FakeApi.start();
	const client = new DiscoinClient({ token: TOKEN, baseUrl: api.baseUrl, logger: fakeLogger() });

	return { api, client };
}

async function readTransaction(transaction: Json) {
	const { api, client } = await setUp();
	api.lists([transaction], []);
	const [decoded] = await client.listPendingTransactions();

	return decoded;
}

describe('data', () => {
	it.each([
		['2026-11-20T14:02:11Z', Date.UTC(2026, 10, 20, 14, 2, 11)],
		['2026-11-20T15:30:00.250000Z', Date.UTC(2026, 10, 20, 15, 30, 0, 250)],
		['2026-11-20T15:30:00.2Z', Date.UTC(2026, 10, 20, 15, 30, 0, 200)],
		['2026-11-20T15:30:00.999999999Z', Date.UTC(2026, 10, 20, 15, 30, 0, 999)],
	])('6. decodes the timestamp %s', async (submittedAt, moment) => {
		const transaction = await readTransaction({ ...transactionJson, submittedAt });

		expect(transaction?.submittedAt.getTime()).toBe(moment);
	});

	it.each([
		'2026-11-20',
		'2026-11-20T14:02:11',
		'2026-11-20T14:02:11+00:00',
		'2026-02-30T14:02:11Z',
		'2026-13-20T14:02:11Z',
		'2026-11-20T15:30:00.0000000001Z',
	])('6. refuses the timestamp %s', async (submittedAt) => {
		await expect(readTransaction({ ...transactionJson, submittedAt })).rejects.toThrow(InvalidDataError);
	});

	it('7. keeps an unknown status and ignores an extra field', async () => {
		const transaction = await readTransaction({ ...transactionJson, status: 'Paused', extra: 1 });

		expect(transaction?.status).toBe('Paused');
		expect(transaction).not.toHaveProperty('extra');
	});

	it('7. decodes the base event to all its fields', () => {
		expect(decodeTransactionEvent(eventJson)).toEqual({
			id: 41,
			attempt: 1,
			event: 'transaction.created',
			test: false,
			transaction: {
				id: TRANSACTION_ID,
				userId: USER_ID,
				fromCurrencyId: OAT_ID,
				toCurrencyId: TKT_ID,
				amount: new Decimal(250),
				payout: new Decimal('23.5'),
				status: 'Pending',
				submittedAt: new Date('2026-11-20T14:02:11.507Z'),
				handledAt: null,
			},
			triggeredBy: null,
		});
	});

	it('7. decodes a handledAt, a trigger and an unknown event name', () => {
		const event = decodeTransactionEvent({
			...eventJson,
			event: 'transaction.paused',
			transaction: { ...eventTransactionJson, handledAt: '2026-11-20T15:30:00Z' },
			triggeredBy: { kind: 'owner', botId: BOT_ID },
		});

		expect(event.event).toBe('transaction.paused');
		expect(event.transaction.handledAt).toEqual(new Date('2026-11-20T15:30:00Z'));
		expect(event.triggeredBy).toEqual({ kind: 'owner', botId: BOT_ID });
	});

	it.each([{ kind: 'admins' }, { kind: 'admins', botId: null }])('7. decodes the trigger %j', (triggeredBy) => {
		expect(decodeTransactionEvent({ ...eventJson, triggeredBy }).triggeredBy).toEqual({
			kind: 'admins',
			botId: null,
		});
	});

	it.each<[string, Json]>([
		['no payout', without(transactionJson, 'payout')],
		['a number as userId', { ...transactionJson, userId: 412358906715234 }],
		['no handledAt', without(transactionJson, 'handledAt')],
		['a string as amount', { ...transactionJson, amount: '250' }],
		['no label', { ...transactionJson, toCurrency: null }],
		['a label without removed', { ...transactionJson, toCurrency: { abbreviation: 'TKT', name: 'Tickets' } }],
	])('8. refuses a transaction with %s', async (_name, transaction) => {
		await expect(readTransaction(transaction)).rejects.toThrow(InvalidDataError);
	});

	it('8. refuses an answer that is not JSON or not a list', async () => {
		const { api, client } = await setUp();
		api.on('GET /currencies', text(200, '<html>'), json(200, { currencies: [] }));

		await expect(client.listCurrencies()).rejects.toMatchObject({
			name: 'InvalidDataError',
			cause: expect.any(SyntaxError),
		});
		await expect(client.listCurrencies()).rejects.toThrow(InvalidDataError);
		expect(api.requests).toHaveLength(2);
	});

	it('9. takes a 204 with a JSON content type and no body as a success', async () => {
		const { api, client } = await setUp();
		api.on(`PUT /transactions/${TRANSACTION_ID}/handled`, noContent);

		await expect(client.markTransactionHandled(TRANSACTION_ID, 'GiveBack')).resolves.toBeUndefined();
	});

	it('gives models that are read only', async () => {
		const transaction = await readTransaction(transactionJson);

		expect(Object.isFrozen(transaction)).toBe(true);
		expect(Object.isFrozen(transaction?.fromCurrency)).toBe(true);
	});
});

describe('money', () => {
	it('25. decodes a reserve without losing a digit', async () => {
		const { api, client } = await setUp();
		api.on('GET /currencies/OAT', (response) => {
			response.end(JSON.stringify({ ...oatJson, reserve: 0 }).replace('"reserve":0', '"reserve":99999999999999.98'));
		});

		expect((await client.getCurrency('OAT')).reserve.toFixed()).toBe('99999999999999.98');
	});

	it('25. sends the sum of 0.1 and 0.2 as 0.3', async () => {
		const { api, client } = await setUp();
		api.on('POST /transactions', json(201, transactionJson));
		api.on('GET /quote', json(200, { payout: 1 }));
		const amount = new Decimal('0.1').plus('0.2');

		await client.createTransaction({ userId: USER_ID, fromCurrency: 'OAT', toCurrency: 'TKT', amount });
		await client.getQuote('OAT', 'TKT', amount);

		expect(api.requests[2]?.body).toMatchObject({ amount: '0.3' });
		expect(api.routes.at(-1)).toMatch(/&amount=0\.3$/);
	});

	it.each([
		['a float', 0.3, TypeError],
		['1e-101', new Decimal('1e-101'), RangeError],
		['1e101', new Decimal('1e101'), RangeError],
	])('25. refuses %s as the amount and sends nothing', async (_name, value, error) => {
		const { api, client } = await setUp();
		const amount = value as Decimal;

		await expect(
			client.createTransaction({ userId: USER_ID, fromCurrency: 'OAT', toCurrency: 'TKT', amount }),
		).rejects.toThrow(error);
		await expect(client.getQuote('OAT', 'TKT', amount)).rejects.toThrow(error);
		expect(api.requests).toEqual([]);
	});

	it('writes an amount without an exponent', async () => {
		const { api, client } = await setUp();
		api.on('GET /quote', json(200, { payout: 1 }));

		await client.getQuote('OAT', 'TKT', new Decimal('1e-10'));

		expect(api.routes.at(-1)).toMatch(/&amount=0\.0000000001$/);
	});
});
