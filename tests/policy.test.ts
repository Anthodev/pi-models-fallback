import assert from "node:assert/strict";
import test from "node:test";
import type { Api, ImageContent, Message, Model } from "@earendil-works/pi-ai";
import { failureReason, hasImage, incompatibility } from "../src/policy.ts";

test("recognizes provider limits and unavailability without echoing provider data", () => {
	for (const error of [
		"429",
		"429 Too Many Requests",
		"429 RESOURCE_EXHAUSTED",
		"RateLimitError: private details",
		"status_code: 429",
		"HTTP error 429",
		"API error: 429",
		"Throttling error: try again later",
		"HTTP 429: private details",
		'API error: {"error":{"code":429,"message":"private details"}}',
		"Too many requests",
		"Rate limit reached for private-model",
		"rate_limit_exceeded",
		"rate_limit_error",
		"insufficient_quota",
		"Quota exceeded",
		"Your quota has been exhausted.",
		"You have exhausted your quota.",
		"You exceeded your current quota, please check your plan",
		"You have hit your ChatGPT usage limit (plus).",
		"Monthly usage limit reached",
		"usage_limit_reached",
		"subscription_sharing_usage_limit_exceeded",
		"FreeUsageLimitError",
	]) {
		assert.equal(failureReason(error), "Rate limit or quota exceeded", error);
	}
	for (const error of [
		"503",
		"503 UNAVAILABLE",
		"503 upstream error",
		"HTTP/1.1 503",
		"Mistral API error (503): private details",
		'{"status":503,"message":"private details"}',
		"The service is temporarily unavailable",
	]) {
		assert.equal(failureReason(error), "Service unavailable", error);
	}
});

test("does not mistake unrelated numbers or generic Pi retry errors for fallback signals", () => {
	for (const error of [
		undefined, "", "Unknown error", "fetch failed", "connection reset", "overloaded",
		"500 Internal server error", "502 Bad Gateway", "504", "529 Overloaded",
		"HTTP 1429", "status: 5032", "id-429-failure", "line 503", "request id: 429",
		"unexpected 503 bytes", "429 tokens remaining", "503.5 ms", '{"usage":429}',
		"billing error", "cannot read quota settings", "Error: 429 bytes missing",
		"HTTP 429.5", "Error: 503-ABCD", "status503", "http429",
	]) {
		assert.equal(failureReason(error), undefined, error);
	}
});

test("recognizes explicit network timeouts, not unrelated timeout text", () => {
	for (const error of [
		"Request timed out after 30000ms",
		"Google response headers timed out after 1000ms",
		"WebSocket idle timeout after 5000ms",
		"Network timeout",
		"connect ETIMEDOUT private-host",
		"fetch failed: UND_ERR_HEADERS_TIMEOUT",
		"Connection timed out.",
		"socket timeout",
		"APIConnectionTimeoutError: private details",
		"ConnectTimeoutError: Connect Timeout Error",
	]) {
		assert.equal(failureReason(error), "Network timeout", error);
	}
	for (const error of ["invalid timeout setting", "tool timed out", "NOT_ETIMEDOUT", "timeoutMs"]) {
		assert.equal(failureReason(error), undefined, error);
	}
});

test("authentication, cancellation and context errors override fallback signals", () => {
	for (const error of [
		"401 Too Many Requests",
		"Error: 401 rate limit",
		"HTTP 429: request canceled",
		"HTTP 429: exceeded model token limit",
		"HTTP 403: rate limit",
		"HTTP 429: Unauthorized",
		"authentication_error: quota exceeded",
		"invalid_api_key: 503 Service Unavailable",
		"HTTP 429: token expired",
		"HTTP 429: API key not valid",
		"AuthenticationError: 429 Too Many Requests",
		"HTTP 429: invalid bearer token",
		"403 Forbidden: request timed out",
		"Rate limit exceeded, request cancelled",
		"AbortError: Request timed out",
		"HTTP 429: aborted by user",
		"HTTP 429: context_length_exceeded",
		"HTTP 429: prompt is too long",
		"Rate limit: maximum context length is 4096 tokens",
		"503: input token count exceeds the maximum",
		"429: too many tokens",
		"429: context window exceeded",
		"HTTP 429: context too long",
		"HTTP 429: ContextWindowExceededError",
		"HTTP 429: prompt exceeds max length",
	]) {
		assert.equal(failureReason(error), undefined, error);
	}
});

const textOnly: Model<Api> = {
	id: "text",
	name: "Text",
	provider: "test",
	api: "openai-completions",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	contextWindow: 1000,
	maxTokens: 200,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

test("a configured target cannot route to a different provider via a virtual model", () => {
	const target = { ...textOnly, provider: "alpha", id: "route" };
	assert.equal(incompatibility(target, () => false, 42), undefined);
	assert.equal(incompatibility({ ...target, api: "pi-virtual" }, () => false, 42), "Virtual models not supported");
});

test("an image anywhere in user or tool content requires image input", () => {
	const image: ImageContent = { type: "image", data: "private-data", mimeType: "image/png" };
	const messages: Message[] = [
		{ role: "user", timestamp: 0, content: [{ type: "text", text: "describe" }, image] },
		{
			role: "toolResult", timestamp: 1, toolName: "read", toolCallId: "1",
			isError: false, content: [image],
		},
	];
	const later: Message = { role: "user", timestamp: 2, content: "private text" };
	for (const message of messages) {
		assert.equal(hasImage([message, later]), true);
		assert.equal(incompatibility(textOnly, () => hasImage([message, later]), undefined), "Image input not supported");
	}
	assert.equal(incompatibility({ ...textOnly, input: ["text", "image"] }, () => true, 42), undefined);
	assert.equal(hasImage(messages), true);
	assert.equal(hasImage([later]), false);
	assert.equal(incompatibility(textOnly, () => hasImage([later]), undefined), undefined);
});

test("only a known estimate that leaves no room for a reply blocks the target", () => {
	assert.equal(incompatibility(textOnly, () => false, undefined), undefined);
	assert.equal(incompatibility(textOnly, () => false, 999), undefined);
	assert.equal(incompatibility(textOnly, () => false, 1000), "Context window too small");
	assert.equal(incompatibility(textOnly, () => false, 1001), "Context window too small");
});

test("the image probe is consulted only after the virtual and context exclusions", () => {
	let probes = 0;
	const probe = () => { probes++; return true; };
	const virtual: Model<Api> = { ...textOnly, api: "pi-virtual" };
	const imageModel: Model<Api> = { ...textOnly, input: ["text", "image"] };
	assert.equal(incompatibility(virtual, probe, 42), "Virtual models not supported");
	assert.equal(incompatibility(textOnly, probe, 1000), "Context window too small");
	assert.equal(incompatibility(imageModel, probe, 42), undefined);
	assert.equal(probes, 0);
	assert.equal(incompatibility(textOnly, probe, 42), "Image input not supported");
	assert.equal(probes, 1);
});
