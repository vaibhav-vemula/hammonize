/**
 * Retrieval + answer-quality eval harness.
 *
 *   npx tsx scripts/eval.ts [path/to/golden.jsonl] [--judge]
 *
 * Golden file: one JSON object per line:
 *   { "question": "...", "expected_doc": "contract.pdf", "keywords": ["cap", "indemn* "] }
 * All fields except "question" are optional.
 *
 *   expected_doc  -> counts toward retrieval hit@k (is that file among retrieved chunks?)
 *   keywords      -> counts toward keyword recall (case-insensitive substring in the answer)
 *   --judge       -> also run an LLM groundedness judge over the answer vs. its context
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { generateText, Output } from "ai";
import { google } from "@ai-sdk/google";
import { answerQuestion } from "../lib/chat/answer";
import { NOT_FOUND_MESSAGE } from "../lib/chat/prompt";
import { env } from "../lib/env";

interface GoldenItem {
  question: string;
  expected_doc?: string;
  keywords?: string[];
}

const args = process.argv.slice(2);
const useJudge = args.includes("--judge");
const here = dirname(fileURLToPath(import.meta.url));
const goldenPath = resolve(
  process.cwd(),
  args.find((a) => a.endsWith(".jsonl")) ?? resolve(here, "../eval/golden.jsonl"),
);

function loadGolden(): GoldenItem[] {
  let raw: string;
  try {
    raw = readFileSync(goldenPath, "utf8");
  } catch {
    console.error(
      `No golden file at ${goldenPath}.\nCopy eval/golden.example.jsonl to eval/golden.jsonl and edit it.`,
    );
    process.exit(1);
  }
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l) as GoldenItem;
      } catch {
        throw new Error(`Line ${i + 1} is not valid JSON: ${l}`);
      }
    });
}

async function judgeGroundedness(
  question: string,
  answer: string,
  context: string,
): Promise<number> {
  if (answer.trim() === NOT_FOUND_MESSAGE) return 1;
  const { output } = await generateText({
    model: google(env.ANSWER_MODEL),
    temperature: 0,
    output: Output.object({
      schema: z.object({
        grounded: z.number().min(0).max(1),
        rationale: z.string(),
      }),
    }),
    prompt:
      `Grade whether every factual claim in ANSWER is supported by CONTEXT.\n` +
      `grounded=1 means fully supported; lower means some claims are unsupported or contradicted.\n\n` +
      `CONTEXT:\n${context}\n\n---\nQUESTION: ${question}\nANSWER: ${answer}`,
  });
  return output.grounded;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

async function main() {
  const items = loadGolden();
  console.log(`Running ${items.length} eval item(s) from ${goldenPath}\n`);

  let hitDen = 0;
  let hitNum = 0;
  let kwDen = 0;
  let kwNum = 0;
  let judgeSum = 0;
  let judgeCount = 0;

  for (const [i, item] of items.entries()) {
    const answer = await answerQuestion(item.question);
    const lc = answer.text.toLowerCase();

    let hitMark = "  -  ";
    if (item.expected_doc) {
      hitDen++;
      const hit = answer.filenames.includes(item.expected_doc);
      if (hit) hitNum++;
      hitMark = hit ? " HIT " : " MISS";
    }

    let kwMark = "  -  ";
    if (item.keywords?.length) {
      const found = item.keywords.filter((k) => lc.includes(k.toLowerCase()));
      kwDen += item.keywords.length;
      kwNum += found.length;
      kwMark = `${found.length}/${item.keywords.length}`;
    }

    let judgeMark = "  -  ";
    if (useJudge) {
      const g = await judgeGroundedness(item.question, answer.text, answer.contextBlock);
      judgeSum += g;
      judgeCount++;
      judgeMark = g.toFixed(2);
    }

    console.log(
      `${String(i + 1).padStart(3)}. [retr ${hitMark}] [kw ${kwMark}] [grnd ${judgeMark}] ${item.question}`,
    );
  }

  console.log("\n--- summary ---");
  if (hitDen) console.log(`retrieval hit@k : ${pct(hitNum / hitDen)}  (${hitNum}/${hitDen})`);
  if (kwDen) console.log(`keyword recall  : ${pct(kwNum / kwDen)}  (${kwNum}/${kwDen})`);
  if (judgeCount) console.log(`groundedness    : ${(judgeSum / judgeCount).toFixed(2)}  (avg over ${judgeCount})`);
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
