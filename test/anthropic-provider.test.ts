import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { NoopLogger } from 'ubc-genai-toolkit-core';

const createMock = vi.fn();
const parseMock = vi.fn();

vi.mock('@anthropic-ai/sdk', () => {
	class MockAPIError extends Error {
		status = 500;
	}
	class MockAnthropic {
		static APIError = MockAPIError;
		messages = { create: createMock, parse: parseMock };
		models = { list: vi.fn() };
	}
	return { default: MockAnthropic };
});

vi.mock('@anthropic-ai/sdk/helpers/zod', () => ({
	zodOutputFormat: vi.fn(() => ({ type: 'json_schema' })),
}));

import { AnthropicProvider } from '../src/providers/anthropic-provider';
import { LLMModule } from '../src/llm-module';

const calculator = {
	name: 'calculator',
	description: 'Evaluate arithmetic.',
	parameters: z.object({ expression: z.string() }),
};

beforeEach(() => {
	createMock.mockReset();
	parseMock.mockReset();
});

describe('AnthropicProvider tool calling', () => {
	it('passes translated tools/tool_choice and normalizes tool_use blocks + stop_reason', async () => {
		createMock.mockResolvedValue({
			id: 'msg_1',
			model: 'claude-x',
			stop_reason: 'tool_use',
			stop_sequence: null,
			content: [
				{ type: 'text', text: 'Let me calculate.' },
				{ type: 'tool_use', id: 'toolu_1', name: 'calculator', input: { expression: '1+1' } },
			],
			usage: { input_tokens: 10, output_tokens: 5 },
		});

		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		const response = await provider.sendConversation(
			[{ role: 'user', content: 'What is 1+1?' }],
			{ tools: [calculator], toolChoice: 'required' }
		);

		const params = createMock.mock.calls[0][0];
		expect(params.tools[0].name).toBe('calculator');
		expect(params.tool_choice).toEqual({ type: 'any' });
		expect(params.toolChoice).toBeUndefined(); // must not leak via rest

		expect(response.toolCalls).toEqual([
			{ id: 'toolu_1', name: 'calculator', arguments: { expression: '1+1' } },
		]);
		expect(response.stopReason).toBe('tool_calls');
		expect(response.content).toBe('Let me calculate.');
	});

	it('accumulates streamed tool_use input_json_delta into the final response', async () => {
		async function* fakeStream() {
			yield {
				type: 'content_block_start',
				index: 0,
				content_block: { type: 'tool_use', id: 'toolu_1', name: 'calculator' },
			};
			yield {
				type: 'content_block_delta',
				index: 0,
				delta: { type: 'input_json_delta', partial_json: '{"expres' },
			};
			yield {
				type: 'content_block_delta',
				index: 0,
				delta: { type: 'input_json_delta', partial_json: 'sion":"1+1"}' },
			};
			yield { type: 'content_block_stop', index: 0 };
			yield { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: {} };
		}
		createMock.mockResolvedValue(fakeStream());

		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		const chunks: string[] = [];
		const response = await provider.streamConversation(
			[{ role: 'user', content: 'What is 1+1?' }],
			(c) => chunks.push(c),
			{ tools: [calculator] }
		);

		expect(chunks).toEqual([]);
		expect(response.toolCalls).toEqual([
			{ id: 'toolu_1', name: 'calculator', arguments: { expression: '1+1' } },
		]);
		expect(response.stopReason).toBe('tool_calls');
	});

	it('rejects tools on the structured path', async () => {
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await expect(
			provider.sendStructuredConversation(
				[{ role: 'user', content: 'x' }],
				z.object({ a: z.string() }),
				{ tools: [calculator] }
			)
		).rejects.toThrowError(/structured/i);
	});

	it('maps reasoningEffort and keeps tools without leaking toolkit keys into rest', async () => {
		createMock.mockResolvedValue({
			id: 'msg_2',
			model: 'claude-x',
			stop_reason: 'end_turn',
			stop_sequence: null,
			content: [{ type: 'text', text: 'ok' }],
			usage: { input_tokens: 1, output_tokens: 1 },
		});

		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation(
			[{ role: 'user', content: 'Explain quicksort.' }],
			{ tools: [calculator], reasoningEffort: 'low' }
		);

		const params = createMock.mock.calls[0][0];
		expect(params.thinking).toEqual({ type: 'adaptive' });
		expect(params.output_config).toEqual({ effort: 'low' });
		expect(params.tools[0].name).toBe('calculator');
		expect(params.reasoningEffort).toBeUndefined();
		expect(params.toolChoice).toBeUndefined();
	});

	it('maps reasoningEffort none to thinking disabled', async () => {
		createMock.mockResolvedValue({
			id: 'msg_3',
			model: 'claude-x',
			stop_reason: 'end_turn',
			stop_sequence: null,
			content: [{ type: 'text', text: 'ok' }],
			usage: { input_tokens: 1, output_tokens: 1 },
		});

		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation(
			[{ role: 'user', content: 'hi' }],
			{ reasoningEffort: 'none' }
		);

		const params = createMock.mock.calls[0][0];
		expect(params.thinking).toEqual({ type: 'disabled' });
		expect(params.output_config).toBeUndefined();
	});
});

function mockTextResponse() {
	createMock.mockResolvedValue({
		id: 'msg_s',
		model: 'claude-x',
		stop_reason: 'end_turn',
		stop_sequence: null,
		content: [{ type: 'text', text: 'ok' }],
		usage: { input_tokens: 1, output_tokens: 1 },
	});
}

async function* emptyStream() {
	yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} };
}

