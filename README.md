# Rubik's Cube Solver

A two-phase (Kociemba) Rubik's Cube solver, implemented from scratch in TypeScript. Submitted to the make.fun competition "Build the best Rubik's Cube solver, 6 December 2026" (slug `rubiks-cube-solver-01-run-20261206`, $150 prize).

## Submission

- Submitted: 2026-12-06 08:06 CST
- Submission ID: 01a248ac-9de2-7341-8b5e-eb993f2f4269
- Practice score: 649,939 vs house baseline 585,405 (+11.0%)
- Validity: 10/10 valid, mean 20.1 moves (baseline 21.6), runtime ~10 s of 60 s, deterministic
- Result due: 2026-12-29

## How it works

Phase 1 reduces the cube to the subgroup H = <U, D, R2, F2, L2, B2> (edges oriented, corners oriented, E-slice edges in the E slice); phase 2 solves inside H. Pruning tables are built once at startup by breadth-first search; the search is iterative deepening (IDA*) that keeps looking for shorter solutions until a fixed node budget is spent, so the run is deterministic: it counts work, never the wall clock.

The cube model and face-turn definitions follow the competition kit's cube model (Kociemba facelet order U,R,F,D,L,B and the 18 moves). Everything else — the coordinates, the move and pruning tables, the search — is my own implementation.

## Usage

Run as the grader runs it: `node main.ts`, with `/input/<id>/cube.txt` in and `/output/<id>/solution.txt` out; `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` stand in locally.

## License

MIT — see `LICENSE`.
