import { describe, expect, it } from 'vitest';
import {
	BadRequest,
	Collection,
	FeedTransaction,
	Transaction,
	TransactionStatus,
} from '../src/index.ts';
import { TOKEN, apiError, createClient, empty, json } from './helpers/fake-api.ts';
import { ABC_ID, TRANSACTION_ID, USER_ID, XYZ_ID, feedTransactionData, transactionData } from './helpers/fixtures.ts';

describe('transactions.fetchPending', () => {
	it('fetches the pending transactions of every currency, with the token', async () => {
		const { client, api } = createClient();
		api.on('GET', '/transactions/pending', json([transactionData({ id: 'b' }), transactionData({ id: 'a' })]));

		const pending = await client.transactions.fetchPending();

		expect(pending).toBeInstanceOf(Collection);
		expect([...pending.keys()]).toEqual(['b', 'a']);
		expect(pending.first()).toBeInstanceOf(Transaction);
		expect(pending.first()?.client).toBe(client);
		expect(api.requests[0]?.url).toBe('https://discoin.test/api/transactions/pending');
		expect(api.requests[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it('looks the currency up without the token, in upper case, then filters by its ID', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('GET', '/transactions/pending', json([]));

		const pending = await client.transactions.fetchPending({ currency: 'xyz' });

		expect(pending.size).toBe(0);
		expect(api.calls).toEqual(['GET /currencies/XYZ', 'GET /transactions/pending']);
		expect(api.requests[0]?.headers.has('Authorization')).toBe(false);
		expect(api.requests[1]?.query.get('currencyId')).toBe(XYZ_ID);
	});

	it('throws the 403 for a currency the bot does not run', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('GET', '/transactions/pending', apiError(403, 'Forbidden'));

		await expect(client.transactions.fetchPending({ currency: 'XYZ' })).rejects.toMatchObject({ status: 403 });
	});

	it('throws a TypeError when the API sends no list', async () => {
		const { client, api } = createClient();
		api.on('GET', '/transactions/pending', json({ transactions: [] }));

		await expect(client.transactions.fetchPending()).rejects.toThrow('The Discoin API sent no list of transactions');
	});
});

describe('transactions.fetchUndone', () => {
	it('fetches without a query by default', async () => {
		const { client, api } = createClient();
		api.on('GET', '/transactions/undone', json([transactionData({ status: 'Refunded' })]));

		const undone = await client.transactions.fetchUndone();

		expect(undone.get(TRANSACTION_ID)?.status).toBe(TransactionStatus.Refunded);
		expect(api.requests[0]?.url).toBe('https://discoin.test/api/transactions/undone');
		expect(api.requests[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it('sends the currency ID, then the limit', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.on('GET', '/transactions/undone', json([]));

		await client.transactions.fetchUndone({ currency: 'abc', limit: 10 });

		expect(api.requests[1]?.url).toBe(`https://discoin.test/api/transactions/undone?currencyId=${ABC_ID}&limit=10`);
	});

	it('sends a limit alone', async () => {
		const { client, api } = createClient();
		api.on('GET', '/transactions/undone', json([]));

		await client.transactions.fetchUndone({ limit: 100 });

		expect(api.requests[0]?.url).toBe('https://discoin.test/api/transactions/undone?limit=100');
	});
});

describe('transactions.create', () => {
	it('looks up the currency from, then the one to, then creates the transaction', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('POST', '/transactions', json(transactionData()));

		const transaction = await client.transactions.create({ to: 'xyz', amount: 100.5, user: USER_ID });

		expect(transaction).toBeInstanceOf(Transaction);
		expect(transaction.currencyTo.abbreviation).toBe('XYZ');
		expect(api.calls).toEqual(['GET /currencies/ABC', 'GET /currencies/XYZ', 'POST /transactions']);
		expect(api.requests[2]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
		expect(api.requests[2]?.body).toEqual({
			userId: USER_ID,
			fromCurrencyId: ABC_ID,
			toCurrencyId: XYZ_ID,
			amount: 100.5,
		});
	});

	it.each([
		['a discord.js User', { id: USER_ID, username: 'someone', bot: false }],
		['a discord.js GuildMember', { id: USER_ID, user: { id: USER_ID }, nickname: null }],
		['an ID', USER_ID],
	])('takes the user as %s', async (_case, user) => {
		const { client, api } = createClient();
		api.always('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.always('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('POST', '/transactions', json(transactionData()));

		await client.transactions.create({ to: 'XYZ', amount: 1, user });

		expect(api.requestsTo('POST', '/transactions')[0]?.body).toHaveProperty('userId', USER_ID);
	});

	it('sends a user ID given as a number as a string, like discoin.py', async () => {
		const { client, api } = createClient();
		api.always('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.always('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('POST', '/transactions', json(transactionData()));

		await client.transactions.create({ to: 'XYZ', amount: 1, user: 1234 as unknown as string });

		expect(api.requestsTo('POST', '/transactions')[0]?.body).toHaveProperty('userId', '1234');
	});

	it('takes from over the currency of the client, in any case', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/DEF', json({ id: 'def-id' }));
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('POST', '/transactions', json(transactionData()));

		await client.transactions.create({ to: 'XYZ', amount: 1, user: USER_ID, from: 'def' });

		expect(api.requests[2]?.body).toHaveProperty('fromCurrencyId', 'def-id');
	});

	it('throws a TypeError without from on a client without a currency, before any request', async () => {
		const { client, api } = createClient({ currency: undefined });

		await expect(client.transactions.create({ to: 'XYZ', amount: 1, user: USER_ID })).rejects.toThrow(
			new TypeError('from is required when the client was created without a currency'),
		);
		expect(api.requests).toHaveLength(0);
	});

	it('stops at the first lookup that fails', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', apiError(404, 'Not found'));

		await expect(client.transactions.create({ to: 'XYZ', amount: 1, user: USER_ID })).rejects.toBeInstanceOf(BadRequest);
		expect(api.calls).toEqual(['GET /currencies/ABC']);
	});

	it('throws the 403 of a blocked user', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('POST', '/transactions', apiError(403, 'User is blocked'));

		await expect(client.transactions.create({ to: 'XYZ', amount: 1, user: USER_ID })).rejects.toMatchObject({
			status: 403,
			apiMessage: 'User is blocked',
		});
	});
});

describe('transactions.quote', () => {
	it('fetches the payout without the token', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('GET', '/quote', json({ payout: '42.5' }));

		await expect(client.transactions.quote({ to: 'xyz', amount: 100 })).resolves.toBe(42.5);
		expect(api.requests[2]?.url).toBe(
			`https://discoin.test/api/quote?fromCurrencyId=${ABC_ID}&toCurrencyId=${XYZ_ID}&amount=100`,
		);
		expect(api.requests[2]?.headers.has('Authorization')).toBe(false);
	});

	it('throws a TypeError without from on a client without a currency', async () => {
		const { client } = createClient({ currency: undefined });

		await expect(client.transactions.quote({ to: 'XYZ', amount: 1 })).rejects.toBeInstanceOf(TypeError);
	});

	it('throws a TypeError for a quote without a payout', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', json({ id: ABC_ID }));
		api.on('GET', '/currencies/XYZ', json({ id: XYZ_ID }));
		api.on('GET', '/quote', json({}));

		await expect(client.transactions.quote({ to: 'XYZ', amount: 1, from: 'ABC' })).rejects.toThrow('payout');
	});
});

describe('marking transactions', () => {
	it.each([
		['markCompleted', TransactionStatus.Completed],
		['markRefunded', TransactionStatus.Refunded],
	] as const)('%s sends the status %s and returns the updated transaction', async (method, status) => {
		const { client, api } = createClient();
		api.on('PATCH', `/transactions/${TRANSACTION_ID}`, json(transactionData({ status })));

		const updated = await client.transactions[method](TRANSACTION_ID);

		expect(updated.status).toBe(status);
		expect(api.requests[0]?.body).toEqual({ status });
		expect(api.requests[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it('markHandled sends a PUT without a body and returns nothing', async () => {
		const { client, api } = createClient();
		api.on('PUT', `/transactions/${TRANSACTION_ID}/handled`, empty());

		await expect(client.transactions.markHandled(TRANSACTION_ID)).resolves.toBeUndefined();
		expect(api.requests[0]?.body).toBeNull();
		expect(api.requests[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it('throws the 400 of a transaction that is no longer pending', async () => {
		const { client, api } = createClient();
		api.on('PATCH', `/transactions/${TRANSACTION_ID}`, apiError(400, 'Transaction is not pending'));

		await expect(client.transactions.markCompleted(TRANSACTION_ID)).rejects.toMatchObject({ status: 400 });
	});

	it('escapes the ID in the path', async () => {
		const { client, api } = createClient();
		api.on('PUT', '/transactions/a%2Fb%3Fc/handled', empty());

		await client.transactions.markHandled('a/b?c');

		expect(api.requests[0]?.url).toBe('https://discoin.test/api/transactions/a%2Fb%3Fc/handled');
	});

	it.each([
		['markCompleted', 'PATCH', `/transactions/${TRANSACTION_ID}`, json(transactionData({ status: 'Completed' }))],
		['markRefunded', 'PATCH', `/transactions/${TRANSACTION_ID}`, json(transactionData({ status: 'Refunded' }))],
		['markHandled', 'PUT', `/transactions/${TRANSACTION_ID}/handled`, empty()],
	] as const)('%s also works on the transaction itself', async (method, httpMethod, path, response) => {
		const { client, api } = createClient();
		api.on(httpMethod, path, response);

		await new FeedTransaction(client, feedTransactionData())[method]();

		expect(api.calls).toEqual([`${httpMethod} ${path}`]);
	});

	it('resolves the ID of a transaction or a string', () => {
		const { client } = createClient();

		expect(client.transactions.resolveId('id')).toBe('id');
		expect(client.transactions.resolveId(new Transaction(client, transactionData()))).toBe(TRANSACTION_ID);
	});
});
