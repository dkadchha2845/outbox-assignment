--[[
  acquire: may this sender send this email now, and if not, when?

  Runs inside Redis, which executes one script at a time. Whatever number of
  workers ask at the same moment, they are answered one after another, each
  seeing everything the previous answer changed. No decision here is split
  across two round trips, so there is no window for two workers to both be
  told "yes" for the last slot.

  Two limits are enforced, both per sender:

    at most `limit` sends are released in one window, and
    no send is released less than `gap` after the one before it.

  The answer is always one of two:

    GO    the email may be sent, starting in `startInMs` (0, or a fraction of
          a second); this send has been counted.
    WAIT  come back after `waitMs`; a place has been kept for this email.

  There is no "no". An email is never refused, only told when.

  KEYS[1]  rl:{<senderId>}        every key of one sender shares this prefix;
                                  the braces put them in one Redis Cluster slot
  ARGV[1]  email ID
  ARGV[2]  limit                  most sends allowed in one window, for this email
  ARGV[3]  window length, ms
  ARGV[4]  gap                    least time between two sends, ms, for this email
  ARGV[5]  longest wait that is served as part of GO instead of as a WAIT, ms
  ARGV[6]  how late, beyond one gap, an email may be and still keep its place, ms

  Keys used (see docs/RATE_LIMITING.md, section 5):

    <prefix>:win:<windowStart>    hash, one per window
        reserved   places handed out in this window, used or not
        sent       sends released in this window
        alerted    set once, by the send that reached the limit
        tail       the latest place handed out, or send released, in this window
    <prefix>:rel:<windowStart>    set of the email IDs released in this window
    <prefix>:res:<emailId>        "<slot>:<deferred>", the place kept for an email
    <prefix>:last                 when the last released send starts

  Time is Redis's own clock (TIME), so every worker measures windows the same
  way whatever its host's clock says.
]]

local prefix = KEYS[1]
local emailId = ARGV[1]
local limit = tonumber(ARGV[2])
local windowMs = tonumber(ARGV[3])
local gap = tonumber(ARGV[4])
local inlineWaitMax = tonumber(ARGV[5])
local lateGrace = tonumber(ARGV[6])

-- How many windows ahead to look for room before giving up for now.
local MAX_WINDOWS_AHEAD = 500

local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

local resKey = prefix .. ':res:' .. emailId
local lastKey = prefix .. ':last'

-- When the last released send starts.
local last = tonumber(redis.call('GET', lastKey)) or 0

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

local function releasedKey(windowStart)
  return prefix .. ':rel:' .. int(windowStart)
end

-- Keeps a window's counters until two windows after it ends, then lets them go.
local function keepWindow(windowStart)
  redis.call('PEXPIREAT', winKey(windowStart), int(windowStart + 3 * windowMs))
end

local function keepPlace(slot, deferred)
  redis.call('SET', resKey, int(slot) .. ':' .. deferred, 'PXAT', int(slot + 3 * windowMs))
end

-- Gives this email a place in the earliest window that has room, at or after
-- `from`, and at least a gap after the last place handed out there. Each call
-- moves that window's `tail` on, so emails that arrive together are given
-- different times and come back one by one.
-- Returns the place, whether a full window had to be passed over to find it,
-- and whether the place is behind another that has not been used yet.
local function reserve(from)
  local windowStart = windowOf(from)
  local deferred = 0
  for _ = 1, MAX_WINDOWS_AHEAD do
    local tail = field(windowStart, 'tail')
    -- Whatever this email is given must be a gap after the place before it,
    -- in this window or in one being passed over.
    if tail > 0 then
      from = math.max(from, tail + gap)
    end
    if isFull(windowStart) then
      deferred = 1
    else
      local slot = math.max(from, windowStart)
      if slot < windowStart + windowMs then
        redis.call('HINCRBY', winKey(windowStart), 'reserved', 1)
        redis.call('HSET', winKey(windowStart), 'tail', int(slot))
        keepWindow(windowStart)
        keepPlace(slot, deferred)
        -- A place was handed out here after the last send was released: its
        -- email is still on its way, and this one is behind it.
        return slot, deferred, tail > last
      end
      -- The count allows more, but the gap leaves no time for it in this window.
    end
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
  local behindAnother = false
  if not slot then
    slot, deferred, behindAnother = reserve(math.max(now, last + gap))
    if not slot then
      -- `deferred` holds the first window beyond the horizon here.
      return { 'WAIT', deferred - now, int(deferred), int(deferred), 0, 0, 1 }
    end
  end

  -- Not yet time. A place that is only a moment away counts as due, and the
  -- remaining moment is served below as part of GO. With one exception: a
  -- place just handed out behind an email that is still waiting for its own.
  -- Releasing this one now, for a start time after that email's, would fix
  -- the sender's next send before the earlier email has come back, and send
  -- the two out of order.
  if slot - now > inlineWaitMax or (behindAnother and slot > now) then
    return wait(slot, deferred)
  end

  -- The place is due. When may this send actually start? Not before now, not
  -- before its place, and not less than a gap after the last send started.
  local start = math.max(now, slot, last + gap)
  local windowStart = windowOf(start)

  if start - now <= inlineWaitMax then
    -- These two conditions are what both limits rest on. A send is released
    -- only if it starts at least a gap after the previous one (which `start`
    -- was just computed to do), and only if the window it starts in has, at
    -- this moment, released fewer than this email's limit. Where and when the
    -- place was kept does not matter.
    if field(windowStart, 'sent') < limit then
      local sent = redis.call('HINCRBY', winKey(windowStart), 'sent', 1)
      -- Places handed out from now on follow this send, not where it was
      -- supposed to be.
      if field(windowStart, 'tail') < start then
        redis.call('HSET', winKey(windowStart), 'tail', int(start))
      end
      keepWindow(windowStart)
      redis.call('SET', lastKey, int(start), 'PXAT', int(start + gap + 3 * windowMs))
      redis.call('DEL', resKey)
      -- Which emails this window released. A released email is still marked
      -- as scheduled in the database for a moment, until its worker claims
      -- it; this is how a reader tells it from one that is really waiting.
      redis.call('SADD', releasedKey(windowStart), emailId)
      redis.call('PEXPIREAT', releasedKey(windowStart), int(windowStart + 3 * windowMs))

      -- The send that brings the window up to the limit says so, once.
      local limitReached = 0
      if sent >= limit and redis.call('HSETNX', winKey(windowStart), 'alerted', 1) == 1 then
        limitReached = 1
      end
      return { 'GO', start - now, int(start), int(windowStart), sent, limitReached, deferred }
    end
    -- The window filled up while this email waited: find it another place.

  elseif now - slot <= gap + lateGrace and windowOf(slot) == windowStart then
    -- A send was released less than a gap ago, because it, or this email, ran
    -- a little late. Wait out the rest of the gap, keeping this place in line.
    keepPlace(start, deferred)
    return wait(start, deferred)
  end
  -- Otherwise this email is long overdue and so, probably, are many others
  -- (the workers were down). Telling them all "a gap from now" would bring
  -- them all back at the same moment. A fresh place gives each its own time.

  giveBack(slot)
  slot = nil
end

-- Not reachable: a fresh place is either in the future (WAIT) or usable (GO).
return redis.error_reply('acquire: no decision for ' .. emailId)
