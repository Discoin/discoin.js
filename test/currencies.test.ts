import { describe, expect, it } from 'vitest';
import { BadRequest, Collection, Currency } from '../src/index.ts';
import { apiError, createClient, json } from './helpers/fake-api.ts';
import { ABC_ID, XYZ_ID, currencyData } from './helpers/fixtures.ts';

describe('currencies.fetch', () => {
	it('fetches every currency without the token, keyed by ID in the order of the API', async () => {
		const { client, api } = createClient();
		api.on(
			'GET',
			'/currencies',
			json([currencyData({ id: XYZ_ID, abbreviation: 'XYZ' }), currencyData({ id: ABC_ID, abbreviation: 'ABC' })]),
		);

		const currencies = await client.currencies.fetch();

		expect(currencies).toBeInstanceOf(Collection);
		expect([...currencies.keys()]).toEqual([XYZ_ID, ABC_ID]);
		expect(currencies.get(ABC_ID)).toBeInstanceOf(Currency);
		expect(currencies.find((currency) => currency.abbreviation === 'XYZ')?.id).toBe(XYZ_ID);
		expect(api.requests[0]?.headers.has('Authorization')).toBe(false);
	});

	it('throws a TypeError when the API sends no list', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies', json({}));

		await expect(client.currencies.fetch()).rejects.toThrow('The Discoin API sent no list of currencies');
	});
});

describe('currencies.fetchId', () => {
	it('looks up a code in upper case, escaped', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/AB%2FC', json(currencyData({ id: 'odd' })));

		await expect(client.currencies.fetchId('ab/c')).resolves.toBe('odd');
		expect(api.requests[0]?.headers.has('Authorization')).toBe(false);
	});

	it('throws the 404 of an unknown code', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/NOP', apiError(404, 'Currency not found'));

		await expect(client.currencies.fetchId('nop')).rejects.toBeInstanceOf(BadRequest);
	});

	it('throws a TypeError for a currency without an ID', async () => {
		const { client, api } = createClient();
		api.on('GET', '/currencies/ABC', json({ abbreviation: 'ABC' }));

		await expect(client.currencies.fetchId('ABC')).rejects.toThrow('The Discoin API sent no id');
	});
});
