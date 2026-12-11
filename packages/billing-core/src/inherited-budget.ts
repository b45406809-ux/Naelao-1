/**
 * Inherited child budget: a child may spend at most what its parent has left after the holds of its
 * sibling children are subtracted, optionally further capped. All money is integer micro-USD.
 * Pure and storage-agnostic; callers pass the parent's current remaining and the sum of sibling holds.
 */

export interface ChildBudgetInput {
  parentRemainingMicroUsd: number;
  parentHeldByOtherChildrenMicroUsd: number;
  childCapMicroUsd?: number;
}

function requireNonNegativeInteger(field: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid_inherited_budget:${field}`);
}

/** Returns max(0, min(parentRemaining - heldByOthers, childCap ?? Infinity)). Always an integer <= parentRemaining. */
export function childBudgetMicroUsd(input: ChildBudgetInput): number {
  requireNonNegativeInteger("parentRemainingMicroUsd", input.parentRemainingMicroUsd);
  requireNonNegativeInteger("parentHeldByOtherChildrenMicroUsd", input.parentHeldByOtherChildrenMicroUsd);
  if (input.childCapMicroUsd !== undefined) requireNonNegativeInteger("childCapMicroUsd", input.childCapMicroUsd);
  const available = input.parentRemainingMicroUsd - input.parentHeldByOtherChildrenMicroUsd;
  const cap = input.childCapMicroUsd ?? Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(available, cap));
}
