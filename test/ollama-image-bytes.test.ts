/**
 * Image data on the Ollama path, exercised through the real `ollama` client
 * with `fetch` stubbed, so the assertions are on the actual request body.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NoopLogger } from 'ubc-genai-toolkit-core';
import { LLMModule } from '../src/llm-module';
import { OllamaProvider } from '../src/providers/ollama-provider';

// 1x1 transparent PNG.
const PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const FILE_TEXT = 'LOCAL_FILE_CONTENTS=do-not-send';
const FILE_BASE64 = Buffer.from(FILE_TEXT).toString('base64');

let dir: string;
let plainPath: string; // only base64-alphabet characters
let dottedPath: string; // has an extension

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'imgdata'));
	plainPath = join(dir, 'notes');
	dottedPath = join(dir, 'notes.txt');
	writeFileSync(plainPath, FILE_TEXT);
	writeFileSync(dottedPath, FILE_TEXT);
});

afterAll(() => {
	rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Stubs global fetch; returns the parsed JSON bodies of every request. */
function stubFetch(stream = false): any[] {
	const bodies: any[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_url: string, init: { body: string }) => {
			bodies.push(JSON.parse(init.body));
			const message = { role: 'assistant', content: 'ok' };
			const body = stream
				? JSON.stringify({ model: 'm', message, done: false }) +
					'\n' +
					JSON.stringify({ model: 'm', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' }) +
					'\n'
				: JSON.stringify({ model: 'm', message, done: true, done_reason: 'stop' });
			return new Response(body, {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		})
	);
	return bodies;
}

function makeProvider() {
	return new OllamaProvider('http://127.0.0.1:11434', 'm', new NoopLogger());
}

describe('Ollama image data', () => {
	it('sends base64 image bytes unchanged (sendConversation)', async () => {
		const bodies = stubFetch();
		await makeProvider().sendConversation([
			{ role: 'user', content: 'describe', images: [{ data: PNG_BASE64, mimeType: 'image/png' }] },
		]);

		const sent = bodies[0].messages[0].images[0];
		expect(sent).toBe(PNG_BASE64);
		expect(Buffer.from(sent, 'base64').equals(Buffer.from(PNG_BASE64, 'base64'))).toBe(true);
	});

	it('sends base64 image bytes unchanged (streamConversation)', async () => {
		const bodies = stubFetch(true);
		const chunks: string[] = [];
		await makeProvider().streamConversation(
			[{ role: 'user', content: 'describe', images: [{ data: PNG_BASE64, mimeType: 'image/png' }] }],
			(c) => chunks.push(c)
		);

		expect(bodies[0].messages[0].images).toEqual([PNG_BASE64]);
		expect(chunks.join('')).toBe('ok');
	});

	it('sends line-wrapped base64 as the same bytes', async () => {
		const bodies = stubFetch();
		const wrapped = PNG_BASE64.replace(/(.{20})/g, '$1\n');
		await makeProvider().sendConversation([
			{ role: 'user', content: 'describe', images: [{ data: wrapped, mimeType: 'image/png' }] },
		]);

		expect(bodies[0].messages[0].images[0]).toBe(PNG_BASE64);
	});

	it('treats a string naming an existing file as base64 data, not a file to read', async () => {
		// Precondition: the path really exists and uses only base64 characters,
		// so the only thing that keeps the file out of the request is decoding.
		expect(existsSync(plainPath)).toBe(true);
		expect(plainPath).toMatch(/^[A-Za-z0-9+/\-_]+$/);

		for (const send of ['sendConversation', 'streamConversation'] as const) {
			const bodies = stubFetch(send === 'streamConversation');
			const messages = [
				{ role: 'user' as const, content: 'x', images: [{ data: plainPath, mimeType: 'image/png' }] },
			];
			if (send === 'sendConversation') {
				await makeProvider().sendConversation(messages);
			} else {
				await makeProvider().streamConversation(messages, () => {});
			}

			const raw = JSON.stringify(bodies[0]);
			expect(raw).not.toContain(FILE_BASE64);
			expect(raw).not.toContain(FILE_TEXT);
			expect(bodies[0].messages[0].images).toEqual([
				Buffer.from(plainPath, 'base64').toString('base64'),
			]);
		}
	});

	it('rejects a file path that is not base64 before any request is made', async () => {
		expect(existsSync(dottedPath)).toBe(true);
		const bodies = stubFetch();
		const llm = new LLMModule({
			provider: 'ollama',
			endpoint: 'http://127.0.0.1:11434',
			defaultModel: 'm',
			logger: new NoopLogger(),
		});

		await expect(
			llm.sendConversation([
				{ role: 'user', content: 'x', images: [{ data: dottedPath, mimeType: 'image/png' }] },
			])
		).rejects.toMatchObject({ code: 400 });
		await expect(
			llm.streamConversation(
				[{ role: 'user', content: 'x', images: [{ data: dottedPath, mimeType: 'image/png' }] }],
				() => {}
			)
		).rejects.toMatchObject({ code: 400 });
		expect(bodies).toHaveLength(0);
	});
});
