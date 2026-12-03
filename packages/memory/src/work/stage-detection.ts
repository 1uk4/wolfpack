/**
 * stage-detection.ts — Auto-detect stage transitions and prompt for confirmation
 *
 * Analyzes work item state and conversation to detect when a stage transition
 * is appropriate, then prompts the user for confirmation.
 *
 * Decided by phase and role, never by stage or kind name: a stage is read as
 * its place among the stages of its phase (first or later) and the stage it
 * moves to is looked up in the workspace shape.
 */
import { isComplete, KB_WORKSPACE, phaseOfWorkStage, roleOfWorkKind, stageNameOfPhase, type WorkItem } from "@wolfpack/kb/client";
import type { Phase, WorkspaceShape } from "@wolfpack/kb/client";

// ════════════════════════════════════════════════════════════════════════════
// 1 · TRANSITION DETECTION RULES
// ════════════════════════════════════════════════════════════════════════════

export interface TransitionSignal {
  from: string;
  to: string;
  confidence: "high" | "medium" | "low";
  reason: string;
  prompt: string;
}

/**
 * Detect if a stage transition is appropriate based on work item state
 */
export function detectTransition(
  item: WorkItem,
  context: {
    bodyLength: number;
    hasSuccessCriteria: boolean;
    childCount: number;
    completedChildCount: number;
    hasOpenQuestions: boolean;
    recentActivity: string[];
  },
  shape: WorkspaceShape = KB_WORKSPACE
): TransitionSignal | null {
  const { bodyLength, hasSuccessCriteria, childCount, hasOpenQuestions, recentActivity } = context;
  const stage = String(item.stage);
  const phase = phaseOfWorkStage(stage, shape);
  const inPhase = (p: Phase) => shape.stages.filter((s) => s.phase === p).map((s) => s.name);
  const position = inPhase(phase as Phase).indexOf(stage);
  const next = shape.stages[shape.stages.findIndex((s) => s.name === stage) + 1];
  const role = roleOfWorkKind(String(item.kind), shape);
  const holdsChildren = role === "deliverable" || role === "container";
  const mentions = (...words: string[]) => recentActivity.some((a) => words.some((w) => a.includes(w)));

  // A phase's first stage is where its work starts; its later stages are where it finishes.
  if (phase === "open" && position === 0 && next?.phase === "open") {
    // Scope is defined: first open stage → the next open stage.
    const hasScope = bodyLength > 200;
    const hasDirection = !hasOpenQuestions || mentions("defined", "scope", "requirements");
    if (hasScope && hasDirection) {
      return {
        from: stage,
        to: next.name,
        confidence: hasSuccessCriteria ? "high" : "medium",
        reason: "Scope appears defined with clear direction",
        prompt: `📋 Scope looks defined for "${item.title}". Ready to move to planning?`,
      };
    }
    return null;
  }

  if (phase === "open") {
    // Plan complete: → first ready stage for something that holds children, else straight to the active stage.
    const hasPlan = bodyLength > 500;
    const hasChildren = childCount > 0;
    if (hasPlan && hasChildren && hasSuccessCriteria) {
      if (holdsChildren) {
        return {
          from: stage,
          to: stageNameOfPhase("ready", String(item.kind), shape),
          confidence: "medium",
          reason: "Plan complete with tasks defined",
          prompt: `🔍 Plan for "${item.title}" looks complete. Validate feasibility before building?`,
        };
      }
      return {
        from: stage,
        to: stageNameOfPhase("active", String(item.kind), shape),
        confidence: "high",
        reason: "Plan complete, ready to implement",
        prompt: `🚀 Plan for "${item.title}" is ready. Start building?`,
      };
    }
    // Suggest creating children if in planning but no children yet
    if (hasPlan && !hasChildren && holdsChildren) {
      return {
        from: stage,
        to: stage, // Stay put, but prompt for children
        confidence: "medium",
        reason: "Plan exists but no tasks defined",
        prompt: `📝 "${item.title}" has a plan but no tasks. Want to break it down into tasks?`,
      };
    }
    return null;
  }

  if (phase === "ready" && position === 0 && next?.phase === "ready") {
    // Validated: first ready stage → the next ready stage.
    if (mentions("validated", "feasible", "approved", "go")) {
      return {
        from: stage,
        to: next.name,
        confidence: "medium",
        reason: "Feasibility validated",
        prompt: `✅ "${item.title}" looks validated. Approve for implementation?`,
      };
    }
    return null;
  }

  if (phase === "ready") {
    // Starting is typically manual; if they're actively working, prompt.
    if (mentions("implement", "building", "working on")) {
      const to = stageNameOfPhase("active", String(item.kind), shape);
      return {
        from: stage,
        to,
        confidence: "high",
        reason: "Active implementation detected",
        prompt: `🔨 Looks like you're building "${item.title}". Move to ${to}?`,
      };
    }
    return null;
  }

  // Active: tasks are shipped through task_done, which asks first (see work/ship-policy.ts),
  // and containers and deliverables are finished with `g` in /task. Done: moving on is explicit only
  // (keyword guessing matched ordinary notes and looped).
  return null;
}

// ════════════════════════════════════════════════════════════════════════════
// 2 · CONTEXT EXTRACTION
// ════════════════════════════════════════════════════════════════════════════

/**
 * Extract context from work item body for transition detection
 */
export function extractTransitionContext(
  item: WorkItem,
  body: string,
  children: WorkItem[],
  recentNotes: string[]
): Parameters<typeof detectTransition>[1] {
  const safeChildren = children ?? [];
  
  return {
    bodyLength: body.length,
    hasSuccessCriteria: !!item.successCriteria,
    childCount: safeChildren.length,
    completedChildCount: safeChildren.filter(isComplete).length,
    hasOpenQuestions: body.toLowerCase().includes("?") || body.toLowerCase().includes("tbd"),
    recentActivity: recentNotes,
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 3 · CHILD BREAKDOWN SUGGESTION
// ════════════════════════════════════════════════════════════════════════════

export interface BreakdownSuggestion {
  parentId: string;
  parentTitle: string;
  suggestedChildren: Array<{
    title: string;
    kind: "feature" | "task";
    successCriteria?: string;
  }>;
  prompt: string;
}

