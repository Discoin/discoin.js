// An economy bot that gets its Discoin transactions from the event feed. This example needs discord.js 14.
//
// Run it with DISCORD_TOKEN, DISCOIN_TOKEN and DISCOIN_CURRENCY set, after `npm run build`:
//   node examples/events.ts

import {
	type ChatInputCommandInteraction,
	Client,
	DiscordAPIError,
	Events,
	GatewayIntentBits,
	MessageFlags,
	SlashCommandBuilder,
} from 'discord.js';
import {
	BadRequest,
	DiscoinClient,
	DiscoinEvents,
	EventStatus,
	RateLimited,
	type Transaction,
	type TransactionEvent,
	isRetryable,
} from '@discoin-js/discoin.js';

const UNDONE_INTERVAL_MILLISECONDS = 5 * 60 * 1000; // Fetch the undone transactions every 5 minutes

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const discoin = new DiscoinClient({
	token: process.env['DISCOIN_TOKEN'] ?? 'XXXXXXXXXXXXXXX', // From the bot owner page on Discoin
	currency: process.env['DISCOIN_CURRENCY'] ?? '{YOUR CURRENCY CODE}',
});

// The event feed hands each event to the listener of its name: `transaction.created` is `DiscoinEvents.TransactionCreated`.
// It awaits the listener, one event at a time, and uses the `EventStatus` the listener returns to mark the transaction
// and report the event to the API

/**
 * Emitted when a transaction is sent to your currency. The bot that sent it gets the `TransactionSent*` events further
 * down instead. What the listener returns tells the feed what to do with the event, see `EventStatus`.
 *
 * `event.id` = The ID of the event (`number`)
 * `event.event` = The name of the event, here `'transaction.created'` (`string`)
 * `event.attempt` = How many times the API has sent the event, this time included. Above 1, an earlier try may already have paid the user (`number`)
 * `event.test` = If the event was sent by the Test button of the bot owner page (`boolean`)
 * `event.triggeredBy` = Who caused the event, or `null`. Only events caused by a block have it (`EventTrigger | null`)
 * `event.transaction` = The transaction as it was when the event was written (`FeedTransaction`)
 *
 * `id` = The ID or receipt of the transaction (`string`)
 * `currencyFromId` = The UUID of the currency that the transaction is coming from (`string`)
 * `currencyToId` = The UUID of the currency that the transaction is going to (`string`)
 * `amount` = The original amount of the transaction (`number`)
 * `userId` = The Discord ID of the user who requested the transaction (`string`)
 * `status` = The status of the transaction when the event was written (`TransactionStatus`)
 * `submittedAt` = When the transaction was submitted (`Date`)
 * `handledAt` = When the transaction was handled, or `null` (`Date | null`)
 * `payout` = The amount calculated to its final destination (`number`)
 */
discoin.on(DiscoinEvents.TransactionCreated, async (event) => {
	const { transaction } = event;

	if (event.test) {
		return EventStatus.Completed; // A test event pays nobody. The feed marks its transaction as completed, which passes the test of the bot owner page
	}

	// WARNING! At this point, you will have to add `transaction.payout` into the user's balance.
	// The API sends an event again when an earlier try was not reported handled, so `event.attempt` can be above 1 here.
	// Keeping the IDs of the transactions you paid is what stops a second payout.
	//
	// When your bot can't pay right now, `return EventStatus.Unhandled` here and the API sends the event again after a wait.

	try {
		const user = await client.users.fetch(transaction.userId);
		await user.send(
			`Your transfer has just been processed!\n` +
				`\`${transaction.payout}\` has been added to your account.\n` +
				`Here is your receipt: \`${transaction.id}\``,
		); // Notify the user that their transaction went through
	} catch (error) {
		if (!(error instanceof DiscordAPIError)) {
			throw error;
		}

		// A user with closed DMs makes `send` throw, and a listener that throws has its event sent again
		console.log(`Could not notify user ${transaction.userId} of transaction ${transaction.id}: ${error.message}`);
	}

	return EventStatus.Completed; // The feed marks the transaction as completed, then reports the event handled. `EventStatus.Refunded` marks it as refunded instead
});

