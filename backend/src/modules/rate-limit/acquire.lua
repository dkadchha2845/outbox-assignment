--[[
  acquire: may this sender send this email now, and if not, when?

  Runs inside Redis, which executes one script at a time. Whatever number of
  workers ask at the same moment, they are answered one after another, each
  seeing everything the previous answer changed. No decision here is split
  across two round trips, so there is no window for two workers to both be
  told "yes" for the last slot.

  The answer is always one of two:

    GO    the email may be sent now; this send has been counted.
    WAIT  come back after `waitMs`; a place has been kept for this email.

  There is no "no". An email is never refused, only told when.

  KEYS[1]  rl:{<senderId>}        every key of one sender shares this prefix;
                                  the braces put them in one Redis Cluster slot
  ARGV[1]  email ID
  ARGV[2]  limit                  most sends allowed in one window, for this email
  ARGV[3]  window length, ms

  Keys used (see docs/RATE_LIMITING.md, section 5):

    <prefix>:win:<windowStart>    hash, one per window
        reserved   places handed out in this window, used or not
        sent       sends released in this window
        alerted    set once, by the send that reached the limit
    <prefix>:res:<emailId>        "<slot>:<deferred>", the place kept for an email

  Time is Redis's own clock (TIME), so every worker measures windows the same
  way whatever its host's clock says.
]]

local prefix = KEYS[1]
local emailId = ARGV[1]
local limit = tonumber(ARGV[2])
local windowMs = tonumber(ARGV[3])

-- How many windows ahead to look for room before giving up for now.
local MAX_WINDOWS_AHEAD = 500

local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

local resKey = prefix .. ':res:' .. emailId

-- Millisecond timestamps are too large for Lua's default number formatting,
-- which would write them in exponent notation.
local function int(n)
  return string.format('%.0f', n)
end

local function windowOf(ms)
  return ms - (ms % windowMs)
end

local function winKey(windowStart)
  return prefix .. ':win:' .. int(windowStart)
end

local function field(windowStart, name)
  return tonumber(redis.call('HGET', winKey(windowStart), name)) or 0
end

-- A window is full for this email when the places handed out, or the sends
-- already released, have reached this email's limit. Both are checked so that
-- neither count going missing can let a send through.
local function isFull(windowStart)
  return math.max(field(windowStart, 'reserved'), field(windowStart, 'sent')) >= limit
end

-- Keeps a window's counters until two windows after it ends, then lets them go.
local function keepWindow(windowStart)
  redis.call('PEXPIREAT', winKey(windowStart), int(windowStart + 3 * windowMs))
end

-- Gives this email a place in the earliest window that has room, at or after `from`.
-- Returns the place and whether a full window had to be passed over to find it.
local function reserve(from)
  local windowStart = windowOf(from)
  local deferred = 0
  for _ = 1, MAX_WINDOWS_AHEAD do
    if not isFull(windowStart) then
      local slot = math.max(from, windowStart)
      redis.call('HINCRBY', winKey(windowStart), 'reserved', 1)
      keepWindow(windowStart)
      redis.call('SET', resKey, int(slot) .. ':' .. deferred, 'PXAT', int(slot + 3 * windowMs))
      return slot, deferred
    end
    deferred = 1
    windowStart = windowStart + windowMs
  end
  -- Every window within reach is full. Nothing is kept; ask again at the edge.
  return nil, windowStart
end

-- Gives a place back, so that another email can have it.
local function giveBack(slot)
  local windowStart = windowOf(slot)
  if field(windowStart, 'reserved') > 0 then
    redis.call('HINCRBY', winKey(windowStart), 'reserved', -1)
  end
  redis.call('DEL', resKey)
end

local function wait(slot, deferred)
  return { 'WAIT', slot - now, int(slot), int(windowOf(slot)), 0, 0, deferred }
end

-- The place already kept for this email, if any.
local slot, deferred
local kept = redis.call('GET', resKey)
if kept then
  local separator = string.find(kept, ':', 1, true)
  slot = tonumber(string.sub(kept, 1, separator - 1))
  deferred = tonumber(string.sub(kept, separator + 1))
end

-- At most two passes: the place this email holds, and if that can no longer
-- be used, a fresh one, which by construction can.
for _ = 1, 2 do
  if not slot then
    slot, deferred = reserve(now)
    if not slot then
      -- `deferred` holds the first window beyond the horizon here.
      return { 'WAIT', deferred - now, int(deferred), int(deferred), 0, 0, 1 }
    end
  end

  if slot > now then
    return wait(slot, deferred)
  end

  -- The place is due. This is the check that the limit rests on: a send is
  -- released only if the window it falls in has, at this moment, released
  -- fewer than this email's limit. Where the place was kept does not matter.
  local windowStart = windowOf(now)
  if field(windowStart, 'sent') < limit then
    local sent = redis.call('HINCRBY', winKey(windowStart), 'sent', 1)
    keepWindow(windowStart)
    redis.call('DEL', resKey)

    -- The send that brings the window up to the limit says so, once.
    local limitReached = 0
    if sent >= limit and redis.call('HSETNX', winKey(windowStart), 'alerted', 1) == 1 then
      limitReached = 1
    end
    return { 'GO', 0, int(now), int(windowStart), sent, limitReached, deferred }
  end

  -- The window filled up while this email waited. Give its place back and
  -- find it another.
  giveBack(slot)
  slot = nil
end

-- Not reachable: a fresh place is either in the future (WAIT) or usable (GO).
return redis.error_reply('acquire: no decision for ' .. emailId)
