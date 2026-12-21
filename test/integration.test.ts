import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiscoinClient, NetworkError, WebTimeoutError, neverReachedApi } from '../src/index.ts';
import { TOKEN } from './helpers/fake-api.ts';
import { ABC_ID, TRANSACTION_ID, USER_ID, XYZ_ID, transactionData } from './helpers/fixtures.ts';
import { LocalServer, refusingApi, sendJSON } from './helpers/http-server.ts';

// These tests send real requests with the global fetch to a server on localhost, on real timers

let server: LocalServer;

beforeEach(async () => {
	server = await LocalServer.start();
});

afterEach(async () => {
	await server.close();
});

describe('with a real HTTP server', () => {
	it('creates a transaction and marks it completed', async () => {
		server.handle((request, response) => {
			switch (`${request.method} ${request.url}`) {
				case 'GET /api/currencies/ABC':
					sendJSON(response, 200, { id: ABC_ID });
					break;
				case 'GET /api/currencies/XYZ':
					sendJSON(response, 200, { id: XYZ_ID });
					break;
				case 'POST /api/transactions':
					sendJSON(response, 201, transactionData());
					break;
				case `PATCH /api/transactions/${TRANSACTION_ID}`:
					sendJSON(response, 200, transactionData({ status: 'Completed', handledAt: '2024-02-01T00:00:00.000000Z' }));
					break;
				default:
					sendJSON(response, 404, { status: 404, message: 'Not found', field: null });
			}
		});
		const client = new DiscoinClient({ token: TOKEN, currency: 'abc', rest: { api: server.api } });

		const transaction = await client.transactions.create({ to: 'xyz', amount: 100.5, user: { id: USER_ID } });
		const completed = await transaction.markCompleted();

		expect(completed.status).toBe('Completed');
		expect(completed.handledAt).toEqual(new Date('2024-02-01T00:00:00Z'));
		expect(server.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
			'GET /api/currencies/ABC',
			'GET /api/currencies/XYZ',
			'POST /api/transactions',
			`PATCH /api/transactions/${TRANSACTION_ID}`,
		]);
		expect(server.requests[2]).toMatchObject({
			headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
			body: { userId: USER_ID, fromCurrencyId: ABC_ID, toCurrencyId: XYZ_ID, amount: 100.5 },
		});
		expect(server.requests[0]?.headers.authorization).toBeUndefined();
		expect(server.requests[0]?.headers['user-agent']).toMatch(/^discoin\.js\//);
	});

	it('retries a 500 and gets the 200 after it', async () => {
		let attempts = 0;
		server.handle((_request, response) => {
			attempts += 1;
			if (attempts === 1) {
				sendJSON(response, 500, { status: 500, message: 'Internal', field: null });
			} else {
				sendJSON(response, 200, []);
			}
		});
		const warnings: string[] = [];
		const client = new DiscoinClient({ token: TOKEN, rest: { api: server.api } });
		client.on('warn', (message) => warnings.push(message));

		const currencies = await client.currencies.fetch();

		expect(currencies.size).toBe(0);
		expect(attempts).toBe(2);
		expect(warnings).toHaveLength(1);
	}, 10_000);

	it('times out an attempt that gets no response', async () => {
		server.handle(() => {
			// Never answers
		});
		const client = new DiscoinClient({ token: TOKEN, rest: { api: server.api, timeout: 100, retries: 0 } });

		const error = await client.currencies.fetch().catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(WebTimeoutError);
		expect(neverReachedApi(error)).toBe(false);
	});

	it('marks a handled transaction with an empty response', async () => {
		server.handle((_request, response) => {
			response.writeHead(204).end();
		});
		const client = new DiscoinClient({ token: TOKEN, rest: { api: server.api } });

		await expect(client.transactions.markHandled(TRANSACTION_ID)).resolves.toBeUndefined();
		expect(server.requests[0]?.method).toBe('PUT');
	});
});

describe('without a server', () => {
	it('throws a NetworkError for a refused connection that never reached the API', async () => {
		const client = new DiscoinClient({ token: TOKEN, rest: { api: await refusingApi(), retries: 0 } });

		const error = await client.currencies.fetch().catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(NetworkError);
		expect(neverReachedApi(error)).toBe(true);
	});

	it('retries the creation of a transaction when the connection is refused', async () => {
		const client = new DiscoinClient({ token: TOKEN, rest: { api: await refusingApi(), retries: 1 } });
		const warnings: string[] = [];
		client.on('warn', (message) => warnings.push(message));

		// The currency lookups fail first, but each one is retried once, like the creation would be
		const error = await client.transactions.create({ to: 'XYZ', amount: 1, user: USER_ID, from: 'ABC' }).catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(NetworkError);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toMatch(/^A Discoin API request failed, retrying in 1 seconds: NetworkError: /);
	}, 10_000);
});
