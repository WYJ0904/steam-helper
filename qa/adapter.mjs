// Bridges qa/check.mjs directly to the compiled production solver.
// Zero duplicated logic, zero oracle calls, zero hardcoded fixtures.
import { solve as productionSolve } from '../dist-qa/solver/solve.js';

export async function solve(input) {
  return productionSolve(input);
}
