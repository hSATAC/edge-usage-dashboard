## Stage 1: Diagnose provider data and layout

**Goal**: Identify why Codex polling fails and Claude reset tickets disappear.
**Success Criteria**: Inspect live provider output, the local app-server protocol, and rendered card bounds.
**Tests**: Compare API reset counts with visible tickets; inspect authentication refresh support.
**Status**: Complete

## Stage 2: Recover Codex authentication

**Goal**: Refresh expired authentication through the Codex CLI and retry read-only requests once.
**Success Criteria**: Expired-token reads recover, concurrent reads share recovery, unrelated failures remain visible.
**Tests**: Node test runner with a fake JSON-RPC app-server; live read of the current plan.
**Status**: Complete

## Stage 3: Keep tickets visible within the display

**Goal**: Bound error messages and keep the cards and reset footers within 2560x720.
**Success Criteria**: Claude reset tickets remain visible during errors; current Codex limits and chart fit the display.
**Tests**: Render long-error and upgraded-plan fixtures; inspect card and footer bounds.
**Status**: In Progress

## Stage 4: Validate and activate

**Goal**: Run checks, restart the local collector, verify the live dashboard, and commit the fixes.
**Success Criteria**: Tests pass, live data is current, all reset tickets are visible, and changes are committed.
**Tests**: Node tests and syntax checks; live API and browser verification.
**Status**: Not Started
