import { describe, expect, it } from 'vitest';
import { Decimal, DiscoinClient, UndoneAction } from '../src/index.ts';
import { fakeLogger, TOKEN } from './helpers/bot.ts';
import { FakeApi, json, noContent } from './helpers/fake-api.ts';
import { OAT_ID, oatJson, TKT_ID, TRANSACTION_ID, transactionJson, USER_ID, undoneJson } from './helpers/fixtures.ts';

const PLAIN_TRANSACTION = expect.objectContaining({
	id: TRANSACTION_ID,
	userId: USER_ID,
	payout: new Decimal('23.5'),
});
const NEW_TRANSACTION = { userId: USER_ID, fromCurrency: 'OAT', toCurrency: 'TKT', amount: new Decimal('12.5') };

async function setUp() {
	const api = await FakeApi.start();
	const client = new DiscoinClient({ token: TOKEN, baseUrl: api.baseUrl, logger: fakeLogger() });

	return { api, client };
}

interface MethodCase {
	readonly name: string;
	readonly answer: ReturnType<typeof json>;
	readonly call: (client: DiscoinClient) => Promise<unknown>;
	readonly sends: string;
	readonly body?: unknown;
	readonly returns: unknown;
	readonly isPublic?: true;
}

const METHODS: readonly MethodCase[] = [
	{
		name: 'listCurrencies',
		answer: json(200, [oatJson]),
		call: (client) => client.listCurrencies(),
		sends: 'GET /currencies',
		returns: [expect.objectContaining({ id: OAT_ID, reserve: new Decimal(1250000) })],
		isPublic: true,
	},
	{
		name: 'getCurrency',
		answer: json(200, oatJson),
		call: (client) => client.getCurrency('OAT'),
		sends: 'GET /currencies/OAT',
		returns: { ...oatJson, reserve: new Decimal(1250000) },
		isPublic: true,
	},
	{
		name: 'getQuote',
		answer: json(200, { payout: 1.18 }),
		call: (client) => client.getQuote('OAT', 'TKT', new Decimal('12.5')),
		sends: `GET /quote?fromCurrencyId=${OAT_ID}&toCurrencyId=${TKT_ID}&amount=12.5`,
		returns: new Decimal('1.18'),
		isPublic: true,
	},
	{
		name: 'createTransaction',
		answer: json(201, transactionJson),
		call: (client) => client.createTransaction(NEW_TRANSACTION),
		sends: 'POST /transactions',
		body: { userId: USER_ID, fromCurrencyId: OAT_ID, toCurrencyId: TKT_ID, amount: '12.5' },
		returns: PLAIN_TRANSACTION,
	},
	{
		name: 'getTransaction',
		answer: json(200, transactionJson),
		call: (client) => client.getTransaction(TRANSACTION_ID),
		sends: `GET /transactions/${TRANSACTION_ID}`,
		returns: PLAIN_TRANSACTION,
	},
	{
		name: 'listPendingTransactions',
		answer: json(200, [transactionJson]),
		call: (client) => client.listPendingTransactions({ currency: 'TKT' }),
		sends: `GET /transactions/pending?currencyId=${TKT_ID}`,
		returns: [PLAIN_TRANSACTION],
	},
	{
		name: 'completeTransaction',
		answer: json(200, transactionJson),
		call: (client) => client.completeTransaction(TRANSACTION_ID),
		sends: `PATCH /transactions/${TRANSACTION_ID}`,
		body: { status: 'Completed' },
		returns: PLAIN_TRANSACTION,
	},
	{
		name: 'refundTransaction',
		answer: json(200, transactionJson),
		call: (client) => client.refundTransaction(TRANSACTION_ID),
		sends: `PATCH /transactions/${TRANSACTION_ID}`,
		body: { status: 'Refunded' },
		returns: PLAIN_TRANSACTION,
	},
	{
		name: 'listUndoneTransactions',
		answer: json(200, [undoneJson]),
		call: (client) => client.listUndoneTransactions({ currency: 'oat', limit: 7 }),
		sends: `GET /transactions/undone?currencyId=${OAT_ID}&limit=7`,
		returns: [expect.objectContaining({ id: TRANSACTION_ID, action: 'GiveBack' })],
	},
	{
		name: 'markTransactionHandled',
		answer: noContent,
		call: (client) => client.markTransactionHandled(TRANSACTION_ID, UndoneAction.TakeBack),
		sends: `PUT /transactions/${TRANSACTION_ID}/handled?action=TakeBack`,
		returns: undefined,
	},
];

