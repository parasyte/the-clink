/**
 * Compaction guard - keeps the compaction summary from growing on every update, and stops a
 * failing compaction from re-running before every turn.
 *
 * Upstream: earendil-works/pi#12242 (summary growth) and #12483 (retry loop). Written against
 * pi 1.10.0; remove it once those are fixed.
 *
 * Pi's update prompt says "PRESERVE all existing information from the previous summary", so each
 * summary is the previous one plus the new work. It grows until it no longer fits the model's
 * output limit (16,384 for a models.json entry without maxTokens), then every compaction stops at
 * the cap and is thrown away. Nothing is saved, so the context stays over the threshold and pi
 * tries again before the next turn, with the same input and the same result.
 *
 * This runs pi's own compact() with three changes:
 * - The update prompt's preserve-everything rules are swapped for merge rules, and a length target
 *   of min(8k, maxTokens / 4) tokens is added. The swap only touches the instructions after the
 *   conversation and previous summary, never the conversation text.
 * - The <read-files>/<modified-files> lists are stripped from the previous summary before it is
 *   sent; compact() appends fresh lists. Pi ignores the details of a compaction an extension
 *   saved, so the previous lists are carried over from its details here.
 * - Thinking is capped at "low"; it spends the same output budget as the summary.
 * After two failures in a row, threshold compactions are skipped until one succeeds, you run
 * /compact, or you send a new prompt. Overflow recovery and /compact always run.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { compact } from "@earendil-works/pi-coding-agent";

const MAX_FAILURES = 2;
const MAX_TARGET_TOKENS = 8000;
const DEFAULT_MAX_TOKENS = 16384; // pi's default for a models.json entry without maxTokens
const THINKING_CAP = "low";
const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// [pi's text, replacement] pairs for the update prompt. The first one is the anchor: if it is
// missing, pi's prompt has changed and only the length target is applied.
const UPDATE_PROMPT_EDITS: [string, string][] = [
	[
		"- PRESERVE all existing information from the previous summary\n- ADD new progress, decisions, and context from the new messages",
		"- REWRITE the previous summary together with the new messages into one summary; do not copy it forward\n" +
			"- ADD new progress, decisions, and context from the new messages\n" +
			"- MERGE duplicates, and collapse finished work to one line per item\n" +
			"- DROP resolved blockers, superseded plans, reversed decisions, failed attempts that no longer matter, and command output",
	],
	[
		"- PRESERVE exact file paths, function names, and error messages\n- If something is no longer relevant, you may remove it",
		"- PRESERVE exact file paths, function names, ids, commands, and error messages that are still needed to continue",
	],
	["[Preserve existing goals, add new ones if the task expanded]", "[Current goals; drop goals that were completed or abandoned]"],
	["- [Preserve existing, add new ones discovered]", "- [Constraints and preferences still in force]"],
	[
		"- [x] [Include previously done items AND newly completed items]",
		"- [x] [Previously and newly completed items, one line each; merge related items]",
	],
	["(preserve all previous, add new)", "(only decisions still in force)"],
	["- [Preserve important context, add new if needed]", "- [Only context still needed to continue]"],
];

const FILE_LISTS = /\n*<(read-files|modified-files)>[\s\S]*?<\/\1>/g;

function targetTokens(maxTokens: number | undefined): number {
	return Math.min(MAX_TARGET_TOKENS, Math.floor((maxTokens || DEFAULT_MAX_TOKENS) / 4));
}

function lengthTarget(tokens: number): string {
	const words = Math.round((tokens * 0.75) / 100) * 100;
	return (
		`Keep the whole summary under about ${words} words (${tokens} tokens). ` +
		"If it would be longer, shorten the oldest finished work first."
	);
}

/** Apply the update-prompt edits to the instructions after the conversation and previous summary. */
function rewritePrompt(text: string): { text: string; anchored: boolean } {
	const marker = text.includes("</previous-summary>") ? "</previous-summary>" : "</conversation>";
	const split = text.lastIndexOf(marker);
	if (split < 0) return { text, anchored: false };
	const head = text.slice(0, split);
	let tail = text.slice(split);
	const anchored = tail.includes(UPDATE_PROMPT_EDITS[0][0]);
	if (anchored) {
		for (const [from, to] of UPDATE_PROMPT_EDITS) tail = tail.replace(from, to);
	}
	return { text: head + tail, anchored };
}

