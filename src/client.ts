import type { Decimal } from 'decimal.js';
import { DiscoinApi } from './api.ts';
import type { TransactionStatus } from './constants.ts';
import { decodeTransaction, decodeUndoneTransaction } from './decode.ts';
import { HttpClient } from './http.ts';
import type { Logger } from './logger.ts';
import type { Currency, EventTransaction, NewTransaction, Transaction, UndoneTransaction } from './models.ts';
import { Runner } from './runner.ts';

const DEFAULT_BASE_URL = 'https://discoin.dev/api';
const DEFAULT_TIMEOUT_SECONDS = 30;
const DEFAULT_MAX_RETRIES = 5;
const LONGEST_TIMEOUT_SECONDS = 2_147_483;
const TOKEN_PATTERN = /^[\x21-\x7E]+$/;
const TEST_TOKEN_PREFIX = 'dsc_test_';
const TEST_TOKEN_WARNING = 'This client uses a Discoin test token. Its transactions are simulated and no coins move.';

/**
 * Options of a {@link DiscoinClient}.
 */
export interface DiscoinClientOptions {
	/** The bot's API token or test token. */
	readonly token: string;
	/** Default is `https://discoin.dev/api`. */
	readonly baseUrl?: string | undefined;
	/** Limit for one attempt, from connecting to the last byte of the answer. Above 0. Default is 30. */
	readonly timeoutSeconds?: number | undefined;
	/** How many times a failed request is sent again. 0 turns retries off. Default is 5. */
	readonly maxRetries?: number | undefined;
	/**
	 * Whether this client handles the transactions of the bot. Turn it off when something else handles them, and this
	 * client only creates transactions. Default is true.
	 */
	readonly liveFeed?: boolean | undefined;
	/** Where the library logs. Default is `console`. */
	readonly logger?: Logger | undefined;
}

/**
 * Options that every method takes.
 */
export interface RequestOptions {
	/** Cancels the call, also while it waits to send a request again. The call then rejects with the signal's reason. */
	readonly signal?: AbortSignal | undefined;
}

/**
 * Options of {@link DiscoinClient.listPendingTransactions}.
 */
export interface ListPendingTransactionsOptions extends RequestOptions {
	/** Abbreviation of a currency of the bot, in any case: only the transactions into that currency. */
	readonly currency?: string | undefined;
}

/**
 * Options of {@link DiscoinClient.listUndoneTransactions}.
 */
export interface ListUndoneTransactionsOptions extends RequestOptions {
	/** Abbreviation of a currency, in any case: only the entries where that currency is the bot's side. */
	readonly currency?: string | undefined;
	/** The most entries to list, 1 to 100. The API uses 50 without one. */
	readonly limit?: number | undefined;
}

function checkToken(token: string): void {
	if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
		throw new TypeError('The token must be a string of visible ASCII characters, without spaces or line breaks');
	}
}

function checkBaseUrl(baseUrl: string): void {
	const protocol = URL.parse(baseUrl)?.protocol;

	if (protocol !== 'http:' && protocol !== 'https:') {
		throw new TypeError('The baseUrl must be an http or https URL');
	}
}

function checkTimeoutSeconds(timeoutSeconds: number): void {
	const isInRange = timeoutSeconds > 0 && timeoutSeconds <= LONGEST_TIMEOUT_SECONDS;

	if (typeof timeoutSeconds !== 'number' || !isInRange) {
		throw new RangeError(`timeoutSeconds must be a number above 0 and at most ${LONGEST_TIMEOUT_SECONDS}`);
	}
}

function checkMaxRetries(maxRetries: number): void {
	if (!Number.isInteger(maxRetries) || maxRetries < 0) {
		throw new RangeError('maxRetries must be an integer of 0 or more');
	}
}

/**
 * A client of Discoin for one bot.
 *
 * To handle the transactions of the bot, extend this class, override {@link onTransactionReceived} and
 * {@link onTransactionUndone}, and call {@link run}. Everything else works without overriding anything.
 *
 * Bad arguments throw a `TypeError` or `RangeError`. Every other error extends {@link DiscoinError}.
 */
export class DiscoinClient {
	readonly #api: DiscoinApi;
	readonly #baseUrl: string;
	readonly #token: string;
	readonly #timeoutSeconds: number;
	readonly #liveFeed: boolean;
	readonly #logger: Logger;

