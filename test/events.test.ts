import { describe, expect, it } from 'vitest';
import { BadRequest, Collection, TransactionEvent } from '../src/index.ts';
import { TOKEN, apiError, createClient, empty, json } from './helpers/fake-api.ts';
import { eventData, eventsBody } from './helpers/fixtures.ts';

describe('events.claim', () => {
	it('claims the due events with POST, keyed by ID', async () => {
		const { client, api } = createClient();
		api.on('POST', '/events/claim', json(eventsBody(3, 5)));

		const events = await client.events.claim();

		expect(events).toBeInstanceOf(Collection);
		expect([...events.keys()]).toEqual([3, 5]);
		expect(events.get(3)).toBeInstanceOf(TransactionEvent);
		expect(api.requests[0]?.url).toBe('https://discoin.test/api/events/claim');
		expect(api.requests[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it('sends limit', async () => {
		const { client, api } = createClient();
		api.on('POST', '/events/claim', json(eventsBody()));

		await client.events.claim({ limit: 25 });

		expect(api.requests[0]?.url).toBe('https://discoin.test/api/events/claim?limit=25');
	});

	it('throws the 409 of a bot with a webhook URL, without the feed', async () => {
		const { client, api } = createClient();
		api.on('POST', '/events/claim', apiError(409, 'Bot has a webhook URL'));

		await expect(client.events.claim()).rejects.toBeInstanceOf(BadRequest);
	});

	it.each([
		['no list of events', json({}), 'The Discoin API sent no list of events'],
		['a body that is not an object', json([]), 'The events response is not an object'],
		['an event that cannot be parsed', json({ events: [eventData(1, { id: 'one' })] }), 'int'],
		['an event without an attempt', json({ events: [eventData(1, { attempt: undefined })] }), 'attempt'],
	])('throws a TypeError for %s', async (_case, response, message) => {
		const { client, api } = createClient();
		api.on('POST', '/events/claim', response);

		await expect(client.events.claim()).rejects.toThrow(message);
	});
});

describe('events.report', () => {
	it.each([
		[true, { handled: true }],
		[false, { handled: false }],
	])('reports an event by ID as handled: %s, with the token', async (handled, body) => {
		const { client, api } = createClient();
		api.on('POST', '/events/7/result', empty());

		await expect(client.events.report(7, handled)).resolves.toBeUndefined();
		expect(api.requests[0]?.url).toBe('https://discoin.test/api/events/7/result');
		expect(api.requests[0]?.body).toEqual(body);
		expect(api.requests[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it('reports an event, also from the event itself', async () => {
		const { client, api } = createClient();
		api.on('POST', '/events/12/result', empty(), empty());
		const event = new TransactionEvent(client, eventData(12));

		await client.events.report(event, true);
		await event.report(false);

		expect(api.requests.map((request) => request.body)).toEqual([{ handled: true }, { handled: false }]);
	});

	it.each([
		[404, 'Event not found'],
		[409, 'Claim this event before reporting it.'],
	])('throws the %i of the API', async (status, message) => {
		const { client, api } = createClient();
		api.on('POST', '/events/99/result', apiError(status, message));

		await expect(client.events.report(99, false)).rejects.toMatchObject({ status, apiMessage: message });
	});
});

describe('the feed state', () => {
	it('is not running and has no error before start()', () => {
		const { client } = createClient();

		expect(client.events.running).toBe(false);
		expect(client.events.error).toBeNull();
		expect(client.events.client).toBe(client);
	});
});
