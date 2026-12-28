import type { LessonScene } from "../schema.ts";
import { httpRequestLesson } from "./http.ts";
import { recursionLesson } from "./recursion.ts";
import { transactionLesson } from "./transaction.ts";
import { queueLesson } from "./queue.ts";
import { graphLesson } from "./graph.ts";
import { inferenceLesson } from "./inference.ts";
import { searchSimLesson } from "./search-sim.ts";

// Authored sample scenes covering the visual grammar: request flows, the call
// stack, transactions, queues, graph traversal, and a tensor pipeline.

export const SAMPLE_LESSONS: LessonScene[] = [
  httpRequestLesson,
  recursionLesson,
  transactionLesson,
  queueLesson,
  graphLesson,
  inferenceLesson,
  searchSimLesson,
];
