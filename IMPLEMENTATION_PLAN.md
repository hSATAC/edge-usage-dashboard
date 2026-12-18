## Stage 1: Verify the Antigravity quota source

**Goal**: Confirm the supported non-interactive CLI and its output on this Mac.
**Success Criteria**: Identify the two quota windows, missing data, and credit balance separately without reading credentials.
**Tests**: Compare the CLI documentation, local help, JSON output, and a Node execFile read. Run the baseline suite.
**Status**: Complete

## Stage 2: Collect quota from agy

**Goal**: Add an optional reader and expose quota groups in the existing API.
**Success Criteria**: Convert remaining fractions to used percentages, preserve reset times, and retain last good data on failures. Existing installs can run without agy.
**Tests**: Cover fractional, zero, exhausted, incomplete, and malformed readings, overlapping polls, and CLI failures. Verify with the installed CLI.
**Status**: Complete

## Stage 3: Display and verify the new card

**Goal**: Show both quota groups clearly on the EDGE and document configuration.
**Success Criteria**: Four cards fit on the 2560x720 board with readable reset times and tickets. Missing or failed reads are explicit.
**Tests**: Exercise rendering with and without Antigravity, check error and idle states, run the complete test suite and verify the local dashboard.
**Status**: In Progress
