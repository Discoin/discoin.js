import { Collection } from '../collection.ts';
import type { DiscoinClient } from '../client.ts';
import type { EventFeed } from '../feed.ts';
import type { REST } from '../rest.ts';
import { TransactionEvent } from '../structures/event.ts';
import { requireObject } from '../util.ts';

/**
 * Options of {@link EventManager.claim}.
 */
export interface ClaimEventsOptions {
	/** The most events to claim, from 1 to 100. Leave it out for the API's default of 100. */
	readonly limit?: number | undefined;
}

/**
 * The event feed of your bot, as `client.events`: the state of the feed that {@link DiscoinClient.start} runs, and the
 * two routes of the feed for a bot that reads it in its own loop.
 */
export class EventManager {
	/** The client of this manager. */
	declare readonly client: DiscoinClient;
	readonly #rest: REST;
	readonly #feed: EventFeed;

	constructor(client: DiscoinClient, rest: REST, feed: EventFeed) {
		Object.defineProperty(this, 'client', { value: client });
		this.#rest = rest;
		this.#feed = feed;
	}

	/**
	 * If the event feed started by {@link DiscoinClient.start} is running.
	 */
	get running(): boolean {
		return this.#feed.running;
	}

	/**
	 * The error that stopped the event feed. `null` if the feed was never stopped by an error. {@link DiscoinClient.start}
	 * clears it.
	 */
	get error(): Error | null {
		return this.#feed.error;
	}

	/**
	 * Claim your bot's due events from the event feed, in ascending ID order. It does not need {@link DiscoinClient.start}.
	 * The API leases each claimed event for 2 minutes and counts the claim as a try, so `attempt` of each event is 1 on its
	 * first claim. An event that is not reported with {@link report} is due again once its lease and the wait of that try
	 * are over.
	 *
	 * The claim is retried like any other request. When the answer to a claim is lost, the events of that claim stay
	 * leased, and the API sends them again after the lease and the wait, with `attempt` one higher.
	 *
	 * @returns The events, keyed by ID
	 * @throws {BadRequest} If the API returns a 4**. A 409 if your bot has a webhook URL, a 422 if `limit` is not accepted
	 * @throws {RateLimited} If the API returns a 429 on every attempt `retries` allows
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async claim(options: ClaimEventsOptions = {}): Promise<Collection<number, TransactionEvent>> {
		const eventData = await claimEventData(this.#rest, options.limit);

		return new Collection(
			eventData.map((data) => {
				const event = new TransactionEvent(this.client, data);

				return [event.id, event] as const;
			}),
		);
	}

	/**
	 * Report a claimed event of the event feed as handled or unhandled. It does not need {@link DiscoinClient.start}.
	 * A handled event is final, and reporting it handled again changes nothing and throws no error. An unhandled event is
	 * due again after a wait that starts at 1 minute and doubles. After 8 unhandled tries the event is dead and the API
	 * sends it no more. The 2 minute lease does not limit the report. A handled report is accepted whatever became of the
	 * event, also when it is already handled or dead. An unhandled report is answered with a 409 once the event is handled
	 * or dead.
	 *
	 * @param event - The event, or its ID
	 * @param handled - `true` to report the event handled, `false` to report it unhandled
	 * @throws {BadRequest} If the API returns a 4**. A 404 if the event does not exist, belongs to another bot or was deleted, a 409 if it was never claimed, if it is reported unhandled after it was handled or died, or if your bot has a webhook URL
	 * @throws {RateLimited} If the API returns a 429 on every attempt `retries` allows
	 * @throws {InternalServerError} If the API returns a 5** on every attempt `retries` allows
	 * @throws {WebTimeoutError} If the API times out on every attempt `retries` allows
	 */
	async report(event: TransactionEvent | number, handled: boolean): Promise<void> {
		await reportEvent(this.#rest, typeof event === 'number' ? event : event.id, handled);
	}
}

/**
 * `POST /events/claim`, returning the events as the API sends them, before they are parsed.
 */
export async function claimEventData(rest: REST, limit?: number, signal?: AbortSignal): Promise<readonly unknown[]> {
	const data = await rest.requestJSON('POST', '/events/claim', { auth: true, query: { limit }, signal });
	const events = requireObject(data, 'The events response')['events'];
	if (!Array.isArray(events)) {
		throw new TypeError('The Discoin API sent no list of events');
	}

	return events;
}

/**
 * `POST /events/:id/result`.
 */
export async function reportEvent(rest: REST, eventId: number, handled: boolean, signal?: AbortSignal): Promise<void> {
	await rest.request('POST', `/events/${eventId}/result`, { auth: true, body: { handled }, signal });
}