/**
 * Emitted when a `Pending` transaction to your currency is cancelled. Your bot cannot cancel a transaction, and neither
 * can the user who sent it. The API cancels it when an admin deactivates or removes a currency, when an admin removes a
 * bot, or when the owner of a bot or an admin blocks the user.
 *
 * `event.triggeredBy` = Who blocked the user, or `null` when the cancel was not caused by a block (`EventTrigger | null`)
 * `event.triggeredBy.kind` = `'owner'` or `'admins'`, see `TriggerKind` (`string`)
 * `event.triggeredBy.botId` = The UUID of the bot whose owner blocked the user, or `null` (`string | null`)
 * `event.transaction` = The transaction as it was when the event was written, with the status `Cancelled` (`FeedTransaction`)
 */
discoin.on(DiscoinEvents.TransactionCancelled, (event) => {
	const { transaction } = event;

	// At this point, the transaction can no longer be marked as completed or refunded.
	// What your bot does about it is your choice.

	console.log(`Transaction ${transaction.id} of user ${transaction.userId} was cancelled`);

	return EventStatus.Handled; // The feed reports the event handled and marks nothing
});

/**
 * Emitted when a `Completed` transaction to your currency is reversed. Your bot cannot reverse a transaction, and
 * neither can the user who sent it. The API reverses it only when the owner of a bot or an admin blocks the user and
 * chooses to reverse their past transactions.
 *
 * `event.triggeredBy` = Who blocked the user, or `null` if the API sent none (`EventTrigger | null`)
 * `event.transaction` = The transaction as it was when the event was written, with the status `Reversed` (`FeedTransaction`)
 */
discoin.on(DiscoinEvents.TransactionReversed, (event) => {
	const { transaction } = event;

	// At this point, the transaction was completed before, so in this example the user already got `transaction.payout`.
	// What your bot does about it is your choice.

	console.log(`Transaction ${transaction.id} of user ${transaction.userId} was reversed`);

	return EventStatus.Handled;
});

/**
 * Emitted when a transaction your bot sent, from your currency, was paid by the receiving bot and marked `Completed`.
 * Only the receiving bot can mark a transaction, so a `TransactionSent*` listener returns `EventStatus.Handled`.
 *
 * `event.transaction` = The transaction as it was when the event was written, with the status `Completed` (`FeedTransaction`)
 */
discoin.on(DiscoinEvents.TransactionSentCompleted, (event) => {
	const { transaction } = event;

	console.log(`Transaction ${transaction.id} of user ${transaction.userId} arrived`);

	return EventStatus.Handled;
});

/**
 * Emitted when a transaction your bot sent was undone: `TransactionSentRefunded` when the receiving bot refunded it,
 * `TransactionSentCancelled` when it was cancelled while `Pending`, and `TransactionSentReversed` when it was reversed
 * after it was `Completed`. Each time, the user gets back the amount your bot took from them.
 *
 * `event.triggeredBy` = Who blocked the user, or `null` when the event was not caused by a block (`EventTrigger | null`)
 * `event.transaction` = The transaction as it was when the event was written, with the new status (`FeedTransaction`)
 */
async function giveTheAmountBack(event: TransactionEvent): Promise<EventStatus> {
	const { transaction } = event;

	// Check your own records first, so a transaction you already gave back, as an event or from the undone list,
	// is not given back twice. Then add `transaction.amount` back to the balance of `transaction.userId`.
	console.log(`Transaction ${transaction.id} of user ${transaction.userId} was ${transaction.status.toLowerCase()}`);

	await transaction.markHandled(); // Takes it off the undone list, so `updateUndone()` below does not see it again

	return EventStatus.Handled;
}

