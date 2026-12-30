import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { streamSimple } from "../src/index.js";
import type { AssistantMessage, Model } from "../src/types.js";

const MODEL: Model<"openai-responses"> = {
	id: "gpt-5.6-luna",
	name: "GPT-5.6 Luna",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
	contextWindow: 1050000,
	maxTokens: 128000,
};

function terminalEvent(type: "response.completed" | "response.incomplete", reason?: string): ResponseStreamEvent {
	return {
		type,
		response: {
			id: "resp_test",
			status: type === "response.completed" ? "completed" : "incomplete",
			incomplete_details: reason ? { reason } : null,
			usage: {
				input_tokens: 100,
				output_tokens: 60,
				total_tokens: 160,
				input_tokens_details: { cached_tokens: 30, cache_write_tokens: 50 },
				output_tokens_details: { reasoning_tokens: 0 },
			},
		},
	} as ResponseStreamEvent;
}

const TEXT = [
	{ type: "response.output_item.added", item: { type: "message", id: "msg_1", role: "assistant", content: [] } },
	{ type: "response.content_part.added", part: { type: "output_text", text: "", annotations: [] } },
	{ type: "response.output_text.delta", delta: "partial answer" },
];
const TOOL_CALL = [
	{
		type: "response.output_item.added",
		item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "create_map", arguments: "" },
	},
	{ type: "response.function_call_arguments.delta", delta: '{"title":"Tea","topics":["gre' },
];

async function run(events: unknown[]): Promise<AssistantMessage> {
	const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })),
	);
	return streamSimple(
		MODEL,
		{ messages: [{ role: "user", content: "Hi", timestamp: Date.now() }] },
		{ apiKey: "test" },
	).result();
}

afterEach(() => vi.unstubAllGlobals());

describe("openai responses incomplete", () => {
	it.each([
		["text", TEXT],
		["a tool call", TOOL_CALL],
	])("reports a length stop with real usage when the output limit cuts off %s", async (_, content) => {
		const message = await run([...content, terminalEvent("response.incomplete", "max_output_tokens")]);

		expect(message.stopReason).toBe("length");
		expect(message.usage).toMatchObject({ input: 20, cacheRead: 30, cacheWrite: 50, output: 60, totalTokens: 160 });
	});

	it("reports an error, keeping usage, when the content filter stops the output", async () => {
		const message = await run([...TEXT, terminalEvent("response.incomplete", "content_filter")]);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("content_filter");
		expect(message.usage.output).toBe(60);
	});

	it("leaves completed responses unchanged", async () => {
		const text = await run([...TEXT, terminalEvent("response.completed")]);
		expect(text.stopReason).toBe("stop");
		expect(text.usage.output).toBe(60);
		expect((await run([...TOOL_CALL, terminalEvent("response.completed")])).stopReason).toBe("toolUse");
	});
});