function capThinking(level: string): string {
	const index = THINKING_ORDER.indexOf(level);
	return index > THINKING_ORDER.indexOf(THINKING_CAP) ? THINKING_CAP : level;
}

export default function (pi: ExtensionAPI) {
	let failures = 0;
	let warnedPromptDrift = false;

	pi.on("session_start", async () => {
		failures = 0;
	});

	// A new prompt from the user is the "user acted" signal that re-arms threshold compaction.
	pi.on("input", async (event) => {
		if (event.source === "interactive") failures = 0;
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const { preparation, branchEntries, customInstructions, reason, signal } = event;
		const model = ctx.model;
		if (!model) return;

		if (reason === "threshold" && failures >= MAX_FAILURES) {
			ctx.ui.notify(
				`Compaction skipped: it failed ${failures} times in a row. Run /compact or send a prompt to try again.`,
				"warning",
			);
			return { cancel: true };
		}

		// Carry over the file lists of a compaction this extension saved, since pi skips them.
		const previous = branchEntries.findLast((entry) => entry.type === "compaction");
		const details = previous?.type === "compaction" && previous.fromHook ? (previous.details as any) : undefined;
		if (details) {
			if (Array.isArray(details.readFiles)) for (const f of details.readFiles) preparation.fileOps.read.add(f);
			if (Array.isArray(details.modifiedFiles)) for (const f of details.modifiedFiles) preparation.fileOps.edited.add(f);
		}
		if (preparation.previousSummary) {
			preparation.previousSummary = preparation.previousSummary.replace(FILE_LISTS, "").trimEnd();
		}

		const tokens = targetTokens(model.maxTokens);
		const instructions = customInstructions
			? `${customInstructions}\n\n${lengthTarget(tokens)}`
			: lengthTarget(tokens);

		// The update prompt is the text of the last user message (pi 1.10.0 puts a system message first).
		let rewrote = false;
		const stream: Parameters<typeof compact>[7] = (m, context, options) => {
			const index = context.messages.findLastIndex((message) => message.role === "user");
			const prompt = context.messages[index];
			const isUpdate = prompt && JSON.stringify(prompt.content).includes("</previous-summary>");
			if (preparation.previousSummary && isUpdate && prompt.role === "user" && Array.isArray(prompt.content)) {
				const content = prompt.content.map((block) => {
					if (block.type !== "text" || !block.text.includes("</previous-summary>")) return block;
					const result = rewritePrompt(block.text);
					rewrote ||= result.anchored;
					return { ...block, text: result.text };
				});
				const messages = [...context.messages];
				messages[index] = { ...prompt, content };
				context = { ...context, messages };
			}
			return ctx.modelRegistry.streamSimple(m, context, options);
		};

		try {
			const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
			const result = await compact(
				preparation,
				model,
				auth.ok ? auth.apiKey : undefined,
				auth.ok ? auth.headers : undefined,
				instructions,
				signal,
				capThinking(pi.getThinkingLevel()),
				stream,
				auth.ok ? auth.env : undefined,
			);
			const expectedUpdate = !!preparation.previousSummary && preparation.messagesToSummarize.length > 0;
			if (expectedUpdate && !rewrote && !warnedPromptDrift) {
				warnedPromptDrift = true;
				ctx.ui.notify("compaction-guard: pi's update prompt changed; only the length target was applied.", "warning");
			}
			failures = 0;
			const prose = result.summary.replace(FILE_LISTS, "").length;
			ctx.ui.notify(`Compacted: summary ${prose.toLocaleString()} chars (target ~${(tokens * 4).toLocaleString()}).`, "info");
			return { compaction: result };
		} catch (error) {
			if (signal.aborted) return { cancel: true };
			failures++;
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Compaction failed (${failures} in a row): ${message}`, "error");
			return { cancel: true };
		}
	});
}