discoin.on(DiscoinEvents.TransactionSentRefunded, giveTheAmountBack);
discoin.on(DiscoinEvents.TransactionSentCancelled, giveTheAmountBack);
discoin.on(DiscoinEvents.TransactionSentReversed, giveTheAmountBack);

/**
 * Emitted with an error of the event feed that did not stop it: a listener that threw or returned no `EventStatus`, a
 * mark that failed, a report the API refused, or an event that could not be parsed. Without this listener, the error is
 * emitted as `error`.
 *
 * `error` = The error (`Error`)
 * `event` = The event the error is about, or `null` if it could not be parsed (`TransactionEvent | null`)
 */
discoin.on(DiscoinEvents.EventError, (error, event) => {
	console.error(`The Discoin event feed failed on ${event ?? 'an event that could not be parsed'}:`, error);
});

// Without these listeners, the warnings and the errors go to console.warn and console.error
discoin.on(DiscoinEvents.Warn, (message) => console.warn(`Discoin: ${message}`));
discoin.on(DiscoinEvents.Error, (error) => console.error('Discoin:', error));

export const transferCommand = new SlashCommandBuilder()
	.setName('transfer')
	.setDescription('Transfer currency with Discoin')
	.addSubcommand((subcommand) =>
		subcommand
			.setName('send')
			.setDescription('Transfer currency to another bot that supports Discoin')
			.addNumberOption((option) =>
				option.setName('amount').setDescription('The amount to transfer').setRequired(true).setMinValue(0),
			)
			.addStringOption((option) =>
				option
					.setName('to')
					.setDescription('The 3 letter code of the currency to transfer to')
					.setRequired(true)
					.setMinLength(3)
					.setMaxLength(3),
			),
	)
	.addSubcommand((subcommand) => subcommand.setName('rates').setDescription('Show the value of every Discoin currency'))
	.addSubcommand((subcommand) =>
		subcommand.setName('status').setDescription('Show if the event feed is running, and the error that stopped it'),
	)
	.addSubcommand((subcommand) => subcommand.setName('restart').setDescription('Start the event feed again after it stopped'));

let undoneTimer: NodeJS.Timeout | undefined;

client.once(Events.ClientReady, async (readyClient) => {
	await readyClient.application.commands.set([transferCommand]);
	console.log(`Logged in as ${readyClient.user.tag}`);

	discoin.start(); // Starts the event feed. It returns at once and the feed runs in the background
	await updateUndone();
	undoneTimer = setInterval(() => void updateUndone(), UNDONE_INTERVAL_MILLISECONDS);
});

async function updateUndone(): Promise<void> {
	try {
		// Grabs up to 50 refunded, cancelled and reversed transactions your bot has not marked handled, the rest come on a later run
		const undoneTransactions = await discoin.transactions.fetchUndone();
		for (const transaction of undoneTransactions.values()) {
			// This list has the transactions your bot sent and those it received. A transaction your bot sent is here
			// until it is marked handled, also when its `TransactionSent*` event was missed or deleted.
			// A refund is only listed for the bot that sent the transaction, since the receiving bot is the one that refunded it.
			// A cancel or reversal is listed for both bots, also when your bot already got it as an event,
			// and it is listed after its event was deleted, 24 hours after it was written.
			//
			// `id` = The ID or receipt of the transaction (`string`)
			// `currencyFrom` = The label of the currency that the transaction is coming from (`CurrencyLabel`)
			// `currencyTo` = The label of the currency that the transaction is going to (`CurrencyLabel`)
			// `amount` = The original amount of the transaction (`number`)
			// `userId` = The Discord ID of the user who requested the transaction (`string`)
			// `status` = `Refunded`, `Cancelled` or `Reversed` (`TransactionStatus`)
			// `submittedAt` = When the transaction was submitted (`Date`)
			// `handledAt` = When the transaction was undone (`Date`)
			// `payout` = The amount calculated to its final destination (`number`)
			//
			// At this point, what your bot does about the transaction is your choice.
			await transaction.markHandled(); // Takes the transaction off the list. Until then, it is listed on every call
		}
	} catch (error) {
		// The client already retried a 5**, a 429, a timeout or a network error. The next run tries those again.
		// Any other error stops the polling
		console.error('Processing the undone Discoin transactions failed:', error);
		if (!isRetryable(error)) {
			clearInterval(undoneTimer);
		}
	}
}

