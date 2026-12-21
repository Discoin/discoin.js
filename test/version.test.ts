import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import * as discoin from '../src/index.ts';
import { DiscoinClient } from '../src/index.ts';
import { API, FakeApi, createClient, json } from './helpers/fake-api.ts';

describe('the package', () => {
	it('exports the version of package.json', async () => {
		const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
			version: string;
		};

		expect(discoin.version).toBe(packageJson.version);
	});

	it('exports the same names as before', () => {
		expect(Object.keys(discoin).sort()).toMatchInlineSnapshot(`
			[
			  "BadRequest",
			  "BaseTransaction",
			  "Collection",
			  "Currency",
			  "CurrencyLabel",
			  "CurrencyManager",
			  "DefaultRestOptions",
			  "DiscoinAPIError",
			  "DiscoinClient",
			  "DiscoinError",
			  "DiscoinEvents",
			  "EventManager",
			  "EventStatus",
			  "EventTrigger",
			  "EventType",
			  "FeedTransaction",
			  "InternalServerError",
			  "NetworkError",
			  "REST",
			  "RateLimited",
			  "Transaction",
			  "TransactionEvent",
			  "TransactionManager",
			  "TransactionStatus",
			  "TriggerKind",
			  "WebTimeoutError",
			  "isRetryable",
			  "neverReachedApi",
			  "version",
			]
		`);
	});

	it('returns the same Collection class that discord.js exports, so instanceof works across both', async () => {
		const discordJs = await import('discord.js');
		const { client } = createClient();
		const api = new FakeApi();
		const fetching = new DiscoinClient({ token: 'token', rest: { api: API, makeRequest: api.makeRequest } });
		api.on('GET', '/currencies', json([]));

		expect(discoin.Collection).toBe(discordJs.Collection);
		expect(await fetching.currencies.fetch()).toBeInstanceOf(discordJs.Collection);
		expect(client.currency).toBe('ABC');
	});
});
