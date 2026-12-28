/**
 * The known values of `status` of a transaction. The API can add values later.
 */
export const TransactionStatus = {
	/** Waits for the receiving bot. */
	Pending: 'Pending',
	/** The receiving bot paid the user. */
	Completed: 'Completed',
	/** The receiving bot turned it down. */
	Refunded: 'Refunded',
	/** Discoin cancelled it while it was Pending. */
	Cancelled: 'Cancelled',
	/** Discoin undid it after it was Completed. */
	Reversed: 'Reversed',
} as const;

/**
 * The known values of `event` of a {@link TransactionEvent}. The API can add values later.
 */
export const EventName = {
	/** To the receiving bot: a user converted into its currency. */
	Created: 'transaction.created',
	/** To the receiving bot: the transaction became Cancelled. */
	Cancelled: 'transaction.cancelled',
	/** To the receiving bot: the transaction became Reversed. */
	Reversed: 'transaction.reversed',
	/** To the sending bot: the receiving bot completed the transaction. */
	SentCompleted: 'transaction.sent.completed',
	/** To the sending bot: the receiving bot refunded the transaction. */
	SentRefunded: 'transaction.sent.refunded',
	/** To the sending bot: the transaction became Cancelled. */
	SentCancelled: 'transaction.sent.cancelled',
	/** To the sending bot: the transaction became Reversed. */
	SentReversed: 'transaction.sent.reversed',
} as const;

/**
 * The known values of `kind` of a {@link Trigger}. The API can add values later.
 */
export const TriggerKind = {
	/** The admins of Discoin blocked the user. */
	Admins: 'admins',
	/** The owner of a bot blocked the user. */
	Owner: 'owner',
} as const;

/**
 * The known values of `action` of an {@link UndoneTransaction}. The API can add values later.
 */
export const UndoneAction = {
	/** The bot sent this transaction: give `amount` back to the user. */
	GiveBack: 'GiveBack',
	/** The bot received this transaction: take `payout` back from the user, if the bot paid it. */
	TakeBack: 'TakeBack',
} as const;