client.on(Events.InteractionCreate, async (interaction) => {
	if (!interaction.isChatInputCommand() || interaction.commandName !== transferCommand.name) {
		return;
	}

	try {
		switch (interaction.options.getSubcommand()) {
			case 'send':
				await transfer(interaction);
				break;
			case 'rates':
				await rates(interaction);
				break;
			case 'status':
				await status(interaction);
				break;
			default:
				await restart(interaction);
		}
	} catch (error) {
		console.error('A Discoin command failed:', error);
		const content = 'Discoin could not be reached, please try again later';
		await (interaction.deferred || interaction.replied
			? interaction.editReply(content)
			: interaction.reply({ content, flags: MessageFlags.Ephemeral }));
	}
});

/**
 * Transfer currency to another bot that supports Discoin.
 */
async function transfer(interaction: ChatInputCommandInteraction): Promise<void> {
	const amount = interaction.options.getNumber('amount', true);
	const to = interaction.options.getString('to', true);

	// At this point, make sure the user has enough balance
	await interaction.deferReply();

	let transaction: Transaction;
	try {
		transaction = await discoin.transactions.create({ to, amount, user: interaction.user }); // The currency code can be in any case
	} catch (error) {
		if (error instanceof BadRequest && !(error instanceof RateLimited)) {
			await interaction.editReply(`Discoin refused the transfer: ${error.apiMessage ?? error.message}`);

			return;
		}

		// The API may have created the transaction anyway, see examples/economy.ts
		throw error;
	}

	// Remove `amount` from the user's balance
	await interaction.editReply(
		`Your transfer to ${transaction.currencyTo.name} (\`${transaction.currencyTo.abbreviation}\`) is on its way!\n` +
			`You will be getting \`${transaction.payout} ${transaction.currencyTo.abbreviation}\`\n` +
			`Here is your receipt: \`${transaction.id}\``,
	);
}

/**
 * Show the value of every Discoin currency.
 */
async function rates(interaction: ChatInputCommandInteraction): Promise<void> {
	await interaction.deferReply();
	const currencies = await discoin.currencies.fetch();

	const lines = currencies.map(
		(currency) => `${currency.name} (\`${currency.abbreviation}\`) has a value of \`${currency.value ?? 'unknown'}\``,
	);
	await interaction.editReply(lines.join('\n').slice(0, 2000));
}

/**
 * Show if the event feed is running, and the error that stopped it.
 */
async function status(interaction: ChatInputCommandInteraction): Promise<void> {
	if (discoin.events.running) {
		await interaction.reply('The Discoin event feed is running');

		return;
	}

	// A webhook URL on the bot (a 409), another 4** on the claim, or a claim or report that still fails after its retries
	// stops the feed. A listener that throws does not
	const { error } = discoin.events;
	if (error === null) {
		await interaction.reply('The Discoin event feed is stopped');

		return;
	}

	await interaction.reply(`The Discoin event feed was stopped by: \`${error.message}\``);
}

/**
 * Start the event feed again after it stopped.
 */
async function restart(interaction: ChatInputCommandInteraction): Promise<void> {
	if (discoin.events.running) {
		await interaction.reply('The Discoin event feed is already running');

		return;
	}

	discoin.start(); // Clears `events.error`. The API sends the events that were not reported again, once their lease and wait are over
	await interaction.reply('The Discoin event feed was started again');
}

process.once('SIGINT', () => {
	clearInterval(undoneTimer);
	void discoin.destroy().then(() => client.destroy()); // Stops the event feed, then disconnects from Discord
});

await client.login(process.env['DISCORD_TOKEN']);
