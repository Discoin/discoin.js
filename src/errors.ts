import type { Decimal } from 'decimal.js';

/**
 * Every error of this library extends this one, except bad arguments and cancelling.
 */
export class DiscoinError extends Error {
	static {
		DiscoinError.prototype.name = 'DiscoinError';
	}
}

export interface ApiErrorFields {
	readonly status: number;
	readonly message: string;
	readonly field: string | null;
	readonly maxAmount: Decimal | null;
	readonly retryAfter: number | null;
}

/**
 * The API answered with a status that is not 2xx. `message` is a sentence that is fit to show to a user.
 */
export class ApiError extends DiscoinError {
	static {
		ApiError.prototype.name = 'ApiError';
	}

	/** HTTP status of the answer. */
	readonly status: number;
	/** The input at fault, like `amount` or `toCurrencyId`. */
	readonly field: string | null;
	/** The most the user can send right now. Only on a 400 for a daily cap. It can be 0. */
	readonly maxAmount: Decimal | null;
	/** Seconds to wait, from the `Retry-After` header. */
	readonly retryAfter: number | null;

	constructor({ status, message, field, maxAmount, retryAfter }: ApiErrorFields) {
		super(message);
		this.status = status;
		this.field = field;
		this.maxAmount = maxAmount;
		this.retryAfter = retryAfter;
	}

	/** The message with the status, and the field if there is one. */
	override toString(): string {
		const field = this.field === null ? '' : `, field ${this.field}`;

		return `${this.message} (status ${this.status}${field})`;
	}
}

/**
 * No answer: the connection failed, broke or timed out. `cause` is the original error.
 */
export class NetworkError extends DiscoinError {
	static {
		NetworkError.prototype.name = 'NetworkError';
	}
}

/**
 * The API answered with a success that is not JSON, or that misses data.
 */
export class InvalidDataError extends DiscoinError {
	static {
		InvalidDataError.prototype.name = 'InvalidDataError';
	}
}

/**
 * Only from `createTransaction`: the transaction may exist. Keep the coins of the user and don't send it again.
 */
export class OutcomeUnknownError extends DiscoinError {
	static {
		OutcomeUnknownError.prototype.name = 'OutcomeUnknownError';
	}

	/** The error this one stands for. */
	declare readonly cause: ApiError | NetworkError | InvalidDataError;

	constructor(cause: ApiError | NetworkError | InvalidDataError) {
		super(`The transaction may have been created: ${cause}`, { cause });
	}
}
