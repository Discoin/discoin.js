import type { DiscoinClient } from '../client.ts';
import { TransactionStatus } from '../constants.ts';
import {
	type APIObject,
	type Snowflake,
	nullableTimestamp,
	requireNumber,
	requireObject,
	requireOneOf,
	requireSnowflake,
	requireString,
	requireTimestamp,
} from '../util.ts';
import { CurrencyLabel } from './currency.ts';

const TRANSACTION_STATUSES: readonly TransactionStatus[] = Object.values(TransactionStatus);

/**
 * The fields and actions that {@link Transaction} and {@link FeedTransaction} share.
 */
export abstract class BaseTransaction {
	/** The client that fetched the transaction. */
	declare readonly client: DiscoinClient;
	/** The UUID or receipt of the transaction. */
	readonly id: string;
	/** The UUID of the currency that the transaction is coming from. */
	readonly currencyFromId: string;
	/** The UUID of the currency that the transaction is going to. */
	readonly currencyToId: string;
	/** The original amount of the transaction. */
	readonly amount: number;
	/** The amount calculated to its final destination. */
	readonly payout: number;
	/** The Discord ID of the user who requested the transaction. Pass it to `client.users.fetch()` of discord.js. */
	readonly userId: Snowflake;
	/** The status of the transaction. */
	readonly status: TransactionStatus;
	/** When the transaction was submitted, in milliseconds since the Unix epoch. */
	readonly submittedTimestamp: number;
	/** When the transaction was handled, in milliseconds since the Unix epoch. `null` if it has not been handled. */
	readonly handledTimestamp: number | null;

	/**
	 * @throws {TypeError} If `data` is not a transaction as the API sends it
	 */
	constructor(client: DiscoinClient, data: unknown) {
		Object.defineProperty(this, 'client', { value: client });

		const transaction: APIObject = requireObject(data, 'A transaction');
		this.id = requireString(transaction, 'id');
		this.currencyFromId = requireString(transaction, 'fromCurrencyId');
		this.currencyToId = requireString(transaction, 'toCurrencyId');
		this.amount = requireNumber(transaction, 'amount');
		this.payout = requireNumber(transaction, 'payout');
		this.userId = requireSnowflake(transaction, 'userId');
		this.status = requireOneOf(transaction, 'status', TRANSACTION_STATUSES, 'TransactionStatus');
		this.submittedTimestamp = requireTimestamp(transaction, 'submittedAt');
		this.handledTimestamp = nullableTimestamp(transaction, 'handledAt');
	}

	/**
	 * When the transaction was submitted.
	 */
	get submittedAt(): Date {
		return new Date(this.submittedTimestamp);
	}

	/**
	 * When the transaction was handled. `null` if it has not been handled.
	 */
	get handledAt(): Date | null {
		return this.handledTimestamp === null ? null : new Date(this.handledTimestamp);
	}

	/**
	 * Set the status of this transaction to `Completed`. See {@link TransactionManager.markCompleted}.
	 */
	markCompleted(): Promise<Transaction> {
		return this.client.transactions.markCompleted(this);
	}

	/**
	 * Set the status of this transaction to `Refunded`. See {@link TransactionManager.markRefunded}.
	 */
	markRefunded(): Promise<Transaction> {
		return this.client.transactions.markRefunded(this);
	}

	/**
	 * Mark this undone transaction as handled. See {@link TransactionManager.markHandled}.
	 */
	markHandled(): Promise<void> {
		return this.client.transactions.markHandled(this);
	}

	/**
	 * @returns The class name and the ID, e.g. `Transaction(<id>)`
	 */
	toString(): string {
		return `${this.constructor.name}(${this.id})`;
	}
}

/**
 * A transaction, as the transaction routes of the API return it.
 */
export class Transaction extends BaseTransaction {
	/** The label of the currency that the transaction is coming from. */
	readonly currencyFrom: CurrencyLabel;
	/** The label of the currency that the transaction is going to. */
	readonly currencyTo: CurrencyLabel;

	/**
	 * @throws {TypeError} If `data` is not a transaction as the API sends it
	 */
	constructor(client: DiscoinClient, data: unknown) {
		super(client, data);

		const transaction: APIObject = requireObject(data, 'A transaction');
		this.currencyFrom = new CurrencyLabel(transaction['fromCurrency']);
		this.currencyTo = new CurrencyLabel(transaction['toCurrency']);
	}
}

/**
 * The transaction inside an event of the event feed. The API sends no currency labels there, so it carries the currency
 * UUIDs only, unlike {@link Transaction}. Its status is the one the transaction had when the event was written.
 */
export class FeedTransaction extends BaseTransaction {}
