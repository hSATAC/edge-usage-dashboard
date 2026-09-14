-- Open the dashboard kiosk when the XENEON EDGE is attached; close it when the display goes away.
--
-- In ~/.hammerspoon/init.lua:
--   edgeKiosk = dofile(os.getenv("HOME") .. "/projects/edge-usage-dashboard/hammerspoon/edge-kiosk.lua").start()
--
-- The module finds the project root from its own path, so nothing else is hard-coded.

local M = {}

local source = debug.getinfo(1, "S").source:sub(2)            -- strip the leading "@"
local root = source:match("^(.*)/hammerspoon/[^/]+$") or "."

M.config = {
  screenName = "XENEON EDGE",
  size = { w = 2560, h = 720 },                                 -- fallback match when the name differs
  startScript = root .. "/scripts/start-kiosk.sh",
  -- Chrome is started with this profile dir; it is how the kiosk process is told apart from normal Chrome.
  profileDir = os.getenv("HOME") .. "/Library/Application Support/edge-usage-dashboard/chrome-profile",
  debounceSeconds = 2,
}

local log = hs.logger.new("edge-kiosk", "info")
local watcher, pending

function M.edgeScreen()
  for _, screen in ipairs(hs.screen.allScreens()) do
    local frame = screen:fullFrame()
    if screen:name() == M.config.screenName or (frame.w == M.config.size.w and frame.h == M.config.size.h) then
      return screen
    end
  end
  return nil
end

-- pgrep/pkill -f pattern for the kiosk Chrome. The first character is bracketed so the
-- `sh -c "pgrep -f ..."` shell that runs the search does not match its own command line.
local function processPattern()
  local dir = M.config.profileDir
  return string.format("%q", "[" .. dir:sub(1, 1) .. "]" .. dir:sub(2))
end

function M.isRunning()
  local _, ok = hs.execute("pgrep -f " .. processPattern() .. " >/dev/null")
  return ok == true
end

function M.startKiosk()
  log.i("starting kiosk: " .. M.config.startScript)
  -- start-kiosk.sh waits for the collector and the display, starts Chrome detached, and exits.
  -- Chrome is not owned by this task, so a Hammerspoon reload leaves the kiosk running.
  M.task = hs.task.new(M.config.startScript, function(code, out, err)
    if code ~= 0 then log.w("start-kiosk.sh failed (" .. tostring(code) .. "): " .. (err or "")) else log.i((out or ""):gsub("%s+$", "")) end
  end):start()
end

function M.stopKiosk()
  log.i("stopping kiosk")
  hs.execute("pkill -f " .. processPattern())
end

--- Close the kiosk and open it again once Chrome has fully exited (e.g. after editing web/).
function M.restartKiosk()
  M.stopKiosk()
  local tries = 0
  local poll
  poll = hs.timer.doEvery(0.5, function()
    tries = tries + 1
    if not M.isRunning() or tries >= 20 then
      poll:stop()
      M.reconcile()
    end
  end)
end

--- Bring the kiosk in line with the current display set.
function M.reconcile()
  local present, running = M.edgeScreen() ~= nil, M.isRunning()
  local starting = M.task ~= nil and M.task:isRunning()          -- start-kiosk.sh still waiting for collector/display
  if present and not running and not starting then
    M.startKiosk()
  elseif not present then
    if starting then
      log.i("display gone while the kiosk was starting; cancelling")
      M.task:terminate()
    end
    if running then M.stopKiosk() end
  else
    log.d(string.format("nothing to do (display=%s kiosk=%s starting=%s)", tostring(present), tostring(running), tostring(starting)))
  end
end

local function onScreensChanged()
  -- macOS fires several events per plug/unplug; act once after they settle.
  if pending then pending:stop() end
  pending = hs.timer.doAfter(M.config.debounceSeconds, function()
    pending = nil
    M.reconcile()
  end)
end

function M.start(overrides)
  for k, v in pairs(overrides or {}) do M.config[k] = v end
  if watcher then watcher:stop() end
  watcher = hs.screen.watcher.new(onScreensChanged):start()
  onScreensChanged()                                             -- initial pass, also debounced
  return M
end

function M.stop()
  if watcher then watcher:stop(); watcher = nil end
  if pending then pending:stop(); pending = nil end
end

return M