describe('requests', () => {
	it.each(METHODS)('1, 2. $name sends its request, with the token only where it belongs', async (method) => {
		const { api, client } = await setUp();
		const [route = ''] = method.sends.split('?');
		api.on(route, method.answer);

		const result = await method.call(client);

		const request = api.requests.at(-1);
		expect(result).toEqual(method.returns);
		expect(api.routes.at(-1)).toBe(method.sends);
		expect(request?.body).toEqual(method.body);
		expect(request?.headers['content-type']).toBe(method.body ? 'application/json' : undefined);
		expect(request?.headers.accept).toBe('application/json');
		expect(request?.headers['user-agent']).toMatch(/^discoin-javascript\/\d+\.\d+\.\d+/);
		expect(request?.headers.authorization).toBe(method.isPublic ? undefined : `Bearer ${TOKEN}`);
	});

	it('2. sends no token with the lookups of a method that needs one', async () => {
		const { api, client } = await setUp();
		api.on('POST /transactions', json(201, transactionJson));

		await client.createTransaction(NEW_TRANSACTION);

		expect(api.requests.map(({ headers }) => headers.authorization)).toEqual([undefined, undefined, `Bearer ${TOKEN}`]);
	});

	it('3. leaves out optional parameters that are not given', async () => {
		const { api, client } = await setUp();
		api.lists([], []);

		await client.listPendingTransactions();
		await client.listUndoneTransactions();
		await client.listUndoneTransactions({ limit: 1 });

		expect(api.routes).toEqual([
			'GET /transactions/pending',
			'GET /transactions/undone',
			'GET /transactions/undone?limit=1',
		]);
	});

	it('4. percent encodes a value in a path', async () => {
		const { api, client } = await setUp();
		api.on('GET /currencies/a%20b%2Fc', json(200, oatJson));

		await client.getCurrency('a b/c');

		expect(api.routes).toEqual(['GET /currencies/a%20b%2Fc']);
	});

	it.each(['', '.', '..'])('4. refuses %j in a path and sends nothing', async (value) => {
		const { api, client } = await setUp();

		await expect(client.getCurrency(value)).rejects.toThrow(TypeError);
		await expect(client.createTransaction({ ...NEW_TRANSACTION, toCurrency: value })).rejects.toThrow(TypeError);
		await expect(client.completeTransaction(value)).rejects.toThrow(TypeError);
		expect(api.requests).toEqual([]);
	});

	it('5. takes a base URL with a slash at the end', async () => {
		const { api } = await setUp();
		const client = new DiscoinClient({ token: TOKEN, baseUrl: `${api.baseUrl}/` });

		await client.getCurrency('OAT');

		expect(api.requests[0]?.url).toBe('/api/currencies/OAT');
	});

	it('26. looks up both abbreviations in order, on every call', async () => {
		const { api, client } = await setUp();
		api.on('POST /transactions', json(201, transactionJson));
		const conversion = { ...NEW_TRANSACTION, fromCurrency: 'oat' };

		await client.createTransaction(conversion);
		await client.createTransaction(conversion);

		const once = ['GET /currencies/oat', 'GET /currencies/TKT', 'POST /transactions'];
		expect(api.routes).toEqual([...once, ...once]);
		expect(api.requests[2]?.body).toMatchObject({ fromCurrencyId: OAT_ID, toCurrencyId: TKT_ID });
	});

	it('26. raises the 404 of the second lookup and posts nothing', async () => {
		const { api, client } = await setUp();
		api.on('GET /currencies/ZZZ', json(404, { status: 404, message: 'No currency called ZZZ.', field: null }));

		const creating = client.createTransaction({ ...NEW_TRANSACTION, toCurrency: 'ZZZ' });

		await expect(creating).rejects.toMatchObject({ name: 'ApiError', status: 404, message: 'No currency called ZZZ.' });
		expect(api.routes).toEqual(['GET /currencies/OAT', 'GET /currencies/ZZZ']);
	});

	it('does not follow a redirect', async () => {
		const { api, client } = await setUp();
		api.on('GET /currencies', json(302, null, { Location: '/api/currencies/OAT' }));

		await expect(client.listCurrencies()).rejects.toMatchObject({ status: 302, message: 'HTTP 302' });
		expect(api.requests).toHaveLength(1);
	});
});