describe('AnthropicProvider system text from history', () => {
	const history = [
		{ role: 'system' as const, content: 'You are a helpful assistant.' },
		{ role: 'user' as const, content: 'What is the capital of France?' },
	];

	it('sends history system messages as `system` when no systemPrompt is given', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation(history);

		const params = createMock.mock.calls[0][0];
		expect(params.system).toBe('You are a helpful assistant.');
		expect(params.messages).toEqual([
			{ role: 'user', content: 'What is the capital of France?' },
		]);
	});

	it("reaches the model from Conversation.addMessage('system', ...)", async () => {
		mockTextResponse();
		const llm = new LLMModule({
			provider: 'anthropic',
			apiKey: 'key',
			defaultModel: 'claude-x',
			logger: new NoopLogger(),
		});
		const conversation = llm.createConversation();
		conversation.addMessage('system', 'You are a helpful assistant.');
		conversation.addMessage('user', 'What is the capital of France?');
		await conversation.send({ maxTokens: 50 });

		const params = createMock.mock.calls[0][0];
		expect(params.system).toBe('You are a helpful assistant.');
		expect(params.max_tokens).toBe(50);
	});

	it('joins several history system messages with a blank line', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation([
			{ role: 'system', content: 'First.' },
			{ role: 'user', content: 'hi' },
			{ role: 'system', content: 'Second.' },
		]);

		expect(createMock.mock.calls[0][0].system).toBe('First.\n\nSecond.');
	});

	it('keeps using systemPrompt (and ignores history system messages) when it is given', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation(history, { systemPrompt: 'App prompt.' });

		expect(createMock.mock.calls[0][0].system).toBe('App prompt.');
	});

	it('leaves system unset when there is no system text anywhere', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation([{ role: 'user', content: 'hi' }]);

		expect(createMock.mock.calls[0][0]).not.toHaveProperty('system');
	});

	it('applies the same rule on the streaming and structured paths', async () => {
		createMock.mockResolvedValue(emptyStream());
		parseMock.mockResolvedValue({
			id: 'msg_p',
			model: 'claude-x',
			stop_reason: 'end_turn',
			stop_sequence: null,
			content: [{ type: 'text', text: '{"a":"b"}' }],
			usage: { input_tokens: 1, output_tokens: 1 },
			parsed_output: { a: 'b' },
		});
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());

		await provider.streamConversation(history, () => {});
		await provider.sendStructuredConversation(history, z.object({ a: z.string() }));

		expect(createMock.mock.calls[0][0].system).toBe('You are a helpful assistant.');
		expect(parseMock.mock.calls[0][0].system).toBe('You are a helpful assistant.');
	});
});

describe('AnthropicProvider option passthrough', () => {
	it('does not let passthrough keys replace model, messages, max_tokens or system', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation([{ role: 'user', content: 'hi' }], {
			systemPrompt: 'App prompt.',
			maxTokens: 100,
			system: 'Other prompt.',
			messages: [{ role: 'user', content: 'replaced' }],
			max_tokens: 999999,
			tool_choice: { type: 'any' },
			toolChoice: 'none',
		});

		const params = createMock.mock.calls[0][0];
		expect(params.model).toBe('claude-x');
		expect(params.system).toBe('App prompt.');
		expect(params.messages).toEqual([{ role: 'user', content: 'hi' }]);
		expect(params.max_tokens).toBe(100);
		expect(params.tool_choice).toEqual({ type: 'none' });
	});

	it('still forwards provider-specific keys the toolkit does not set', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		const cachedSystem = [
			{ type: 'text', text: 'Long context', cache_control: { type: 'ephemeral' } },
		];
		await provider.sendConversation([{ role: 'user', content: 'hi' }], {
			top_k: 5,
			metadata: { user_id: 'u1' },
			system: cachedSystem,
			max_tokens: 2048,
		});

		const params = createMock.mock.calls[0][0];
		expect(params.top_k).toBe(5);
		expect(params.metadata).toEqual({ user_id: 'u1' });
		expect(params.system).toEqual(cachedSystem);
		expect(params.max_tokens).toBe(2048);
		expect(params.stream).toBe(false);
	});

	it('defaults max_tokens to 4096', async () => {
		mockTextResponse();
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		await provider.sendConversation([{ role: 'user', content: 'hi' }]);

		expect(createMock.mock.calls[0][0].max_tokens).toBe(4096);
	});

	it('keeps toolkit fields on the streaming and structured paths', async () => {
		createMock.mockResolvedValue(emptyStream());
		parseMock.mockResolvedValue({
			id: 'msg_p',
			model: 'claude-x',
			stop_reason: 'end_turn',
			stop_sequence: null,
			content: [{ type: 'text', text: '{"a":"b"}' }],
			usage: { input_tokens: 1, output_tokens: 1 },
			parsed_output: { a: 'b' },
		});
		const provider = new AnthropicProvider('key', 'claude-x', new NoopLogger());
		const options = {
			systemPrompt: 'App prompt.',
			system: 'Other prompt.',
			messages: [],
			stream: false,
			top_k: 3,
		};

		await provider.streamConversation([{ role: 'user', content: 'hi' }], () => {}, options);
		await provider.sendStructuredConversation(
			[{ role: 'user', content: 'hi' }],
			z.object({ a: z.string() }),
			options
		);

		for (const params of [createMock.mock.calls[0][0], parseMock.mock.calls[0][0]]) {
			expect(params.system).toBe('App prompt.');
			expect(params.messages).toEqual([{ role: 'user', content: 'hi' }]);
			expect(params.top_k).toBe(3);
		}
		expect(createMock.mock.calls[0][0].stream).toBe(true);
		expect(parseMock.mock.calls[0][0].output_config.format).toEqual({ type: 'json_schema' });
	});
});
