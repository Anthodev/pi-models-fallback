import type { Api, Message, Model } from "@earendil-works/pi-ai";

// An isolated number in a request ID, token count or response body isn't a status.
function httpStatus(error: string): string | undefined {
	const labeled = /\b(?:http(?:\/[\d.]+)?(?: error)?|api error|status(?:[ _-]?code)?|code")["\s:=(]+([45]\d\d)(?=$|[\s"',:;)])/i;
	const leading = /^(?:error:?\s+)?([45]\d\d)(?=$|:|\s+(?:[({\[]|status code|resource_exhausted|unavailable|upstream))/i;
	return leading.exec(error)?.[1] ?? labeled.exec(error)?.[1];
}

// Take precedence even when a provider also mentions throttling.
const blocked = [
	/^(?:error:?\s+)?(?:401|403)\b/i,
	/\b(?:auth|authentication|authorization|unauthorized|unauthenticated|forbidden|permission denied|access denied)(?:error)?\b/i,
	/\b(?:invalid|incorrect|missing|expired|revoked|no) (?:api key|credentials?|(?:access |bearer )?token)\b/i,
	/\b(?:token|api key) (?:is )?(?:invalid|not valid|expired|revoked)\b/i,
	/\b(?:abort(?:ed|error)?|cancel(?:led|ed|lation)?)\b/i,
	/\b(?:context ?(?:length|window|limit|size|overflow)|too many tokens|token limit exceeded)/i,
	/\b(?:context|prompt|input|request) (?:is )?too (?:long|large)\b/i,
	/\b(?:prompt exceeds max|input token count.{0,80}exceeds|exceeded model token limit)/i,
];

export function failureReason(error: string | undefined): string | undefined {
	const raw = error?.trim();
	if (!raw) return undefined;
	const status = httpStatus(raw);
	const message = raw.replace(/[_-]/g, " ");
	if (status === "401" || status === "403" || blocked.some(pattern => pattern.test(message))) {
		return undefined;
	}

	if (
		status === "429" ||
		/\b(?:rate ?limit(?:ed|ing|error)?|too many requests|throttling error|usage limit|(?:Go|Free)UsageLimitError)\b/i.test(message) ||
		/\b(?:insufficient quota|quota (?:has been )?(?:exceeded|exhausted|reached))\b/i.test(message) ||
		/\b(?:exceeded|exhausted|reached) (?:your )?(?:current )?quota\b/i.test(message)
	) {
		return "Rate limit or quota exceeded";
	}
	if (status === "503" || /\bservice (?:is )?(?:temporarily )?unavailable\b/i.test(message)) {
		return "Service unavailable";
	}
	if (
		/\b(?:ETIMEDOUT|APIConnectionTimeoutError|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)\b/i.test(raw) ||
		/\b(?:request|network|connect(?:ion)?|socket|headers|websocket|read|gateway|http)(?: idle)? (?:timeout|timed out)\b/i.test(message)
	) {
		return "Network timeout";
	}
	return undefined;
}

// A virtual model can dispatch to a provider outside the user's consent.
export function isVirtualModel(model: Model<Api>): boolean {
	return model.api === "pi-virtual";
}

export function hasImage(messages: readonly Message[]): boolean {
	for (const { role, content } of messages) {
		if (role !== "user" && role !== "toolResult") continue;
		if (Array.isArray(content) && content.some(part => part.type === "image")) return true;
	}
	return false;
}

// imagePresent is consulted only once the virtual-model and context-window
// exclusions pass and only for models without image input, so callers can
// pass a lazy probe instead of scanning the messages up front.
export function incompatibility(
	model: Model<Api>,
	imagePresent: () => boolean,
	tokens: number | undefined,
): string | undefined {
	if (isVirtualModel(model)) return "Virtual models not supported";
	if (tokens !== undefined && tokens >= model.contextWindow) {
		return "Context window too small";
	}
	if (!model.input.includes("image") && imagePresent()) return "Image input not supported";
	return undefined;
}
