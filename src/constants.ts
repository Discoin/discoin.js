/**
 * The status of a transaction. Members equal the API's status strings, e.g. `TransactionStatus.Completed === 'Completed'`.
 *
 * A bot never sets `Cancelled` or `Reversed`. `Cancelled` is set on pending transactions when an admin deactivates or
 * removes a currency, when an admin removes a bot, or when the bot owner or an admin blocks the user. `Reversed` is set on
 * completed transactions only when the bot owner or an admin blocks a user and chooses to reverse their past transactions.
 */
export const TransactionStatus = {
	Pending: 'Pending',
	Completed: 'Completed',
	Cancelled: 'Cancelled',
	Refunded: 'Refunded',
	Reversed: 'Reversed',
} as const;

/**
 * One of the {@link TransactionStatus} strings.
 */
export type TransactionStatus = (typeof TransactionStatus)[keyof typeof TransactionStatus];

/**
 * The event names the API sends today. {@link TransactionEvent.event} is always a plain string, so a name that is not
 * listed here passes through unchanged.
 *
 * `Created`, `Cancelled` and `Reversed` go to the bot that receives the transaction. The `Sent*` names go to the bot that
 * sent it, the one that runs its `from` currency, when the transaction is settled or undone. `transaction.status` holds
 * the new status. A bot that runs both currencies gets both events.
 *
 * The event feed emits each event on the client under its API name, see {@link DiscoinEvents}.
 */
export const EventType = {
	Created: 'transaction.created',
	Cancelled: 'transaction.cancelled',
	Reversed: 'transaction.reversed',
	SentCompleted: 'transaction.sent.completed',
	SentCancelled: 'transaction.sent.cancelled',
	SentRefunded: 'transaction.sent.refunded',
	SentReversed: 'transaction.sent.reversed',
} as const;

/**
 * One of the {@link EventType} strings.
 */
export type EventType = (typeof EventType)[keyof typeof EventType];

/**
 * What the listener of an event returns, to tell the event feed what to do with the event. See {@link DiscoinClient.start}.
 *
 * - `Completed`: the feed marks the transaction of the event `Completed`, then reports the event handled.
 * - `Refunded`: the feed marks the transaction of the event `Refunded`, then reports the event handled.
 *
 *   The feed sends the mark itself, under the retry rules {@link DiscoinClient.start} describes, and does not call
 *   `transactions.markCompleted()` or `transactions.markRefunded()`.
 *
 *   Only the receiving bot can mark a transaction, so neither is allowed for a `transaction.sent.*` event.
 * - `Handled`: the feed reports the event handled and marks nothing.
 * - `Unhandled`: the feed reports the event unhandled, and the API sends it again after a wait.
 */
export const EventStatus = {
	Completed: 'completed',
	Refunded: 'refunded',
	Handled: 'handled',
	Unhandled: 'unhandled',
} as const;

/**
 * One of the {@link EventStatus} strings.
 */
export type EventStatus = (typeof EventStatus)[keyof typeof EventStatus];

/**
 * The values of {@link EventTrigger.kind} the API sends today. `kind` is always a plain string, so a value that is not
 * listed here passes through unchanged.
 */
export const TriggerKind = {
	Admins: 'admins',
	Owner: 'owner',
} as const;

/**
 * One of the {@link TriggerKind} strings.
 */
export type TriggerKind = (typeof TriggerKind)[keyof typeof TriggerKind];

/**
 * The names of the events a {@link DiscoinClient} emits, for `client.on(DiscoinEvents.TransactionCreated, ...)`.
 *
 * - The `Transaction*` names are the API's event names. The event feed emits every event under its API name, so an
 *   event the API adds later is emitted as well, e.g. `client.on('transaction.refunded', ...)`.
 * - `Event` gets the events that have no listener under their own name.
 * - `EventError` gets an error of the feed that did not stop it, with the event it is about. See
 *   {@link DiscoinClientEvents.eventError}.
 * - `Warn` gets a message when a request or a mark is retried and when the feed stops because the bot has a webhook URL.
 * - `Error` gets the error that stopped the feed, an error of the feed when there is no `EventError` listener, and an
 *   error an `EventError` listener threw.
 *
 * Without a `Warn` or `Error` listener, those go to `console.warn` and `console.error` instead.
 */
export const DiscoinEvents = {
	TransactionCreated: 'transaction.created',
	TransactionCancelled: 'transaction.cancelled',
	TransactionReversed: 'transaction.reversed',
	TransactionSentCompleted: 'transaction.sent.completed',
	TransactionSentCancelled: 'transaction.sent.cancelled',
	TransactionSentRefunded: 'transaction.sent.refunded',
	TransactionSentReversed: 'transaction.sent.reversed',
	Event: 'event',
	EventError: 'eventError',
	Warn: 'warn',
	Error: 'error',
} as const;

/**
 * One of the {@link DiscoinEvents} strings.
 */
export type DiscoinEvents = (typeof DiscoinEvents)[keyof typeof DiscoinEvents];
