import { Collection } from '../collection.ts';
import type { DiscoinClient } from '../client.ts';
import type { REST } from '../rest.ts';
import { Currency } from '../structures/currency.ts';
import { requireObject, requireString } from '../util.ts';

/**
 * The currency routes of the API, as `client.currencies`.
 */
export class CurrencyManager {
	/** The client of this manager. */
	declare readonly client: DiscoinClient;
	readonly #rest: REST;

	constructor(client: DiscoinClient, rest: REST) {
		Object.defineProperty(this, 'client', { value: client });
		this.#rest = rest;
	}

	/**
	 * Fetch every currency of Discoin.
	 *
	 * @returns The currencies, keyed by ID, in the order of the API
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async fetch(): Promise<Collection<string, Currency>> {
		const data = await this.#rest.requestJSON('GET', '/currencies');
		if (!Array.isArray(data)) {
			throw new TypeError('The Discoin API sent no list of currencies');
		}

		return new Collection(
			data.map((currencyData: unknown) => {
				const currency = new Currency(currencyData);

				return [currency.id, currency] as const;
			}),
		);
	}

	/**
	 * Fetch the UUID of the currency with a 3 letter code, in any case.
	 *
	 * @throws {BadRequest} If the API returns a 4**, a 404 if no currency has that code
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async fetchId(code: string): Promise<string> {
		const data = await this.#rest.requestJSON('GET', `/currencies/${encodeURIComponent(code.toUpperCase())}`);

		return requireString(requireObject(data, 'A currency'), 'id');
	}
}
