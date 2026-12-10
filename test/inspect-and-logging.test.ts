/**
 * API keys stay out of `util.inspect` / `console.log` output, and debug logs
 * describe options by name and size rather than by value.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { inspect } from 'node:util';
import { LoggerInterface, NoopLogger } from 'ubc-genai-toolkit-core';
import { LLMModule } from '../src/llm-module';
import { OllamaProvider } from '../src/providers/ollama-provider';
import { UbcLlmSandboxProvider } from '../src/providers/ubc-llm-sandbox-provider';
import { UBC_LLM_SANDBOX_MODELS } from '../src/providers/ubc-llm-sandbox-config';
import { describeOptionsForLog } from '../src/providers/log-helpers';
import type { LLMConfig } from '../src/types';

const KEY = 'sk-test-0123456789abcdef-KEYVALUE';

afterEach(() => {
	vi.unstubAllGlobals();
});

class CapturingLogger implements LoggerInterface {
	entries: Array<{ level: string; message: string; metadata?: Record<string, any> }> = [];
	debug(message: string, metadata?: Record<string, any>) {
		this.entries.push({ level: 'debug', message, metadata });
	}
	info(message: string, metadata?: Record<string, any>) {
		this.entries.push({ level: 'info', message, metadata });
	}
	warn(message: string, metadata?: Record<string, any>) {
		this.entries.push({ level: 'warn', message, metadata });
	}
	error(message: string, metadata?: Record<string, any>) {
		this.entries.push({ level: 'error', message, metadata });
	}
	text() {
		return inspect(this.entries, { depth: Infinity });
	}
}

describe('API key and util.inspect', () => {
	const configs: Array<Partial<LLMConfig>> = [
		{ provider: 'openai', apiKey: KEY, defaultModel: 'gpt-x' },
		{ provider: 'anthropic', apiKey: KEY, defaultModel: 'claude-x' },
		{
			provider: 'ubc-llm-sandbox',
			apiKey: KEY,
			endpoint: 'https://sandbox.example.ca/v1',
			defaultModel: 'gpt-x',
		},
		{
			provider: 'ubc-llm-proxy',
			apiKey: KEY,
			endpoint: 'https://proxy.example.ca/v1',
			defaultModel: 'gpt-x',
		},
	];

	for (const config of configs) {
		it(`is not shown for provider ${config.provider}`, () => {
			const llm = new LLMModule({ ...config, logger: new NoopLogger() });
			const conversation = llm.createConversation();

			expect(inspect(llm, { depth: Infinity })).not.toContain(KEY);
			expect(inspect(conversation, { depth: Infinity })).not.toContain(KEY);
			expect(inspect((llm as any).provider, { depth: Infinity })).not.toContain(KEY);
			expect(Object.keys(llm)).not.toContain('config');
		});
	}

	it('keeps the config and client readable by the module itself', () => {
		const llm = new LLMModule({ ...configs[0], logger: new NoopLogger() });
		expect((llm as any).config.apiKey).toBe(KEY);
		expect((llm as any).provider.client.apiKey).toBe(KEY);
		expect(llm.getProviderName()).toBe('openai');
	});
});

describe('describeOptionsForLog', () => {
	it('lists option names, prompt length and tool count, never values', () => {
		const summary = describeOptionsForLog({
			systemPrompt: 'Context: student details',
			temperature: 0.2,
			tools: [{ name: 'a' }, { name: 'b' }],
			apiToken: 'xyz',
			unset: undefined,
		});
		expect(summary).toEqual({
			optionKeys: ['systemPrompt', 'temperature', 'tools', 'apiToken'],
			systemPromptLength: 24,
			toolCount: 2,
		});
		expect(JSON.stringify(summary)).not.toContain('student');
		expect(JSON.stringify(summary)).not.toContain('xyz');
	});

	it('handles missing options', () => {
		expect(describeOptionsForLog(undefined)).toEqual({ optionKeys: [] });
	});
});

describe('debug logging of request options', () => {
	const PROMPT = 'Context: student Jane Doe, accommodations apply';
	const options = { systemPrompt: PROMPT, num_ctx: 4096, customToken: 'tok-123' };

	function stubFetch(body: unknown) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				})
			)
		);
	}

	it('Ollama logs option names, not the system prompt or values', async () => {
		stubFetch({ model: 'm', message: { role: 'assistant', content: 'ok' }, done: true });
		const logger = new CapturingLogger();
		const provider = new OllamaProvider('http://127.0.0.1:11434', 'm', logger);

		await provider.sendConversation([{ role: 'user', content: 'hi' }], options);
		stubFetch({ model: 'm', embeddings: [[0.1]] });
		await provider.embed(['hi'], { model: 'e', customToken: 'tok-123' });

		const logged = logger.text();
		expect(logged).not.toContain('Jane Doe');
		expect(logged).not.toContain('tok-123');
		const entry = logger.entries.find((e) => e.message === 'Sending conversation to Ollama');
		expect(entry?.level).toBe('debug');
		expect(entry?.metadata).toMatchObject({
			model: 'm',
			messageCount: 1,
			optionKeys: ['systemPrompt', 'num_ctx', 'customToken'],
			systemPromptLength: PROMPT.length,
		});
	});

	it('LiteLLM gateway providers log option names, not the system prompt or values', async () => {
		stubFetch({
			id: 'x',
			object: 'chat.completion',
			created: 1,
			model: UBC_LLM_SANDBOX_MODELS.chat,
			choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
		});
		const logger = new CapturingLogger();
		const provider = new UbcLlmSandboxProvider(
			KEY,
			'https://sandbox.example.ca/v1',
			UBC_LLM_SANDBOX_MODELS.chat,
			logger
		);

		const response = await provider.sendConversation(
			[{ role: 'user', content: 'hi' }],
			options
		);
		expect(response.content).toBe('ok');

		const logged = logger.text();
		expect(logged).not.toContain('Jane Doe');
		expect(logged).not.toContain('tok-123');
		const entry = logger.entries.find((e) =>
			e.message.startsWith('Sending conversation to')
		);
		expect(entry?.level).toBe('debug');
		expect(entry?.metadata?.optionKeys).toEqual(['systemPrompt', 'num_ctx', 'customToken']);
	});
});
