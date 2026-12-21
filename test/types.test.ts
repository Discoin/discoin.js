import type {
	ChatInputCommandInteraction,
	Collection as DiscordJsCollection,
	GuildMember,
	Message,
	User,
} from 'discord.js';
import { describe, expectTypeOf, it } from 'vitest';
import {
	type Collection,
	type Currency,
	DiscoinClient,
	DiscoinEvents,
	EventStatus,
	type EventType,
	type Transaction,
	type TransactionEvent,
	TransactionStatus,
	type UserResolvable,
} from '../src/index.ts';

// The assertions here are checked by `npm run typecheck`. The functions that call the API are never called: they only
// need to compile. discord.js is only a dev dependency for its types

describe('types', () => {
	// Fails every request, should one be sent by mistake
	const client = new DiscoinClient({
		token: 'token',
		currency: 'ABC',
		rest: { retries: 0, makeRequest: () => Promise.reject(new Error('The type tests send no requests')) },
	});

	it('types the listener of each event', () => {
		client.on(DiscoinEvents.TransactionCreated, (event) => {
			expectTypeOf(event).toEqualTypeOf<TransactionEvent>();
		});
		client.on('transaction.refunded', (event) => {
			expectTypeOf(event).toEqualTypeOf<TransactionEvent>();
		});
		client.once(DiscoinEvents.Event, (event) => {
			expectTypeOf(event).toEqualTypeOf<TransactionEvent>();
		});
		client.on(DiscoinEvents.Warn, (message) => {
			expectTypeOf(message).toEqualTypeOf<string>();
		});
		client.on(DiscoinEvents.Error, (error) => {
			expectTypeOf(error).toEqualTypeOf<Error>();
		});
		client.on(DiscoinEvents.EventError, (error, event) => {
			expectTypeOf(error).toEqualTypeOf<Error>();
			expectTypeOf(event).toEqualTypeOf<TransactionEvent | null>();
		});

		// A listener returns an EventStatus, or a promise of one, which the feed awaits
		client.on(DiscoinEvents.TransactionCreated, () => EventStatus.Handled);
		client.on(DiscoinEvents.TransactionCreated, async (event) => (event.test ? EventStatus.Completed : EventStatus.Unhandled));

		// @ts-expect-error A transaction event is no string
		client.on(DiscoinEvents.TransactionCreated, (_event: string) => {});
		// @ts-expect-error A warning is no event
		client.on(DiscoinEvents.Warn, (_event: TransactionEvent) => {});
	});

	it('accepts discord.js users and members wherever a user is needed', () => {
		expectTypeOf<User>().toExtend<UserResolvable>();
		expectTypeOf<GuildMember>().toExtend<UserResolvable>();

		const createFromDiscordJs = async (interaction: ChatInputCommandInteraction, member: GuildMember, message: Message) => {
			await client.transactions.create({ to: 'XYZ', amount: 1, user: interaction.user });
			await client.transactions.create({ to: 'XYZ', amount: 1, user: member });
			await client.transactions.create({ to: 'XYZ', amount: 1, user: message.author });
			await client.transactions.create({ to: 'XYZ', amount: 1, user: interaction.user.id });
		};
		const createFromNumber = async () => {
			// @ts-expect-error A Discord ID is a string, since it does not fit in a number
			await client.transactions.create({ to: 'XYZ', amount: 1, user: 123 });
		};
		expectTypeOf(createFromDiscordJs).toBeFunction();
		expectTypeOf(createFromNumber).toBeFunction();
	});

	it('returns the Collection of discord.js', () => {
		expectTypeOf(client.transactions.fetchPending).returns.resolves.toEqualTypeOf<Collection<string, Transaction>>();
		expectTypeOf(client.transactions.fetchUndone).returns.resolves.toEqualTypeOf<Collection<string, Transaction>>();
		expectTypeOf(client.currencies.fetch).returns.resolves.toEqualTypeOf<Collection<string, Currency>>();
		expectTypeOf(client.events.claim).returns.resolves.toEqualTypeOf<Collection<number, TransactionEvent>>();
		expectTypeOf<Collection<string, Transaction>>().toEqualTypeOf<DiscordJsCollection<string, Transaction>>();
	});

	it('types the fields of the structures', () => {
		expectTypeOf<Transaction['userId']>().toEqualTypeOf<string>();
		expectTypeOf<Transaction['status']>().toEqualTypeOf<TransactionStatus>();
		expectTypeOf<Transaction['handledAt']>().toEqualTypeOf<Date | null>();
		expectTypeOf<Currency['value']>().toEqualTypeOf<number | null>();
		expectTypeOf<TransactionStatus>().toEqualTypeOf<'Pending' | 'Completed' | 'Cancelled' | 'Refunded' | 'Reversed'>();
		expectTypeOf(TransactionStatus.Completed).toEqualTypeOf<'Completed'>();
		expectTypeOf<EventType>().toExtend<TransactionEvent['event']>();
		expectTypeOf<'transaction.later'>().toExtend<TransactionEvent['event']>();
		expectTypeOf<TransactionEvent['attempt']>().toEqualTypeOf<number>();
		expectTypeOf<TransactionEvent['test']>().toEqualTypeOf<boolean>();
		expectTypeOf<EventStatus>().toEqualTypeOf<'completed' | 'refunded' | 'handled' | 'unhandled'>();
	});

	it('takes options objects', () => {
		const misuse = async () => {
			// @ts-expect-error `to` is required
			await client.transactions.quote({ amount: 1 });
			// @ts-expect-error The limit is a number
			await client.transactions.fetchUndone({ limit: '10' });
			// @ts-expect-error rest.retries is a number
			return new DiscoinClient({ token: 'token', rest: { retries: null } });
		};
		expectTypeOf(misuse).toBeFunction();
	});
});
