// An economy bot that polls Discoin for pending transactions. This example needs discord.js 14.
//
// Run it with DISCORD_TOKEN, DISCOIN_TOKEN and DISCOIN_CURRENCY set, after `npm run build`:
//   node examples/economy.ts

import {
	type ChatInputCommandInteraction,
	Client,
	DiscordAPIError,
	Events,
	GatewayIntentBits,
	MessageFlags,
	SlashCommandBuilder,
} from 'discord.js';
import { BadRequest, DiscoinClient, RateLimited, type Transaction, isRetryable } from '@discoin-js/discoin.js';

const PENDING_INTERVAL_MILLISECONDS = 5 * 60 * 1000; // Fetch the pending transactions every 5 minutes

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const discoin = new DiscoinClient({
	token: process.env['DISCOIN_TOKEN'] ?? 'XXXXXXXXXXXXXXX', // From the bot owner page on Discoin
	currency: process.env['DISCOIN_CURRENCY'] ?? '{YOUR CURRENCY CODE}',
});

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
	.addSubcommand((subcommand) => subcommand.setName('rates').setDescription('Show the value of every Discoin currency'));

let pendingTimer: NodeJS.Timeout | undefined;

client.once(Events.ClientReady, async (readyClient) => {
	await readyClient.application.commands.set([transferCommand]);
	console.log(`Logged in as ${readyClient.user.tag}`);

	await updatePending();
	pendingTimer = setInterval(() => void updatePending(), PENDING_INTERVAL_MILLISECONDS);
});

async function updatePending(): Promise<void> {
	try {
		const pendingTransactions = await discoin.transactions.fetchPending(); // Grabs the pending transactions, oldest first
		for (const transaction of pendingTransactions.values()) {
			await completeTransaction(transaction);
		}
	} catch (error) {
		// The client already retried a 5**, a 429, a timeout or a network error 8 times, with waits of up to 128 seconds.
		// The next run tries those again. Any other error stops the polling
		console.error('Processing the pending Discoin transactions failed:', error);
		if (!isRetryable(error)) {
			clearInterval(pendingTimer);
		}
	}
}

/**
 * Pays out one pending transaction sent to your currency.
 *
 * `id` = The ID or receipt of the transaction (`string`)
 * `currencyFromId` = The UUID of the currency that the transaction is coming from (`string`)
 * `currencyToId` = The UUID of the currency that the transaction is going to (`string`)
 * `currencyFrom` = The label of the currency that the transaction is coming from (`CurrencyLabel`)
 * `currencyTo` = The label of the currency that the transaction is going to (`CurrencyLabel`)
 * `amount` = The original amount of the transaction (`number`)
 * `userId` = The Discord ID of the user who requested the transaction (`string`)
 * `status` = The status of the transaction (`TransactionStatus`)
 * `submittedAt` = When the transaction was submitted (`Date`)
 * `handledAt` = When the transaction was handled, or `null` (`Date | null`)
 * `payout` = The amount calculated to its final destination (`number`)
 */
async function completeTransaction(transaction: Transaction): Promise<void> {
	try {
		await transaction.markCompleted(); // Marking the transaction as completed, before the balance, so that it is only paid once
	} catch (error) {
		if (error instanceof BadRequest && error.status === 400) {
			return; // A 400 means the transaction is no longer `Pending`, for example because it was cancelled after the list was fetched
		}

		throw error;
	}

	// WARNING! At this point, you will have to add `transaction.payout` into the user's balance.

	try {
		const user = await client.users.fetch(transaction.userId); // `userId` is a Discord ID, like the IDs of discord.js
		await user.send(
			`Your transfer from ${transaction.currencyFrom.name} (\`${transaction.currencyFrom.abbreviation}\`) has just been processed!\n` +
				`\`${transaction.payout}\` has been added to your account.\n` +
				`Here is your receipt: \`${transaction.id}\``,
		); // Notify the user that their transaction went through
	} catch (error) {
		if (!(error instanceof DiscordAPIError)) {
			throw error;
		}

		// A user with closed DMs makes `send` throw, which must not stop the payouts
		console.log(`Could not notify user ${transaction.userId} of transaction ${transaction.id}: ${error.message}`);
	}
}

client.on(Events.InteractionCreate, async (interaction) => {
	if (!interaction.isChatInputCommand() || interaction.commandName !== transferCommand.name) {
		return;
	}

	try {
		await (interaction.options.getSubcommand() === 'send' ? transfer(interaction) : rates(interaction));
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
	await interaction.deferReply(); // The request can take a while, since a failed currency lookup is retried

	let transaction: Transaction;
	try {
		// Make the transaction. The currency code can be in any case, and `user` takes a discord.js `User` or `GuildMember`
		transaction = await discoin.transactions.create({ to, amount, user: interaction.user });
	} catch (error) {
		if (error instanceof BadRequest && !(error instanceof RateLimited)) {
			// A 4** means the API created no transaction, e.g. a 404 for an unknown currency code
			await interaction.editReply(`Discoin refused the transfer: ${error.apiMessage ?? error.message}`);

			return;
		}

		// After a 5**, a 429, a timeout or a network error, the API may have created the transaction anyway, so the client
		// does not retry it. Check your own records, or `fetchPending()` of the receiving bot, before the user tries again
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
	const currencies = await discoin.currencies.fetch(); // A Collection, keyed by currency ID

	const lines = currencies.map(
		(currency) => `${currency.name} (\`${currency.abbreviation}\`) has a value of \`${currency.value ?? 'unknown'}\``,
	);
	await interaction.editReply(lines.join('\n').slice(0, 2000));
}

process.once('SIGINT', () => {
	clearInterval(pendingTimer);
	void discoin.destroy().then(() => client.destroy());
});

await client.login(process.env['DISCORD_TOKEN']);
