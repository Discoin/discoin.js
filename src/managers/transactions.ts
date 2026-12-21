import { Collection } from '../collection.ts';
import type { DiscoinClient } from '../client.ts';
import { TransactionStatus } from '../constants.ts';
import type { QueryValue, REST } from '../rest.ts';
import { neverReachedApi } from '../retry.ts';
import { type BaseTransaction, Transaction } from '../structures/transaction.ts';
import { type Snowflake, requireNumber, requireObject } from '../util.ts';

/**
 * A user, as its Discord ID or as anything with an `id`, like a discord.js `User` or `GuildMember`.
 */
export type UserResolvable = Snowflake | { readonly id: Snowflake };

/**
 * A transaction, as its UUID or as a {@link Transaction} or {@link FeedTransaction}.
 */
export type TransactionResolvable = string | BaseTransaction;

/**
 * Options of {@link TransactionManager.fetchPending}.
 */
export interface FetchPendingTransactionsOptions {
	/** The 3 letter code of one of your bot's currencies to only fetch transactions into it. Leave it out to fetch transactions into all of your bot's currencies. */
	readonly currency?: string | undefined;
}

/**
 * Options of {@link TransactionManager.fetchUndone}.
 */
export interface FetchUndoneTransactionsOptions {
	/** The 3 letter code of one of your bot's currencies. The API then only lists transactions where that currency is your bot's side. Leave it out to list them for all of your bot's currencies. */
	readonly currency?: string | undefined;
	/** The most transactions to return, from 1 to 100. Leave it out for the API's default of 50. */
	readonly limit?: number | undefined;
}

/**
 * Options of {@link TransactionManager.quote}.
 */
export interface QuoteTransactionOptions {
	/** The 3 letter code the transaction would go to, in any case. */
	readonly to: string;
	/** The amount of currency in original format. */
	readonly amount: number;
	/** The 3 letter code the transaction would come from, in any case. Default is the `currency` of the client. */
	readonly from?: string | undefined;
}

/**
 * Options of {@link TransactionManager.create}.
 */
export interface CreateTransactionOptions extends QuoteTransactionOptions {
	/** The user who requested the transaction: a discord.js `User` or `GuildMember`, or a Discord ID (17 to 20 digits). Anything else returns a 400. */
	readonly user: UserResolvable;
}

/**
 * The transaction routes of the API, as `client.transactions`.
 */
export class TransactionManager {
	/** The client of this manager. */
	declare readonly client: DiscoinClient;
	readonly #rest: REST;

	constructor(client: DiscoinClient, rest: REST) {
		Object.defineProperty(this, 'client', { value: client });
		this.#rest = rest;
	}

