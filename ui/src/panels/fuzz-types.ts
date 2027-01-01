// What crates/core/src/fuzzers.rs takes and gives.
export type FuzzTool = 'medusa' | 'echidna'
export interface FuzzerStatus { name: FuzzTool | 'crytic-compile'; path: string | null; version: string | null; install: string }
export interface FuzzRun { tool: FuzzTool; contract: string; source: string; mode: 'property' | 'assertion'; seconds: number; workers: number; /** The most calls in one sequence. */ sequence: number; corpus: boolean }
/** One call of a sequence. `function` is empty where only time passes. */
export interface FuzzStep { function: string; args: string[]; sender: string; value: string; blocks: number; time: number }
export interface FuzzTest { name: string; status: 'passed' | 'failed' | 'error'; reason: string | null; sequence: FuzzStep[] }
/** How the calls of one function ended, and with what most of the failed ones reverted. */
export interface FuzzEnded { name: string; calls: number; reverts: number; reason: string | null }
/** `functions` is nothing for a tool that does not say. */
export interface Fuzzed { stopped: boolean; calls: number; seconds: number; coverage: number | null; corpus: number | null; tests: FuzzTest[]; functions: FuzzEnded[] | null; lcov: string | null }
/** The data of the event `fuzzer:progress`. */
export interface FuzzProgress { seconds: number; calls: number; coverage: number | null; corpus: number | null; failed: number }
