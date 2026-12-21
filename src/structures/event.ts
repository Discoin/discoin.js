import type { DiscoinClient } from '../client.ts';
import type { EventType, TriggerKind } from '../constants.ts';
import { type APIObject, optionalString, requireBoolean, requireInteger, requireObject, requireString } from '../util.ts';
import { FeedTransaction } from './transaction.ts';

/**
 * Who caused an event, on events caused by a block.
 */
export class EventTrigger {
	/** Who blocked the user. See {@link TriggerKind}. */
	readonly kind: TriggerKind | (string & {});
	/** The UUID of the bot whose owner blocked the user. `null` if the API sent none. */
	readonly botId: string | null;

	/**
	 * @throws {TypeError} If `data` is not an event trigger as the API sends it
	 */
	constructor(data: unknown) {
		const trigger: APIObject = requireObject(data, 'An event trigger');
		this.kind = requireString(trigger, 'kind');
		this.botId = optionalString(trigger, 'botId');
	}

	/**
	 * @returns `EventTrigger(<kind>)`
	 */
	toString(): string {
		return `EventTrigger(${this.kind})`;
	}
}

/**
 * An event of the event feed.
 */
export class TransactionEvent {
	/** The client that claimed the event. */
	declare readonly client: DiscoinClient;
	/** The ID of the event. IDs count up per bot, start at 1 and are never used twice. */
	readonly id: number;
	/** The name of the event. See {@link EventType}. */
	readonly event: EventType | (string & {});
	/**
	 * How many times the API has handed the event out, this time included. 1 on the first claim. Above 1, an earlier try
	 * may already have run the listener and marked the transaction.
	 */
	readonly attempt: number;
	/** If the event was sent by the Test button of the bot owner page. */
	readonly test: boolean;
	/** The transaction as it was when the event was written. */
	readonly transaction: FeedTransaction;
	/** Who caused the event. `null` if the API sent none. */
	readonly triggeredBy: EventTrigger | null;

	/**
	 * @throws {TypeError} If `data` is not an event as the API sends it
	 */
	constructor(client: DiscoinClient, data: unknown) {
		Object.defineProperty(this, 'client', { value: client });

		const event: APIObject = requireObject(data, 'An event');
		this.id = requireInteger(event, 'id');
		this.event = requireString(event, 'event');
		this.attempt = requireInteger(event, 'attempt');
		this.test = requireBoolean(event, 'test');
		this.transaction = new FeedTransaction(client, event['transaction']);

		const trigger = event['triggeredBy'] ?? null;
		this.triggeredBy = trigger === null ? null : new EventTrigger(trigger);
	}

	/**
	 * Report this claimed event as handled or unhandled. See {@link EventManager.report}. The event feed started by
	 * {@link DiscoinClient.start} reports by itself.
	 */
	report(handled: boolean): Promise<void> {
		return this.client.events.report(this, handled);
	}

	/**
	 * @returns `TransactionEvent(<id>)`
	 */
	toString(): string {
		return `TransactionEvent(${this.id})`;
	}
}
