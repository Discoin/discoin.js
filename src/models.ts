import type { Decimal } from 'decimal.js';

/**
 * A currency of a bot.
 */
export interface Currency {
	/** UUID of the currency. */
	readonly id: string;
	/** What people know the currency by: 3 or 4 capital letters, like `OAT`. */
	readonly abbreviation: string;
	/** Name of the currency, like `Oats`. */
	readonly name: string;
	/** Coins in the exchange. More coins means a lower value. */
	readonly reserve: Decimal;
	/** Whether the currency is in use. Always true in the public list. */
	readonly active: boolean;
	/** Change in value over 24 hours, as a ratio: `0.0213` is up 2.13%. */
	readonly change24h: number;
	/** One value a day for the last 7 days, oldest first. The last item is the value now. */
	readonly valueHistory: readonly number[];
}

/**
 * What a transaction says about one of its currencies.
 */
export interface CurrencyLabel {
	/** Abbreviation of the currency, like `OAT`. */
	readonly abbreviation: string;
	/** Name of the currency, like `Oats`. */
	readonly name: string;
	/** True when the currency was removed. Its abbreviation may now belong to another currency, so show the name. */
	readonly removed: boolean;
}

/**
 * The copy of a transaction in an event, from the moment the event was written. Its status can be out of date.
 */
export interface EventTransaction {
	/** UUID of the transaction. Also the receipt of the user. */
	readonly id: string;
	/** Discord ID of the user. */
	readonly userId: string;
	/** UUID of the currency the coins come from. */
	readonly fromCurrencyId: string;
	/** UUID of the currency the coins go to. */
	readonly toCurrencyId: string;
	/** Coins sent, in the "from" currency. */
	readonly amount: Decimal;
	/** Coins to pay, in the "to" currency. */
	readonly payout: Decimal;
	/** One of {@link TransactionStatus}, or a value that was added later. */
	readonly status: string;
	/** When the transaction was created. */
	readonly submittedAt: Date;
	/** When the transaction left Pending. Null while it is Pending. */
	readonly handledAt: Date | null;
}

/**
 * A conversion of coins of one currency into another, for one Discord user.
 */
export interface Transaction extends EventTransaction {
	/** The currency the coins come from. */
	readonly fromCurrency: CurrencyLabel;
	/** The currency the coins go to. */
	readonly toCurrency: CurrencyLabel;
}

/**
 * What `createTransaction` needs.
 */
export interface NewTransaction {
	/** Discord ID of the user, as a string. */
	readonly userId: string;
	/** Abbreviation of the currency the coins come from, in any case. It must be one of the bot's own. */
	readonly fromCurrency: string;
	/** Abbreviation of the currency the coins go to, in any case. */
	readonly toCurrency: string;
	/** Coins to convert: above 0, at most 1,000,000,000, with at most 2 decimals. */
	readonly amount: Decimal;
}

/**
 * A Refunded, Cancelled or Reversed transaction, with what the bot still has to do. A bot that runs both currencies gets
 * it once for each action, so only `id` and `action` together identify an entry.
 */
export interface UndoneTransaction extends Transaction {
	/** One of {@link UndoneAction}, or a value that was added later. */
	readonly action: string;
}

/**
 * Who caused an event.
 */
export interface Trigger {
	/** One of {@link TriggerKind}, or a value that was added later. */
	readonly kind: string;
	/** UUID of the bot whose owner blocked the user. */
	readonly botId: string | null;
}

/**
 * An event of the live feed.
 */
export interface TransactionEvent {
	/** ID of the event in the feed. */
	readonly id: number;
	/** How many times the feed has handed this event out, starting at 1. */
	readonly attempt: number;
	/** One of {@link EventName}, or a value that was added later. */
	readonly event: string;
	/** True only for the Test button on the Bot owner page. */
	readonly test: boolean;
	/** The transaction as it was when the event was written. */
	readonly transaction: EventTransaction;
	/** Who caused the event. */
	readonly triggeredBy: Trigger | null;
}
