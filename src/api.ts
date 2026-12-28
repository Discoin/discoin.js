import type { Decimal } from 'decimal.js';
import { TransactionStatus } from './constants.ts';
import { decodeCurrency, decodeItems, decodePayout, decodeTransaction, parseJson } from './decode.ts';
import { ApiError, DiscoinError, type InvalidDataError, type NetworkError, OutcomeUnknownError } from './errors.ts';
import { type HttpClient, isServerError, wasNeverSent } from './http.ts';
import type { Currency, NewTransaction, Transaction } from './models.ts';
import { moneyToText } from './money.ts';

const PATHS_OF_ANOTHER_ROUTE: ReadonlySet<string> = new Set(['', '.', '..']);

type Signal = AbortSignal | undefined;

export type Conversion = Omit<NewTransaction, 'userId'>;

export interface UndoneFilter {
	readonly currency?: string | undefined;
	readonly limit?: number | undefined;
}

interface ConversionFields {
	readonly fromCurrencyId: string;
	readonly toCurrencyId: string;
	readonly amount: string;
}

function pathSegment(value: string): string {
	if (PATHS_OF_ANOTHER_ROUTE.has(value)) {
		throw new TypeError(`An abbreviation or ID can't be ${JSON.stringify(value)}`);
	}

	return encodeURIComponent(value);
}

function currencyPath(abbreviation: string): string {
	return `/currencies/${pathSegment(abbreviation)}`;
}

function mayHaveCreated(error: unknown): error is ApiError | InvalidDataError | NetworkError {
	if (error instanceof ApiError) return isServerError(error);

	return error instanceof DiscoinError && !wasNeverSent(error);
}

/**
 * The routes of the API. It is apart from the client, so that a bot that replaces a method of the client can't change
 * what `run` does.
 */
export class DiscoinApi {
	readonly #http: HttpClient;

	constructor(http: HttpClient) {
		this.#http = http;
	}

	async listCurrencies(signal: Signal): Promise<Currency[]> {
		const answer = await this.#http.send({ method: 'GET', path: '/currencies', authenticated: false, signal });

		return decodeItems(parseJson(answer)).map(decodeCurrency);
	}

	async getCurrency(abbreviation: string, signal: Signal): Promise<Currency> {
		return await this.#getCurrencyAt(currencyPath(abbreviation), signal);
	}

	async getQuote(conversion: Conversion, signal: Signal): Promise<Decimal> {
		const fields = await this.#lookUpConversion(conversion, signal);
		const answer = await this.#http.send({
			method: 'GET',
			path: '/quote',
			query: { ...fields },
			authenticated: false,
			signal,
		});

		return decodePayout(parseJson(answer));
	}

	async createTransaction(newTransaction: NewTransaction, signal: Signal): Promise<Transaction> {
		const fields = await this.#lookUpConversion(newTransaction, signal);

		try {
			const answer = await this.#http.sendOnce({
				method: 'POST',
				path: '/transactions',
				body: { userId: newTransaction.userId, ...fields },
				authenticated: true,
				signal,
			});

			return decodeTransaction(parseJson(answer));
		} catch (error) {
			throw mayHaveCreated(error) ? new OutcomeUnknownError(error) : error;
		}
	}

	async getTransaction(id: string, signal: Signal): Promise<Transaction> {
		const path = `/transactions/${pathSegment(id)}`;

		return decodeTransaction(parseJson(await this.#http.send({ method: 'GET', path, authenticated: true, signal })));
	}

	async listPendingItems(currency: string | undefined, signal: Signal): Promise<readonly unknown[]> {
		const currencyId = await this.#findCurrencyId(currency, signal);

		return await this.#listItems('/transactions/pending', { currencyId }, signal);
	}

	async listUndoneItems({ currency, limit }: UndoneFilter, signal: Signal): Promise<readonly unknown[]> {
		const currencyId = await this.#findCurrencyId(currency, signal);

		return await this.#listItems('/transactions/undone', { currencyId, limit: limit?.toString() }, signal);
	}

	completeTransaction(id: string, signal?: Signal): Promise<Transaction> {
		return this.#answerTransaction(id, TransactionStatus.Completed, signal);
	}

	refundTransaction(id: string, signal?: Signal): Promise<Transaction> {
		return this.#answerTransaction(id, TransactionStatus.Refunded, signal);
	}

	async markTransactionHandled(id: string, action: string, signal?: Signal): Promise<void> {
		await this.#http.send({
			method: 'PUT',
			path: `/transactions/${pathSegment(id)}/handled`,
			query: { action },
			authenticated: true,
			signal,
		});
	}

	async reportEvent(id: number, handled: boolean): Promise<void> {
		await this.#http.send({
			method: 'POST',
			path: `/events/${id}/result`,
			body: { handled },
			authenticated: true,
			signal: undefined,
		});
	}

	async #getCurrencyAt(path: string, signal: Signal): Promise<Currency> {
		return decodeCurrency(parseJson(await this.#http.send({ method: 'GET', path, authenticated: false, signal })));
	}

	async #findCurrencyId(abbreviation: string | undefined, signal: Signal): Promise<string | undefined> {
		if (abbreviation === undefined) return undefined;

		return (await this.getCurrency(abbreviation, signal)).id;
	}

	async #lookUpConversion(conversion: Conversion, signal: Signal): Promise<ConversionFields> {
		const amount = moneyToText(conversion.amount);
		const fromPath = currencyPath(conversion.fromCurrency);
		const toPath = currencyPath(conversion.toCurrency);

		const from = await this.#getCurrencyAt(fromPath, signal);
		const to = await this.#getCurrencyAt(toPath, signal);

		return { fromCurrencyId: from.id, toCurrencyId: to.id, amount };
	}

	async #listItems(
		path: string,
		query: Readonly<Record<string, string | undefined>>,
		signal: Signal,
	): Promise<readonly unknown[]> {
		return decodeItems(parseJson(await this.#http.send({ method: 'GET', path, query, authenticated: true, signal })));
	}

	async #answerTransaction(id: string, status: string, signal: Signal): Promise<Transaction> {
		const path = `/transactions/${pathSegment(id)}`;

		return decodeTransaction(
			parseJson(await this.#http.send({ method: 'PATCH', path, body: { status }, authenticated: true, signal })),
		);
	}
}