	/**
	 * @throws {TypeError} If the token or the base URL is not valid
	 * @throws {RangeError} If a number is out of range
	 */
	constructor({
		token,
		baseUrl = DEFAULT_BASE_URL,
		timeoutSeconds = DEFAULT_TIMEOUT_SECONDS,
		maxRetries = DEFAULT_MAX_RETRIES,
		liveFeed = true,
		logger = console,
	}: DiscoinClientOptions) {
		checkToken(token);
		checkBaseUrl(baseUrl);
		checkTimeoutSeconds(timeoutSeconds);
		checkMaxRetries(maxRetries);

		this.#baseUrl = baseUrl.replace(/\/$/, '');
		this.#token = token;
		this.#timeoutSeconds = timeoutSeconds;
		this.#liveFeed = liveFeed;
		this.#logger = logger;
		this.#api = new DiscoinApi(new HttpClient({ baseUrl: this.#baseUrl, token, timeoutSeconds, maxRetries, logger }));

		if (this.#hasTestToken()) logger.warn(TEST_TOKEN_WARNING);
	}

	/**
	 * List the active currencies.
	 */
	async listCurrencies({ signal }: RequestOptions = {}): Promise<Currency[]> {
		return await this.#api.listCurrencies(signal);
	}

	/**
	 * Get one currency.
	 *
	 * An {@link ApiError} with status 404 means that no active currency has that abbreviation.
	 *
	 * @param abbreviation - In any case, like `OAT` or `oat`
	 * @throws {TypeError} If the abbreviation is empty, `.` or `..`
	 */
	async getCurrency(abbreviation: string, { signal }: RequestOptions = {}): Promise<Currency> {
		return await this.#api.getCurrency(abbreviation, signal);
	}

	/**
	 * Get what a conversion would pay right now. The rate moves with every trade, so the real payout can differ.
	 *
	 * An {@link ApiError} with status 404 means that no active currency has one of the abbreviations.
	 *
	 * @param fromCurrency - Abbreviation of the currency the coins come from, in any case
	 * @param toCurrency - Abbreviation of the currency the coins go to, in any case
	 * @param amount - Coins to convert, in the "from" currency
	 * @throws {TypeError} If an abbreviation is empty, `.` or `..`, or if the amount is not a `Decimal`
	 */
	async getQuote(
		fromCurrency: string,
		toCurrency: string,
		amount: Decimal,
		{ signal }: RequestOptions = {},
	): Promise<Decimal> {
		return await this.#api.getQuote({ fromCurrency, toCurrency, amount }, signal);
	}

	/**
	 * Convert coins of a user into another currency. Take the coins from the user first.
	 *
	 * `fromCurrency` must be one of the bot's own currencies. `amount` is above 0, at most 1,000,000,000, with at most 2
	 * decimals. An {@link ApiError} with status 404 means that no active currency has one of the abbreviations.
	 *
	 * After an {@link OutcomeUnknownError} the transaction may exist: keep the coins and don't send it again. After any
	 * other error nothing was created: give the coins back.
	 *
	 * Don't cancel it. A call that is cancelled after it was sent may still have created the transaction, so treat it like
	 * an {@link OutcomeUnknownError}.
	 *
	 * @throws {TypeError} If an abbreviation is empty, `.` or `..`, or if the amount is not a `Decimal`
	 */
	async createTransaction(newTransaction: NewTransaction, { signal }: RequestOptions = {}): Promise<Transaction> {
		return await this.#api.createTransaction(newTransaction, signal);
	}

	/**
	 * Get one transaction the bot sent or received, in any status. Good for showing a user what became of theirs.
	 *
	 * It also returns the transactions of other users, so compare `userId` with the user who asks before showing it.
	 *
	 * Don't move coins because of its answer: that happens in {@link onTransactionReceived} and
	 * {@link onTransactionUndone}. With a test token, only the bot's own test transactions exist.
	 *
	 * An {@link ApiError} with status 403 means that the transaction belongs to other bots, and one with status 404 that
	 * it doesn't exist.
	 *
	 * @throws {TypeError} If the ID is empty, `.` or `..`
	 */
	async getTransaction(id: string, { signal }: RequestOptions = {}): Promise<Transaction> {
		return await this.#api.getTransaction(id, signal);
	}

	/**
	 * List all transactions into the bot's currencies that wait for it, oldest first.
	 *
	 * {@link run} uses this by itself. It is public for bots that need something else. An {@link ApiError} with status 404
	 * means that no active currency has the abbreviation.
	 *
	 * @throws {TypeError} If `currency` is empty, `.` or `..`
	 */
	async listPendingTransactions({ currency, signal }: ListPendingTransactionsOptions = {}): Promise<Transaction[]> {
		return (await this.#api.listPendingItems(currency, signal)).map(decodeTransaction);
	}

	/**
	 * Tell Discoin that the bot paid the user. Only for a Pending transaction into one of the bot's currencies. An
	 * {@link ApiError} with status 400 means that it is no longer Pending.
	 *
	 * {@link run} uses this by itself. It is public for bots that need something else.
	 */
	async completeTransaction(id: string, { signal }: RequestOptions = {}): Promise<Transaction> {
		return await this.#api.completeTransaction(id, signal);
	}

	/**
	 * Tell Discoin that the bot turns a transaction down. Only for a Pending transaction into one of the bot's currencies.
	 * An {@link ApiError} with status 400 means that it is no longer Pending.
	 *
	 * {@link run} uses this by itself. It is public for bots that need something else.
	 */
	async refundTransaction(id: string, { signal }: RequestOptions = {}): Promise<Transaction> {
		return await this.#api.refundTransaction(id, signal);
	}

	/**
	 * List the Refunded, Cancelled and Reversed transactions on both sides that the bot still has to deal with, oldest
	 * undone first. Give coins back and take them back from this list, not from events, and only as `action` says.
	 *
	 * An entry stays on the list until {@link markTransactionHandled} marks it, so there are no pages. Transactions of an
	 * inactive or removed currency only show without `currency`.
	 *
	 * {@link run} uses this by itself. It is public for bots that need something else. An {@link ApiError} with status 404
	 * means that no active currency has the abbreviation.
	 *
	 * @throws {TypeError} If `currency` is empty, `.` or `..`
	 */
	async listUndoneTransactions({
		currency,
		limit,
		signal,
	}: ListUndoneTransactionsOptions = {}): Promise<UndoneTransaction[]> {
		return (await this.#api.listUndoneItems({ currency, limit }, signal)).map(decodeUndoneTransaction);
	}

	/**
	 * Mark one entry of the undone list as handled. Safe to repeat. An {@link ApiError} with status 400 means that the bot
	 * doesn't have that action.
	 *
	 * {@link run} uses this by itself. It is public for bots that need something else.
	 *
	 * @param action - The `action` of the entry
	 */
	async markTransactionHandled(id: string, action: string, { signal }: RequestOptions = {}): Promise<void> {
		await this.#api.markTransactionHandled(id, action, signal);
	}

	/**
	 * Handle the transactions of the bot until `signal` stops it. Call it once per bot, in one place, and don't await it
	 * where the bot has other things to do.
	 *
	 * It listens to the live feed, catches up after the bot was offline, tries again what failed and tells Discoin what
	 * the bot did. A stop lets the current transaction finish, and then rejects with the reason of the signal.
	 *
	 * It returns at once when the `liveFeed` option is off, and when the live feed is closed for this bot because its
	 * owner has the events sent to a URL.
	 *
	 * @throws {TypeError} If {@link onTransactionReceived} or {@link onTransactionUndone} isn't overridden
	 * @throws {ApiError} If the API refuses the token, or answers a list with a 3xx or 4xx other than 429
	 */
	async run({ signal }: RequestOptions = {}): Promise<void> {
		if (!this.#liveFeed) return;

		this.#checkOverrides();

		await new Runner({
			api: this.#api,
			handler: this,
			logger: this.#logger,
			feed: { baseUrl: this.#baseUrl, token: this.#token, timeoutSeconds: this.#timeoutSeconds, signal },
			getsEvents: !this.#hasTestToken(),
		}).run();
	}

	/**
	 * Override this: a user converted into one of the bot's currencies. Give them `payout`.
	 *
	 * The same transaction can come more than once, so save its ID together with the coins and check it first. When this
	 * throws, or returns anything else, the transaction comes again after about a minute.
	 *
	 * @returns `TransactionStatus.Completed` when the user was paid, or `TransactionStatus.Refunded` to turn it down
	 */
	async onTransactionReceived(
		_transaction: Transaction,
	): Promise<typeof TransactionStatus.Completed | typeof TransactionStatus.Refunded> {
		throw new TypeError('Override onTransactionReceived to handle transactions');
	}

	/**
	 * Override this: a transaction on either side was Refunded, Cancelled or Reversed. Give coins back or take them back,
	 * as `action` says. It is called once for each action.
	 *
	 * Throw only when trying again can help: the transaction then comes again after about a minute. The API lists the
	 * oldest 100 and has no pages, so a transaction that always throws stays at the front. If the bot can never deal with
	 * one, log it and return.
	 */
	async onTransactionUndone(_transaction: UndoneTransaction): Promise<void> {
		throw new TypeError('Override onTransactionUndone to handle transactions');
	}

	/**
	 * Override this if you like: the other bot paid the user of a transaction this bot sent. Move no coins here. It is
	 * good for a message to the user. When it throws, it is called again after about a minute.
	 */
	async onTransactionPaid(_transaction: EventTransaction): Promise<void> {}

	#hasTestToken(): boolean {
		return this.#token.startsWith(TEST_TOKEN_PREFIX);
	}

	#checkOverrides(): void {
		for (const name of ['onTransactionReceived', 'onTransactionUndone'] as const) {
			if (this[name] === DiscoinClient.prototype[name]) {
				throw new TypeError(`Override ${name} before calling run`);
			}
		}
	}
}