	/**
	 * Fetch your bot's pending transactions, oldest first. It is recommended to run this every 5 minutes.
	 *
	 * @returns The transactions, keyed by ID
	 * @throws {BadRequest} If the API returns a 4**. A `currency` your bot does not run returns a 403
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async fetchPending(options: FetchPendingTransactionsOptions = {}): Promise<Collection<string, Transaction>> {
		const currencyId = options.currency == null ? null : await this.client.currencies.fetchId(options.currency);

		return await this.#fetchTransactions('/transactions/pending', { currencyId });
	}

	/**
	 * Fetch the undone transactions your bot has not marked handled, oldest undone first. A transaction is undone when it
	 * is `Refunded`, `Cancelled` or `Reversed`, and the list has those your bot sent and those it received. A `Refunded`
	 * transaction your bot received is not listed. `handledAt` of each one is when it was undone. A transaction stays
	 * listed until {@link markHandled} is called for it.
	 *
	 * @returns The transactions, keyed by ID
	 * @throws {BadRequest} If the API returns a 4**. A 400 if `limit` is not from 1 to 100, a 403 if your bot does not run `currency`, a 404 if `currency` does not exist or was removed
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async fetchUndone(options: FetchUndoneTransactionsOptions = {}): Promise<Collection<string, Transaction>> {
		const currencyId = options.currency == null ? null : await this.client.currencies.fetchId(options.currency);

		return await this.#fetchTransactions('/transactions/undone', { currencyId, limit: options.limit });
	}

	/**
	 * Create a transaction.
	 *
	 * Creating the transaction is only retried when the connection to the API could not be made, since the API may have
	 * created it before a 5**, a 429 or a timeout. On those, check {@link fetchPending} of the receiving bot or your own
	 * records before calling it again. Looking up the currency IDs before it is retried like any other request.
	 *
	 * @throws {TypeError} If `from` is not given and the client has no `currency`
	 * @throws {BadRequest} If the API returns a 4**, without a retry. A 403 if `from` is not run by your bot, or if the user is blocked from converting these currencies
	 * @throws {InternalServerError} If the API returns a 5**, without a retry
	 * @throws {WebTimeoutError} If the API times out after the request was sent, without a retry, or while connecting on every attempt `retries` allows
	 * @throws {NetworkError} If the request fails after it was sent, without a retry, or the connection cannot be made on every attempt `retries` allows
	 */
	async create(options: CreateTransactionOptions): Promise<Transaction> {
		const [fromCurrencyId, toCurrencyId] = await this.#fetchRouteCurrencyIds(options);
		const body = {
			userId: resolveUserId(options.user),
			fromCurrencyId,
			toCurrencyId,
			amount: options.amount,
		};

		// A retry after the request reached the API could create the transaction twice
		const data = await this.#rest.requestJSON('POST', '/transactions', {
			auth: true,
			body,
			shouldRetry: neverReachedApi,
		});

		return new Transaction(this.client, data);
	}

	/**
	 * Fetch the payout a transaction would have, without creating it.
	 *
	 * @throws {TypeError} If `from` is not given and the client has no `currency`
	 * @throws {BadRequest} If the API returns a 4**
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async quote(options: QuoteTransactionOptions): Promise<number> {
		const [fromCurrencyId, toCurrencyId] = await this.#fetchRouteCurrencyIds(options);
		const data = await this.#rest.requestJSON('GET', '/quote', {
			query: { fromCurrencyId, toCurrencyId, amount: options.amount },
		});

		return requireNumber(requireObject(data, 'A quote'), 'payout');
	}

	/**
	 * Set the status of a transaction to `Completed`, which only marks it as handled. Only a `Pending` transaction into one
	 * of your bot's currencies can be marked.
	 *
	 * @returns The updated transaction
	 * @throws {BadRequest} If the API returns a 4**. A 400 if the transaction is not `Pending`, a 403 if your bot does not receive it, a 404 if it does not exist
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	markCompleted(transaction: TransactionResolvable): Promise<Transaction> {
		return this.#updateStatus(transaction, TransactionStatus.Completed);
	}

	/**
	 * Set the status of a transaction to `Refunded`, which reverts the currency reserves the transaction moved. Giving the
	 * user their coins back is up to your bot. Only a `Pending` transaction into one of your bot's currencies can be marked.
	 *
	 * @returns The updated transaction
	 * @throws {BadRequest} If the API returns a 4**. A 400 if the transaction is not `Pending`, a 403 if your bot does not receive it, a 404 if it does not exist
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	markRefunded(transaction: TransactionResolvable): Promise<Transaction> {
		return this.#updateStatus(transaction, TransactionStatus.Refunded);
	}

	/**
	 * Mark an undone transaction as handled, which takes it off the list of {@link fetchUndone} for your bot. Unlike
	 * {@link markCompleted} and {@link markRefunded} it returns nothing, since the API answers with no body. Marking the
	 * same transaction again changes nothing and throws no error.
	 *
	 * @throws {BadRequest} If the API returns a 4**. A 400 if the transaction was not undone on your bot's side, a 403 if your bot runs neither of its currencies, a 404 if it does not exist
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async markHandled(transaction: TransactionResolvable): Promise<void> {
		await this.#rest.request('PUT', `/transactions/${encodeURIComponent(this.resolveId(transaction))}/handled`, {
			auth: true,
		});
	}

	/**
	 * The UUID of a {@link TransactionResolvable}.
	 */
	resolveId(transaction: TransactionResolvable): string {
		return typeof transaction === 'string' ? transaction : transaction.id;
	}

	async #updateStatus(transaction: TransactionResolvable, status: TransactionStatus): Promise<Transaction> {
		const data = await this.#rest.requestJSON('PATCH', `/transactions/${encodeURIComponent(this.resolveId(transaction))}`, {
			auth: true,
			body: { status },
		});

		return new Transaction(this.client, data);
	}

	async #fetchTransactions(path: string, query: Readonly<Record<string, QueryValue>>): Promise<Collection<string, Transaction>> {
		const data = await this.#rest.requestJSON('GET', path, { auth: true, query });
		if (!Array.isArray(data)) {
			throw new TypeError('The Discoin API sent no list of transactions');
		}

		return new Collection(
			data.map((transactionData: unknown) => {
				const transaction = new Transaction(this.client, transactionData);

				return [transaction.id, transaction] as const;
			}),
		);
	}

	// One after the other, as in discoin.py, so a failed lookup leaves no other lookup retrying in the background
	async #fetchRouteCurrencyIds(options: QuoteTransactionOptions): Promise<[from: string, to: string]> {
		const from = options.from ?? this.client.currency;
		if (from == null) {
			throw new TypeError('from is required when the client was created without a currency');
		}

		const fromCurrencyId = await this.client.currencies.fetchId(from);
		const toCurrencyId = await this.client.currencies.fetchId(options.to);

		return [fromCurrencyId, toCurrencyId];
	}
}

/**
 * `PATCH /transactions/:id` once, without the retries of the client, for the marks of the event feed.
 */
export async function markOnce(rest: REST, transactionId: string, status: TransactionStatus, signal: AbortSignal): Promise<void> {
	await rest.request('PATCH', `/transactions/${encodeURIComponent(transactionId)}`, {
		auth: true,
		body: { status },
		shouldRetry: () => false,
		signal,
	});
}

function resolveUserId(user: UserResolvable): Snowflake {
	return typeof user === 'object' ? user.id : String(user);
}
